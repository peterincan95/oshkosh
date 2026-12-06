import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { BokehShader } from 'three/addons/shaders/BokehShader.js';
import { CONFIG } from './config.js';

// The scene render plus camera post effects that need its depth (from aerial-firefighting):
//   ScenePass     — renders the scene into a target with a depth texture (terrain, plus the
//                   trail cores via the trails' depth-only twin), then copies the colour on.
//                   The effects read that depth, so the scene is only drawn once per frame.
//   BokehPass     — depth of field, strength from tilt. Autofocus: the visible trace point
//                   nearest the screen centre (within dofAutofocusRadius), else the terrain
//                   at screen centre
//   MotionBlur    — camera-motion blur by reprojecting depth with last frame's camera
// Depth of field and motion blur switch off when not needed (top-down, camera still).

class ScenePass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(1, 1),
    });
    this.target.depthTexture.minFilter = THREE.NearestFilter;
    this.target.depthTexture.magFilter = THREE.NearestFilter;
    this.copy = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tColor: { value: this.target.texture } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor;
        varying vec2 vUv;
        void main() { gl_FragColor = texture2D(tColor, vUv); }
      `,
      depthTest: false,
      depthWrite: false,
    }));
  }

  get depthTexture() { return this.target.depthTexture; }

  setSize(w, h) { this.target.setSize(w, h); }

  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.copy.render(renderer);
  }
}

class FullScreenPass extends Pass {
  constructor(material) {
    super();
    this.material = material;
    this.quad = new FullScreenQuad(material);
  }

  render(renderer, writeBuffer, readBuffer) {
    this.material.uniforms.tColor.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

const motionBlurShader = {
  defines: { SAMPLES: 10 },
  uniforms: {
    tColor: { value: null },
    tDepth: { value: null },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uStrength: { value: 0.5 },
    uMaxBlur: { value: 0.04 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform float uStrength;
    uniform float uMaxBlur;
    varying vec2 vUv;

    void main() {
      float depth = texture2D(tDepth, vUv).x;
      vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 world = uInvViewProj * ndc;
      world /= world.w;
      vec4 prev = uPrevViewProj * world;
      prev /= prev.w;

      vec2 vel = (ndc.xy - prev.xy) * 0.5 * uStrength;   // in UV units
      float len = length(vel);
      if (len > uMaxBlur) vel *= uMaxBlur / len;

      vec4 sum = vec4(0.0);
      for (int i = 0; i < SAMPLES; i++) {
        float t = float(i) / float(SAMPLES - 1) - 0.5;
        sum += texture2D(tColor, vUv + vel * t);
      }
      gl_FragColor = sum / float(SAMPLES);
    }
  `,
};

