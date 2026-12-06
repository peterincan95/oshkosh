import * as THREE from 'three';
import { CONFIG } from './config.js';
import { edgeFadeUniforms, edgeFadeShader } from './edgeFade.js';
import { groupOf } from './categories.js';

// One glowing point per flight track at the aircraft's interpolated position for the current
// time (from the aerial-firefighting app, one colour). Tracks are sorted by start time, so only
// the ones that can be in the air are visited each frame. Heads fade out toward the edge of
// the scene (edgeFade.js). With CONFIG.colorByCategory each head takes its aircraft
// category's colour (categories.js, CONFIG.categoryColors): the halo in that colour and the
// core a lighter tint of it; otherwise the core is headColor and the halo trailColor.

const vertexShader = /* glsl */ `
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uAttenDistance;
  varying float vAlpha;
  varying vec3 vColor;
  ${edgeFadeShader}
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    // Gentle size attenuation, clamped so far heads stay visible and near ones don't balloon
    float atten = clamp(uAttenDistance / -mv.z, 0.6, 2.5);
    gl_PointSize = uSize * uPixelRatio * atten;
    vAlpha = aAlpha * edgeFade(position.xz);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uHeadColor;
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uByCategory;
  uniform float uCoreTint;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    if (vAlpha <= 0.0) discard;
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float core = exp(-r2 * 18.0);
    float halo = exp(-r2 * 4.0) * 0.35;
    vec3 coreColor = mix(uHeadColor, mix(vColor, vec3(1.0), uCoreTint), uByCategory);
    vec3 haloColor = mix(uColor, vColor, uByCategory);
    gl_FragColor = vec4((coreColor * core * uIntensity + haloColor * halo) * vAlpha, 1.0);
  }
`;

export function createHeads(traces, tracks, aircraft) {
  const n = tracks.length;
  const positions = new Float32Array(n * 3);
  const alphas = new Float32Array(n);
  const colors = new Float32Array(n * 3);
  const groups = tracks.map((tr) => groupOf(aircraft[tr.a]?.[3]));

  // Running max of tEnd: the first track that can still show at time t is the first whose
  // running max reaches t - headLinger
  const maxEnd = new Float64Array(n);
  tracks.forEach((tr, i) => { maxEnd[i] = Math.max(tr.tEnd, i ? maxEnd[i - 1] : -Infinity); });
  const firstAtOrAfter = (arr, v, key) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (key(arr, mid) < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  const geom = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', posAttr);
  geom.setAttribute('aAlpha', alphaAttr);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  geom.setAttribute('aColor', colorAttr);

  const uniforms = {
    uSize: { value: 1 },
    uPixelRatio: { value: 1 },
    uHeadColor: { value: new THREE.Color() },
    uColor: { value: new THREE.Color() },
    uAttenDistance: { value: 1 },
    uIntensity: { value: 1 },
    uByCategory: { value: 1 },
    uCoreTint: { value: 0.35 },
    ...edgeFadeUniforms,
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geom, mat);
  points.frustumCulled = false;
  points.renderOrder = 2;

  // Index of the last point with t <= time within a track's chunk
  function search(a, time) {
    let lo = a.start;
    let hi = a.start + a.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (traces[mid * 4 + 3] <= time) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  let shownFrom = 0;
  let shownTo = 0;
  function setTime(time) {
    alphas.fill(0, shownFrom, shownTo);
    const from = firstAtOrAfter(maxEnd, time - CONFIG.headLinger, (a, i) => a[i]);
    const to = firstAtOrAfter(tracks, time + 1e-6, (a, i) => a[i].tStart);   // tStart > time
    for (let i = from; i < to; i++) {
      const a = tracks[i];
      if (time > a.tEnd + CONFIG.headLinger) continue;
      const j = search(a, time);
      const last = a.start + a.count - 1;
      const o = j * 4;
      if (j < last) {
        const t0 = traces[o + 3];
        const t1 = traces[o + 7];
        const f = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
        positions[i * 3] = traces[o] + (traces[o + 4] - traces[o]) * f;
        positions[i * 3 + 1] = traces[o + 1] + (traces[o + 5] - traces[o + 1]) * f;
        positions[i * 3 + 2] = traces[o + 2] + (traces[o + 6] - traces[o + 2]) * f;
        alphas[i] = 1;
      } else {
        positions[i * 3] = traces[o];
        positions[i * 3 + 1] = traces[o + 1];
        positions[i * 3 + 2] = traces[o + 2];
        alphas[i] = Math.max(0, 1 - (time - a.tEnd) / CONFIG.headLinger);
      }
    }
    shownFrom = from;
    shownTo = to;
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  function refresh() {
    uniforms.uSize.value = CONFIG.headPointSize;
    uniforms.uIntensity.value = CONFIG.headPointIntensity;
    uniforms.uAttenDistance.value = CONFIG.headAttenDistance;
    uniforms.uHeadColor.value.set(CONFIG.headColor);
    uniforms.uColor.value.set(CONFIG.trailColor);
    uniforms.uByCategory.value = CONFIG.colorByCategory ? 1 : 0;
    uniforms.uCoreTint.value = CONFIG.categoryCoreTint;
    // Category colours are given as they appear on screen (sRGB); the shader works in linear
    const c = new THREE.Color();
    const byGroup = Object.fromEntries(Object.entries(CONFIG.categoryColors).map(([k, v]) => [k, c.set(v).toArray()]));
    groups.forEach((g, i) => colors.set(byGroup[g] ?? byGroup.other, i * 3));
    colorAttr.needsUpdate = true;
  }
  refresh();

  return {
    points,
    setTime,
    positions,                       // per track, world units before exaggeration (for picking)
    alphas,                          // per track, 0 when hidden
    get range() { return [shownFrom, shownTo]; },   // tracks that can be showing now
    get activeCount() { let c = 0; for (let i = shownFrom; i < shownTo; i++) if (alphas[i] > 0) c++; return c; },
    setPixelRatio(pr) { uniforms.uPixelRatio.value = pr; },
    refresh,
  };
}
