// Behaviour tests for Round 3 usability fixes (#2 auto-launch target, #4 temporary visit mode,
// #6 card error status, #14 profile dialog empty guard, #3/#22 search words & polite status).
// Run: node scripts/test-r3-usability.mjs   (from launcher/)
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

// ---- Lightweight DOM shim ----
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
  toggleAttribute(k, force) {
    const on = force === undefined ? !this.hasAttribute(k) : !!force;
    if (on) this.setAttribute(k, '');
    else this.removeAttribute(k);
    return on;
  }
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
    if (this.tagName === 'BUTTON' && this.getAttribute('type') === 'submit') {
      const form = this.closest('form');
      form?.dispatchEvent(new FakeEvent('submit', { bubbles: true }));
    }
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
    this.defaultPrevented = false;
    this._stop = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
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
  clear: () => memStorage.clear(),
};

const docEl = new FakeElement('html');
const body = new FakeElement('body');
const toastHost = new FakeElement('div');
toastHost.id = 'toast';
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
let mockWorlds = [{ name: 'Demo World', path: 'C:/Worlds/Demo', has_save: true, game: '3.0.0' }];
let mockCoopSetup = { state: 'ready', game: '3.0.0', error: '' };
let mockServerStatus = { running: false, ready: false, stopping: false, port: 47620, worldDir: '', logTail: [], clientExits: [] };

globalThis.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args = {}) => {
    invoked.push({ cmd, args });
    switch (cmd) {
      case 'get_config':
        return {
          game: 'recompia',
          online_asked: true,
          world_host: { world_dir: mockWorlds[0]?.path || '', port: 47620, password: '', max_players: 3, mode: 'relay', relay: '', server_id: 'demo-world' },
          world_servers: [],
        };
      case 'save_config': return null;
      case 'read_settings': return { pkp: {}, controls: {}, controls_exists: true };
      case 'world_server_worlds': return mockWorlds;
      case 'world_server_game': return '3.0.0';
      case 'world_server_has_starter': return true;
      case 'coop_setup': return mockCoopSetup;
      case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
      case 'world_server_status': return mockServerStatus;
      case 'world_server_v2_saves': return [];
      case 'world_server_start':
        mockServerStatus = { ...mockServerStatus, running: true, ready: true, worldDir: args?.opts?.worldDir || '' };
        return mockServerStatus;
      case 'world_server_join': return null;
      case 'compact_shaders': return { finished: true };
      case 'shader_storage': return { complete: true, mode: 'compact', loose_bytes: 0, loose_files: 0, archive_bytes: 1000, free_estimate: 0 };
      case 'play': return null;
      case 'mods_list': return { mods: [] };
      default: return null;
    }
  },
  transformCallback: () => 0,
};

const { store } = await import('../src/store.js');
const { getGame } = await import('../src/games/index.js');
const { createRouter } = await import('../src/shell/router.js');
const { mountFind } = await import('../src/shell/find.js');
const { mountActivity } = await import('../src/shell/activity.js');
const { mountLibrary } = await import('../src/shell/library.js');
const { coopStore } = await import('../src/pages/world-state.js');
const {
  resetAutoPlayForTest,
  setAutoLaunchResolver,
  setPlayWhenDone,
} = await import('../src/play-when-done.js');

