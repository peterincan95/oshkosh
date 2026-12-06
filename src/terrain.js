import * as THREE from 'three';
import { CONFIG } from './config.js';
import { edgeFadeUniforms, edgeFadeShader } from './edgeFade.js';

// Two-level terrain in world space (+x east, +y up from the KOSH field elevation, -z north,
// origin at KOSH), from the aerial-firefighting app without runways and fire perimeters.
//
//   wide    230 km box from the 1" DEM, 240 m mesh, with a hole where the narrow box sits
//   narrow  32 km box around the airport from the 1/3" DEM, 40 m mesh
//
// prep_terrain.py snaps the narrow box onto wide mesh lines and makes the narrow border
// follow the wide mesh surface exactly. Both levels are always drawn, each as LOD tiles
// (see buildTiles).
//
// The terrain fades out toward the edge of the scene (a circle around KOSH, see edgeFade.js),
// so it is drawn as transparent and the background shows through.

async function loadLevel(level) {
  const loader = new THREE.TextureLoader();
  const [buf, normalMap, aoMap, imagery, water] = await Promise.all([
    fetch(CONFIG.dataPath + level.file).then((r) => r.arrayBuffer()),
    loader.loadAsync(CONFIG.dataPath + level.normalMap),
    loader.loadAsync(CONFIG.dataPath + level.aoMap),
    level.imagery ? loader.loadAsync(CONFIG.dataPath + level.imagery.file) : null,
    level.water ? loader.loadAsync(CONFIG.dataPath + level.water) : null,
  ]);
  for (const t of [normalMap, aoMap, water]) {
    if (!t) continue;
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = 8;
  }
  if (imagery) {
    imagery.colorSpace = THREE.SRGBColorSpace;
    imagery.anisotropy = 8;
  }
  const raw = new Uint16Array(buf);
  const heights = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) heights[i] = raw[i] * level.scale + level.offset;
  return { ...level, heights, normalMap, aoMap, imagery, water };
}

// Each level is split into tiles. A tile is a THREE.LOD with a mesh per sample step
// (CONFIG.terrainLodSteps, e.g. every 1st, 2nd, 4th height sample); the renderer picks a mesh
// by distance, and setLodScale() sets those distances from each step's geometric error so
// the error stays under CONFIG.terrainLodError pixels on screen. Tiles outside the view are
// frustum-culled. Every mesh has skirts (strips hanging down from its open edges), which
// cover the slits where neighbours drawn at different steps meet, including the seam
// between the wide hole and the narrow level.

// Max height error (m) of drawing tile rows r0..r1, cols c0..c1 with every `step`-th sample
function stepError(lv, r0, r1, c0, c1, step) {
  const { cols, heights: h } = lv;
  let err = 0;
  for (let r = r0; r <= r1; r++) {
    const ra = r0 + Math.min(Math.floor((r - r0) / step) * step, r1 - r0 - step);
    const fr = (r - ra) / step;
    for (let c = c0; c <= c1; c++) {
      const ca = c0 + Math.min(Math.floor((c - c0) / step) * step, c1 - c0 - step);
      const fc = (c - ca) / step;
      const i = ra * cols + ca;
      const j = i + step * cols;
      const top = h[i] + (h[i + step] - h[i]) * fc;
      const bot = h[j] + (h[j + step] - h[j]) * fc;
      err = Math.max(err, Math.abs(h[r * cols + c] - (top + (bot - top) * fr)));
    }
  }
  return err;
}

