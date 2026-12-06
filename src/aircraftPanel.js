import { CONFIG } from './config.js';
import { COPY } from './strings.js';
import { categoryText, groupOf } from './categories.js';

// Details of the aircraft clicked in the scene (top left), styled like an open row of the
// aerial-firefighting aircraft list: tail number in a tinted heading, then type, category
// (engines and jet / propeller / helicopter) and owner / operator (each only when known), and
// live altitude, ground speed and heading at the playback time. Values come from the track itself (flights.bin), so they match what's drawn.
//
// The panel follows the airframe, not one flight: at each moment it shows the aircraft's
// flight in progress, or between flights the last one flown (values frozen at its end; before
// the first, that flight's start). While no flight is in progress altitude, speed and heading
// show a dash, and the panel dims (.ap-idle: half saturation, 70% opacity; the fade is a CSS
// transition) until the aircraft flies again. The
// colour is the aircraft's category colour (CONFIG.categoryColors, as on its trail), or the
// accent colour when the scene isn't coloured by category.
// onTrack(i) reports the track shown, so the selection ring can move to it.

const ICON_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"/></svg>';

const M_TO_FT = 3.28084;
const MPS_TO_KT = 1.943844;
const SPEED_WINDOW = 30;            // s of track averaged for ground speed
const HEADING_WINDOW = 10;          // s of track for the heading
const MIN_HEADING_SPEED = 1.5;      // m/s — slower than this (parked, holding) shows no heading
const REFRESH_MS = 250;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createAircraftPanel(root, { traces, tracks, aircraft, fieldElevationFt, onClose, onTrack }) {
  // Each airframe's tracks, in start order (tracks are sorted by start time)
  const flightsOf = new Map();
  tracks.forEach((tr, i) => {
    if (!flightsOf.has(tr.a)) flightsOf.set(tr.a, []);
    flightsOf.get(tr.a).push(i);
  });

  root.innerHTML = `
    <div class="ap-head">
      <h2 class="ap-tail" id="ap-tail"></h2>
      <button class="ap-close" type="button" aria-label="${escapeHtml(COPY.closeLabel)}"
        title="${escapeHtml(COPY.closeLabel)}">${ICON_CLOSE}</button>
    </div>
    <div class="ap-details">
      <p class="ap-type-row"><span>${escapeHtml(COPY.aircraftType)}</span> <b class="ap-type"></b></p>
      <p class="ap-category-row"><span>${escapeHtml(COPY.aircraftCategory)}</span> <b class="ap-category"></b></p>
      <p class="ap-owner-row"><span>${escapeHtml(COPY.aircraftOperator)}</span> <b class="ap-owner"></b></p>
      <div class="ap-stats">
        <p><span>${escapeHtml(COPY.aircraftAltitude)}</span> <b class="ap-alt"></b></p>
        <p><span>${escapeHtml(COPY.aircraftSpeed)}</span> <b class="ap-speed"></b></p>
        <p><span>${escapeHtml(COPY.aircraftHeading)}</span> <b class="ap-heading"></b></p>
      </div>
    </div>
  `;
  root.setAttribute('aria-labelledby', 'ap-tail');
  root.hidden = true;
  const el = (sel) => root.querySelector(sel);
  const tailEl = el('.ap-tail');
  const typeRow = el('.ap-type-row');
  const ownerRow = el('.ap-owner-row');
  const categoryRow = el('.ap-category-row');
  const categoryEl = el('.ap-category');
  const typeEl = el('.ap-type');
  const ownerEl = el('.ap-owner');
  const altEl = el('.ap-alt');
  const speedEl = el('.ap-speed');
  const headingEl = el('.ap-heading');

  let plane = null;                 // index into aircraft
  let track = null;                 // index into tracks: the flight shown
  let idle = false;
  let time = 0;
  let last = 0;

  // Index of the last fix with time <= t within a track
  function search(tr, t) {
    let lo = tr.start;
    let hi = tr.start + tr.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (traces[mid * 4 + 3] <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  // Interpolated position (y in metres above the field, before vertical exaggeration),
  // clamped to the track's ends
  function positionAt(tr, t, out) {
    t = Math.min(Math.max(t, tr.tStart), tr.tEnd);
    const j = search(tr, t);
    const o = j * 4;
    if (j < tr.start + tr.count - 1 && t > traces[o + 3]) {
      const t0 = traces[o + 3];
      const t1 = traces[o + 7];
      const f = t1 > t0 ? Math.min((t - t0) / (t1 - t0), 1) : 0;
      out.x = traces[o] + (traces[o + 4] - traces[o]) * f;
      out.y = traces[o + 1] + (traces[o + 5] - traces[o + 1]) * f;
      out.z = traces[o + 2] + (traces[o + 6] - traces[o + 2]) * f;
    } else {
      out.x = traces[o]; out.y = traces[o + 1]; out.z = traces[o + 2];
    }
    return out;
  }
  const pa = { x: 0, y: 0, z: 0 };
  const pb = { x: 0, y: 0, z: 0 };
  // Ground speed (m/s) and heading (degrees from north, or null) over a window ending at t
  function motion(tr, t, window) {
    const t1 = Math.min(Math.max(t, tr.tStart), tr.tEnd);
    const t0 = Math.max(tr.tStart, t1 - window);
    if (t1 - t0 < 1) return { speed: 0, heading: null };
    positionAt(tr, t0, pa);
    positionAt(tr, t1, pb);
    const dx = pb.x - pa.x;
    const dn = pa.z - pb.z;          // north is -z
    const speed = Math.hypot(dx, dn) / (t1 - t0);
    const heading = speed < MIN_HEADING_SPEED ? null : (Math.atan2(dx, dn) * 180 / Math.PI + 360) % 360;
    return { speed, heading };
  }

  // The flight to show at time t: the one in progress, else the latest started, else the first
  function pickTrack(t) {
    const ids = flightsOf.get(plane);
    let best = ids[0];
    for (const i of ids) {
      if (tracks[i].tStart > t) break;
      best = i;
      if (t <= tracks[i].tEnd) return { i, active: true };
    }
    return { i: best, active: false };
  }

  const num = (v) => Math.round(v).toLocaleString(CONFIG.locale);
  // Category colour for the panel tint (--ap-cat; the CSS falls back to the accent)
  function applyColour() {
    const cat = CONFIG.colorByCategory ? CONFIG.categoryColors[groupOf(aircraft[plane]?.[3])] : null;
    if (cat) root.style.setProperty('--ap-cat', cat);
    else root.style.removeProperty('--ap-cat');
  }

  function refreshValues() {
    if (plane === null) return;
    applyColour();                  // also picks up colour edits
    const pick = pickTrack(time);
    if (pick.i !== track) { track = pick.i; onTrack?.(track); }
    if (pick.active === idle) { idle = !pick.active; root.classList.toggle('ap-idle', idle); }
    if (idle) {
      altEl.textContent = speedEl.textContent = headingEl.textContent = '–';
      return;
    }
    const tr = tracks[track];
    positionAt(tr, time, pa);
    altEl.textContent = `${num(pa.y * M_TO_FT + fieldElevationFt)}ft`;
    speedEl.textContent = `${num(motion(tr, time, SPEED_WINDOW).speed * MPS_TO_KT)}kt`;
    const { heading } = motion(tr, time, HEADING_WINDOW);
    headingEl.textContent = heading === null ? '–' : `${String(Math.round(heading) % 360).padStart(3, '0')}°`;
  }

  function close() {
    if (plane === null) return;
    plane = null;
    track = null;
    root.hidden = true;
    onClose?.();
  }
  el('.ap-close').addEventListener('click', close);
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  return {
    // Open on the aircraft that flew track i
    open(i) {
      plane = tracks[i].a;
      track = i;
      const [tail, type, owner, cls] = aircraft[plane] ?? ['', '', '', ''];
      const category = categoryText(cls);
      categoryEl.textContent = category;
      categoryRow.hidden = !category;
      tailEl.textContent = tail;
      typeEl.textContent = type;
      ownerEl.textContent = owner;
      typeRow.hidden = !type;
      ownerRow.hidden = !owner;
      root.hidden = false;
      root.classList.remove('ap-enter');
      // A newly opened aircraft takes its colour (or grey) at once; only changes while it's
      // open fade
      root.style.transition = 'none';
      refreshValues();
      void root.offsetWidth;                       // apply the colour, and restart the slide-in
      root.style.transition = '';
      root.classList.add('ap-enter');
    },
    close,
    // Called every frame; the DOM is only touched a few times a second
    update(t) {
      time = t;
      const now = performance.now();
      if (plane === null || now - last < REFRESH_MS) return;
      last = now;
      refreshValues();
    },
    get track() { return track; },
    get plane() { return plane; },     // index into aircraft, or null when closed
  };
}
