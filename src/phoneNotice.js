import { CONFIG } from './config.js';
import { COPY } from './strings.js';

// On a phone, a notice that the app is made for bigger screens, shown at once (while the data
// loads). It's a phone when the main pointer is a finger and the screen
// is narrower than CONFIG.phoneMaxWidth, or shorter than CONFIG.phoneMaxHeight (a phone held
// sideways); tablets are bigger both ways. The user can carry on anyway.
// `closed` resolves when the notice is closed, or at once when it isn't shown, so the info
// window can wait for it.

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function isPhone() {
  return matchMedia(
    `(pointer: coarse) and (max-width: ${CONFIG.phoneMaxWidth}px), ` +
    `(pointer: coarse) and (max-height: ${CONFIG.phoneMaxHeight}px)`,
  ).matches;
}

export function showPhoneNotice(dialog) {
  if (!isPhone()) return { closed: Promise.resolve() };
  dialog.innerHTML = `
    <h2 class="info-title" id="phone-notice-title">${escapeHtml(COPY.phoneNoticeTitle)}</h2>
    <p class="info-context">${escapeHtml(COPY.phoneNoticeMessage)}</p>
    <form method="dialog" class="info-actions">
      <button class="info-close" type="submit">${escapeHtml(COPY.phoneNoticeContinue)}</button>
    </form>
  `;
  dialog.setAttribute('aria-labelledby', 'phone-notice-title');
  const closed = new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  dialog.showModal();
  return { closed };
}
