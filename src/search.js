import { COPY } from './strings.js';

// Aircraft search (top left): a combobox listing the aircraft whose tail number or type
// matches what's typed, ignoring case, spaces and punctuation. Tail numbers that start with it
// come first, then tails that contain it (each shortest first), then aircraft whose type
// contains it (by tail). One aircraft is picked at a time. Arrow keys move through the list, Enter
// or a click picks, Escape clears. onPick(a) gets the index into meta.aircraft.

const ICON_SEARCH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3.5a6.5 6.5 0 0 1 5.2 10.4l4.9 4.9-1.4 1.4-4.9-4.9A6.5 6.5 0 1 1 10 3.5zm0 2a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z"/></svg>';
const MAX_RESULTS = 50;              // the list scrolls; a type search can match thousands

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createSearch(root, { aircraft, hasFlights, onPick }) {
  root.innerHTML = `
    ${ICON_SEARCH}
    <input class="search-input" type="search" role="combobox" autocomplete="off" spellcheck="false"
      aria-autocomplete="list" aria-expanded="false" aria-controls="search-list">
    <ul class="search-list" id="search-list" role="listbox" hidden></ul>
  `;
  const input = root.querySelector('.search-input');
  const list = root.querySelector('.search-list');

  // Searchable aircraft: [index, normalised tail, normalised type]
  const index = [];
  aircraft.forEach((a, i) => { if (a?.[0] && hasFlights(i)) index.push([i, norm(a[0]), norm(a[1] ?? '')]); });

  let results = [];
  let active = -1;

  function applyCopy() {
    input.placeholder = COPY.searchPlaceholder;
    input.setAttribute('aria-label', COPY.searchLabel);
  }

  function find(q) {
    const key = norm(q);
    if (!key) return [];
    const starts = [];
    const within = [];
    const byType = [];
    for (const [i, tail, type] of index) {
      const at = tail.indexOf(key);
      if (at === 0) starts.push(i);
      else if (at > 0) within.push(i);
      else if (type.includes(key)) byType.push(i);
    }
    const byTail = (a, b) => aircraft[a][0].localeCompare(aircraft[b][0]);
    const order = (a, b) => aircraft[a][0].length - aircraft[b][0].length || byTail(a, b);
    return [...starts.sort(order), ...within.sort(order), ...byType.sort(byTail)].slice(0, MAX_RESULTS);
  }

  function render() {
    const open = input.value.trim() !== '';
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    if (!open) { input.removeAttribute('aria-activedescendant'); return; }
    list.innerHTML = results.length
      ? results.map((a, k) => `
          <li id="search-opt-${k}" role="option" data-k="${k}" aria-selected="${k === active}">
            <b>${escapeHtml(aircraft[a][0])}</b><span>${escapeHtml(aircraft[a][1])}</span>
          </li>`).join('')
      : `<li class="search-empty" aria-disabled="true">${escapeHtml(COPY.searchNoResults)}</li>`;
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `search-opt-${active}`);
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function pick(k) {
    const a = results[k];
    if (a === undefined) return;
    input.value = aircraft[a][0];
    results = [];
    active = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    onPick(a);
  }

  input.addEventListener('input', () => {
    results = find(input.value);
    active = results.length ? 0 : -1;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      if (input.value) { e.preventDefault(); input.value = ''; results = []; render(); }
      else input.blur();
    }
  });
  // Pointerdown, so the pick happens before the input loses focus
  list.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('li[data-k]');
    if (!li) return;
    e.preventDefault();
    pick(Number(li.dataset.k));
  });
  input.addEventListener('focus', () => { if (input.value) { results = find(input.value); render(); } });
  input.addEventListener('blur', () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); });

  applyCopy();
  return { applyCopy, clear() { input.value = ''; results = []; render(); } };
}
