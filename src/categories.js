import { COPY } from './strings.js';

// Aircraft categories from the ICAO type class in meta.aircraft (e.g. L2J): kind (L land,
// A amphibian, S sea, H helicopter, G gyroplane, T tiltrotor, B airship), engine count, engine
// type (P piston, T turboprop, J jet, E electric).

// Colour groups for the head points and the legend, in legend order. Colours are
// CONFIG.categoryColors[key], labels COPY.categoryGroups[key].
export const CATEGORY_GROUPS = ['singleProp', 'multiProp', 'turboprop', 'jet', 'helicopter', 'other'];

export function groupOf(code) {
  if (!code || code.length < 3) return 'other';
  const [kind, count, power] = code;
  if (kind === 'H') return 'helicopter';
  if (kind !== 'L' && kind !== 'A' && kind !== 'S') return 'other';   // gyroplanes, airships, ...
  if (power === 'J') return 'jet';
  if (power === 'T') return 'turboprop';
  if (power === 'P' || power === 'E') return count === '1' ? 'singleProp' : 'multiProp';
  return 'other';                                                       // gliders, unknown
}

// Panel text: "Twin-engine jet", "Single-engine propeller amphibian", "Twin-engine
// helicopter". '' when there's nothing useful to say (gliders, unknown types).
export function categoryText(code) {
  const C = COPY.category;
  if (!code || code.length < 3) return '';
  const [kind, count, power] = code;
  if (kind === 'B') return C.airship;
  if (kind === 'G') return C.gyroplane;
  if (kind === 'T') return C.tiltrotor;
  const engines = C.engines[count];
  if (!engines) return '';
  if (kind === 'H') return `${engines} ${C.helicopter}`;
  const base = C.power[power] ? `${engines} ${C.power[power]}` : '';
  if (!base) return '';
  if (kind === 'A') return `${base} ${C.amphibian}`;
  if (kind === 'S') return `${base} ${C.seaplane}`;
  return base;
}
