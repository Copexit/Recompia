// Behaviour tests for the shell's ctx.beforePlay hook:
//   - Starting a game from the bar while Recompia Settings has a debounced/queued write flushes & awaits it first;
//   - If a write fails, the game does not start and the error shows;
//   - Crest Settings and Mod settings (installed + built-in) also flush & gate Play;
//   - Leaving a page cleans up its beforePlay hook.
// Run: node scripts/test-before-play.mjs   (from launcher/)
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';

const LOADER_SRC = `
const ASSET_RE = /\\.(css|png|webp|svg|jpe?g|gif|ico|woff2?)(\\?.*)?$/i;
export async function resolve(specifier, context, nextResolve) {
  if (ASSET_RE.test(specifier)) return { url: 'stub-asset:///' + encodeURIComponent(specifier), shortCircuit: true };
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.startsWith('stub-asset:///') || ASSET_RE.test(url)) return { format: 'module', shortCircuit: true, source: 'export default "";' };
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(LOADER_SRC)}`);

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function splitTopLevel(str, sep) {
  const out = []; let depth = 0, quote = '', start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '[' || c === '(') depth++; else if (c === ']' || c === ')') depth--;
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
  s = s.replace(/:not\([^)]+\)/g, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root|checked|focus)/g, '');
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, op, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare ?? '';
    if (!op) { if (!el.hasAttribute(name)) return false; continue; }
    if (!el.hasAttribute(name)) return false;
    const got = el.getAttribute(name) ?? '';
    if (op === '=' && got !== val) return false;
    if (op === '^=' && !got.startsWith(val)) return false;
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
    const tokens = []; let buf = '', depth = 0, quote = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) { buf += c; if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; buf += c; continue; }
      if (c === '[' || c === '(') { depth++; buf += c; continue; }
      if (c === ']' || c === ')') { depth--; buf += c; continue; }
      if (depth === 0 && (c === '>' || /\s/.test(c))) { if (buf) { tokens.push(buf); buf = ''; } if (c === '>') tokens.push('>'); }
      else buf += c;
    }
    if (buf) tokens.push(buf);
    if (!tokens.length) continue;
    let idx = tokens.length - 1;
    if (!matchSimple(el, tokens[idx--])) continue;
    let cur = el, ok = true;
    while (idx >= 0) {
      const direct = tokens[idx] === '>';
      if (direct) idx--;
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
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceWith(...ns) {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i < 0) return;
    this.parentNode.childNodes.splice(i, 1, ...ns.map((n) => { if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = this.parentNode; return n; }));
    this.parentNode = null;
  }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of ns) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
  contains(other) { let n = other; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(t, fn) { if (!this._listeners.has(t)) this._listeners.set(t, new Set()); this._listeners.get(t).add(fn); }
  removeEventListener(t, fn) { this._listeners.get(t)?.delete(fn); }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    let cur = this;
    while (cur) {
      ev.currentTarget = cur;
      const fns = cur._listeners.get(ev.type);
      if (fns) for (const fn of [...fns]) fn.call(cur, ev);
      if (!ev.bubbles || ev._stop) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
}
class FakeText extends FakeNode {
  constructor(t) { super(3); this.data = String(t ?? ''); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v ?? ''); }
}
function parseHtmlInto(parent, html) {
  const s = String(html ?? ''), stack = [parent]; let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const tx = decodeHtml(s.slice(i, m.index)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === m[1].toLowerCase()) { stack.length = k; break; } continue; }
    const el = new FakeElement(m[2]);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(m[3] || '')) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack[stack.length - 1].appendChild(el);
    if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
  }
  if (i < s.length) { const tx = decodeHtml(s.slice(i)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super(1); this.tagName = String(tag).toUpperCase(); this._attrs = new Map(); this._style = new Map(); this._value = undefined;
    this.scrollTop = 0;
    this.style = new Proxy(this._style, { get: (t, k) => k === 'setProperty' ? (p, v) => t.set(p, String(v)) : (t.get(String(k)) ?? ''), set: (t, k, v) => { t.set(String(k), String(v)); return true; } });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      _set: (arr) => this.setAttribute('class', arr.join(' ')),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => { const set = new Set(this.classList._list()); cs.forEach((c) => c && set.add(c)); this.classList._set([...set]); },
      remove: (...cs) => { const drop = new Set(cs); this.classList._set(this.classList._list().filter((c) => !drop.has(c))); },
      toggle: (c, f) => { const on = f === undefined ? !this.classList.contains(c) : !!f; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get type() { return this.getAttribute('type') ?? ''; }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'SELECT') { const o = this.querySelector('option[selected]') || this.querySelector('option'); return o ? (o.getAttribute('value') ?? o.textContent) : ''; }
    return this.getAttribute('value') ?? '';
  }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; const s = String(v ?? ''); if (s) this.appendChild(new FakeText(s)); }
  get outerHTML() {
    const attrs = [...this._attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
    const tag = this.tagName.toLowerCase();
    return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  get innerHTML() {
    return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.outerHTML)).join('');
  }
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let c = this; while (c && c.nodeType === 1) { if (c.matches(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) { const out = []; const w = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); w(c); } }; w(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  scrollIntoView() {}
  scrollTo() {}
}
class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.defaultPrevented = false; this._stop = false; this.target = null; this.currentTarget = null; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html'), bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => { storageMap.set(String(k), String(v)); },
  removeItem: (k) => { storageMap.delete(String(k)); },
};
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: null,
  createElement: (t) => new FakeElement(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5313/', search: '', pathname: '/', hash: '', origin: 'http://localhost:5313' },
  localStorage: fakeStorage, sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent,
  CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&') },
};
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.window = fakeWindow;

