import { CONFIG } from './config.js';
import { COPY } from './strings.js';

const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const ICON_MINUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11h12v2H6z"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 6h2v5h5v2h-5v5h-2v-5H6v-2h5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';

// Playback state + the scrubber bar along the bottom of the screen.
// onSeek(t) runs when the user moves the playhead (scrub, arrow keys, replay from the end),
// not as playback advances.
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
