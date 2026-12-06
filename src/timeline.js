import { CONFIG } from './config.js';
import { COPY } from './strings.js';
import { sunPosition } from './daylight.js';

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const ICON_MINUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h12v2H6z"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6h2v5h5v2h-5v5h-2v-5H6v-2h5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';

// Playback state + the scrubber bar along the bottom of the screen.
// onSeek(t) runs when the user moves the playhead (scrub, arrow keys, replay from the end),
// not as playback advances.
// The bar is shaded darker at night (sun below the horizon at the airport), and
// setFlights() marks the selected aircraft's flights on it in its colour. The range input
// sits on top, transparent, so dragging anywhere on the bar scrubs; the playhead (.tl-head)
// is drawn separately. Everything on the bar is placed on the same scale as the input's
// thumb: inset by half the thumb (--thumb) at each end.
export function createTimeline(root, { duration, startTime, onSeek }) {
  const start = new Date(startTime);
  // Wall-clock time at the airshow, whatever the viewer's time zone
  const fmt = new Intl.DateTimeFormat(CONFIG.locale, {
    timeZone: CONFIG.timeZone, year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const parts = (t) => Object.fromEntries(
    fmt.formatToParts(new Date(start.getTime() + t * 1000)).map((p) => [p.type, p.value]));
  // "7:30AM", "Jul 15, 7:30AM" (playhead: the data spans days) and "Jul 15 2026, 7:30AM"
  const clock = (t) => { const p = parts(t); return `${p.hour}:${p.minute}${p.dayPeriod}`; };
  const dayClock = (t) => { const p = parts(t); return `${p.month} ${p.day}, ${clock(t)}`; };
  const stamp = (t) => { const p = parts(t); return `${p.month} ${p.day} ${p.year}, ${clock(t)}`; };

  root.innerHTML = `
    <button class="tl-btn tl-play" type="button"></button>
    <span class="tl-time tl-start">${stamp(0)}</span>
    <div class="tl-track">
      <div class="tl-bar" aria-hidden="true">
        <div class="tl-lane"><div class="tl-nights"></div><div class="tl-flights"></div></div>
      </div>
      <div class="tl-head" aria-hidden="true"></div>
      <input class="tl-range" type="range" min="0" max="${duration}" step="any" value="0">
      <output class="tl-now" aria-hidden="true"></output>
    </div>
    <span class="tl-time tl-end">${stamp(duration)}</span>
    <div class="tl-speeds">
      <button class="tl-btn tl-step tl-slower" type="button">${ICON_MINUS}</button>
      <output class="tl-speed"></output>
      <button class="tl-btn tl-step tl-faster" type="button">${ICON_PLUS}</button>
    </div>
  `;

  const playBtn = root.querySelector('.tl-play');
  const speedOut = root.querySelector('.tl-speed');
  const range = root.querySelector('.tl-range');
  const nowLabel = root.querySelector('.tl-now');
  range.setAttribute('aria-label', COPY.timelineLabel);
  speedOut.setAttribute('aria-label', COPY.speedLabel);
  const slowerBtn = root.querySelector('.tl-slower');
  const fasterBtn = root.querySelector('.tl-faster');
  slowerBtn.setAttribute('aria-label', COPY.slowerLabel);
  fasterBtn.setAttribute('aria-label', COPY.fasterLabel);

  // Night: where the sun's upper edge is below the horizon (-0.833° allows for refraction),
  // sampled every few minutes
  const nightsEl = root.querySelector('.tl-nights');
  const flightsEl = root.querySelector('.tl-flights');
  const pct = (t) => `${(t / duration) * 100}%`;
  const span = (cls, t0, t1) => `<i class="${cls}" style="left:${pct(t0)};width:${pct(t1 - t0)}"></i>`;
  // Nights are widened by --night-blur at each side, where they fade out (see the CSS); one
  // that starts or ends with the data runs past the bar's end far enough that its fade is
  // hidden, so it's fully dark right to the end
  const nightSpan = (t0, t1) => {
    const left = t0 <= 0 ? 'calc(var(--thumb) / -2 - 2 * var(--night-blur))' : `calc(${pct(t0)} - var(--night-blur))`;
    const right = t1 >= duration ? 'calc(var(--thumb) / -2 - 2 * var(--night-blur))'
      : `calc(${100 - (t1 / duration) * 100}% - var(--night-blur))`;
    return `<i class="tl-night" style="left:${left};right:${right}"></i>`;
  };
  {
    const STEP = 120;
    let html = '';
    let from = null;
    for (let t = 0; t <= duration + STEP; t += STEP) {
      const tt = Math.min(t, duration);
      const night = sunPosition(new Date(start.getTime() + tt * 1000), CONFIG.sceneLatitude, CONFIG.sceneLongitude)
        .elevation * 180 / Math.PI < -0.833;
      if (night && from === null) from = tt;
      if ((!night || tt >= duration) && from !== null) { html += nightSpan(from, tt); from = null; }
      if (tt >= duration) break;
    }
    nightsEl.innerHTML = html;
  }

  const state = {
    time: 0,
    playing: false,
    speed: CONFIG.defaultSpeed,
  };

  function renderPlay() {
    playBtn.innerHTML = state.playing ? ICON_PAUSE : ICON_PLAY;
    playBtn.setAttribute('aria-label', state.playing ? COPY.pauseLabel : COPY.playLabel);
  }
  function renderSpeed() {
    speedOut.textContent = `${state.speed}×`;
    const i = CONFIG.speeds.indexOf(state.speed);
    slowerBtn.disabled = i <= 0;
    fasterBtn.disabled = i >= CONFIG.speeds.length - 1;
  }
  // Step through CONFIG.speeds, stopping at either end
  function stepSpeed(d) {
    const i = CONFIG.speeds.indexOf(state.speed);
    state.speed = CONFIG.speeds[Math.min(Math.max(i + d, 0), CONFIG.speeds.length - 1)];
    renderSpeed();
  }
  slowerBtn.addEventListener('click', () => stepSpeed(-1));
  fasterBtn.addEventListener('click', () => stepSpeed(1));
  function renderTime() {
    range.value = state.time;
    root.style.setProperty('--progress', state.time / duration);
    nowLabel.textContent = dayClock(state.time);
    range.setAttribute('aria-valuetext', stamp(state.time));
  }

  function setTime(t) {
    state.time = Math.min(Math.max(t, 0), duration);
    renderTime();
  }
  function seek(t) {
    setTime(t);
    onSeek?.(state.time);
  }
  function setPlaying(p) {
    if (p && state.time >= duration) seek(0);
    state.playing = p;
    renderPlay();
  }

  playBtn.addEventListener('click', () => setPlaying(!state.playing));

  // The time bubble above the playhead can be dragged too. Keep the grab point under the
  // pointer, and map onto the input's scale (inset by half its thumb at each end).
  let grab = null;
  const timeAt = (clientX) => {
    const r = range.getBoundingClientRect();
    const thumb = parseFloat(getComputedStyle(range.parentElement).getPropertyValue('--thumb')) || 0;
    return ((clientX - r.left - thumb / 2) / (r.width - thumb)) * duration;
  };
  nowLabel.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    nowLabel.setPointerCapture(e.pointerId);
    grab = timeAt(e.clientX) - state.time;
    nowLabel.classList.add('dragging');
  });
  nowLabel.addEventListener('pointermove', (e) => {
    if (grab !== null) seek(timeAt(e.clientX) - grab);
  });
  const release = () => { grab = null; nowLabel.classList.remove('dragging'); };
  nowLabel.addEventListener('pointerup', release);
  nowLabel.addEventListener('pointercancel', release);
  range.addEventListener('input', () => seek(parseFloat(range.value)));

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target !== range) return;
    if (document.querySelector('dialog[open]')) return;     // keys belong to the open window
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.code === 'ArrowLeft' && e.target !== range) {
      seek(state.time - CONFIG.keyboardStep);
    } else if (e.code === 'ArrowRight' && e.target !== range) {
      seek(state.time + CONFIG.keyboardStep);
    }
  });

  renderPlay();
  renderSpeed();
  renderTime();

  return {
    state,
    setPlaying,
    // Mark flights on the bar: [[tStart, tEnd], …] in data seconds, in a CSS colour; an empty
    // list clears them
    setFlights(spans, colour) {
      flightsEl.innerHTML = spans.map(([a, b]) => span('tl-flight', a, b)).join('');
      if (colour) root.style.setProperty('--tl-flight', colour);
      else root.style.removeProperty('--tl-flight');     // the CSS falls back to the accent
    },
    // Advance by wall-clock seconds; returns current data time
    tick(dt) {
      if (state.playing) {
        setTime(state.time + dt * state.speed);
        if (state.time >= duration) setPlaying(false);
      }
      return state.time;
    },
  };
}