// One tile mesh at one step, positions relative to (ox, oz)
function buildTileGeometry(lv, hole, r0, r1, c0, c1, step, ox, oz, skirtDepth) {
  const { cols, rows, heights, xMin, xMax, zMin, zMax } = lv;
  const xAt = (c) => xMin + (c / (cols - 1)) * (xMax - xMin);
  const zAt = (r) => zMin + (r / (rows - 1)) * (zMax - zMin);
  const nc = (c1 - c0) / step + 1;
  const nr = (r1 - r0) / step + 1;
  const eps = 1;
  const present = (qr, qc) => {
    if (qr < 0 || qc < 0 || qr >= nr - 1 || qc >= nc - 1) return false;
    if (!hole) return true;
    const c = c0 + qc * step;
    const r = r0 + qr * step;
    return !(xAt(c) >= hole.xMin - eps && xAt(c + step) <= hole.xMax + eps
      && zAt(r) >= hole.zMin - eps && zAt(r + step) <= hole.zMax + eps);
  };

  const positions = [];
  const uvs = [];
  const addVertex = (r, c, drop) => {
    positions.push(xAt(c) - ox, heights[r * cols + c] - drop, zAt(r) - oz);
    uvs.push(c / (cols - 1), 1 - r / (rows - 1)); // row 0 = north = top of the image
    return positions.length / 3 - 1;
  };
  for (let qr = 0; qr < nr; qr++) {
    for (let qc = 0; qc < nc; qc++) addVertex(r0 + qr * step, c0 + qc * step, 0);
  }

  const indices = [];
  const node = (qr, qc) => qr * nc + qc;
  // Skirt below the edge a-b (grid nodes); both windings so it shows from either side
  const skirt = (ra, ca, rb, cb) => {
    const a = node(ra, ca);
    const b = node(rb, cb);
    const a2 = addVertex(r0 + ra * step, c0 + ca * step, skirtDepth);
    const b2 = addVertex(r0 + rb * step, c0 + cb * step, skirtDepth);
    indices.push(a, b, b2, a, b2, a2, a, b2, b, a, a2, b2);
  };
  for (let qr = 0; qr < nr - 1; qr++) {
    for (let qc = 0; qc < nc - 1; qc++) {
      if (!present(qr, qc)) continue;
      const a = node(qr, qc);
      const b = a + 1;
      const d = a + nc;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
      if (!present(qr - 1, qc)) skirt(qr, qc, qr, qc + 1);
      if (!present(qr + 1, qc)) skirt(qr + 1, qc, qr + 1, qc + 1);
      if (!present(qr, qc - 1)) skirt(qr, qc, qr + 1, qc);
      if (!present(qr, qc + 1)) skirt(qr, qc + 1, qr + 1, qc + 1);
    }
  }
  if (!indices.length) return null;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function buildTiles(lv, hole, material, tilesPerSide) {
  const { cols, rows, xMin, xMax, zMin, zMax } = lv;
  const maxStep = Math.max(...CONFIG.terrainLodSteps);
  // Tile borders fall on multiples of the coarsest step so every step tiles exactly
  const cut = (i, n, len) => Math.round((i * (len - 1)) / n / maxStep) * maxStep;
  const tiles = [];
  for (let ty = 0; ty < tilesPerSide; ty++) {
    const r0 = cut(ty, tilesPerSide, rows);
    const r1 = ty === tilesPerSide - 1 ? rows - 1 : cut(ty + 1, tilesPerSide, rows);
    for (let tx = 0; tx < tilesPerSide; tx++) {
      const c0 = cut(tx, tilesPerSide, cols);
      const c1 = tx === tilesPerSide - 1 ? cols - 1 : cut(tx + 1, tilesPerSide, cols);
      const steps = CONFIG.terrainLodSteps.filter((s) => (r1 - r0) % s === 0 && (c1 - c0) % s === 0);
      const errors = steps.map((s) => (s === 1 ? 0 : stepError(lv, r0, r1, c0, c1, s)));
      const skirtDepth = 2 * Math.max(...errors) + 10;

      const x0 = xMin + (c0 / (cols - 1)) * (xMax - xMin);
      const x1 = xMin + (c1 / (cols - 1)) * (xMax - xMin);
      const z0 = zMin + (r0 / (rows - 1)) * (zMax - zMin);
      const z1 = zMin + (r1 / (rows - 1)) * (zMax - zMin);
      const ox = (x0 + x1) / 2;
      const oz = (z0 + z1) / 2;

      const lod = new THREE.LOD();
      lod.position.set(ox, 0, oz);
      lod.updateMatrix();
      lod.matrixAutoUpdate = false;
      const levelErrors = [];
      steps.forEach((s, i) => {
        const geom = buildTileGeometry(lv, hole, r0, r1, c0, c1, s, ox, oz, skirtDepth);
        if (!geom) return;
        const mesh = new THREE.Mesh(geom, material);
        mesh.matrixAutoUpdate = false;
        lod.addLevel(mesh, 0, CONFIG.terrainLodHysteresis);
        levelErrors.push(errors[i]);
      });
      if (!lod.levels.length) continue;
      lod.userData.errors = levelErrors;
      lod.userData.radius = Math.hypot(x1 - x0, z1 - z0) / 2;
      tiles.push(lod);
    }
  }
  return tiles;
}

// Sentinel-2 imagery is blended into the terrain colour before lighting, so the relief
// shading (normal map, sky-view AO) still applies on top. Blend modes work like an image
// editor's layer modes, in sRGB: the imagery is the top layer, the terrain colour the base.
export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'softLight', 'hardLight', 'color', 'luminosity'];

