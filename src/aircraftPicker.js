import * as THREE from 'three';
import { CONFIG } from './config.js';

// Pointing at aircraft in the scene (from aerial-firefighting). Each frame the aircraft in the
// air are projected to the screen and the one nearest the pointer (within hoverRadius px) gets
// a white ring. Picking runs every frame, not only on pointer moves, because the aircraft move
// under a still pointer. The selected aircraft keeps a second ring (selectRing) for as long as
// its head is shown.
// A press released without dragging selects (onSelect(trackIndex)) the aircraft nearest where
// it was released. That's worked out at release, not taken from the hover, because a touch
// has no hover: a tap's position is only known once the finger is down. Touches reach further
// (CONFIG.tapRadius), as a fingertip is less precise than a mouse.

const DRAG_PX = 5;                   // a press that moves further than this is a drag, not a click

export function createAircraftPicker(canvas, ring, selectRing, { camera, heads, tracks, onSelect }) {
  const v = new THREE.Vector3();
  const pointer = { x: 0, y: 0, inside: false };
  let press = null;                  // { x, y, id, moved } while a button or finger is down
  let time = 0;                      // playback time of the last update
  let hovered = null;                // index into tracks
  let selected = null;
  let shown = false;

  function refresh() {
    for (const el of [ring, selectRing]) {
      el.style.setProperty('--ring-size', `${CONFIG.hoverRingSize}px`);
      el.style.setProperty('--ring-width', `${CONFIG.hoverRingWidth}px`);
    }
    selectRing.style.setProperty('--ring-color', CONFIG.selectRingColor);
  }
  refresh();

  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
    if (press && Math.hypot(p.x - press.x, p.y - press.y) > DRAG_PX) press.moved = true;
  });
  canvas.addEventListener('pointerleave', () => { pointer.inside = false; });
  canvas.addEventListener('pointerdown', (e) => {
    if (press) { press.moved = true; return; }    // a second finger: a pinch or twist, not a tap
    if (e.button === 0) press = { ...local(e), id: e.pointerId, moved: false };
  }, { capture: true });
  // On window, so a release over the canvas is seen even if the camera captured the pointer
  window.addEventListener('pointerup', (e) => {
    if (!press || e.pointerId !== press.id) return;
    const tap = !press.moved && e.target === canvas;
    if (tap) {
      const p = local(e);
      const i = nearest(p.x, p.y, e.pointerType === 'mouse' ? CONFIG.hoverRadius : CONFIG.tapRadius);
      if (i !== null) onSelect?.(i);
    }
    if (e.pointerType !== 'mouse') pointer.inside = false;   // no hover ring left behind a tap
    press = null;
  });
  window.addEventListener('pointercancel', (e) => { if (press && e.pointerId === press.id) press = null; });

  function show(on) {
    if (on === shown) return;
    shown = on;
    ring.classList.toggle('on', on);
    canvas.style.cursor = on ? 'pointer' : '';
  }

  // Screen position of a track's head, or null when it's hidden or off screen
  const w = () => canvas.clientWidth;
  const h = () => canvas.clientHeight;
  function screenOf(i, out) {
    if (heads.alphas[i] <= 0) return null;
    v.fromArray(heads.positions, i * 3).applyMatrix4(heads.points.matrixWorld).project(camera);
    if (v.z < -1 || v.z > 1) return null;
    out.x = (v.x + 1) * 0.5 * w();
    out.y = (1 - v.y) * 0.5 * h();
    return out;
  }

  const s = { x: 0, y: 0 };
  const best = { i: null, x: 0, y: 0 };
  // The flying aircraft nearest screen point (x, y), within reach px, or null; also leaves
  // its screen position in best
  function nearest(x, y, reach) {
    let d2Best = reach * reach;
    best.i = null;
    const [from, to] = heads.range;
    for (let i = from; i < to; i++) {
      const tr = tracks[i];
      // Only aircraft still flying their track, not heads lingering after the last fix
      if (time < tr.tStart || time > tr.tEnd || !screenOf(i, s)) continue;
      const d2 = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d2 < d2Best) { d2Best = d2; best.i = i; best.x = s.x; best.y = s.y; }
    }
    return best.i;
  }

  function update(t) {
    time = t;
    // Selected aircraft: its ring follows the head and goes when the head fades out
    const sel = selected !== null && screenOf(selected, s);
    if (sel) selectRing.style.transform = `translate(${s.x}px, ${s.y}px)`;
    selectRing.classList.toggle('on', !!sel);

    // No hover while dragging the map
    if (!pointer.inside || (press && press.moved)) { hovered = null; show(false); return; }
    hovered = nearest(pointer.x, pointer.y, CONFIG.hoverRadius);
    if (hovered !== null) ring.style.transform = `translate(${best.x}px, ${best.y}px)`;
    show(hovered !== null);
  }

  return {
    update,
    refresh,
    setSelected(i) { selected = i; },
    get hovered() { return hovered; },
  };
}