const { mountCountdown } = await import('../src/shell/countdown.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

store.patch({
  app: { version: '0.7.0', readiness: { kind: 'ready', detail: '' }, updated: false },
  setup: { progress: { state: 'idle' }, complete: true, started: true },
  game: { state: 'idle', crashed: false, files: [] },
  news: { releases: [], update: null },
  storage: { complete: true, mode: 'loose', loose_bytes: 20e9, loose_files: 100, archive_bytes: 0, free_estimate: 19e9 },
}, 'app');

// ==== #2: Automatic launch runs bar's Play action & names target; co-op never falls back to solo ====
{
  const router = createRouter();
  router.setMode('recompia', 'coop', { persist: false });
  setAutoLaunchResolver((gameId) => getGame(gameId)?.autoLaunch?.(store.state, router.modeOf(gameId), { modeOf: (id) => router.modeOf(id) }));

  await coopStore.reload();
  resetAutoPlayForTest({ intervalMs: 10 });
  invoked.length = 0;

  // Arm Play when it's done for shader packing while in Co-op mode
  setPlayWhenDone('recompia:repack', true);
  await store.compactShaders();

  assert.equal(store.state.autoPlay?.countdown?.gameId, 'recompia', '#2: countdown started for recompia');
  assert.equal(store.state.autoPlay?.countdown?.targetName, 'Demo World', '#2: countdown names co-op world');
  const cdBar = mountCountdown(null);
  cdBar.update(store.state);
  const banner = cdBar.el.textContent;
  cdBar.dispose();
  assert.ok(banner.includes('Starting Demo World in'), '#2: countdown banner names Demo World instead of Recompia');

  // Wait for 10 ticks at 10ms each
  await wait(160);
  assert.equal(invoked.some((x) => x.cmd === 'world_server_start'), true, '#2: co-op auto-launch starts co-op world server');
  assert.equal(invoked.some((x) => x.cmd === 'world_server_join'), true, '#2: co-op auto-launch joins co-op world');
  assert.equal(invoked.some((x) => x.cmd === 'play'), false, '#2: co-op auto-launch never calls solo play');

  // When a co-op world cannot be started automatically (fresh world needs setup), say so and stay — never start solo
  mockServerStatus = { running: false, ready: false, stopping: false, port: 47620, worldDir: '', logTail: [], clientExits: [] };
  mockWorlds = [{ name: 'Fresh Island', path: 'C:/Worlds/Fresh', has_save: false, game: '3.0.0' }];
  await coopStore.reload();
  resetAutoPlayForTest({ intervalMs: 10 });
  invoked.length = 0;
  toastHost.innerHTML = '';

  setPlayWhenDone('recompia:repack', true);
  await store.compactShaders();
  await wait(60);

  assert.equal(store.state.autoPlay?.countdown, null, '#2: blocked co-op world does not start countdown');
  assert.equal(invoked.some((x) => x.cmd === 'play'), false, '#2: blocked co-op world never falls back to solo play');
  assert.ok(toastHost.textContent.includes('Fresh Island'), '#2: blocked co-op world says why it stayed');

  // When no worlds exist in Co-op, also stay and never start solo
  mockWorlds = [];
  await coopStore.reload();
  resetAutoPlayForTest({ intervalMs: 10 });
  invoked.length = 0;
  toastHost.innerHTML = '';

  setPlayWhenDone('recompia:repack', true);
  await store.compactShaders();
  await wait(60);
  assert.equal(store.state.autoPlay?.countdown, null, '#2: empty co-op world list does not start countdown');
  assert.equal(invoked.some((x) => x.cmd === 'play'), false, '#2: empty co-op world list never falls back to solo play');
  assert.ok(toastHost.textContent.toLowerCase().includes('world'), '#2: empty co-op world list explains why it stayed');

  // In Solo mode, auto-launch names Recompia and calls solo play
  router.setMode('recompia', 'solo', { persist: false });
  resetAutoPlayForTest({ intervalMs: 10 });
  invoked.length = 0;

  setPlayWhenDone('recompia:repack', true);
  await store.compactShaders();
  assert.equal(store.state.autoPlay?.countdown?.targetName, 'Recompia', '#2: solo countdown names Recompia');
  await wait(160);
  assert.equal(invoked.some((x) => x.cmd === 'play'), true, '#2: solo auto-launch calls solo play');

  setAutoLaunchResolver(null);
  resetAutoPlayForTest({ intervalMs: 1000 });
}

// ==== #4: Find & Activity switch view for that visit only; only pressing Solo/Co-op saves mode ====
{
  storage.clear();
  mockWorlds = [{ name: 'Demo World', path: 'C:/Worlds/Demo', has_save: true, game: '3.0.0' }];
  await coopStore.reload();

  const router = createRouter();
  assert.equal(router.modeOf('recompia'), 'solo', '#4: starts in solo');
  assert.equal(storage.getItem('dittobyte.gameModes'), null, '#4: nothing persisted initially');

  const find = mountFind(router);
  const activity = mountActivity(router);

  // Open Link Play from Find while saved mode is Solo
  find.open('link play');
  const findDlg = fakeDocument.querySelector('#find-dialog');
  const lpBtn = findDlg.querySelector('[data-find-id="recompia:page:link-play"]');
  assert.ok(lpBtn, '#4: Find lists Link Play');
  lpBtn.click();

  assert.equal(router.route.subpage?.id, 'link-play', '#4: navigated to Link Play');
  assert.equal(router.modeOf('recompia'), 'coop', '#4: view switched to coop for the visit');
  assert.equal(storage.getItem('dittobyte.gameModes'), null, '#4: opening Link Play from Find does NOT persist mode');

  // Simulating closing and reopening launcher leaves mode as Solo
  const reopened1 = createRouter();
  assert.equal(reopened1.modeOf('recompia'), 'solo', '#4: reopening launcher after Find visit keeps solo');

  // Returning to Games card restores Solo (card says Play, not Play Demo World)
  router.openLibrary();
  assert.equal(router.modeOf('recompia'), 'solo', '#4: returning to Games restores solo');
  const libHost = fakeDocument.createElement('div');
  body.appendChild(libHost);
  const lib = mountLibrary(libHost, router, () => ({ state: store.state, openGame: () => {} }));
  lib.update(store.state);
  assert.equal(libHost.querySelector('[data-card-play="recompia"] .btn-sub'), null, '#4: Games card does not show Demo World after Find Link Play visit');
  lib.dispose();
  libHost.remove();

  // From Solo Overview, opening Link Play via Find and pressing Back returns to Solo Overview
  router.openGame('recompia', { tab: 'overview' });
  assert.equal(router.modeOf('recompia'), 'solo');
  find.open('link play');
  findDlg.querySelector('[data-find-id="recompia:page:link-play"]').click();
  assert.equal(router.modeOf('recompia'), 'coop');
  router.back();
  assert.equal(router.route.subpage, null);
  assert.equal(router.modeOf('recompia'), 'solo', '#4: Back from Find Link Play restores Solo Overview');

  // Explicitly pressing Co-op persists {"recompia":"coop"}
  router.setMode('recompia', 'coop');
  assert.equal(JSON.parse(storage.getItem('dittobyte.gameModes')).recompia, 'coop', '#4: explicit setMode saves coop');

  // Now finding Saves switches view to solo temporarily without overwriting saved coop
  find.open('saves');
  findDlg.querySelector('[data-find-id="recompia:page:saves"]').click();
  assert.equal(router.route.tab, 'saves');
  assert.equal(router.modeOf('recompia'), 'solo', '#4: Saves visit switches view to solo');
  assert.equal(JSON.parse(storage.getItem('dittobyte.gameModes')).recompia, 'coop', '#4: finding Saves leaves saved coop intact');

  // Simulating closing and reopening launcher after visiting Saves leaves Co-op
  const reopened2 = createRouter();
  assert.equal(reopened2.modeOf('recompia'), 'coop', '#4: reopening launcher after Saves visit keeps saved coop');

  // Activity open-saves / open-world also never overwrite saved mode
  store.notifyActivity({ kind: 'backup', gameId: 'recompia', tone: 'ok', title: 'Backup made' });
  activity.open();
  const actDlg = fakeDocument.querySelector('#activity-dialog');
  actDlg.querySelector('[data-act-run]')?.click();
  assert.equal(router.route.tab, 'saves', '#4: Activity backup action opens Saves');
  assert.equal(JSON.parse(storage.getItem('dittobyte.gameModes')).recompia, 'coop', '#4: Activity open-saves leaves saved coop intact');

  router.openLibrary();
  assert.equal(router.modeOf('recompia'), 'coop', '#4: returning to Games restores saved coop');

  find.dispose();
  activity.dispose();
}

// ==== #3 & #22: Search synonyms, option values, "Update <game>", Settings search & polite status ====
{
  const { buildFindEntries, searchEntries, synonymsFor } = await import('../src/find-model.js');
  const { searchSettings } = await import('../src/settings-places.js');
  const { getGames } = await import('../src/games/index.js');

  const entries = buildFindEntries(getGames(), store.state);
  const mustFind = [
    ['fullscreen', 'recompia:setting:window_mode'],
    ['borderless', 'recompia:setting:window_mode'],
    ['4k', 'recompia:setting:render_scale'],
    ['keyboard', 'recompia:setting:prompt_style'],
    ['dlc', 'recompia:page:setup'],
    ['uninstall', 'recompia:page:repair'],
    ['offline', 'launcher:online-presence'],
    ['update recompia', 'game:recompia:update'],
  ];
  for (const [q, expectedId] of mustFind) {
    const hits = searchEntries(entries, q);
    assert.ok(hits.some((h) => h.id === expectedId), `#3: Find "${q}" should match ${expectedId} (got: ${hits.slice(0, 5).map((h) => h.id).join(', ')})`);
  }

  // "update recompia" ranks Update Recompia first
  const updHits = searchEntries(entries, 'update recompia');
  assert.equal(updHits[0]?.id, 'game:recompia:update', '#3: "update recompia" ranks Update Recompia first');

  // "shaders" returns shader_storage (and compile_note) ahead of Profiles
  const shHits = searchEntries(entries, 'shaders');
  const shStorageIdx = shHits.findIndex((h) => h.id === 'recompia:setting:shader_storage');
  const shProfilesIdx = shHits.findIndex((h) => h.id === 'recompia:saves:profile_new');
  assert.ok(shStorageIdx >= 0, '#3: Find "shaders" finds shader_storage');
  assert.ok(shProfilesIdx < 0 || shStorageIdx < shProfilesIdx, '#3: Find "shaders" ranks shader_storage ahead of Profiles');

  // English search words work in German and Japanese too
  for (const langCode of ['de', 'ja']) {
    for (const [q, expectedId] of mustFind) {
      const hits = searchEntries(entries, q, { langCode });
      assert.ok(hits.some((h) => h.id === expectedId), `#3: Find "${q}" works in ${langCode}`);
    }
  }
  assert.ok(synonymsFor('window_mode').includes('fullscreen'), '#3: synonyms table exports English terms');

  // Settings search finds option values ("Fullscreen", "Borderless") and synonyms ("4k", "shaders")
  const vals = { window_mode: 'windowed' };
  const env = { managed: false };
  const ssFull = searchSettings('Fullscreen', vals, env);
  assert.ok(ssFull.groups.some((g) => g.subgroups.some((sg) => sg.rows.some((r) => r.id === 'window_mode'))), '#3: Settings search finds Fullscreen');
  const ssBord = searchSettings('Borderless', vals, env);
  assert.ok(ssBord.groups.some((g) => g.subgroups.some((sg) => sg.rows.some((r) => r.id === 'window_mode'))), '#3: Settings search finds Borderless');
  const ss4k = searchSettings('4k', vals, env);
  assert.ok(ss4k.groups.some((g) => g.subgroups.some((sg) => sg.rows.some((r) => r.id === 'render_scale'))), '#3: Settings search finds 4k');
  const ssSh = searchSettings('shaders', vals, env);
  assert.ok(ssSh.groups.some((g) => g.subgroups.some((sg) => sg.rows.some((r) => r.id === 'shader_storage'))), '#3: Settings search finds shaders');

  // #22: Polite live status announces count and "No matches"
  const router = createRouter();
  const find = mountFind(router);
  find.open('fullscreen');
  const dlg = fakeDocument.querySelector('#find-dialog');
  const statusEl = dlg.querySelector('#find-status');
  const inputEl = dlg.querySelector('#find-input');
  assert.ok(statusEl, '#22: Find has status element');
  assert.equal(statusEl.getAttribute('role'), 'status', '#22: status role');
  assert.equal(statusEl.getAttribute('aria-live'), 'polite', '#22: polite live region');
  assert.ok(/match/.test(statusEl.textContent), `#22: announces match count (got "${statusEl.textContent}")`);

  inputEl.value = 'zzzznoresultsxxxx';
  inputEl.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  assert.ok(statusEl.textContent.includes('No matches'), `#22: announces No matches (got "${statusEl.textContent}")`);
  find.dispose();
}

// ==== #6: Failed update & Play failure show on Games card until next attempt ====
{
  const recompia = getGame('recompia');
  const router = createRouter();
  router.setMode('recompia', 'solo', { persist: false });
  const libHost = fakeDocument.createElement('div');
  body.appendChild(libHost);
  const lib = mountLibrary(libHost, router, () => ({ state: store.state, openGame: () => {} }));

  const prevNews = store.state.news;
  store.patch({
    news: { releases: [], update: { tag: 'v0.7.1', name: 'Recompia 0.7.1' } },
    updateError: 'Connection reset by peer',
    playError: null,
  }, 'update');
  lib.update(store.state);

  const stErr = recompia.status(store.state, 'solo');
  assert.equal(stErr.text, 'Update failed. Try again', '#6: status() shows Update failed. Try again');
  assert.equal(stErr.tone, 'error', '#6: failed update uses error tone');
  const cardStatus = libHost.querySelector('[data-card="recompia"] [data-card-status]');
  assert.equal(cardStatus?.textContent, 'Update failed. Try again', '#6: Games card renders Update failed. Try again');
  assert.equal(cardStatus?.classList.contains('err'), true, '#6: Games card status gets err class');
  assert.ok(libHost.querySelector('[data-card-update="recompia"]'), '#6: Update button stays available to try again');

  // Next attempt clears updateError -> card no longer shows failed status
  store.patch({ updateError: null }, 'update');
  lib.update(store.state);
  assert.equal(recompia.status(store.state, 'solo').tone, 'update', '#6: clearing updateError restores Update status');

  // Failed Play also shows on card until next Play
  store.patch({ news: { releases: [], update: null }, playError: 'Could not launch pkp.exe' }, 'game');
  lib.update(store.state);
  assert.equal(recompia.status(store.state, 'solo').text, 'Could not start the game', '#6: playError shows on card');
  assert.equal(recompia.status(store.state, 'solo').tone, 'error', '#6: playError uses error tone');
  store.patch({ playError: null, news: prevNews }, 'game');

  lib.dispose();
  libHost.remove();
}

// ==== #7: Setup disk-full error offers "Install on another drive" ====
{
  const { plainSetupError } = await import('../src/setup-model.js');
  const { mountSetupView } = await import('../src/pages/setup-view.js');
  const err = plainSetupError('write failed: No space left on device (os error 112)');
  assert.equal(err.kind, 'disk', '#7: plainSetupError classifies disk full as disk');

  const prevApp = store.state.app;
  const prevSetup = store.state.setup;
  store.patch({
    app: { version: '0.7.0', readiness: { kind: 'resume', detail: '' }, dump: { path: 'C:/Game', kind: 'base', version: '3.0.0' } },
    setup: { progress: { state: 'error', message: 'write failed: No space left on device (os error 112)' } },
  }, 'setup');

  let openedSettings = null;
  const setupHost = fakeDocument.createElement('div');
  body.appendChild(setupHost);
  const dispose = mountSetupView(setupHost, {
    game: getGame('recompia'),
    mode: 'solo',
    openTab: (tab, params) => { openedSettings = { tab, params }; },
  }, { mode: 'overview' });

  const driveBtn = setupHost.querySelector('[data-setup-act="open-settings"]');
  assert.ok(driveBtn, '#7: setup disk error renders Install on another drive button');
  assert.equal(driveBtn.textContent.trim(), 'Install on another drive', '#7: button label matches disk check');
  driveBtn.click();
  assert.deepEqual(openedSettings, { tab: 'settings', params: { row: 'game_dir' } }, '#7: Install on another drive opens Settings > game_dir');

  dispose();
  setupHost.remove();
  store.patch({ app: prevApp, setup: prevSetup }, 'setup');
}

// ==== #14: New profile and Rename stay open when empty; confirm disabled until there is a name ====
{
  const { createProfileHandlers } = await import('../src/pages/saves-profiles.js');
  let addedName = null;
  let renamedTo = null;
  const origInvoke = globalThis.__TAURI_INTERNALS__.invoke;
  globalThis.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
    if (cmd === 'profile_add') {
      addedName = args.name;
      return { active: 'default', profiles: [{ id: 'default', name: 'Player' }, { id: 'p2', name: args.name }] };
    }
    if (cmd === 'profile_rename') {
      renamedTo = args.name;
      return { active: 'default', profiles: [{ id: 'default', name: args.name }] };
    }
    return origInvoke(cmd, args);
  };

  const h = {
    st: { profileBusy: false, profileError: '', profiles: { active: 'default', profiles: [{ id: 'default', name: 'Player' }] } },
    draw() {},
    flush: async () => true,
    reloadAfterProfileChange: async () => {},
  };
  const handlers = createProfileHandlers(h);

  // New profile: starts empty -> Add disabled, Enter/submit stays open, no toast
  toastHost.innerHTML = '';
  const newPromise = handlers['profile-new']();
  const dlg1 = body.querySelector('dialog[open]');
  assert.ok(dlg1, '#14: New profile dialog opens');
  const inp1 = dlg1.querySelector('#ask-text');
  const ok1 = dlg1.querySelector('[data-answer="ok"]');
  assert.equal(ok1.disabled, true, '#14: New profile confirm starts disabled when empty');
  dlg1.querySelector('form').dispatchEvent(new FakeEvent('submit', { bubbles: true }));
  assert.equal(dlg1.open, true, '#14: submitting empty New profile keeps dialog open');
  assert.equal(toastHost.textContent, '', '#14: empty New profile does not emit error toast');

  inp1.value = '   ';
  inp1.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  assert.equal(ok1.disabled, true, '#14: whitespace-only keeps New profile confirm disabled');

  inp1.value = 'Alex';
  inp1.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  assert.equal(ok1.disabled, false, '#14: typing a name enables New profile confirm');
  ok1.click();
  await newPromise;
  assert.equal(addedName, 'Alex', '#14: valid New profile name submits');

  // Rename profile: starts enabled with current name -> clearing disables confirm & stays open
  toastHost.innerHTML = '';
  const renPromise = handlers['profile-rename']('default', 'Player');
  const dlg2 = body.querySelector('dialog[open]');
  assert.ok(dlg2, '#14: Rename dialog opens');
  const inp2 = dlg2.querySelector('#ask-text');
  const ok2 = dlg2.querySelector('[data-answer="ok"]');
  assert.equal(ok2.disabled, false, '#14: Rename confirm starts enabled with existing name');

  inp2.value = '';
  inp2.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  assert.equal(ok2.disabled, true, '#14: clearing Rename input disables confirm');
  dlg2.querySelector('form').dispatchEvent(new FakeEvent('submit', { bubbles: true }));
  assert.equal(dlg2.open, true, '#14: submitting empty Rename keeps dialog open');
  assert.equal(toastHost.textContent, '', '#14: empty Rename does not emit error toast');

  inp2.value = 'Sam';
  inp2.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  assert.equal(ok2.disabled, false, '#14: typing new name re-enables Rename confirm');
  ok2.click();
  await renPromise;
  assert.equal(renamedTo, 'Sam', '#14: valid Rename submits');

  globalThis.__TAURI_INTERNALS__.invoke = origInvoke;
}

