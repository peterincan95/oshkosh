import { COPY } from './strings.js';

// Info window: opens on load with a line or two of context and how to use the app; the info
// button (top right, beside the zoom-to-event button) opens it again. A native modal <dialog>, so
// focus stays inside it and Escape closes it. onClose runs each time it closes.

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createInfo(dialog, button, { onClose } = {}) {
  dialog.innerHTML = `
    <h2 class="info-title" id="info-title">${escapeHtml(COPY.infoTitle)}</h2>
    <p class="info-context">${escapeHtml(COPY.infoContext)}</p>
    <ul class="info-steps">
      ${COPY.infoSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
    </ul>
    <form method="dialog" class="info-actions">
      <button class="info-close" type="submit">${escapeHtml(COPY.infoClose)}</button>
    </form>
  `;
  dialog.setAttribute('aria-labelledby', 'info-title');
  // A click on the backdrop (outside the box) closes it too
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => onClose?.());

  button.setAttribute('aria-label', COPY.infoLabel);
  button.title = COPY.infoLabel;
  button.addEventListener('click', () => dialog.showModal());

  return {
    open() { dialog.showModal(); },
    get isOpen() { return dialog.open; },
  };
}
