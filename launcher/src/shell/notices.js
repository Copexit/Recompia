// Dismissible Overview notices. Replaces startup popups so nothing blocks the player on launch.
import { t } from '../i18n.js';
import { button, esc, icon, iconButton } from '../ui/index.js';

const dismissed = new Set();       // notice ids dismissed in this session
const extra = new Map();           // gameId -> Map<noticeId, notice>
const listeners = new Set();

function notify() {
  for (const fn of [...listeners]) fn();
}

export function onNoticesChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Raises a dynamic notice for `gameId` (or updates an existing one with the same id). */
export function raiseNotice(gameId, notice) {
  if (!notice?.id) return;
  dismissed.delete(notice.id);
  if (!extra.has(gameId)) extra.set(gameId, new Map());
  extra.get(gameId).set(notice.id, notice);
  notify();
}

/** Dismisses a notice by id, running its optional persistent `onDismiss` callback. */
export function dismissNotice(id, onDismiss = null) {
  dismissed.add(id);
  for (const map of extra.values()) map.delete(id);
  if (typeof onDismiss === 'function') {
    try { onDismiss(); } catch (e) { console.warn('notice dismiss', e); }
  }
  notify();
}

/** Returns all active (non-dismissed) notices for `game` in `state`. */
export function getNotices(game, state, ctx) {
  const fromGame = typeof game?.notices === 'function' ? game.notices(state, ctx) : [];
  const fromExtra = extra.has(game?.id) ? [...extra.get(game.id).values()] : [];
  const seen = new Set();
  const list = [];
  for (const n of [...fromGame, ...fromExtra]) {
    if (!n?.id || dismissed.has(n.id) || seen.has(n.id)) continue;
    seen.add(n.id);
    list.push(n);
  }
  return list;
}

/** Renders the notices list markup. Clicks are handled via `[data-notice-act]` and `[data-notice-dismiss]`. */
export function renderNoticesHtml(notices) {
  if (!notices.length) return '';
  return `<div class="notices" aria-label="${esc(t('Notices'))}">${notices.map((n) => `
    <div class="notice" data-notice-id="${esc(n.id)}">
      <span class="notice-icon">${icon(n.icon || 'info')}</span>
      <span class="notice-text">${esc(n.text)}</span>
      <span class="notice-actions">
        ${n.actionLabel ? button(n.actionLabel, { variant: 'sm', attrs: { 'data-notice-act': n.id } }) : ''}
        ${iconButton('x', t('Dismiss'), { variant: 'quiet', attrs: { 'data-notice-dismiss': n.id } })}
      </span>
    </div>`).join('')}</div>`;
}
