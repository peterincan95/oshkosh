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
import { createAirports } from './airports.js';
import { createLabels } from './labels.js';
import { createAircraftPicker } from './aircraftPicker.js';
import { createAircraftPanel } from './aircraftPanel.js';
import { createInfo } from './info.js';
import { showPhoneNotice } from './phoneNotice.js';
import { createLegend } from './legend.js';
import { createSearch } from './search.js';
import { groupOf } from './categories.js';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import '@fontsource/roboto-condensed/500.css';   // airport label
import './style.css';

document.title = COPY.pageTitle;
const creditEl = document.getElementById('credit');
const loadingEl = document.getElementById('loading');
const loadingText = loadingEl.querySelector('.loading-text');
// Copy is read when shown, so the dev editor's edits appear on refresh()
function applyCopy() {
  document.title = COPY.pageTitle;
  creditEl.replaceChildren(
    Object.assign(document.createElement('span'), { className: 'credit-byline', textContent: COPY.byline }),
    Object.assign(document.createElement('span'), { textContent: COPY.dataCredit }),
  );
  const eventBtn = document.getElementById('event-btn');
  eventBtn.setAttribute('aria-label', COPY.zoomToEventLabel);
  eventBtn.title = COPY.zoomToEventLabel;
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

// On a phone: a notice that the app is made for bigger screens, over the loading screen
const phoneNotice = showPhoneNotice(document.getElementById('phone-notice'));

async function init() {
  const json = (file) => fetch(CONFIG.dataPath + file).then((r) => r.json());
  const [meta, airportList, places] = await Promise.all([json('meta.json'), json('airports.json'), json('places.json')]);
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

  const trails = createTrails(traces, meta.tracks, meta.aircraft);
  world.add(trails.group);

  const heads = createHeads(traces, meta.tracks, meta.aircraft);
  world.add(heads.points);

  const airports = createAirports(airportList, terrain);
  world.add(airports.points);

  // ---------- Camera ----------
  const camera = new THREE.PerspectiveCamera(40, 1, 10, 1e6);
  const startPoint = new THREE.Vector3(CONFIG.startTarget.x, 0, CONFIG.startTarget.z);
  const rig = createCameraRig(camera, canvas, terrain, startPoint);
  const labels = await createLabels(airportList, places, terrain, renderer);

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

  // ---------- Aircraft hover / click, zoom to the event ----------
  const panel = createAircraftPanel(document.getElementById('aircraft-panel'), {
    traces,
    tracks: meta.tracks,
    aircraft: meta.aircraft,
    fieldElevationFt: meta.origin.elevationFt,
    onClose: () => { picker.setSelected(null); showFlights(); },
    onTrack: (i) => picker.setSelected(i),     // the same aircraft's next flight
  });
  // The selected aircraft's flights, marked on the timeline in its category colour
  const flightsOf = new Map();
  meta.tracks.forEach((tr, i) => {
    if (!flightsOf.has(tr.a)) flightsOf.set(tr.a, []);
    flightsOf.get(tr.a).push(i);
  });
  function showFlights() {
    const a = panel.plane;
    if (a === null) { timeline.setFlights([]); return; }
    const colour = CONFIG.colorByCategory ? CONFIG.categoryColors[groupOf(meta.aircraft[a]?.[3])] : null;
    timeline.setFlights(flightsOf.get(a).map((i) => [meta.tracks[i].tStart, meta.tracks[i].tEnd]), colour);
  }
  function select(i) {
    picker.setSelected(i);
    panel.open(i);
    showFlights();
  }
  const picker = createAircraftPicker(canvas, document.getElementById('hover-ring'), document.getElementById('select-ring'), {
    camera,
    heads,
    tracks: meta.tracks,
    onSelect: select,
  });
  rig.setKeepOnPress(() => picker.hovered !== null);   // clicking an aircraft doesn't stop a camera move

  // Tail-number search: opens the aircraft on its flight in progress, else its next one, else
  // its last, and flies the camera to it if it's in the air now
  const search = createSearch(document.getElementById('search'), {
    aircraft: meta.aircraft,
    hasFlights: (a) => flightsOf.has(a),
    onPick(a) {
      const t = timeline.state.time;
      const ids = flightsOf.get(a);
      const now = ids.find((i) => meta.tracks[i].tStart <= t && t <= meta.tracks[i].tEnd);
      const next = ids.find((i) => meta.tracks[i].tStart > t);
      const i = now ?? next ?? ids[ids.length - 1];
      select(i);
      if (now !== undefined) {
        heads.setTime(t);                        // make sure its position is current
        rig.flyTo(heads.positions[i * 3], heads.positions[i * 3 + 2], CONFIG.searchViewDistance);
      }
    },
  });

  const legend = createLegend(document.getElementById('legend'), document.getElementById('legend-btn'));

  document.getElementById('event-btn').addEventListener('click', () => {
    rig.flyTo(CONFIG.eventViewTarget.x, CONFIG.eventViewTarget.z, CONFIG.eventViewDistance);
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
    terrain.refreshFootprint();
    refreshEdgeFade();
    trails.refresh();
    heads.refresh();
    airports.refresh();
    picker.refresh();
    legend.refresh();
    showFlights();
    search.applyCopy();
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
    airports.setPixelRatio(pr);
    labels.setViewportHeight(h * pr);
    background.setSize(w * pr, h * pr);
    terrain.setLodScale(h * pr, camera.fov);   // also picks up verticalExaggeration / terrainLodError
  }
  new ResizeObserver(resize).observe(canvas);
  refresh();

  // ---------- Loop ----------
  const timer = new THREE.Timer();
  timer.connect(document);
  const frame = (now) => {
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
    panel.update(t);
    composer.render();
    // Labels go on top of the finished frame, untouched by post-processing
    labels.update(camera, rig.tiltAmount, rig.azimuth, rig.distance, fx.dof);
    picker.update(t);
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(labels.scene, camera);
    renderer.autoClear = true;
  };
  renderer.setAnimationLoop(frame);

  loadingEl.hidden = true;
  // The info window opens first; playback starts when it's first closed
  let started = false;
  const info = createInfo(document.getElementById('info'), document.getElementById('info-btn'), {
    onClose() {
      if (started) return;
      started = true;
      if (CONFIG.autoplay) timeline.setPlaying(true);
    },
  });
  phoneNotice.closed.then(() => info.open());   // after the phone notice, if there is one

  // ---------- Dev editor and console handle (dev server only; not in production builds) ----------
  if (import.meta.env.DEV) {
    window.__viz = { frame, search, legend, scene, camera, rig, terrain, trails, heads, airports, labels, picker, panel, info, timeline, bloom, fx, daylight, meta, renderer, composer, world, CONFIG };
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
          'CONFIG.labelFont': false,
          'CONFIG.airportLabelFont': false,
          'CONFIG.labelFontWeight': false,
          'CONFIG.placeMajorCount': { min: 0, max: places.major.length, step: 1 },
          'CONFIG.placeMinorCount': { min: 0, max: places.minor.length, step: 1 },
          'CONFIG.placeMinorDistance': { unit: 'm', min: 5000, max: 300000 },
          'CONFIG.eventViewDistance': { unit: 'm', min: 7465, max: 100000 },
          'CONFIG.searchViewDistance': { unit: 'm', min: 1000, max: 60000 },
          'CONFIG.footprintImageryStrength': { min: 0, max: 1 },
          'CONFIG.footprintImageryBrightness': { min: 0, max: 4 },
          'CONFIG.footprintImagerySaturation': { min: 0, max: 3 },
          'CONFIG.footprintOutlineWidth': { min: 0, max: 10, unit: 'px' },
          'CONFIG.footprintOutlineOpacity': { min: 0, max: 1 },
          'CONFIG.footprintOutlineGlow': { min: 0, max: 3 },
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
