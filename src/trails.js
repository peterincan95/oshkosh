import * as THREE from 'three';
import { CONFIG } from './config.js';
import { edgeFadeUniforms, edgeFadeShader } from './edgeFade.js';
import { CATEGORY_GROUPS, groupOf } from './categories.js';

// Flight tracks as glowing trails, from the aerial-firefighting app. With
// CONFIG.colorByCategory each track takes its aircraft category's colour (CONFIG.categoryColors,
// like the firefighting role colours: a per-point category index picks from a uniform array)
// and the bright streak at the head is a lighter tint of it; otherwise trailColor with a
// headColor streak.
//
// traces = Float32Array of [x, y, z, t] per point, tracks concatenated, each sorted by t;
// tracks sorted by start time. Each instance is one segment between point i and point i+1,
// read straight out of a padded copy of the interleaved buffer: offset 0 = previous point,
// 4 = start, 8 = end, 12 = next. A second padded buffer holds the track id per point the same
// way; segments whose two ends belong to different tracks are collapsed in the vertex shader.
// Neighbouring points give mitered joins, so consecutive segments don't overlap (overlaps
// double up under additive blending as bright dots).
//
// 13 days of flights are far more than are ever on screen at once, so the tracks are split
// into chunks of consecutive tracks (by start time). A chunk is drawn only while the time
// range it covers, plus the trail lifetime, contains "now".
//
// Each chunk has a depth-only twin (same geometry and uniforms) that writes depth for the
// visible core of each line, so depth of field and motion blur (fx.js) see the trails.
//
// Scrubbing only changes uTime: the shader hides future segments, clips the segment that
// contains "now" so the head moves smoothly, and fades by age. Trails also fade out toward the
// edge of the scene (edgeFade.js).

const CHUNK_POINTS = 150000;

const vertexShader = /* glsl */ `
  attribute vec2 corner;              // x: 0 = start, 1 = end;  y: -1 / +1 side
  attribute vec4 instancePrev;         // xyz = position, w = time
  attribute vec4 instanceStart;
  attribute vec4 instanceEnd;
  attribute vec4 instanceNext;
  attribute float instanceIdPrev;      // track ids of the four points
  attribute float instanceIdStart;
  attribute float instanceIdEnd;
  attribute float instanceIdNext;
  attribute float instanceGroup;       // aircraft category of the track (index into uCategoryColors)

  uniform float uTime;
  uniform float uWidth;
  uniform float uHeadWidthBoost;
  uniform float uHeadLength;
  uniform vec2 uResolution;
  uniform vec3 uColor;
  uniform vec3 uHeadColor;
  uniform vec3 uCategoryColors[${CATEGORY_GROUPS.length}];
  uniform float uByCategory;
  uniform float uCoreTint;

  varying float vT;
  varying float vSide;
  varying float vEdge;
  varying vec3 vColor;
  varying vec3 vHeadColor;

  #include <common>
  #include <fog_pars_vertex>
  ${edgeFadeShader}

  vec2 toScreen(vec4 c) { return c.xy / c.w * uResolution * 0.5; }

  // Miter normal at a joint between incoming direction a and outgoing direction b
  vec2 miterNormal(vec2 a, vec2 b, vec2 fallback) {
    vec2 tng = a + b;
    if (dot(tng, tng) < 1e-4) return fallback;   // hairpin: no sensible miter
    tng = normalize(tng);
    return vec2(-tng.y, tng.x);
  }

  void main() {
    float tA = instanceStart.w;
    float tB = instanceEnd.w;
    float idStart = instanceIdStart;
    float idEnd = instanceIdEnd;
    if (idStart != idEnd || tB <= tA || tA > uTime) {   // track boundary, or not reached yet
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float tEndC = min(tB, uTime);
    vec3 pB = mix(instanceStart.xyz, instanceEnd.xyz, (tEndC - tA) / (tB - tA));

    vec4 mvA = modelViewMatrix * vec4(instanceStart.xyz, 1.0);
    vec4 mvB = modelViewMatrix * vec4(pB, 1.0);
    if (mvA.z > -1.0 || mvB.z > -1.0) {     // behind / at the camera: skip rather than smear
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec4 cA = projectionMatrix * mvA;
    vec4 cB = projectionMatrix * mvB;

    vec2 sA = cA.xy / cA.w * uResolution * 0.5;
    vec2 sB = cB.xy / cB.w * uResolution * 0.5;
    vec2 d = sB - sA;
    vec2 dir = dot(d, d) > 1e-8 ? normalize(d) : vec2(1.0, 0.0);
    vec2 nrm = vec2(-dir.y, dir.x);

    bool isEnd = corner.x > 0.5;
    float t = isEnd ? tEndC : tA;
    float head = exp(-(uTime - t) / uHeadLength);
    float w = uWidth * (1.0 + uHeadWidthBoost * head);

    // Join with the neighbouring segment of the same track
    vec2 n = nrm;
    if (!isEnd) {
      vec4 mvP = modelViewMatrix * vec4(instancePrev.xyz, 1.0);
      if (instanceIdPrev == idStart && instancePrev.w < tA && mvP.z < -1.0) {
        vec2 dp = sA - toScreen(projectionMatrix * mvP);
        if (dot(dp, dp) > 1e-6) n = miterNormal(normalize(dp), dir, nrm);
      }
    } else if (tEndC >= tB) {                  // segment fully drawn: join with the next one
      vec4 mvN = modelViewMatrix * vec4(instanceNext.xyz, 1.0);
      if (instanceIdNext == idEnd && instanceNext.w > tB && mvN.z < -1.0) {
        vec2 dn = toScreen(projectionMatrix * mvN) - sB;
        if (dot(dn, dn) > 1e-6) n = miterNormal(dir, normalize(dn), nrm);
      }
    }
    float miterLen = 1.0 / max(dot(n, nrm), 0.5);   // cap spikes at sharp turns

    vec4 c = isEnd ? cB : cA;
    vec2 offsetPx = n * miterLen * corner.y * w * 0.5;
    c.xy += offsetPx / (uResolution * 0.5) * c.w;
    gl_Position = c;

    vT = t;
    vSide = corner.y;
    vEdge = edgeFade(isEnd ? pB.xz : instanceStart.xz);
    vec3 cat = uCategoryColors[int(instanceGroup + 0.5)];
    vColor = mix(uColor, cat, uByCategory);
    vHeadColor = mix(uHeadColor, mix(cat, vec3(1.0), uCoreTint), uByCategory);
    vec4 mvPosition = isEnd ? mvB : mvA;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uHeadLength;
  uniform float uFadeTime;
  uniform float uFloor;
  uniform float uHeadIntensity;
  uniform float uLifetime;

  varying float vT;
  varying float vSide;
  varying float vEdge;
  varying vec3 vColor;
  varying vec3 vHeadColor;

  #include <common>
  #include <fog_pars_fragment>

  void main() {
    float age = max(uTime - vT, 0.0);
    float head = exp(-age / uHeadLength);
    float tail = mix(uFloor, 1.0, exp(-age / uFadeTime));
    // Gone completely after uLifetime, fading out over its last quarter
    tail *= 1.0 - smoothstep(uLifetime * 0.75, uLifetime, age);
    float edge = 1.0 - smoothstep(0.35, 1.0, abs(vSide));

    vec3 col = mix(vColor, vHeadColor, head * 0.85);
    float intensity = tail + head * uHeadIntensity;
    gl_FragColor = vec4(col * intensity * edge * vEdge, 1.0);

    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
      #else
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
      #endif
      gl_FragColor.rgb *= 1.0 - fogFactor;   // additive: fade toward nothing, not fog colour
    #endif
  }
`;

const depthFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uLifetime;
  varying float vSide;
  varying float vT;
  varying float vEdge;
  void main() {
    // no depth for faded-out trail
    if (abs(vSide) > 0.6 || uTime - vT > uLifetime || vEdge < 0.3) discard;
    gl_FragColor = vec4(0.0);
  }
`;

// One chunk: tracks[first..last] as one instanced mesh, plus its depth twin
// (mesh.userData.depthMesh)
function chunkMesh(traces, tracks, groups, first, last, material, depthMaterial) {
  const p0 = tracks[first].start;
  const p1 = tracks[last].start + tracks[last].count;
  const src = traces.subarray(p0 * 4, p1 * 4);
  const pointCount = p1 - p0;

  const geom = new THREE.InstancedBufferGeometry();
  geom.setAttribute('corner', new THREE.Float32BufferAttribute([0, -1, 0, 1, 1, -1, 1, 1], 2));
  geom.setIndex([0, 2, 1, 1, 2, 3]);

  // One padding point at each end so every segment can read its neighbours; the pad ids
  // never match a track
  const padded = new Float32Array(src.length + 8);
  padded.set(src, 4);
  padded.set(src.subarray(0, 3), 0);
  padded.set(src.subarray(src.length - 4, src.length - 1), padded.length - 4);
  const ib = new THREE.InstancedInterleavedBuffer(padded, 4, 1);
  const attr = (offset) => new THREE.InterleavedBufferAttribute(ib, 4, offset);
  geom.setAttribute('instancePrev', attr(0));
  geom.setAttribute('instanceStart', attr(4));
  geom.setAttribute('instanceEnd', attr(8));
  geom.setAttribute('instanceNext', attr(12));

  const ids = new Float32Array(pointCount + 2);
  const cats = new Float32Array(pointCount + 2);
  ids[0] = -1;
  ids[ids.length - 1] = -2;
  for (let k = first; k <= last; k++) {
    const tr = tracks[k];
    ids.fill(k - first, tr.start - p0 + 1, tr.start - p0 + 1 + tr.count);
    cats.fill(groups[k], tr.start - p0 + 1, tr.start - p0 + 1 + tr.count);
  }
  const idb = new THREE.InstancedInterleavedBuffer(ids, 1, 1);
  const idAttr = (offset) => new THREE.InterleavedBufferAttribute(idb, 1, offset);
  geom.setAttribute('instanceIdPrev', idAttr(0));
  geom.setAttribute('instanceIdStart', idAttr(1));
  geom.setAttribute('instanceIdEnd', idAttr(2));
  geom.setAttribute('instanceIdNext', idAttr(3));
  // Category of each segment's start point (a segment's two ends share a track when drawn)
  geom.setAttribute('instanceGroup', new THREE.InterleavedBufferAttribute(
    new THREE.InstancedInterleavedBuffer(cats, 1, 1), 1, 1));
  geom.instanceCount = pointCount - 1;

  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;   // instanced bounds aren't computed from the interleaved data
  mesh.renderOrder = 1;
  let tEnd = -Infinity;
  for (let k = first; k <= last; k++) tEnd = Math.max(tEnd, tracks[k].tEnd);
  mesh.userData.tStart = tracks[first].tStart;
  mesh.userData.tEnd = tEnd;
  const depthMesh = new THREE.Mesh(geom, depthMaterial);
  depthMesh.frustumCulled = false;
  depthMesh.renderOrder = 3;
  mesh.userData.depthMesh = depthMesh;
  return mesh;
}

// tracks: [{ start, count, tStart, tEnd, a }] in buffer order, sorted by tStart;
// aircraft: meta.aircraft (track.a indexes it; [3] is the ICAO type class)
export function createTrails(traces, tracks, aircraft) {
  const groups = tracks.map((tr) => CATEGORY_GROUPS.indexOf(groupOf(aircraft[tr.a]?.[3])));
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uWidth: { value: 1 },
      uHeadWidthBoost: { value: 1 },
      uHeadLength: { value: 1 },
      uFadeTime: { value: 1 },
      uFloor: { value: 0 },
      uLifetime: { value: 1 },
      uHeadIntensity: { value: 1 },
      uColor: { value: new THREE.Color() },
      uHeadColor: { value: new THREE.Color() },
      uCategoryColors: { value: CATEGORY_GROUPS.map(() => new THREE.Color()) },
      uByCategory: { value: 1 },
      uCoreTint: { value: 0.35 },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
  ]);
  Object.assign(uniforms, edgeFadeUniforms);   // shared, not cloned by merge()
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: true,
  });
  // Depth twin material. "Transparent" only so it sorts after the glowing trails and heads
  // (renderOrder 3) and never hides them.
  const depthMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: depthFragmentShader,
    transparent: true,
    blending: THREE.NoBlending,
    colorWrite: false,
    depthWrite: true,
  });

  const group = new THREE.Group();
  const chunks = [];
  let first = 0;
  let points = 0;
  tracks.forEach((tr, k) => {
    points += tr.count;
    if (points >= CHUNK_POINTS || k === tracks.length - 1) {
      chunks.push(chunkMesh(traces, tracks, groups, first, k, material, depthMaterial));
      first = k + 1;
      points = 0;
    }
  });
  group.add(...chunks, ...chunks.map((c) => c.userData.depthMesh));

  function refresh() {
    uniforms.uWidth.value = CONFIG.trailWidth;
    uniforms.uHeadWidthBoost.value = CONFIG.headWidthBoost;
    uniforms.uHeadLength.value = CONFIG.headLength;
    uniforms.uFadeTime.value = CONFIG.fadeTime;
    uniforms.uFloor.value = CONFIG.trailFloor;
    uniforms.uLifetime.value = CONFIG.trailLifetime;
    uniforms.uHeadIntensity.value = CONFIG.trailHeadIntensity;
    uniforms.uColor.value.set(CONFIG.trailColor);
    uniforms.uHeadColor.value.set(CONFIG.headColor);
    CATEGORY_GROUPS.forEach((g, i) => uniforms.uCategoryColors.value[i].set(CONFIG.categoryColors[g]));
    uniforms.uByCategory.value = CONFIG.colorByCategory ? 1 : 0;
    uniforms.uCoreTint.value = CONFIG.categoryCoreTint;
  }
  refresh();

  return {
    group,
    get visibleChunks() { return chunks.filter((c) => c.visible).length; },
    chunkCount: chunks.length,
    setTime(t) {
      uniforms.uTime.value = t;
      for (const c of chunks) {
        c.visible = c.userData.tStart <= t && c.userData.tEnd + CONFIG.trailLifetime >= t;
        c.userData.depthMesh.visible = c.visible;
      }
    },
    setResolution(w, h) { uniforms.uResolution.value.set(w, h); },
    refresh,
  };
}
