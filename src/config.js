// Tunable look & behaviour. Distances are metres, times are seconds of real (data) time.
// World: UTM zone 16N metres from the KOSH reference point; x east, z south, y up from the
// KOSH field elevation (808 ft).
export const CONFIG = {
  dataPath: `${import.meta.env.BASE_URL}data/`,   // works from any host folder

  // Scene
  backgroundCenter: '#232527', // radial gradient from the bottom middle of the screen…
  backgroundEdge: '#161a1e',   // …to the far corners; colours as they appear on screen
  fogColor: '#161a1e',         // what the distant ground fades into, as it appears on screen
  fogAmount: 0.17,             // fog density × zoom distance, so haze looks the same at every zoom
  exposure: 1.4,
  verticalExaggeration: 2,     // heights are multiplied by this
  sceneRadius: 112654,         // m — the scene is a circle this far around KOSH (70 mi, the data radius)
  edgeFadeDistance: 16093,     // m — terrain and flights fade out over this last stretch (10 mi)

  // Terrain
  terrainColor: '#7d8a92',
  terrainBrightness: 0.55,     // multiplier on terrainColor
  terrainTiles: { wide: 12, narrow: 6 },   // each level is split into N × N LOD tiles
  terrainLodSteps: [1, 2, 4],  // mesh resolutions per tile: every Nth height sample
  terrainLodError: 1.5,        // px — max on-screen height error before a finer mesh is used
  terrainLodHysteresis: 0.1,   // fraction of the switch distance, stops flicker at the boundary

  // Imagery
  imageryStrength: 0.78,       // Sentinel-2 blend into the terrain colour at every zoom (0–1)
  imageryBlendMode: 'softLight',  // normal, multiply, screen, overlay, softLight, hardLight, color, luminosity
  imageryBrightness: 1.35,     // multiplier on the imagery before blending
  imagerySaturation: 1.17,     // 0 = greyscale imagery, 1 = original colour

  // Water
  waterColor: '#14334d',
  waterImageryStrength: 0,     // how much of the imagery shows through on the water
  waterRoughness: 0.31,        // lower = tighter, brighter sun glint
  waterSheen: 0.41,            // strength of the sky reflected at grazing angles

  // Lighting
  skyColor: '#c4d3e0',
  groundColor: '#2a3036',      // hemisphere light from below
  skyIntensity: 2.7,           // hemisphere sky light (occluded by the AO map)
  sunColor: '#e6eef5',
  sunIntensity: 0.65,          // weak key light so relief stays readable
  aoIntensity: 1.35,           // strength of the baked sky-view occlusion

  // Time of day
  daylightStrength: 1,         // light follows the real sun at the playback time: 0 = always day, 1 = full day/night cycle
  sunFollowsTime: true,        // sun light comes from the real sun azimuth
  sunMinElevation: 20,         // degrees — the light's direction never goes lower than this
  sceneLatitude: 43.9844,      // KOSH, for the sun position
  sceneLongitude: -88.557,
  // Look by sun elevation (degrees). Intensities multiply skyIntensity / sunIntensity; tints
  // multiply skyColor / sunColor. Interpolated smoothly between stops.
  daylightStops: [
    { elevation: -18, skyIntensity: 0.4, sunIntensity: 0.35, skyTint: '#8fa3d8', sunTint: '#a6b8e8' },   // night
    { elevation: -8, skyIntensity: 0.5, sunIntensity: 0.4, skyTint: '#a0a6d4', sunTint: '#b4aade' },     // nautical twilight
    { elevation: -2, skyIntensity: 0.68, sunIntensity: 0.55, skyTint: '#d0b8cc', sunTint: '#ffa77a' },   // civil twilight
    { elevation: 3, skyIntensity: 0.82, sunIntensity: 0.9, skyTint: '#f6d2b4', sunTint: '#ffb070' },     // sunrise / sunset
    { elevation: 12, skyIntensity: 0.94, sunIntensity: 1, skyTint: '#fcebd8', sunTint: '#ffd8aa' },      // golden hour
    { elevation: 30, skyIntensity: 1, sunIntensity: 1, skyTint: '#ffffff', sunTint: '#ffffff' },         // day
  ],

  // Trails
  trailColor: '#ff794d',
  headColor: '#efcabd',
  trailWidth: 2,               // px
  headWidthBoost: 1.2,         // extra width at the head (multiplier)
  headLength: 35,              // s — length of the bright streak
  fadeTime: 1200,              // s — time for the trail to decay to its floor
  trailFloor: 0.05,            // remaining brightness of old trail (0–1)
  trailLifetime: 10800,        // s — trails are gone completely this long after being flown (3 h),
                               //     fading out over the last quarter
  trailHeadIntensity: 0.85,    // extra brightness at the streak head (stacks additively)

  // Head points
  headPointSize: 8,            // px at the attenuation distance
  headPointIntensity: 1,       // HDR brightness of the head point (drives bloom)
  headAttenDistance: 40000,    // m — heads are headPointSize px at this view depth
  headLinger: 120,             // s — head fades out this long after a track's last fix

  // Bloom
  bloomStrength: 0.15,
  bloomRadius: 0.25,
  bloomThreshold: 0.9,
  bloomResolution: 0.5,        // bloom is computed at this fraction of the canvas size

  // Depth of field
  dofStrength: 4.3,            // blur per unit of relative distance from focus; scaled by camera tilt
  dofMaxBlur: 0.012,           // max blur radius, fraction of screen
  dofAutofocusRadius: 0.12,    // focus on fresh trails this close to centre (fraction of half screen height; 0 = terrain only)
  dofFocusSpeed: 11,           // how quickly focus eases to a new distance

  // Motion blur
  motionBlur: 1.45,            // fraction of each frame's camera motion smeared (camera movement only)
  motionBlurMax: 0.06,         // cap on blur length, fraction of screen

  // Camera
  tiltMax: 64,                 // degrees off vertical at full zoom (tilt follows zoom: top-down when zoomed out)
  tiltStartDistance: 150000,   // m — camera starts tilting when closer than this
  tiltFullDistance: 15000,     // m — camera fully tilted when closer than this
  zoomSpeed: 2.2,              // wheel zoom speed at its fastest (middle of the tilt transition)
  zoomSpeedEnds: 0.35,         // zoom speed at the min / max distances, as a fraction of zoomSpeed
  zoomMomentum: 0.3,           // s — how long a wheel flick keeps zooming (decay time constant)
  touchZoomSpeed: 1,           // pinch zoom: 1 = the map follows the fingers, higher = faster
  touchTwistSpeed: 1,          // two-finger twist: 1 = the map turns as far as the fingers
  northLockTilt: 0.35,         // below this tilt amount (0–1) rotation is off and the view turns north
  northReorientTime: 1.5,      // s — time to swing back to north-up
  minZoomDistance: 7465,       // m from the ground point at screen centre
  maxZoomDistance: 294891,
  startZoomDistance: 320000,
  startTarget: { x: 0, z: 0 }, // world m — ground point at the centre of the opening view
  cameraFlyTime: 2.5,          // s — length of camera moves
  nearPlaneFactor: 0.005,      // near plane = zoom distance × this
  farPlaneFactor: 30,          // far plane = zoom distance × this

  // Playback
  autoplay: true,              // start playing as soon as the app has loaded
  speeds: [60, 300, 900, 1800, 3600, 7200],
  defaultSpeed: 900,
  keyboardStep: 3600,          // s per arrow-key press
  timeZone: 'America/Chicago', // data spans 05:00 Jul 17 – 24:00 Jul 27 2026, Central time
  locale: 'en-US',

  // Interface
  accentColor: '#be7d23',      // timeline progress, loading spinner and playhead glow
  playheadColor: '#ffffff',    // timeline playhead knob
  focusColor: '#fff0d1',       // keyboard focus outline on the controls
};
