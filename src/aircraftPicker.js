import * as THREE from 'three';
import { CONFIG } from './config.js';

// Pointing at aircraft in the scene (from aerial-firefighting). Each frame the aircraft in the
// air are projected to the screen and the one nearest the pointer (within hoverRadius px) gets
// a white ring. A click on it calls onSelect(trackIndex). Picking runs every frame, not only
// on pointer moves, because the aircraft move under a still pointer. The selected aircraft
// keeps a second ring (selectRing) for as long as its head is shown.

const DRAG_PX = 5;                   // a press that moves further than this is a drag, not a click

export function createAircraftPicker(canvas, ring, selectRing, { camera, heads, tracks, onSelect }) {
  const v = new THREE.Vector3();
  const pointer = { x: 0, y: 0, inside: false };
  let press = null;                  // { x, y, moved } while a button is down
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
    if (e.button === 0) press = { ...local(e), moved: false };
  }, { capture: true });
  window.addEventListener('pointerup', () => { setTimeout(() => { press = null; }, 0); });

  canvas.addEventListener('click', (e) => {
    if (e.button !== 0 || press?.moved || hovered === null) return;
    onSelect?.(hovered);
  });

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
  function update(t) {
    // Selected aircraft: its ring follows the head and goes when the head fades out
    const sel = selected !== null && screenOf(selected, s);
    if (sel) selectRing.style.transform = `translate(${s.x}px, ${s.y}px)`;
    selectRing.classList.toggle('on', !!sel);

    // No hover while dragging the map
    if (!pointer.inside || (press && press.moved)) { hovered = null; show(false); return; }
    const reach = CONFIG.hoverRadius;
    let best = reach * reach;
    let bx = 0;
    let by = 0;
    hovered = null;
    const [from, to] = heads.range;
    for (let i = from; i < to; i++) {
      const tr = tracks[i];
      // Only aircraft still flying their track, not heads lingering after the last fix
      if (t < tr.tStart || t > tr.tEnd || !screenOf(i, s)) continue;
      const d2 = (s.x - pointer.x) ** 2 + (s.y - pointer.y) ** 2;
      if (d2 < best) { best = d2; hovered = i; bx = s.x; by = s.y; }
    }
    if (hovered !== null) ring.style.transform = `translate(${bx}px, ${by}px)`;
    show(hovered !== null);
  }

  return {
    update,
    refresh,
    setSelected(i) { selected = i; },
    get hovered() { return hovered; },
  };
}
