// Behaviour tests for Find anything (Ctrl+K / topbar search) and Activity (topbar panel).
// Exercises real shell/find.js, shell/activity.js, shell/topbar.js, shell/router.js, store.js and game descriptors.
// Run: node scripts/test-find-activity-page.mjs   (from launcher/)
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';

const LOADER_SRC = `
const ASSET_RE = /\\.(css|png|webp|svg|jpe?g|gif|ico|woff2?)(\\?.*)?$/i;
export async function resolve(specifier, context, nextResolve) {
  if (ASSET_RE.test(specifier)) return { url: 'stub-asset:///' + encodeURIComponent(specifier), shortCircuit: true };
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.startsWith('stub-asset:///') || ASSET_RE.test(url)) return { format: 'module', shortCircuit: true, source: 'export default "stub.png";' };
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(LOADER_SRC)}`);

// ---- Minimal DOM shim ----
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function splitTopLevel(str, sep) {
  const out = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (depth === 0 && c === sep) { out.push(str.slice(start, i)); start = i + 1; }
  }
  out.push(str.slice(start));
  return out;
}

function matchSimple(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let s = sel.trim();
  if (!s || s === '*') return true;
  for (const m of s.matchAll(/:not\(([^)]+)\)/g)) if (matchSimple(el, m[1])) return false;
  s = s.replace(/:not\(([^)]+)\)/g, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root|focus)/g, '');
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, op, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare ?? '';
    const has = el.hasAttribute(name);
    if (!op) { if (!has) return false; continue; }
    if (!has) return false;
    const got = el.getAttribute(name) ?? '';
    if (op === '=' && got !== val) return false;
    if (op === '^=' && !got.startsWith(val)) return false;
    if (op === '$=' && !got.endsWith(val)) return false;
    if (op === '*=' && !got.includes(val)) return false;
  }
  s = s.replace(attrRe, '');
  for (const p of (s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || [])) {
    if (p[0] === '#') { if (el.id !== p.slice(1)) return false; }
    else if (p[0] === '.') { if (!el.classList.contains(p.slice(1))) return false; }
    else if (el.tagName.toLowerCase() !== p.toLowerCase()) return false;
  }
  return true;
}

function matchSelector(el, selector) {
  for (const raw of splitTopLevel(selector, ',')) {
    const s = raw.trim();
    if (!s) continue;
    const tokens = [];
    let buf = '', depth = 0, quote = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) { buf += c; if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; buf += c; continue; }
      if (c === '[' || c === '(') { depth++; buf += c; continue; }
      if (c === ']' || c === ')') { depth--; buf += c; continue; }
      if (depth === 0 && (c === '>' || /\s/.test(c))) {
        if (buf) { tokens.push(buf); buf = ''; }
        if (c === '>') tokens.push('>');
      } else buf += c;
    }
    if (buf) tokens.push(buf);
    if (!tokens.length) continue;
    let idx = tokens.length - 1;
    if (!matchSimple(el, tokens[idx--])) continue;
    let cur = el, ok = true;
    while (idx >= 0) {
      let direct = false;
      if (tokens[idx] === '>') { direct = true; idx--; }
      const target = tokens[idx--];
      if (direct) { cur = cur.parentNode; if (!cur || !matchSimple(cur, target)) { ok = false; break; } }
      else { let p = cur.parentNode; while (p && !matchSimple(p, target)) p = p.parentNode; if (!p) { ok = false; break; } cur = p; }
    }
    if (ok) return true;
  }
  return false;
}

class FakeNode {
  constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(n); }
  remove() { this.parentNode?.removeChild(this); }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(type, fn) { const s = this._listeners.get(type) ?? new Set(); s.add(fn); this._listeners.set(type, s); }
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
  dispatchEvent(ev) {
    ev.target ??= this;
    const path = [];
    for (let n = this; n; n = n.parentNode) path.push(n);
    for (const node of path) {
      ev.currentTarget = node;
      for (const fn of [...(node._listeners.get(ev.type) ?? [])]) fn.call(node, ev);
      if (!ev.bubbles || ev._stop) break;
    }
    return !ev.defaultPrevented;
  }
}

