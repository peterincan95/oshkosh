import { CONFIG } from './config.js';
import { COPY } from './strings.js';
import { CATEGORY_GROUPS } from './categories.js';

// Legend of the aircraft category colours (top right, under the buttons), opened and closed by
// the legend button beside the info button. Swatches are glowing dots like the head points.
// refresh() re-reads the colours and labels; the legend and its button are hidden while the
// heads aren't coloured by category.

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createLegend(root, button) {
  let open = CONFIG.legendOpen;

  function render() {
    root.innerHTML = `
      <h2 class="lg-title" id="lg-title">${escapeHtml(COPY.legendTitle)}</h2>
      <ul class="lg-items" aria-labelledby="lg-title">
        ${CATEGORY_GROUPS.map((key) => `
          <li style="--swatch:${CONFIG.categoryColors[key]}"><span class="lg-swatch" aria-hidden="true"></span>${escapeHtml(COPY.categoryGroups[key])}</li>`).join('')}
      </ul>
    `;
  }

  function apply() {
    const enabled = CONFIG.colorByCategory;
    button.hidden = !enabled;
    root.hidden = !(enabled && open);
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('on', open);
  }

  button.setAttribute('aria-controls', root.id);
  button.addEventListener('click', () => { open = !open; apply(); });

  function refresh() {
    button.setAttribute('aria-label', COPY.legendLabel);
    button.title = COPY.legendLabel;
    render();
    apply();
  }
  refresh();

  return { refresh, get isOpen() { return open; } };
}
