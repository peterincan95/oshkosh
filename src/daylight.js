import * as THREE from 'three';
import { CONFIG } from './config.js';

// Time-of-day lighting (from aerial-firefighting). The sun's real position over the scene at
// the current playback time drives the brightness and colour of the sky and sun lights (and,
// optionally, the sun's direction: the terrain normals are baked but the lighting from them is
// live, so a low sun rakes across the relief). The baked sky-view AO is unaffected.
//
// The look at each sun height comes from CONFIG.daylightStops, interpolated by elevation:
// intensities are multipliers on CONFIG.skyIntensity / sunIntensity, colours tint the
// configured sky / sun colours.

// Sun elevation and azimuth (radians, azimuth clockwise from north) — NOAA's low-precision
// formulae, good to a fraction of a degree, which is plenty here.
export function sunPosition(date, latDeg, lonDeg) {
  const rad = Math.PI / 180;
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = ((gmst * 15 + lonDeg) * rad) - ra;              // local hour angle
  const lat = latDeg * rad;
  const elevation = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha));
  const azimuth = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(ha));
  return { elevation, azimuth: (azimuth + 2 * Math.PI) % (2 * Math.PI) };
}

export function createDaylight(sky, sun, startTime) {
  const start = new Date(startTime).getTime();
  const tmpA = new THREE.Color();
  const base = new THREE.Color();
  const tint = new THREE.Color();
  const dir = new THREE.Vector3();
  const state = { elevationDeg: 0 };

  // Interpolate the stops at a sun elevation (degrees)
  function look(elevDeg) {
    const stops = CONFIG.daylightStops;
    let i = 0;
    while (i < stops.length - 2 && elevDeg > stops[i + 1].elevation) i++;
    const a = stops[i];
    const b = stops[i + 1];
    const t = THREE.MathUtils.smoothstep(elevDeg, a.elevation, b.elevation);
    return { a, b, t };
  }

  function update(timeSec) {
    const date = new Date(start + timeSec * 1000);
    const { elevation, azimuth } = sunPosition(date, CONFIG.sceneLatitude, CONFIG.sceneLongitude);
    const elevDeg = THREE.MathUtils.radToDeg(elevation);
    state.elevationDeg = elevDeg;

    // Strength 0 = always the day look; 1 = full day/night cycle
    const k = CONFIG.daylightStrength;
    const { a, b, t } = look(elevDeg);
    const mix = (x, y) => 1 + (x + (y - x) * t - 1) * k;

    sky.intensity = CONFIG.skyIntensity * mix(a.skyIntensity, b.skyIntensity);
    sun.intensity = CONFIG.sunIntensity * mix(a.sunIntensity, b.sunIntensity);
    // Colours: multiply the configured colour by the stop's tint, faded in by strength
    tmpA.set(a.skyTint).lerp(base.set(b.skyTint), t);
    sky.color.set(CONFIG.skyColor).multiply(tint.setRGB(1, 1, 1).lerp(tmpA, k));
    tmpA.set(a.sunTint).lerp(base.set(b.sunTint), t);
    sun.color.set(CONFIG.sunColor).multiply(tint.setRGB(1, 1, 1).lerp(tmpA, k));

    // Sun direction: the real azimuth, with elevation kept above sunMinElevation so the light
    // never comes from below the horizon (at night it reads as moonlight from the same side)
    if (CONFIG.sunFollowsTime) {
      const el = Math.max(elevation, THREE.MathUtils.degToRad(CONFIG.sunMinElevation));
      dir.set(Math.cos(el) * Math.sin(azimuth), Math.sin(el), -Math.cos(el) * Math.cos(azimuth));
      sun.position.copy(dir);
    } else {
      sun.position.set(-1, 2, -1);
    }
  }

  return { update, state };
}