class FakeText extends FakeNode {
  constructor(text) { super(3); this.nodeValue = String(text); }
  get textContent() { return this.nodeValue; }
  set textContent(v) { this.nodeValue = String(v); }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.style = { setProperty() {}, removeProperty() {} };
    this._value = '';
    this.scrollTop = 0;
    this.returnValue = '';
    this.classList = {
      _list: () => (this.attrs.get('class') || '').trim().split(/\s+/).filter(Boolean),
      add: (...c) => { const s = new Set(this.classList._list()); c.forEach((x) => s.add(x)); this.attrs.set('class', [...s].join(' ')); },
      remove: (...c) => { const s = new Set(this.classList._list()); c.forEach((x) => s.delete(x)); this.attrs.set('class', [...s].join(' ')); },
      toggle: (c, f) => { const has = this.classList.contains(c); const on = f === undefined ? !has : !!f; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
      contains: (c) => this.classList._list().includes(c),
    };
    this.dataset = new Proxy({}, {
      get: (_, k) => this.attrs.get(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
      set: (_, k, v) => { this.attrs.set(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(v)); return true; },
      deleteProperty: (_, k) => { this.attrs.delete(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`); return true; },
    });
  }
  get id() { return this.attrs.get('id') || ''; }
  set id(v) { this.attrs.set('id', String(v)); }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  get hidden() { return this.attrs.has('hidden'); }
  set hidden(v) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get disabled() { return this.attrs.has('disabled'); }
  set disabled(v) { if (v) this.attrs.set('disabled', ''); else this.attrs.delete('disabled'); }
  get open() { return this.attrs.has('open'); }
  set open(v) { if (v) this.attrs.set('open', ''); else this.attrs.delete('open'); }
  get title() { return this.attrs.get('title') || ''; }
  set title(v) { this.attrs.set('title', String(v)); }
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'value') this._value = String(v);
  }
  removeAttribute(k) { this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new FakeText(v)); }
  set innerHTML(html) { this.replaceChildren(...parseHtml(String(html))); }
  get innerHTML() { return this.childNodes.map((c) => c.textContent).join(''); }
  focus() { globalThis.document.activeElement = this; }
  select() {}
  scrollIntoView() {}
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  }
  showModal() { this.setAttribute('open', ''); }
  close(val = '') {
    this.returnValue = val;
    this.removeAttribute('open');
    this.dispatchEvent(new FakeEvent('close', { bubbles: false }));
  }
}

class FakeEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.bubbles = !!opts.bubbles;
    this.key = opts.key || '';
    this.ctrlKey = !!opts.ctrlKey;
    this.metaKey = !!opts.metaKey;
    this.altKey = !!opts.altKey;
    this.defaultPrevented = false;
    this._stop = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; }
}

function parseHtml(html) {
  const root = new FakeElement('div');
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const tag = m[1].toUpperCase();
      while (stack.length > 1 && stack[stack.length - 1].tagName !== tag) stack.pop();
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const el = new FakeElement(m[2]);
      const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(m[3] || ''))) {
        el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
      }
      top.appendChild(el);
      if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
    } else if (m[5]) {
      top.appendChild(new FakeText(decodeHtml(m[5])));
    }
  }
  return root.childNodes;
}

const memStorage = new Map();
const storage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
};

const docEl = new FakeElement('html');
const body = new FakeElement('body');
const topbarHost = new FakeElement('header');
topbarHost.id = 'topbar';
const toastHost = new FakeElement('div');
toastHost.id = 'toast';
body.appendChild(topbarHost);
body.appendChild(toastHost);
docEl.appendChild(body);

const fakeDocument = new FakeNode(9);
fakeDocument.documentElement = docEl;
fakeDocument.body = body;
fakeDocument.activeElement = body;
fakeDocument.appendChild(docEl);
fakeDocument.createElement = (tag) => new FakeElement(tag);
fakeDocument.getElementById = (id) => fakeDocument.body.querySelector(`#${id}`);
fakeDocument.querySelector = (s) => fakeDocument.body.querySelector(s);
fakeDocument.querySelectorAll = (s) => fakeDocument.body.querySelectorAll(s);

globalThis.document = fakeDocument;
globalThis.window = globalThis;
globalThis.localStorage = storage;
globalThis.sessionStorage = storage;
globalThis.Event = FakeEvent;
globalThis.KeyboardEvent = FakeEvent;
globalThis.CSS = { escape: (s) => String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1') };
globalThis.matchMedia = () => ({ matches: false });
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

// ---- Mock Tauri IPC ----
const invoked = [];
globalThis.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args = {}) => {
    invoked.push({ cmd, args });
    switch (cmd) {
      case 'get_config': return { game: 'recompia', mods_auto_update: false };
      case 'save_config': return null;
      case 'mods_list':
        return {
          mods: [
            { id: 'fast_travel', name: 'Fast Travel+', version: '1.3.0', author: 'Test', description: 'Quick travel anywhere', enabled: true, settings: [] },
            { id: 'cozy_hud', name: 'Cozy HUD', version: '0.9.0', author: 'Test', description: 'Minimal HUD', enabled: false, settings: [] },
          ],
        };
      case 'crest_settings':
        return {
          description: {
            sections: [
              {
                id: 'video',
                tab: { en: 'Graphics' },
                title: { en: 'Graphics' },
                file: 'game',
                fields: [
                  { id: 'crest_vsync', type: 'toggle', label: { en: 'Crest VSync' }, help: { en: 'Wait for vertical sync' } },
                ],
              },
            ],
          },
          files: { game: { exists: true, values: {} } },
          busy: false,
        };
      case 'backup_now': return { result: 'made', entry: { name: '20261225-120000' } };
      case 'open_mods_dir':
      case 'open_setup_log':
      case 'open_game_file':
      case 'cancel_setup':
      case 'zonith_cancel':
      case 'crest_cancel':
      case 'get_releases':
      case 'zonith_status':
      case 'crest_status':
      case 'play':
      case 'open_link':
        return cmd === 'get_releases' ? { releases: [], update: null } : null;
      default:
        return null;
    }
  },
  transformCallback: () => 0,
};

const { store } = await import('../src/store.js');
const { createRouter } = await import('../src/shell/router.js');
const { mountTopbar } = await import('../src/shell/topbar.js');
const { mountFind } = await import('../src/shell/find.js');
const { mountActivity } = await import('../src/shell/activity.js');

// Seed realistic ready state with Recompia + Crest installed
store.patch({
  app: { version: '0.7.0', readiness: { kind: 'ready', detail: '' }, updated: false },
  setup: { progress: { state: 'idle' }, complete: true, started: true },
  game: { state: 'idle', crashed: false, files: [] },
  crashDismissed: false,
  news: { releases: [], update: null },
  zonith: { supported: true, installed: { tag: 'v0.5.1', path: 'C:/Zonith' }, game: { ready: true, release: '0.5.1', stale: false }, job: null },
  crest: { supported: true, installed: { tag: 'v0.2.0', path: 'C:/Crest' }, host: { state: 'ready', version: '0.2.0', paths: { exe: 'Crest.exe' } }, job: null, prepare: null },
}, 'app');

const router = createRouter();
let find, activity;
const topbar = mountTopbar(topbarHost, router, {
  onOpenFind: () => find.toggle(),
  onOpenActivity: () => activity.toggle(),
});
activity = mountActivity(router, {
  onBeforeOpen: () => find.close(),
  onBadge: (b, opts) => topbar.setActivityBadge(b, opts),
});
find = mountFind(router, {
  onBeforeOpen: () => activity.close(),
});
topbar.update(store.state, router.route);

// ---- 1. Topbar buttons present ----
const findBtn = topbarHost.querySelector('#topbar-find');
const actBtn = topbarHost.querySelector('#topbar-activity');
const actDot = topbarHost.querySelector('#topbar-act-dot');
assert.ok(findBtn, 'top bar has Find button');
assert.ok(actBtn, 'top bar has Activity button');
assert.equal(actDot.hidden, true, 'Activity mark hidden when idle and nothing unseen');

// ---- 2. Find anything: open, search Recompia setting, keyboard nav & Enter ----
findBtn.focus();
findBtn.click();
assert.equal(find.isOpen(), true, 'clicking Find button opens Find dialog');

const findDlg = fakeDocument.querySelector('#find-dialog');
const findInput = findDlg.querySelector('#find-input');

// Wait a tick for async loadFindData (mods + crest settings) to resolve
await new Promise((r) => setTimeout(r, 20));

// Search word-order tolerant for Frame rate limit / FPS limit
findInput.value = 'limit frame';
findInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
let opts = findDlg.querySelectorAll('.find-item');
assert.ok(opts.length > 0, 'word-order query matches settings');
assert.equal(opts[0].dataset.findId, 'recompia:setting:fps_limit', 'best match first for "limit frame"');

// Press Enter -> navigates to Recompia Settings with row='fps_limit'
findInput.focus();
findDlg.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', bubbles: true }));
assert.equal(find.isOpen(), false, 'Enter closes Find dialog');
assert.equal(router.route.view, 'game');
assert.equal(router.route.gameId, 'recompia');
assert.equal(router.route.tab, 'settings');
assert.equal(router.route.params.row, 'fps_limit');

// Empty box now shows Recent places with fps_limit first
find.open();
const firstGroup = findDlg.querySelector('.find-group');
assert.equal(firstGroup?.textContent, 'Recent');
assert.equal(findDlg.querySelector('.find-item')?.dataset.findId, 'recompia:setting:fps_limit');

// Search finds installed mod from async loadFindData
findInput.value = 'fast travel';
findInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
opts = findDlg.querySelectorAll('.find-item');
assert.equal(opts[0]?.dataset.findId, 'recompia:mod:fast_travel', 'Find locates installed mod');
opts[0].click();
assert.equal(router.route.tab, 'mods');
assert.equal(router.route.params.mod, 'fast_travel');

// Search finds Crest setting from Crest's own --describe-settings document
find.open();
findInput.value = 'crest vsync';
findInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
opts = findDlg.querySelectorAll('.find-item');
assert.equal(opts[0]?.dataset.findId, 'crest:setting:crest_vsync', 'Find locates Crest setting');
opts[0].click();
assert.equal(router.route.gameId, 'crest');
assert.equal(router.route.tab, 'settings');
assert.equal(router.route.params.field, 'crest_vsync');

// Non-harmless Saves action (Restore) opens Saves page instead of running restore!
find.open();
findInput.value = 'restore backup';
findInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
opts = findDlg.querySelectorAll('.find-item');
assert.equal(opts[0]?.dataset.findId, 'recompia:saves:restore');
opts[0].click();
assert.equal(router.route.gameId, 'recompia');
assert.equal(router.route.tab, 'saves');
assert.equal(invoked.some((x) => x.cmd === 'backup_restore'), false, 'Restore must never run directly from Find');

// Harmless action: Back up now runs directly AND records in Activity
find.open();
findInput.value = 'back up now';
findInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
opts = findDlg.querySelectorAll('.find-item');
assert.equal(opts[0]?.dataset.findId, 'recompia:action:backup-now');
opts[0].click();
await new Promise((r) => setTimeout(r, 15));
assert.equal(invoked.some((x) => x.cmd === 'backup_now'), true, 'harmless Back up now runs directly');
assert.equal(actDot.hidden, false, 'Activity mark lights up after backup made');

// Escape closes Find and restores focus to trigger
findBtn.focus();
find.open();
findDlg.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true }));
assert.equal(find.isOpen(), false);
assert.equal(fakeDocument.activeElement, findBtn, 'Escape restores focus to previous button');

// ---- 3. Activity: running tasks across games + Pause/Cancel ----
store.patch({
  setup: { progress: { state: 'running', phase: 'translate', done: 40, total: 100, message: 'Translating shaders' } },
  zonith: { ...store.state.zonith, job: { state: 'download', pct: 55 } },
}, 'setup');

assert.equal(actDot.hidden, false);
assert.equal(actDot.classList.contains('run'), true, 'Activity mark shows running state');

actBtn.click();
assert.equal(activity.isOpen(), true);
const actDlg = fakeDocument.querySelector('#activity-dialog');
assert.equal(actDlg.querySelectorAll('.act-task').length, 2, 'Activity shows running tasks for both Recompia and Zonith');

// Clicking Pause calls cancel_setup; clicking Cancel calls zonith_cancel
actDlg.querySelector('[data-act-cancel="pause-setup"]').click();
actDlg.querySelector('[data-act-cancel="cancel-zonith"]').click();
assert.equal(invoked.some((x) => x.cmd === 'cancel_setup'), true);
assert.equal(invoked.some((x) => x.cmd === 'zonith_cancel'), true);

activity.close();

// ---- 4. Activity: crash recorded with Show log; reading in Activity does NOT dismiss Overview crash ----
store.patch({
  setup: { progress: { state: 'idle' } },
  zonith: { ...store.state.zonith, job: null },
  crashDismissed: false,
  game: {
    state: 'exited',
    code: -1073741819,
    crashed: true,
    message: 'pkp.exe exited with code -1073741819',
    files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }],
  },
}, 'game');

assert.equal(actDot.hidden, false, 'unseen crash lights up Activity mark');
assert.equal(actDot.classList.contains('err'), true, 'unseen crash uses error mark');

actBtn.click();
assert.equal(actDot.hidden, true, 'opening Activity marks unseen items as seen');
assert.equal(store.state.crashDismissed, false, 'reading a crash in Activity never removes it from Overview');

const crashItem = actDlg.querySelector('.act-item.tone-error');
assert.ok(crashItem, 'Activity shows crash item');
crashItem.querySelector('[data-act-run]').click();
assert.equal(invoked.some((x) => x.cmd === 'open_game_file' && x.args.name === 'pkp_crash.txt'), true, 'Show log opens crash report file');

activity.dispose();
find.dispose();

console.log('find and activity page behaviour tests passed');