// ==== #8, #12, #21: Browse mods above list, Achievements up, focus fallback on dismiss, Games landmarks ====
{
  const { mountInstalled } = await import('../src/pages/mods-installed.js');
  const modsHost = fakeDocument.createElement('div');
  body.appendChild(modsHost);
  const inst = mountInstalled(modsHost, { on: () => () => {} }, { coop: false });
  const browseBtn = modsHost.querySelector('[data-act="browse"]');
  const listEl = modsHost.querySelector('#mods-list');
  assert.ok(browseBtn && listEl, '#8: Browse mods and mods list exist');
  const allNodes = modsHost.querySelectorAll('*');
  assert.ok(allNodes.indexOf(browseBtn) < allNodes.indexOf(listEl), '#8: Browse mods is above the installed mods list');
  inst.dispose();
  modsHost.remove();

  // #12: Dismissing shader notice or crash block moves focus to next notice or Play (not BODY)
  const { render: renderOverview } = await import('../src/pages/recompia-overview.js');
  const barWrap = fakeDocument.createElement('div');
  barWrap.innerHTML = '<div id="ctl-primary"><button type="button" id="mock-play">Play</button></div>';
  const ovHost = fakeDocument.createElement('div');
  body.appendChild(barWrap);
  body.appendChild(ovHost);

  const prevStorage = store.state.storage;
  const prevGame = store.state.game;
  const prevDismiss = store.state.crashDismissed;
  store.patch({
    storage: { complete: true, running: false, mode: 'loose', loose_bytes: 20e9, loose_files: 100, archive_bytes: 0, free_estimate: 19e9 },
    game: { state: 'exited', crashed: true, message: 'exit 1', files: [] },
    crashDismissed: false,
  }, 'game');

  const subs = [];
  const disposeOv = renderOverview(ovHost, {
    game: getGame('recompia'),
    mode: 'solo',
    on: (fn) => { const off = store.subscribe(fn); subs.push(off); return off; },
  });

  // Dismiss shader notice by keyboard -> focus moves to Play (or alert), never BODY
  const dismissNoticeBtn = ovHost.querySelector('[data-notice-dismiss="shader-compact"]');
  assert.ok(dismissNoticeBtn, '#12: shader notice dismiss button rendered');
  dismissNoticeBtn.focus();
  dismissNoticeBtn.click();
  assert.notEqual(fakeDocument.activeElement, body, '#12: dismissing shader notice never leaves focus on BODY');

  // Dismiss crash block by keyboard -> focus moves to Play, never BODY
  const dismissCrashBtn = ovHost.querySelector('[data-ov="dismiss-crash"]');
  assert.ok(dismissCrashBtn, '#12: crash dismiss button rendered');
  dismissCrashBtn.focus();
  dismissCrashBtn.click();
  assert.equal(fakeDocument.activeElement?.id, 'mock-play', '#12: dismissing crash block moves focus to Play');

  disposeOv();
  subs.forEach((f) => f());
  ovHost.remove();
  barWrap.remove();
  store.patch({ storage: prevStorage, game: prevGame, crashDismissed: prevDismiss }, 'game');

  // #21: Games has main landmark, hidden h1, and h2 game names
  const router = createRouter();
  const libHost = fakeDocument.createElement('div');
  body.appendChild(libHost);
  const lib = mountLibrary(libHost, router, () => ({ state: store.state, openGame: () => {} }));
  lib.update(store.state);
  assert.ok(libHost.querySelector('main.lib-main'), '#21: Games has <main> landmark');
  const h1 = libHost.querySelector('h1.sr-only');
  assert.ok(h1 && h1.textContent.trim() === 'Games', '#21: Games has sr-only <h1>');
  const h2s = libHost.querySelectorAll('.card h2.cd');
  assert.ok(h2s.length >= 3, '#21: Games card names are <h2>');
  lib.dispose();
  libHost.remove();
}

console.log('r3 usability tests passed');
