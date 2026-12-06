import { CONFIG } from './config.js';

// The scene fades out toward its edge: a circle of sceneRadius around KOSH (the 70-mile data
// radius). Terrain, trails and head points all fade over the last edgeFadeDistance, using the
// same uniforms and GLSL, so they disappear together. World x / z are unscaled (vertical
// exaggeration only scales y), so the distance is in metres.

export const edgeFadeUniforms = {
  uSceneRadius: { value: CONFIG.sceneRadius },
  uEdgeFadeDistance: { value: CONFIG.edgeFadeDistance },
};

export const edgeFadeShader = /* glsl */ `
  uniform float uSceneRadius;
  uniform float uEdgeFadeDistance;
  // 1 inside, easing to 0 at the scene edge
  float edgeFade(vec2 xz) {
    return 1.0 - smoothstep(uSceneRadius - uEdgeFadeDistance, uSceneRadius, length(xz));
  }
`;

export function refreshEdgeFade() {
  edgeFadeUniforms.uSceneRadius.value = CONFIG.sceneRadius;
  edgeFadeUniforms.uEdgeFadeDistance.value = CONFIG.edgeFadeDistance;
}