// Trace point to focus on: within `radius` of screen centre (fraction of half the screen
// height), drawn already, and still visibly bright (younger than CONFIG.fadeTime, so the
// faint old trail never takes focus). Fresher points win over closer-but-older ones.
// Returns its view depth, or null. Points behind `maxDepth` (hidden by the terrain at the
// centre) are ignored.
//
// There are millions of points, so only the tracks flown in the last fadeTime are visited
// (tracks are sorted by start time; a running max of their end times finds the first one), and
// in each only the points from (time - fadeTime) on (binary search).
function createTraceFocus(traces, tracks) {
  const n = tracks.length;
  const maxEnd = new Float64Array(n);
  tracks.forEach((tr, i) => { maxEnd[i] = Math.max(tr.tEnd, i ? maxEnd[i - 1] : -Infinity); });
  const firstAtOrAfter = (v, key) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (key(mid) < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  // First point of a track with t >= time
  const firstPoint = (tr, time) => {
    let lo = tr.start;
    let hi = tr.start + tr.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (traces[mid * 4 + 3] < time) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  return function findTraceFocus(time, vp, aspect, radius, maxDepth) {
    const e = vp.elements;
    const ve = CONFIG.verticalExaggeration;
    const r2max = radius * radius;
    const fade = CONFIG.fadeTime;
    let best = Infinity;
    let bestDepth = null;
    const from = firstAtOrAfter(time - fade, (i) => maxEnd[i]);
    const to = firstAtOrAfter(time + 1e-6, (i) => tracks[i].tStart);
    for (let k = from; k < to; k++) {
      const tr = tracks[k];
      if (tr.tEnd < time - fade) continue;
      const end = (tr.start + tr.count) * 4;
      for (let i = firstPoint(tr, time - fade) * 4; i < end; i += 4) {
        const age = time - traces[i + 3];
        if (age < 0) break;
        const x = traces[i];
        const y = traces[i + 1] * ve;
        const z = traces[i + 2];
        const w = e[3] * x + e[7] * y + e[11] * z + e[15];   // = view depth
        if (w <= 0 || w > maxDepth) continue;
        const nx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w) * aspect;
        const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
        const d2 = nx * nx + ny * ny;
        if (d2 > r2max) continue;
        // Additive age penalty: a fully faded point at dead centre scores the same as a fresh
        // one at the edge of the radius, so moving aircraft pull focus from old trail
        const score = d2 + r2max * (age / fade);
        if (score < best) {
          best = score;
          bestDepth = w;
        }
      }
    }
    return bestDepth;
  };
}

// dofStrength slider units -> relative-blur aperture
const DOF_APERTURE_SCALE = 0.003;

export function createCameraFx(scene, camera, terrain, traces, tracks) {
  const scenePass = new ScenePass(scene, camera);
  const findTraceFocus = createTraceFocus(traces, tracks);

  // three's bokeh blurs by depth difference in metres, which makes the blur depend on zoom
  // and grow huge across a tilted landscape. Use relative distance instead, like a lens:
  // blur ∝ |focus − depth| / depth.
  const BOKEH_ABS = 'float factor = ( focus + viewZ );';
  if (!BokehShader.fragmentShader.includes(BOKEH_ABS)) throw new Error('BokehShader changed: update fx.js');
  const bokehMat = new THREE.ShaderMaterial({
    defines: { ...BokehShader.defines, DEPTH_PACKING: 0 },
    uniforms: THREE.UniformsUtils.clone(BokehShader.uniforms),
    vertexShader: BokehShader.vertexShader,
    fragmentShader: BokehShader.fragmentShader.replace(
      BOKEH_ABS, 'float factor = ( focus + viewZ ) / max( -viewZ, 1.0 );'),
  });
  bokehMat.uniforms.tDepth.value = scenePass.depthTexture;
  const bokeh = new FullScreenPass(bokehMat);
  bokeh.setSize = (w, h) => { bokehMat.uniforms.aspect.value = w / h; };

  const blurMat = new THREE.ShaderMaterial({
    defines: { ...motionBlurShader.defines },
    uniforms: THREE.UniformsUtils.clone(motionBlurShader.uniforms),
    vertexShader: motionBlurShader.vertexShader,
    fragmentShader: motionBlurShader.fragmentShader,
  });
  blurMat.uniforms.tDepth.value = scenePass.depthTexture;
  const motion = new FullScreenPass(blurMat);

  const dir = new THREE.Vector3();
  const prevPos = camera.position.clone();
  const prevQuat = camera.quaternion.clone();
  const prevViewProj = new THREE.Matrix4();
  let focus = 1000;
  let focusSource = 'terrain';
  let dofAmount = 0;
  let motionAmount = 0;
  let first = true;

  // dofStrength01: 0..1 (camera tilt), fallbackFocus: used if the centre ray misses terrain,
  // time: current playback time (only traces already drawn can take focus)
  function update(dt, dofStrength01, fallbackFocus, time) {
    camera.updateMatrixWorld();
    const viewProj = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

    // ----- DOF -----
    dofAmount = dofStrength01;
    bokeh.enabled = dofAmount > 0.001 && CONFIG.dofStrength > 0;
    if (bokeh.enabled) {
      camera.getWorldDirection(dir);
      const hit = terrain.raycast(camera.position, dir, CONFIG.verticalExaggeration);
      // Terrain hit is euclidean along the centre ray; at the centre that equals view depth
      const groundDepth = hit ?? fallbackFocus;
      let target = groundDepth;
      focusSource = 'terrain';
      if (CONFIG.dofAutofocusRadius > 0) {
        const traceDepth = findTraceFocus(time, viewProj, camera.aspect,
          CONFIG.dofAutofocusRadius, hit === null ? Infinity : groundDepth * 1.02 + 20);
        if (traceDepth !== null) {
          target = traceDepth;
          focusSource = 'trace';
        }
      }
      focus += (target - focus) * (1 - Math.exp(-dt * CONFIG.dofFocusSpeed));
    }
    const bu = bokehMat.uniforms;
    bu.focus.value = focus;
    bu.aperture.value = CONFIG.dofStrength * DOF_APERTURE_SCALE * dofAmount;
    bu.maxblur.value = CONFIG.dofMaxBlur * dofAmount;
    bu.nearClip.value = camera.near;
    bu.farClip.value = camera.far;

    // ----- Motion blur -----
    const moved = camera.position.distanceTo(prevPos) / Math.max(fallbackFocus, 1);
    const turned = camera.quaternion.angleTo(prevQuat);
    motionAmount = moved + turned;
    motion.enabled = !first && CONFIG.motionBlur > 0 && motionAmount > 2e-4;
    const mu = blurMat.uniforms;
    mu.uInvViewProj.value.copy(viewProj).invert();
    mu.uPrevViewProj.value.copy(first ? viewProj : prevViewProj);
    mu.uStrength.value = CONFIG.motionBlur;
    mu.uMaxBlur.value = CONFIG.motionBlurMax;

    prevViewProj.copy(viewProj);
    prevPos.copy(camera.position);
    prevQuat.copy(camera.quaternion);
    first = false;
  }

  return {
    passes: [scenePass, bokeh, motion],
    update,
    get focus() { return focus; },
    get focusSource() { return focusSource; },
    get dofAmount() { return bokeh.enabled ? dofAmount : 0; },
    // What the bokeh pass is using, so labels drawn after it can be blurred to match
    get dof() {
      if (!bokeh.enabled) return null;
      return { focus, aperture: bokehMat.uniforms.aperture.value, maxBlur: bokehMat.uniforms.maxblur.value };
    },
    get motionActive() { return motion.enabled; },
  };
}