// ---- Controllable Tauri IPC mock ----
const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
mockWindows('main');

const events = [];
let writeGate = null;
let failNextWrite = '';
let failNextCrestWrite = '';
let failNextModSetting = '';
let mockControls = { 'audio.volume': '80', 'display.window_mode': 'borderless' };
let mockPkp = { 'pkp.camera_aim': '1' };
let mockCfg = { online_asked: true, game_dir: '', dump_dir: 'D:/Dumps/Game' };
let mockCrestValues = { 'video.fps': '60' };

const mockCrestDesc = {
  sections: [{
    id: 'video',
    tab: 'Video',
    title: 'Video',
    file: 'Crest.ini',
    fields: [{ id: 'fps', section: 'video', key: 'fps', label: 'FPS', type: 'number', min: 30, max: 240, default: '60' }],
  }],
  files: { 'Crest.ini': { created_by_game: false } },
};

mockIPC(async (cmd, args) => {
  if (cmd === 'write_settings') {
    events.push('write_settings:start');
    if (writeGate) await writeGate;
    if (failNextWrite) {
      const msg = failNextWrite;
      failNextWrite = '';
      events.push('write_settings:fail');
      throw msg;
    }
    for (const e of args.edits || []) {
      if (e.file === 'controls') mockControls[`${e.section}.${e.key}`] = e.value;
      else mockPkp[`${e.section}.${e.key}`] = e.value;
    }
    events.push('write_settings:done');
    return null;
  }
  if (cmd === 'play') {
    events.push('play');
    return null;
  }
  if (cmd === 'crest_write_settings') {
    events.push('crest_write_settings:start');
    if (writeGate) await writeGate;
    if (failNextCrestWrite) {
      const msg = failNextCrestWrite;
      failNextCrestWrite = '';
      events.push('crest_write_settings:fail');
      throw msg;
    }
    for (const e of args.edits || []) mockCrestValues[`${e.section}.${e.key}`] = e.value;
    events.push('crest_write_settings:done');
    return { description: mockCrestDesc, files: { 'Crest.ini': { exists: true, values: { ...mockCrestValues } } }, busy: false };
  }
  if (cmd === 'crest_play') {
    events.push('crest_play');
    return null;
  }
  if (cmd === 'mods_set_setting') {
    events.push('mods_set_setting:start');
    if (writeGate) await writeGate;
    if (failNextModSetting) {
      const msg = failNextModSetting;
      failNextModSetting = '';
      events.push('mods_set_setting:fail');
      throw msg;
    }
    events.push('mods_set_setting:done');
    return { profile: null, mods: [{ id: 'm1', name: 'Sample', enabled: true, source: 'm1.dll', settings: [{ key: 'k', label: 'K', kind: 'text', text: args.text ?? 'v', default_text: '' }] }], locks: {} };
  }
  switch (cmd) {
    case 'launcher_state': return { readiness: { kind: 'ready', detail: '' }, version: '0.8.0', dump: { path: 'D:/Dumps/Game', kind: 'update', version: '3.0.0' }, updated: false };
    case 'setup_status': return { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
    case 'game_status': return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases': return { releases: [], update: null };
    case 'get_config': return { ...mockCfg };
    case 'save_config': mockCfg = { ...mockCfg, ...args.config }; return null;
    case 'read_settings': return { game_dir: 'C:/Games/Recompia', pkp: { ...mockPkp }, controls: { ...mockControls }, controls_exists: true };
    case 'dlss_status': return { available: false, present: false };
    case 'get_overview': return { game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false };
    case 'repair_last': return null;
    case 'shader_storage': return null;
    case 'saved_game_build': return '';
    case 'cloud_signin_state': return { state: 'off' };
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 0 };
    case 'mods_list': return { profile: null, mods: [{ id: 'm1', name: 'Sample', enabled: true, source: 'm1.dll', settings: [{ key: 'k', label: 'K', kind: 'text', text: 'old', default_text: '' }] }], locks: {} };
    case 'mods_catalog': return { mods: [], offline: false };
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
    case 'backup_status': return { count: 0, bytes: 0, last: null };
    case 'achievements_view': return { list: [], earned: {} };
    case 'crest_status': return { supported: true, installed: { tag: 'v0.2.0', path: 'C:/Games/Crest' }, dump: 'D:/Crest', host: { state: 'ready', version: '0.2.0', paths: { exe: 'Crest.exe' } }, running: false };
    case 'crest_settings': return { description: mockCrestDesc, files: { 'Crest.ini': { exists: true, values: { ...mockCrestValues } } }, busy: false };
    case 'pictures_list': return { games: {} };
    case 'zonith_status': return { supported: true, releases: [] };
    default: return null;
  }
}, { shouldMockEvents: true });

