// Shows the notices of NOTICES.md (remote-notices-model.js) at the top of Games, a game's Overview and Link Play.
// Read at start from the last copy on this PC, then from GitHub, and again every ten minutes while the launcher is open.
import '../style/remote-notices.css';
import { api } from '../api.js';
import { language, t } from '../i18n.js';
import { saveLogs } from '../log-bundle.js';
import { render } from '../markdown.js';
import { parseNotices, placesOf, visibleNotices } from '../remote-notices-model.js';
import { DISCORD_URL, REPORT_URL } from '../launcher-settings-model.js';
import { store } from '../store.js';
import { button, errText, esc, icon, iconButton, patchHtml, toast } from '../ui/index.js';

const CLOSED_KEY = 'dittobyte.closedNotices';
const EVERY_MS = 10 * 60 * 1000;
const ICONS = { info: 'info', warning: 'triangle-alert', important: 'circle-alert' };

let notices = [];
let source = null;
let changed = () => {};

function closedKeys() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(CLOSED_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function close(key) {
  try {
    globalThis.localStorage?.setItem(CLOSED_KEY, JSON.stringify([...closedKeys().filter((k) => k !== key), key].slice(-100)));
  } catch { /* closed until the next start is not kept either; nothing to do */ }
  changed();
}

async function load(refresh) {
  try {
    const text = await api.remoteNotices({ refresh });
    if (typeof text !== 'string' || !text || text === source) return;
    source = text;
    const parsed = parseNotices(text);
    for (const p of parsed.problems) console.warn('NOTICES.md', p);
    notices = parsed.notices;
    changed();
  } catch (e) {
    console.warn('remote_notices', e);
  }
}

/** Starts reading. `onChange` draws the shown page again. */
export function startRemoteNotices(onChange) {
  changed = onChange;
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches?.('.rn a[data-url]')) e.target.click();
  });
  load(false).then(() => load(true));
  setInterval(() => load(true), EVERY_MS);
  globalThis.window?.addEventListener?.('online', () => load(true));
}

const BUTTONS = {
  logs: () => button(t('Save logs'), { variant: 'sm', icon: 'file-archive', attrs: { 'data-rn': 'logs' } }),
  report: () => button(t('Report a problem'), { variant: 'sm', icon: 'external-link', attrs: { 'data-rn': 'report' } }),
  discord: () => button(t('Join Discord'), { variant: 'sm', icon: 'external-link', attrs: { 'data-rn': 'discord' } }),
};

function noticeHtml(n) {
  return `<div class="rn rn-${n.kind}" role="${n.kind === 'important' ? 'alert' : 'status'}">
    ${icon(ICONS[n.kind])}
    <div class="rn-text">
      <strong>${esc(n.title)}</strong>
      ${n.body ? `<div class="md">${render(n.body)}</div>` : ''}
      ${n.buttons.length ? `<div class="acts">${n.buttons.map((b) => BUTTONS[b]()).join('')}</div>` : ''}
    </div>
    ${n.close ? iconButton('x', t('Dismiss'), { variant: 'quiet', attrs: { 'data-rn': 'close', 'data-rn-key': n.key } }) : ''}
  </div>`;
}

/** Fills `slot` with the notices of the shown page. */
export function drawRemoteNotices(slot, route, mode) {
  if (!slot) return;
  const list = visibleNotices(notices, {
    places: placesOf(route, mode), version: store.state.app?.version || '', language, today: new Date().toISOString().slice(0, 10), closed: closedKeys(),
  });
  patchHtml(slot, list.map(noticeHtml).join(''));
  slot.hidden = !list.length;
}

function openLink(url) {
  api.openLink({ url }).catch((e) => toast(errText(e), 'error'));
}

function onClick(e) {
  const link = e.target.closest?.('.rn a[data-url]');
  if (link) return openLink(link.dataset.url);
  const btn = e.target.closest?.('[data-rn]');
  switch (btn?.dataset.rn) {
    case 'close': return close(btn.dataset.rnKey);
    case 'logs': return saveLogs();
    case 'report': return openLink(REPORT_URL);
    case 'discord': return openLink(DISCORD_URL);
  }
}
