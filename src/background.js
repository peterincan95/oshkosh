import * as THREE from 'three';
import { CONFIG } from './config.js';

// Screen background: a radial gradient centred at the bottom middle of the screen, from
// backgroundCenter to backgroundEdge at the farthest corners. Drawn as a full-screen quad behind
// everything, so it goes through post-processing like the rest of the scene. The output pass
// tone maps the whole frame (ACES filmic, with exposure), so the colours are run backwards
// through that curve first (displayToScene) and come out on screen as the hex values given.
// The fog uses the same conversion, so distant terrain fades into the background colour.

// three.js ACESFilmicToneMapping matrices (GLSL mat3 columns, written here as rows)
const ACES_IN = new THREE.Matrix3().set(
  0.59719, 0.35458, 0.04823,
  0.07600, 0.90834, 0.01566,
  0.02840, 0.13383, 0.83777,
);
const ACES_OUT = new THREE.Matrix3().set(
  1.60475, -0.53108, -0.07367,
  -0.10208, 1.10813, -0.00605,
  -0.00327, -0.07276, 1.07602,
);
const ACES_IN_INV = ACES_IN.clone().invert();
const ACES_OUT_INV = ACES_OUT.clone().invert();

// Inverse of RRTAndODTFit, per channel: solve (v² + 0.0245786v − 0.000090537) /
// (0.983729v² + 0.432951v + 0.238081) = w for v ≥ 0
function fitInverse(w) {
  const a = 1 - 0.983729 * w;
  const b = 0.0245786 - 0.432951 * w;
  const c = -(0.000090537 + 0.238081 * w);
  return Math.max((-b + Math.sqrt(Math.max(b * b - 4 * a * c, 0))) / (2 * a), 0);
}

// The scene-linear colour that ends up on screen as `hex` after exposure and tone mapping
export function displayToScene(hex, exposure, out = new THREE.Color()) {
  const target = new THREE.Color(hex);                 // working (linear) colour space
  const v = new THREE.Vector3(target.r, target.g, target.b).applyMatrix3(ACES_OUT_INV);
  v.set(fitInverse(v.x), fitInverse(v.y), fitInverse(v.z)).applyMatrix3(ACES_IN_INV);
  v.multiplyScalar(0.6 / exposure);
  return out.setRGB(Math.max(v.x, 0), Math.max(v.y, 0), Math.max(v.z, 0));
}

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 1.0, 1.0);   // full screen, at the far plane
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uCenter;
  uniform vec3 uEdge;
  uniform vec2 uSize;        // px
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * uSize;
    vec2 c = vec2(uSize.x * 0.5, 0.0);                       // bottom middle
    float reach = length(vec2(uSize.x * 0.5, uSize.y));      // to a top corner
    float t = clamp(distance(p, c) / reach, 0.0, 1.0);
    // A little noise breaks up banding across the large, subtle gradient
    float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    t = clamp(t + n * 0.04, 0.0, 1.0);
    gl_FragColor = vec4(mix(uCenter, uEdge, t), 1.0);
  }
`;

export function createBackground(scene) {
  const uniforms = {
    uCenter: { value: new THREE.Color() },
    uEdge: { value: new THREE.Color() },
    uSize: { value: new THREE.Vector2(1, 1) },
  };
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, depthTest: false, depthWrite: false }),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  scene.add(mesh);

  function refresh() {
    displayToScene(CONFIG.backgroundCenter, CONFIG.exposure, uniforms.uCenter.value);
    displayToScene(CONFIG.backgroundEdge, CONFIG.exposure, uniforms.uEdge.value);
    if (scene.fog) displayToScene(CONFIG.fogColor, CONFIG.exposure, scene.fog.color);
  }
  refresh();

  return {
    mesh,
    refresh,
    setSize(w, h) { uniforms.uSize.value.set(w, h); },
  };
}