const { store } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { createRouter } = await import('../src/shell/router.js');
const { mountGameView } = await import('../src/shell/game-view.js');

await store.start();
await crestStore.start();

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, msg) => {
  if (!ok) { console.error(`FAIL: ${msg}`); bad++; }
};

const screenHost = fakeDocument.createElement('div');
screenHost.id = 'screen';
bodyEl.appendChild(screenHost);

const router = createRouter();
const view = mountGameView(screenHost, router);
router.subscribe((r, m) => view.update(store.state, r, m));
store.subscribe(() => view.update(store.state, router.route, {}));

// 1. Recompia Settings: debounced slider edit must flush & finish BEFORE api.play runs
router.openGame('recompia', { tab: 'settings' });
await tick(60);
screenHost.querySelector('[data-set-group="audio"]')?.click();
await tick(40);

let releaseWrite;
writeGate = new Promise((r) => { releaseWrite = r; });
events.length = 0;

const vol = screenHost.querySelector('#volume');
check(!!vol, 'Recompia Audio volume slider rendered');
vol.value = '45';
vol.dispatchEvent(new FakeEvent('input', { bubbles: true })); // debounced (250ms), not yet written!
check(events.length === 0, 'Debounced edit has not written yet before Play');

// Press Play in the bar immediately
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(30);
check(events.includes('write_settings:start'), 'Play flushed pending debounced write immediately');
check(!events.includes('play'), 'Play waits while write_settings is still in flight');