// Shared by both levels so the dev editor tunes them together
const imageryUniforms = {
  uImageryStrength: { value: CONFIG.imageryStrength },
  uImageryMode: { value: Math.max(0, BLEND_MODES.indexOf(CONFIG.imageryBlendMode)) },
  uImageryBrightness: { value: CONFIG.imageryBrightness },
  uImagerySaturation: { value: CONFIG.imagerySaturation },
};

const imageryShader = /* glsl */ `
  uniform sampler2D uImagery;
  uniform float uImageryStrength;
  uniform int uImageryMode;
  uniform float uImageryBrightness;
  uniform float uImagerySaturation;

  vec3 toSrgb(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
  vec3 toLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
  float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  vec3 setLum(vec3 c, float l) {
    c += l - lum(c);
    float L = lum(c);
    float n = min(min(c.r, c.g), c.b);
    float x = max(max(c.r, c.g), c.b);
    if (n < 0.0) c = L + (c - L) * L / max(L - n, 1e-4);
    if (x > 1.0) c = L + (c - L) * (1.0 - L) / max(x - L, 1e-4);
    return c;
  }
  vec3 overlayFn(vec3 b, vec3 s) {
    return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  }
  vec3 softLightFn(vec3 b, vec3 s) {
    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
  }
  // Layer blend of s over b, both sRGB 0–1; mode indexes BLEND_MODES
  vec3 blendFn(vec3 b, vec3 s, int mode) {
    if (mode == 1) return b * s;
    if (mode == 2) return 1.0 - (1.0 - b) * (1.0 - s);
    if (mode == 3) return overlayFn(b, s);
    if (mode == 4) return softLightFn(b, s);
    if (mode == 5) return overlayFn(s, b);
    if (mode == 6) return setLum(s, lum(b));
    if (mode == 7) return setLum(b, lum(s));
    return s;
  }
  // Blend a linear colour over a linear base with the given mode and opacity
  vec3 blendLayer(vec3 baseLinear, vec3 colorLinear, int mode, float opacity) {
    vec3 b = clamp(toSrgb(baseLinear), 0.0, 1.0);
    vec3 s = clamp(toSrgb(colorLinear), 0.0, 1.0);
    return toLinear(mix(b, blendFn(b, s, mode), opacity));
  }
  vec3 blendImageryWith(vec3 baseLinear, vec3 imgLinear, float strength, float brightness, float saturation) {
    vec3 s = toSrgb(imgLinear);
    s = mix(vec3(lum(s)), s, saturation) * brightness;
    return blendLayer(baseLinear, toLinear(clamp(s, 0.0, 1.0)), uImageryMode, clamp(strength, 0.0, 1.0));
  }
  vec3 blendImagery(vec3 baseLinear, vec3 imgLinear) {
    return blendImageryWith(baseLinear, imgLinear, uImageryStrength, uImageryBrightness, uImagerySaturation);
  }
`;

