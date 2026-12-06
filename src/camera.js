import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CONFIG } from './config.js';

// Map-style camera:
//   wheel / pinch          zoom toward the centre of the view
//   left-drag / 1 finger   pan across the ground
//   right-drag / 2-finger twist   orbit (azimuth only) around the point at the centre of the view
// Tilt is never user-controlled: it follows zoom, from top-down when zoomed out to
// CONFIG.tiltMax degrees off vertical when zoomed in. Heading is free when zoomed in, but the
// allowed range narrows as the camera flattens out, so the top-down overview is always
// north-up. Zoom is slow at both ends of the range and fastest around the tilt transition,
// and the mouse wheel has momentum: a flick keeps zooming briefly and eases to a stop. The orbit target is kept on the
// terrain surface so "centre of the view" is always a real ground point.
// The scene spans 1 km to 400 km views, so near/far planes follow the zoom distance.

const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

export function createCameraRig(camera, domElement, terrain, startTarget) {
  const extent = terrain.extent;
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;       // pan along the ground plane
  controls.zoomSpeed = CONFIG.zoomSpeed;
  controls.minDistance = CONFIG.minZoomDistance;
  controls.maxDistance = CONFIG.maxZoomDistance;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.PAN,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  // One finger pans through OrbitControls; two-finger gestures (pinch, twist) are handled below,
  // so OrbitControls does nothing with two fingers (an unknown mode leaves it idle)
  controls.touches = {
    ONE: THREE.TOUCH.PAN,
    TWO: -1,
  };

  const groundAt = (x, z) => {
    const h = terrain.heightAt(x, z);
    return h === null ? null : h * CONFIG.verticalExaggeration;
  };

  // 0 = top-down (zoomed out), 1 = full tilt (zoomed in)
  const tiltAmountFor = (d) => 1 - smoothstep(CONFIG.tiltFullDistance, CONFIG.tiltStartDistance, d);

  // Heading: free while tilted more than northLockTilt. Below that the user can't rotate and
  // the heading swings back to north on its own, as a critically damped spring that settles
  // in about CONFIG.northReorientTime seconds (time-based, so it doesn't depend on how fast
  // the user zooms). Zooming back in mid-swing hands control back where it stopped.
  let northVel = 0;
  function applyTilt(dt = 0) {
    const tilt = tiltAmountFor(controls.getDistance());
    const phi = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tilt;
    controls.minPolarAngle = phi;
    controls.maxPolarAngle = phi;

    const locked = tilt < CONFIG.northLockTilt;
    controls.enableRotate = !locked;
    if (!locked) {
      northVel = 0;
      controls.minAzimuthAngle = -Infinity;
      controls.maxAzimuthAngle = Infinity;
      return;
    }
    let az = controls.getAzimuthalAngle();
    if (dt > 0) {
      const w = 4.7 / Math.max(CONFIG.northReorientTime, 0.05);   // ~99% settled in that time
      northVel += (-w * w * az - 2 * w * northVel) * dt;
      az += northVel * dt;
      if (Math.abs(az) < 1e-4 && Math.abs(northVel) < 1e-3) { az = 0; northVel = 0; }
    }
    controls.minAzimuthAngle = az;
    controls.maxAzimuthAngle = az;
  }

  // Zoom speed by distance: CONFIG.zoomSpeed at the centre of the tilt transition (measured
  // on a log scale), easing down to zoomSpeedEnds × that at the min and max zoom distances
  function zoomSpeedFor(d) {
    const lmin = Math.log(CONFIG.minZoomDistance);
    const lmax = Math.log(Math.max(CONFIG.maxZoomDistance, CONFIG.minZoomDistance * 1.01));
    const lpeak = THREE.MathUtils.clamp(
      (Math.log(CONFIG.tiltStartDistance) + Math.log(CONFIG.tiltFullDistance)) / 2, lmin, lmax);
    const l = Math.log(d);
    const ramp = l < lpeak ? smoothstep(lmin, lpeak, l) : 1 - smoothstep(lpeak, lmax, l);
    return CONFIG.zoomSpeed * (CONFIG.zoomSpeedEnds + (1 - CONFIG.zoomSpeedEnds) * ramp);
  }

  // ---- Wheel zoom with momentum ----
  // Wheel events add to a zoom velocity (in log-distance per second, scaled by the zoom-speed
  // ramp) that decays with time constant CONFIG.zoomMomentum. One notch moves about as far
  // as OrbitControls' own wheel zoom did. Listening in the capture phase lets this handler
  // replace OrbitControls' wheel zoom while keeping its middle-drag dolly.
  const NOTCH_LOG = Math.log(1 / 0.95);          // OrbitControls: one 100 px notch at speed 1
  let zoomVel = 0;
  let move = null;      // camera move in progress (see applyMove)
  domElement.addEventListener('wheel', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 600 : 1);
    const tau = Math.max(CONFIG.zoomMomentum, 0.01);
    zoomVel += (px / 100) * NOTCH_LOG / tau;
    if (move) move.toDist = null;            // the user's zoom wins over a camera move
  }, { capture: true, passive: false });

  const offset = new THREE.Vector3();
  function applyZoomMomentum(dt) {
    if (zoomVel === 0 || dt <= 0) return;
    const d = controls.getDistance();
    const minD = CONFIG.minZoomDistance;
    const maxD = Math.max(CONFIG.maxZoomDistance, minD);
    let next = d * Math.exp(zoomVel * zoomSpeedFor(d) * dt);
    if (next <= minD || next >= maxD) { next = THREE.MathUtils.clamp(next, minD, maxD); zoomVel = 0; }
    offset.copy(camera.position).sub(controls.target).setLength(next);
    camera.position.copy(controls.target).add(offset);
    zoomVel *= Math.exp(-dt / Math.max(CONFIG.zoomMomentum, 0.01));
    if (Math.abs(zoomVel) < 1e-3) zoomVel = 0;
  }

  // Place the camera: target on the ground, at the given distance, tilt from zoom
  const start = startTarget.clone();
  start.y = groundAt(start.x, start.z) ?? start.y;
  controls.target.copy(start);
  const d0 = CONFIG.startZoomDistance;
  const phi0 = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tiltAmountFor(d0);
  const az0 = 0;                                   // north-up
  camera.position.copy(start).add(new THREE.Vector3().setFromSphericalCoords(d0, phi0, az0));
  applyTilt();
  controls.update();


  // Move the camera around the current target, keeping tilt tied to zoom
  const sph = new THREE.Spherical();
  function placeCamera(distance, azimuthRad) {
    const phi = THREE.MathUtils.degToRad(CONFIG.tiltMax) * tiltAmountFor(distance);
    sph.set(distance, Math.max(phi, 1e-6), azimuthRad);
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
    camera.lookAt(controls.target);
  }

  // ---- Camera moves and following ----
  // A move eases the target, zoom distance (on a log scale) and optionally heading from where
  // they are to a destination over CONFIG.cameraFlyTime. When following, the destination is
  // the aircraft's current position, re-read every frame, and the target stays locked to it
  // once the move is done. User input takes over: a wheel zoom ends the zoom part of a move,
  // an orbit ends the heading part, and a pan ends the move and the follow.
  let follow = null;    // (out: Vector3) => world position, or null
  let onFollowEnd = null;
  const dest = new THREE.Vector3();
  const easeInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

  function startMove(to, toDist, toAz) {
    move = {
      from: controls.target.clone(),
      fromDist: controls.getDistance(),
      toDist,
      fromAz: controls.getAzimuthalAngle(),
      toAz,
      to,
      elapsed: 0,
    };
  }
  function endFollow() {
    if (!follow) return;
    follow = null;
    const cb = onFollowEnd;
    onFollowEnd = null;
    cb?.();
  }

  let keepOnPress = null;            // (event) => true when a press shouldn't stop moves (e.g. picking an aircraft)
  domElement.addEventListener('pointerdown', (e) => {
    if (keepOnPress?.(e)) return;
    if (e.pointerType === 'touch') return;                   // touch: see the gestures below
    if (e.button === 0) { move = null; endFollow(); }        // pan
    else if (move) move.toAz = null;                         // orbit
  }, { capture: true });

  // ---- Touch gestures ----
  // Two fingers: the change in their spacing zooms (CONFIG.touchZoomSpeed 1 = the map follows
  // the fingers) and the change in their angle turns the heading (a twist), both about the
  // centre of the view. One finger pans (OrbitControls); it only ends a camera move or a
  // follow once it has actually moved, so a pinch or twist doesn't drop a followed aircraft.
  const TAP_PX = 6;
  const touches = new Map();         // pointerId -> { x, y, x0, y0 }
  let pair = null;                   // last { dist, angle } of the two touches
  let pinchLog = 0;                  // pending zoom, log of the distance factor
  let twist = 0;                     // pending heading change, radians
  let panStarted = false;
  const measure = () => {
    const [a, b] = [...touches.values()];
    return { dist: Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  };
  const resetPair = () => { pair = touches.size === 2 ? measure() : null; };
  domElement.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    panStarted = false;
    resetPair();
  }, { capture: true });
  domElement.addEventListener('pointermove', (e) => {
    const t = touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (touches.size === 1 && !panStarted && Math.hypot(t.x - t.x0, t.y - t.y0) > TAP_PX && !keepOnPress?.(e)) {
      panStarted = true;
      move = null;
      endFollow();
    } else if (touches.size === 2 && pair) {
      const now = measure();
      pinchLog += Math.log(pair.dist / now.dist) * CONFIG.touchZoomSpeed;
      twist += Math.atan2(Math.sin(now.angle - pair.angle), Math.cos(now.angle - pair.angle)) * CONFIG.touchTwistSpeed;
      pair = now;
    }
  }, { capture: true });
  const lift = (e) => {
    if (!touches.delete(e.pointerId)) return;
    resetPair();
    for (const t of touches.values()) { t.x0 = t.x; t.y0 = t.y; }   // a finger left behind starts afresh
  };
  domElement.addEventListener('pointerup', lift, { capture: true });
  domElement.addEventListener('pointercancel', lift, { capture: true });

  function applyTouch() {
    if (pinchLog === 0 && twist === 0) return;
    const minD = CONFIG.minZoomDistance;
    const dist = THREE.MathUtils.clamp(controls.getDistance() * Math.exp(pinchLog), minD, Math.max(CONFIG.maxZoomDistance, minD));
    // Twisting clockwise turns the map clockwise; no turning while the overview is north-locked
    const canTurn = tiltAmountFor(dist) >= CONFIG.northLockTilt;
    const az = controls.getAzimuthalAngle() + (canTurn ? twist : 0);
    if (move && pinchLog !== 0) move.toDist = null;     // the user's zoom / turn win over a move
    if (move && canTurn && twist !== 0) move.toAz = null;
    pinchLog = 0;
    twist = 0;
    placeCamera(dist, az);
  }

  function applyMove(dt) {
    if (!move && !follow) return;
    if (follow) follow(dest); else dest.copy(move.to);
    let dist = controls.getDistance();
    let az = controls.getAzimuthalAngle();
    if (move) {
      move.elapsed += dt;
      const k = easeInOut(Math.min(move.elapsed / Math.max(CONFIG.cameraFlyTime, 0.01), 1));
      controls.target.lerpVectors(move.from, dest, k);
      if (move.toDist !== null) dist = Math.exp(THREE.MathUtils.lerp(Math.log(move.fromDist), Math.log(move.toDist), k));
      if (move.toAz !== null) {
        const d = Math.atan2(Math.sin(move.toAz - move.fromAz), Math.cos(move.toAz - move.fromAz));
        az = move.fromAz + d * k;
      }
      if (k >= 1) move = null;
    } else {
      controls.target.copy(dest);
    }
    placeCamera(dist, az);
  }

  function update(dt) {
    controls.zoomSpeed = zoomSpeedFor(controls.getDistance());
    controls.minDistance = CONFIG.minZoomDistance;
    controls.maxDistance = Math.max(CONFIG.maxZoomDistance, CONFIG.minZoomDistance);
    applyZoomMomentum(dt);
    applyTouch();
    applyMove(dt);
    applyTilt(dt);
    controls.update();

    // Keep the target inside the terrain and glued (smoothly) to the ground
    const t = controls.target;
    const cx = THREE.MathUtils.clamp(t.x, extent.xMin, extent.xMax);
    const cz = THREE.MathUtils.clamp(t.z, extent.zMin, extent.zMax);
    if (cx !== t.x || cz !== t.z) {
      camera.position.x += cx - t.x;
      camera.position.z += cz - t.z;
      t.x = cx;
      t.z = cz;
    }
    const g = follow ? null : groundAt(t.x, t.z);   // a followed aircraft sets its own height
    if (g !== null) {
      const dy = (g - t.y) * (1 - Math.exp(-dt * 6));
      t.y += dy;
      camera.position.y += dy;
    }

    // Depth range scaled to the zoom: plenty of precision close up, horizon when tilted
    const d = controls.getDistance();
    const near = Math.max(1, d * CONFIG.nearPlaneFactor);
    const far = d * CONFIG.farPlaneFactor;
    if (Math.abs(near - camera.near) > camera.near * 0.01 || Math.abs(far - camera.far) > camera.far * 0.01) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
  }

  return {
    controls,
    update,
    setDistance(d) { placeCamera(d, controls.getAzimuthalAngle()); },
    // Ease the view to a ground point (x, z) at a zoom distance, north-up
    flyTo(x, z, distance) {
      endFollow();
      startMove(new THREE.Vector3(x, groundAt(x, z) ?? controls.target.y, z), distance, 0);
    },
    // Ease onto a moving point and stay on it; getPosition(out) fills a world-space Vector3.
    // onEnd runs if the user pans away (not when stopFollowing is called).
    follow(getPosition, distance, onEnd) {
      follow = getPosition;
      onFollowEnd = onEnd;
      startMove(null, distance, null);
    },
    setKeepOnPress(fn) { keepOnPress = fn; },
    stopFollowing() {
      if (!follow) return;
      follow = null;
      onFollowEnd = null;
      move = null;
    },
    get tiltAmount() { return tiltAmountFor(controls.getDistance()); },
    get distance() { return controls.getDistance(); },
    get azimuth() { return controls.getAzimuthalAngle(); },
    get zoomSpeed() { return controls.zoomSpeed; },
  };
}