releaseWrite();
writeGate = null;
await tick(60);
check(events.indexOf('write_settings:done') >= 0 && events.indexOf('play') > events.indexOf('write_settings:done'), 'Play runs only after write_settings finishes');
check(mockControls['audio.volume'] === '0.45', `Flushed volume value reached backend before Play (got ${mockControls['audio.volume']})`);

// 2. Recompia Settings: if write fails, Play does NOT start and the error shows
events.length = 0;
failNextWrite = 'Disk is read-only';
const vol2 = screenHost.querySelector('#volume');
vol2.value = '30';
vol2.dispatchEvent(new FakeEvent('input', { bubbles: true }));
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(80);
check(events.includes('write_settings:fail'), 'Failed write recorded');
check(!events.includes('play'), 'Play does NOT start when pending settings write fails');
check(screenHost.textContent.includes('Disk is read-only'), 'Settings error banner shows on write failure');

// 3. Mod settings (built-in extras + installed mod settings) wait for pending writes & cancel Play on failure
router.openTab('mods');
await tick(80);
events.length = 0;
failNextWrite = 'Cannot write player.ini';
writeGate = new Promise((r) => { releaseWrite = r; });
const extraSw = screenHost.querySelector('[data-extra-toggle="camera_aim"]');
check(!!extraSw, 'Built-in extra switch rendered on Mods tab');
extraSw.click();
await tick(20);
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(30);
check(!events.includes('play'), 'Play waits while built-in extra write is in flight');
releaseWrite();
writeGate = null;
await tick(80);
check(events.includes('write_settings:fail') && !events.includes('play'), 'Play does NOT start when built-in extra write fails');

// Installed mod text setting edited without blur -> Play flushes it and blocks if it fails
events.length = 0;
failNextModSetting = 'Cannot save mod config';
screenHost.querySelector('[data-act="fold"][data-id="m1"]')?.click();
await tick(30);
const modInput = screenHost.querySelector('[data-mod="m1"][data-key="k"]');
check(!!modInput, 'Installed mod setting input rendered');
modInput.value = 'new-val';
modInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(80);
check(events.includes('mods_set_setting:fail') && !events.includes('play'), 'Play flushes dirty mod setting and aborts on failure');

// 4. Crest Settings: pending crest_write_settings blocks Play until finished, and cancels Play on failure
router.openGame('crest', { tab: 'settings' });
await tick(80);
events.length = 0;
writeGate = new Promise((r) => { releaseWrite = r; });
const fpsInput = screenHost.querySelector('#cs-fps');
check(!!fpsInput, 'Crest Settings field rendered');
fpsInput.value = '120';
fpsInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(30);
check(events.includes('crest_write_settings:start') && !events.includes('crest_play'), 'Crest Play flushes and waits for crest_write_settings');
releaseWrite();
writeGate = null;
await tick(60);
check(events.indexOf('crest_play') > events.indexOf('crest_write_settings:done'), 'Crest Play runs after crest_write_settings completes');

events.length = 0;
failNextCrestWrite = 'Crest.ini locked';
fpsInput.value = '90';
fpsInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(80);
check(events.includes('crest_write_settings:fail') && !events.includes('crest_play'), 'Crest Play does NOT start when crest_write_settings fails');

// 5. Leaving a page removes its beforePlay hook cleanly
let staleCalled = false;
const off = router.addBeforePlay(() => { staleCalled = true; return false; });
off();
events.length = 0;
router.openTab('overview');
await tick(40);
screenHost.querySelector('[data-ctl-primary]')?.click();
await tick(40);
check(!staleCalled && events.includes('crest_play'), 'Cleaned-up beforePlay hook no longer blocks Play');

view.dispose();
console.log(bad ? `BEFORE-PLAY TESTS FAILED (${bad})` : 'before-play tests passed');
process.exit(bad ? 1 : 0);