// Airport footprint (footprint.png from prep_footprint.py): a signed distance field, metres to
// the polygon edge (negative inside), over a world-space box. Inside, the imagery uses its own
// strength / brightness / saturation; along the edge an outline of constant screen width is
// painted into the ground colour (plus a little glow so it reads at night). Distances are
// exact between texels, so the line stays sharp close up; zoomed far out, where the line would
// be wider than the field's range, it fades away.
const footprintUniforms = {
  uFootprint: { value: null },
  uFootprintBox: { value: new THREE.Vector4(0, 0, 1, 1) },   // xMin, zMin, width, depth
  uFootprintRange: { value: 1 },
  uFootprintStrength: { value: 1 },
  uFootprintBrightness: { value: 1 },
  uFootprintSaturation: { value: 1 },
  uOutlineColor: { value: new THREE.Color() },
  uOutlineWidth: { value: 2 },
  uOutlineOpacity: { value: 1 },
  uOutlineGlow: { value: 0 },
};

const footprintShader = /* glsl */ `
  uniform sampler2D uFootprint;
  uniform vec4 uFootprintBox;
  uniform float uFootprintRange;
  uniform float uFootprintStrength;
  uniform float uFootprintBrightness;
  uniform float uFootprintSaturation;
  uniform vec3 uOutlineColor;
  uniform float uOutlineWidth;
  uniform float uOutlineOpacity;
  uniform float uOutlineGlow;
  float footprintDist(vec2 xz) {
    vec2 uv = (xz - uFootprintBox.xy) / uFootprintBox.zw;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return uFootprintRange;
    return (texture2D(uFootprint, uv).r * 255.0 - 128.0) / 127.0 * uFootprintRange;
  }
`;

// Water (from the water mask, same uv as the AO map) gets its own colour, with the imagery
// blended in at its own strength, a smoother surface so the sun glints off it, and a Fresnel
// sheen: the sky's light reflected more strongly the flatter you look across the water.
const waterUniforms = {
  uWaterColor: { value: new THREE.Color(CONFIG.waterColor) },
  uWaterImagery: { value: CONFIG.waterImageryStrength },
  uWaterRoughness: { value: CONFIG.waterRoughness },
  uWaterSheen: { value: CONFIG.waterSheen },
  uSkyReflect: { value: new THREE.Color() },      // sky light colour × intensity, set each frame
};

const waterShader = /* glsl */ `
  uniform sampler2D uWater;
  uniform vec3 uWaterColor;
  uniform float uWaterImagery;
  uniform float uWaterRoughness;
  uniform float uWaterSheen;
  uniform vec3 uSkyReflect;
`;

function buildMaterial(lv, footprint) {
  // Object-space normal map: lighting comes entirely from the baked normals, so the mesh
  // needs no normal attribute of its own
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(CONFIG.terrainColor).multiplyScalar(CONFIG.terrainBrightness),
    roughness: 0.95,
    metalness: 0,
    normalMap: lv.normalMap,
    normalMapType: THREE.ObjectSpaceNormalMap,
    aoMap: lv.aoMap,
    aoMapIntensity: CONFIG.aoIntensity,
    transparent: true,   // for the edge fade; still writes depth, and is drawn before the trails
  });
  const imagery = !!lv.imagery;
  const water = !!lv.water;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, imageryUniforms, waterUniforms, edgeFadeUniforms, footprintUniforms,
      { uImagery: { value: lv.imagery }, uWater: { value: lv.water } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWorldXZ;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vWorldXZ;\n${imageryShader}\n${waterShader}\n${edgeFadeShader}\n${footprintShader}`)
      // vAoMapUv is the terrain uv (the AO / water maps cover the level exactly like the imagery)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 img = ${imagery ? 'texture2D(uImagery, vAoMapUv).rgb' : 'diffuseColor.rgb'};
        float water = ${water ? 'texture2D(uWater, vAoMapUv).r' : '0.0'};
        vec3 land = ${imagery ? 'blendImagery(diffuseColor.rgb, img)' : 'diffuseColor.rgb'};
        float outline = 0.0;
        ${footprint ? `
        float fpDist = footprintDist(vWorldXZ);
        float mpp = max(length(fwidth(vWorldXZ)) * 0.7071, 1e-3);    // metres per pixel here
        float fpInside = 1.0 - smoothstep(-mpp, mpp, fpDist);
        ${imagery ? `land = mix(land, blendImageryWith(diffuseColor.rgb, img, uFootprintStrength,
          uFootprintBrightness, uFootprintSaturation), fpInside);` : ''}
        float halfW = 0.5 * uOutlineWidth * mpp;
        outline = (1.0 - smoothstep(halfW - 0.5 * mpp, halfW + 0.5 * mpp, abs(fpDist))) * uOutlineOpacity;
        outline *= 1.0 - smoothstep(0.25, 0.5, halfW / uFootprintRange);` : ''}
        vec3 sea = blendLayer(uWaterColor, img, 0, uWaterImagery);
        diffuseColor.rgb = mix(land, sea, water);
        diffuseColor.rgb = mix(diffuseColor.rgb, uOutlineColor, outline);
        diffuseColor.a *= edgeFade(vWorldXZ);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // Fresnel sky sheen on the water (Schlick, F0 of water ≈ 0.02)
        float nDotV = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - nDotV, 5.0);
        totalEmissiveRadiance += uSkyReflect * fresnel * uWaterSheen * water;
        totalEmissiveRadiance += uOutlineColor * outline * uOutlineGlow;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, uWaterRoughness, water);`);
  };
  mat.customProgramCacheKey = () => `terrain-${imagery}-${water}-${footprint}`;
  return mat;
}

