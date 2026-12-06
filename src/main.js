import * as THREE from 'three';

import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { CONFIG } from './config.js';
import { COPY } from './strings.js';
import { createTerrain } from './terrain.js';
import { refreshEdgeFade } from './edgeFade.js';
import { createTrails } from './trails.js';
import { createHeads } from './heads.js';
import { createBackground } from './background.js';
import { createTimeline } from './timeline.js';
import { createCameraRig } from './camera.js';
import { createCameraFx } from './fx.js';
import { createDaylight } from './daylight.js';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import './style.css';

document.title = COPY.pageTitle;
const creditEl = document.getElementById('credit');
const loadingEl = document.getElementById('loading');
const loadingText = loadingEl.querySelector('.loading-text');
// Copy is read when shown, so the dev editor's edits appear on refresh()
function applyCopy() {
  document.title = COPY.pageTitle;
  creditEl.textContent = COPY.dataCredit;
  if (!loadingEl.hidden) loadingText.textContent = COPY.loading;
}
applyCopy();
// Interface colours live in CONFIG (so the dev editor's settings show them) and reach the CSS
// as custom properties
function applyUiColors() {
  const root = document.documentElement.style;
  root.setProperty('--accent', CONFIG.accentColor);
  root.setProperty('--playhead', CONFIG.playheadColor);
  root.setProperty('--focus', CONFIG.focusColor);
}
applyUiColors();

async function init() {
  const meta = await fetch(CONFIG.dataPath + 'meta.json').then((r) => r.json());
  const traces = new Float32Array(
    await fetch(CONFIG.dataPath + meta.flights.file).then((r) => r.arrayBuffer()),
  );

  // ---------- Renderer / scene ----------
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(CONFIG.fogColor, 0);   // density follows zoom (see loop)
  const background = createBackground(scene);           // also sets the fog colour

  // Everything geographic sits in one group so vertical exaggeration applies uniformly
  const world = new THREE.Group();
  scene.add(world);

  const sky = new THREE.HemisphereLight();
  scene.add(sky);
  const sun = new THREE.DirectionalLight();
  sun.position.set(-1, 2, -1);
  scene.add(sun);
  // Sets the sky and sun lights every frame from the sun's position at the playback time
  const daylight = createDaylight(sky, sun, meta.startTime);

  // ---------- Content ----------
  const terrain = await createTerrain(meta.terrain);
  world.add(terrain.mesh);

  const trails = createTrails(traces, meta.tracks);
  world.add(trails.group);

  const heads = createHeads(traces, meta.tracks);
  world.add(heads.points);

  // ---------- Camera ----------
  const camera = new THREE.PerspectiveCamera(40, 1, 10, 1e6);
  const startPoint = new THREE.Vector3(CONFIG.startTarget.x, 0, CONFIG.startTarget.z);
  const rig = createCameraRig(camera, canvas, terrain, startPoint);

  // ---------- Post ----------
  const composer = new EffectComposer(renderer);
  const fx = createCameraFx(scene, camera, terrain, traces, meta.tracks);   // its first pass renders the scene
  fx.passes.forEach((p) => composer.addPass(p));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 1, 0, 1);
  // Bloom is a wide blur of the brightest pixels; computing it from a smaller copy of the
  // frame looks almost the same and costs less
  const setBloomSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => setBloomSize(
    Math.max(1, Math.round(w * CONFIG.bloomResolution)), Math.max(1, Math.round(h * CONFIG.bloomResolution)));
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- Timeline ----------
  const timeline = createTimeline(document.getElementById('timeline'), {
    duration: meta.duration,
    startTime: meta.startTime,
  });

  // ---------- Settings from CONFIG (also run by the dev editor after each change) ----------
  function refresh() {
    renderer.toneMappingExposure = CONFIG.exposure;
    background.refresh();
    world.scale.y = CONFIG.verticalExaggeration;
    sky.groundColor.set(CONFIG.groundColor);   // sky / sun colour and intensity: daylight, per frame
    terrain.refreshMaterial();
    terrain.refreshImagery();
    terrain.refreshWater();
    refreshEdgeFade();
    trails.refresh();
    heads.refresh();
    bloom.strength = CONFIG.bloomStrength;
    bloom.radius = CONFIG.bloomRadius;
    bloom.threshold = CONFIG.bloomThreshold;
    resize();
    applyCopy();
    applyUiColors();
  }

  // ---------- Resize ----------
  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pr = renderer.getPixelRatio();
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    trails.setResolution(w * pr, h * pr);
    heads.setPixelRatio(pr);
    background.setSize(w * pr, h * pr);
    terrain.setLodScale(h * pr, camera.fov);   // also picks up verticalExaggeration / terrainLodError
  }
  new ResizeObserver(resize).observe(canvas);
  refresh();

  // ---------- Loop ----------
  const timer = new THREE.Timer();
  timer.connect(document);
  renderer.setAnimationLoop((now) => {
    timer.update(now);
    const dt = Math.min(timer.getDelta(), 0.1);
    const t = timeline.tick(dt);
    trails.setTime(t);
    heads.setTime(t);
    daylight.update(t);
    rig.update(dt);
    terrain.update(sky);
    scene.fog.density = CONFIG.fogAmount / rig.distance;
    fx.update(dt, rig.tiltAmount, rig.distance, t);
    composer.render();
  });

  loadingEl.hidden = true;
  if (CONFIG.autoplay) timeline.setPlaying(true);

  // ---------- Dev editor and console handle (dev server only; not in production builds) ----------
  if (import.meta.env.DEV) {
    window.__viz = { scene, camera, rig, terrain, trails, heads, timeline, bloom, fx, daylight, meta, renderer, composer, world, CONFIG };
    import('carto-dev-editor').then(({ editor }) => {
      editor.register('settings', {
        refresh,
        fields: {
          'CONFIG.dataPath': false,
          'CONFIG.speeds': false,
          'CONFIG.locale': false,
          'CONFIG.timeZone': false,
          'CONFIG.autoplay': false,
          'CONFIG.terrainTiles.wide': false,
          'CONFIG.terrainTiles.narrow': false,
          'CONFIG.terrainLodSteps': false,
          'CONFIG.imageryBlendMode': { type: 'select', options: ['normal', 'multiply', 'screen', 'overlay', 'softLight', 'hardLight', 'color', 'luminosity'] },
          'CONFIG.headAttenDistance': { unit: 'm', min: 1000, max: 200000 },
          'CONFIG.dofStrength': { min: 0, max: 15 },
          'CONFIG.dofMaxBlur': { min: 0, max: 0.04 },
          'CONFIG.dofAutofocusRadius': { min: 0, max: 0.5 },
          'CONFIG.dofFocusSpeed': { min: 1, max: 30 },
          'CONFIG.motionBlur': { min: 0, max: 4 },
          'CONFIG.motionBlurMax': { min: 0, max: 0.2 },
          'CONFIG.sunMinElevation': { min: 0, max: 90, unit: '°' },
          'CONFIG.sceneLatitude': false,
          'CONFIG.sceneLongitude': false,
        },
        camera: {
          label: 'Start view',
          get: () => ({
            'CONFIG.startTarget.x': Math.round(rig.controls.target.x),
            'CONFIG.startTarget.z': Math.round(rig.controls.target.z),
            'CONFIG.startZoomDistance': Math.round(rig.distance),
          }),
        },
      });
    });
  }
}

init().catch((err) => {
  console.error(err);
  loadingText.textContent = COPY.loadError;
});