export async function createTerrain(terrainMeta) {
  const fp = terrainMeta.footprint;
  const [wide, narrow, footprintTex] = await Promise.all([
    loadLevel(terrainMeta.wide), loadLevel(terrainMeta.narrow),
    fp ? new THREE.TextureLoader().loadAsync(CONFIG.dataPath + fp.file) : null,
  ]);
  if (footprintTex) {
    footprintTex.colorSpace = THREE.NoColorSpace;
    footprintTex.anisotropy = 8;
    footprintUniforms.uFootprint.value = footprintTex;
    footprintUniforms.uFootprintBox.value.set(fp.xMin, fp.zMin, fp.xMax - fp.xMin, fp.zMax - fp.zMin);
    footprintUniforms.uFootprintRange.value = fp.range;
  }

  const group = new THREE.Group();
  // The footprint lies inside the narrow level (the wide level has a hole there)
  const materials = [buildMaterial(wide, false), buildMaterial(narrow, !!footprintTex)];
  const tiles = [
    ...buildTiles(wide, narrow, materials[0], CONFIG.terrainTiles.wide),
    ...buildTiles(narrow, null, materials[1], CONFIG.terrainTiles.narrow),
  ];
  group.add(...tiles);

  // Switch distances: a step is used once its error is under terrainLodError px on screen,
  // measured at the tile's nearest possible point (centre distance minus radius)
  let lodScale = { height: 1080, fov: 40 };
  function setLodScale(viewportHeightPx = lodScale.height, fovDeg = lodScale.fov) {
    lodScale = { height: viewportHeightPx, fov: fovDeg };
    const k = viewportHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
    for (const lod of tiles) {
      const { errors, radius } = lod.userData;
      lod.levels.forEach((level, i) => {
        level.distance = i === 0 ? 0
          : (errors[i] * CONFIG.verticalExaggeration * k) / Math.max(CONFIG.terrainLodError, 0.1) + radius;
        level.hysteresis = CONFIG.terrainLodHysteresis;
      });
      // Errors don't always grow with the step (flat ocean tiles): keep distances ascending
      for (let i = 1; i < lod.levels.length; i++) {
        lod.levels[i].distance = Math.max(lod.levels[i].distance, lod.levels[i - 1].distance);
      }
    }
  }
  setLodScale();

  const inside = (lv, x, z) => x >= lv.xMin && x <= lv.xMax && z >= lv.zMin && z <= lv.zMax;

  // Bilinear on one level's mesh grid (matches what the mesh draws, to within a triangle)
  function sample(lv, x, z) {
    const fc = ((x - lv.xMin) / (lv.xMax - lv.xMin)) * (lv.cols - 1);
    const fr = ((z - lv.zMin) / (lv.zMax - lv.zMin)) * (lv.rows - 1);
    const c0 = Math.min(Math.floor(fc), lv.cols - 2);
    const r0 = Math.min(Math.floor(fr), lv.rows - 2);
    const tc = fc - c0;
    const tr = fr - r0;
    const h = lv.heights;
    const i = r0 * lv.cols + c0;
    const top = h[i] + (h[i + 1] - h[i]) * tc;
    const bot = h[i + lv.cols] + (h[i + lv.cols + 1] - h[i + lv.cols]) * tc;
    return top + (bot - top) * tr;
  }

  // Ground height (before vertical exaggeration) at world x/z, or null outside the terrain
  function heightAt(x, z) {
    if (inside(narrow, x, z)) return sample(narrow, x, z);
    if (inside(wide, x, z)) return sample(wide, x, z);
    return null;
  }

  // March a world-space ray over the heightfield with growing steps, then bisect.
  // Returns the hit distance or null. Cheap enough to run every frame (no mesh raycast).
  function raycast(origin, dir, verticalScale = 1, maxDist = 1.5e6) {
    let prev = 0;
    let d = 0;
    let stepLen = 20;
    const below = (t) => {
      const h = heightAt(origin.x + dir.x * t, origin.z + dir.z * t);
      return h !== null && origin.y + dir.y * t <= h * verticalScale;
    };
    while (d < maxDist) {
      if (below(d)) {
        let lo = prev;
        let hi = d;
        for (let i = 0; i < 16; i++) {
          const mid = (lo + hi) / 2;
          if (below(mid)) hi = mid; else lo = mid;
        }
        return hi;
      }
      prev = d;
      d += stepLen;
      stepLen = Math.min(stepLen * 1.05, 1500);
    }
    return null;
  }

  return {
    mesh: group,
    materials,
    tiles,
    setLodScale,
    // Per frame: the water reflects the current sky light
    update(skyLight) {
      waterUniforms.uSkyReflect.value.copy(skyLight.color).multiplyScalar(skyLight.intensity);
    },
    refreshWater() {
      waterUniforms.uWaterColor.value.set(CONFIG.waterColor);
      waterUniforms.uWaterImagery.value = CONFIG.waterImageryStrength;
      waterUniforms.uWaterRoughness.value = CONFIG.waterRoughness;
      waterUniforms.uWaterSheen.value = CONFIG.waterSheen;
    },
    refreshMaterial() {
      for (const m of materials) {
        m.color.set(CONFIG.terrainColor).multiplyScalar(CONFIG.terrainBrightness);
        m.aoMapIntensity = CONFIG.aoIntensity;
      }
    },
    refreshImagery() {
      imageryUniforms.uImageryStrength.value = CONFIG.imageryStrength;
      imageryUniforms.uImageryMode.value = Math.max(0, BLEND_MODES.indexOf(CONFIG.imageryBlendMode));
      imageryUniforms.uImageryBrightness.value = CONFIG.imageryBrightness;
      imageryUniforms.uImagerySaturation.value = CONFIG.imagerySaturation;
    },
    refreshFootprint() {
      const u = footprintUniforms;
      u.uFootprintStrength.value = CONFIG.footprintImageryStrength;
      u.uFootprintBrightness.value = CONFIG.footprintImageryBrightness;
      u.uFootprintSaturation.value = CONFIG.footprintImagerySaturation;
      u.uOutlineColor.value.set(CONFIG.footprintOutlineColor);
      u.uOutlineWidth.value = CONFIG.footprintOutlineWidth;
      u.uOutlineOpacity.value = CONFIG.footprintOutlineOpacity;
      u.uOutlineGlow.value = CONFIG.footprintOutlineGlow;
    },
    extent: { xMin: wide.xMin, xMax: wide.xMax, zMin: wide.zMin, zMax: wide.zMax },
    narrowExtent: { xMin: narrow.xMin, xMax: narrow.xMax, zMin: narrow.zMin, zMax: narrow.zMax },
    heightAt,
    raycast,
  };
}
