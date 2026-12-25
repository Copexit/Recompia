// End-to-end behaviour tests for Get going again, Stuck setup, and Start when it's ready.
// Run: node scripts/test-recover-page.mjs   (from launcher/)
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
  const notRe = /:not\(([^)]+)\)/g;
  for (const m of s.matchAll(notRe)) if (matchSimple(el, m[1])) return false;
  s = s.replace(notRe, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '');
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
  const parts = s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || [];
  for (const p of parts) {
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
    if (!matchSimple(el, tokens[idx])) continue;
    idx--;
    let cur = el, ok = true;
    while (idx >= 0) {
      let direct = false;
      if (tokens[idx] === '>') { direct = true; idx--; }
      const target = tokens[idx--];
      if (direct) {
        cur = cur.parentNode;
        if (!cur || !matchSimple(cur, target)) { ok = false; break; }
      } else {
        let p = cur.parentNode;
        while (p && !matchSimple(p, target)) p = p.parentNode;
        if (!p) { ok = false; break; }
        cur = p;
      }
    }
    if (ok) return true;
  }
  return false;
}

class FakeNode {
  constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  contains(el) { let c = el; while (c) { if (c === this) return true; c = c.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  insertBefore(c, ref) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; const idx = ref ? this.childNodes.indexOf(ref) : -1; if (idx >= 0) this.childNodes.splice(idx, 0, c); else this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of ns) this.appendChild(n); }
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
class FakeText extends FakeNode { constructor(t) { super(3); this.data = String(t ?? ''); } get textContent() { return this.data; } set textContent(v) { this.data = String(v ?? ''); } }

function parseHtmlInto(parent, html) {
  const s = String(html ?? ''), stack = [parent];
  let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const text = decodeHtml(s.slice(i, m.index)); if (text) stack[stack.length - 1].appendChild(new FakeText(text)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === closeTag) { stack.length = k; break; }
      continue;
    }
    const tag = m[2], attrsRaw = m[3] || '', selfClose = !!m[4] || VOID_TAGS.has(tag.toLowerCase());
    const el = new FakeElement(tag);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrsRaw)) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack[stack.length - 1].appendChild(el);
    if (!selfClose) stack.push(el);
  }
  if (i < s.length) { const text = decodeHtml(s.slice(i)); if (text) stack[stack.length - 1].appendChild(new FakeText(text)); }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this._style = new Map();
    this._value = undefined;
    this.open = false;
    this.returnValue = '';
    this.style = new Proxy(this._style, { get: (t, k) => t.get(String(k)) ?? '', set: (t, k, v) => { t.set(String(k), String(v)); return true; } });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      _set: (arr) => this.setAttribute('class', arr.join(' ')),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => { const s = new Set(this.classList._list()); cs.forEach((c) => c && s.add(c)); this.classList._set([...s]); },
      remove: (...cs) => { const d = new Set(cs); this.classList._set(this.classList._list().filter((c) => !d.has(c))); },
      toggle: (c, f) => { const on = f === undefined ? !this.classList.contains(c) : !!f; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get title() { return this.getAttribute('title') ?? ''; }
  set title(v) { this.setAttribute('title', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get value() { return this._value !== undefined ? this._value : (this.getAttribute('value') ?? ''); }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  toggleAttribute(k, f) { const on = f === undefined ? !this.hasAttribute(k) : !!f; if (on) this.setAttribute(k, ''); else this.removeAttribute(k); return on; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; const s = String(v ?? ''); if (s) this.appendChild(new FakeText(s)); }
  get innerHTML() {
    return this.childNodes.map((c) => {
      if (c.nodeType === 3) return c.data;
      const attrs = [...c._attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
      const tag = c.tagName.toLowerCase();
      return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${c.innerHTML}</${tag}>`;
    }).join('');
  }
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let c = this; while (c && c.nodeType === 1) { if (c.matches(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(val = '') { this.returnValue = val; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close', { bubbles: false })); }
}

class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.defaultPrevented = false; this._stop = false; this.target = null; this.currentTarget = null; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html'), bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const storageMap = new Map();
const fakeStorage = { getItem: (k) => storageMap.get(String(k)) ?? null, setItem: (k, v) => storageMap.set(String(k), String(v)), removeItem: (k) => storageMap.delete(String(k)) };
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: null,
  createElement: (t) => new FakeElement(t), createTextNode: (t) => new FakeText(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel), querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument, location: { href: 'http://localhost:5315/', search: '?clean', pathname: '/', hash: '' },
  localStorage: fakeStorage, sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'] }, crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn), removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
};
Object.assign(fakeWindow, { window: fakeWindow, self: fakeWindow, top: fakeWindow, parent: fakeWindow });
for (const [k, v] of Object.entries(fakeWindow)) {
  if (!(k in globalThis) || k === 'location' || k === 'navigator' || k === 'crypto') {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
}
globalThis.window = fakeWindow;
globalThis.document = fakeDocument;
globalThis.localStorage = fakeStorage;

// ---- Controllable Tauri IPC mock ----
const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
const { emit } = await import('@tauri-apps/api/event');
mockWindows('main');

const calls = [];
let mockModsEnabled = true;
let mockReadiness = { kind: 'ready', detail: '' };
let mockSetupStatus = {
  progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' },
  complete: true, started: true, rebuild: false, last_change_ms: null, cpu_active: null,
};
let mockUpdateOffer = { tag: 'v0.7.1', name: 'Recompia 0.7.1', date: '2026-11-05T17:30:00Z', url: 'https://github.com/Dittobyte/Recompia/releases/tag/v0.7.1', size: 148_000_000 };
let mockReleases = [
  { tag: 'v0.7.1', name: 'Recompia 0.7.1', date: '2026-11-05T17:30:00Z', body: '### Highlights\n- Bug fixes', url: 'https://github.com/Dittobyte/Recompia/releases/tag/v0.7.1' },
  { tag: 'v0.7.0', name: 'Recompia 0.7.0', date: '2026-10-30T18:12:00Z', body: '### Highlights\n- Release', url: 'https://github.com/Dittobyte/Recompia/releases/tag/v0.7.0' },
];
const mockBuilds = [
  { tag: 'v0.7.1', name: 'Recompia 0.7.1', date: '2026-11-05T17:30:00Z', notes: '', url: '', prerelease: false, installable: true, relation: 'newer', risk: 'none', reasons: [] },
  { tag: 'v0.7.0', name: 'Recompia 0.7.0', date: '2026-10-30T18:12:00Z', notes: '', url: '', prerelease: false, installable: true, relation: 'installed', risk: 'none', reasons: [] },
  { tag: 'v0.6.2', name: 'Recompia 0.6.2', date: '2026-10-11T09:40:00Z', notes: '', url: '', prerelease: false, installable: true, relation: 'older', risk: 'low', reasons: ['Game code may have to be built again.'] },
];
let mockCfg = { dump_dir: 'D:/Dumps/Game', channel: 'stable', picked_version: '', online_asked: true, gentle_build: false };
let mockStorage = { mode: 'loose', loose_files: 1000, loose_bytes: 2 * 2 ** 30, archive_shaders: 0, archive_bytes: 0, archive_raw_bytes: 0, free_estimate: 1.5 * 2 ** 30, complete: true, running: false };
let mockZonith = {
  supported: true,
  releases: [{ tag: 'v0.5.1', name: 'Zonith 0.5.1', date: '2026-11-26T18:00:00Z', body: '### Fixed\n- Fixes', url: 'https://github.com/Dittobyte/Zonith/releases/tag/v0.5.1', prerelease: false }],
  latest: { tag: 'v0.5.1', name: 'Zonith 0.5.1', date: '2026-11-26T18:00:00Z', url: 'https://github.com/Dittobyte/Zonith/releases/tag/v0.5.1', asset: 'TotK-Setup-0.5.1-windows.zip', size: 150_000_000 },
  release_error: null,
  installed: { tag: 'v0.5.0', path: 'C:/Zonith' },
  game: { path: 'C:/Games/Zonith', release: '0.5.0', ready: true, stale: false },
  update: true,
  job: null,
  running: false,
};
let mockCrest = {
  supported: true,
  releases: [{ tag: 'v0.2.0', name: 'Crest 0.2.0', date: '2026-12-04T12:00:00Z', body: '### Fixed\n- Shadows', url: 'https://github.com/Dittobyte/Crest/releases/tag/v0.2.0', prerelease: false }],
  latest: { tag: 'v0.2.0', name: 'Crest 0.2.0', date: '2026-12-04T12:00:00Z', url: 'https://github.com/Dittobyte/Crest/releases/tag/v0.2.0', asset: 'Crest-0.2.0-win64.zip', size: 170_000_000 },
  release_error: null,
  installed: { tag: 'v0.1.1', path: 'C:/Crest/game' },
  update: true,
  dump: 'D:/Dumps/Crest',
  host: { format: 1, version: '0.1.1', state: 'ready', message: 'Ready to play', steps: [], paths: { install: 'C:/Crest/game', exe: 'C:/Crest/game/Crest.exe' } },
  host_error: null,
  job: null,
  prepare: null,
  running: false,
};

mockIPC((cmd, args) => {
  calls.push([cmd, args]);
  switch (cmd) {
    case 'launcher_state':
      return { readiness: mockReadiness, game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false, exe_exists: true, builds_exe: true, dump: { path: 'D:/Dumps/Game', kind: 'update', version: '3.0.0' }, version: '0.7.0', updated: false, play_after_update: false };
    case 'setup_status': return structuredClone(mockSetupStatus);
    case 'game_status': return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases': return { releases: mockReleases, update: mockUpdateOffer };
    case 'list_builds': return structuredClone(mockBuilds);
    case 'get_config': return structuredClone(mockCfg);
    case 'save_config': mockCfg = { ...mockCfg, ...args.config }; return null;
    case 'get_overview': return { game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false, exe_exists: true, builds_exe: true, can_optimize: false, optimize_note: '' };
    case 'preflight': return { checks: [{ id: 'disk', level: 'ok', title: 'Disk', detail: '100 GB' }], blocked: false, warnings: 0, need_bytes: 14 * 2 ** 30, suggest_gentle: false };
    case 'play': return null;
    case 'install_update': return new Promise(() => {}); // stays running until cancelled or inspected
    case 'set_update_play_after': return null;
    case 'install_version': return null;
    case 'cancel_update': return null;
    case 'start_setup': return null;
    case 'cancel_setup': return null;
    case 'compact_shaders': return { finished: true, shaders: 1000, raw_bytes: 2 * 2 ** 30, disk_bytes: 0.5 * 2 ** 30, seconds: 1 };
    case 'shader_storage': return structuredClone(mockStorage);
    case 'save_log_bundle': return { path: 'C:/Users/Test/Downloads/recompia-logs-20261225.zip' };
    case 'open_link': return null;
    case 'open_game_file': return null;
    case 'open_setup_log': return null;
    case 'mods_list': return { mods: [{ id: 'fov', name: 'FOV', enabled: mockModsEnabled }] };
    case 'backup_status': return { count: 1, bytes: 1024, last: { created: '2026-12-25T10:00:00Z' } };
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 3600 };
    case 'achievements_view': return { list: [], earned: {} };
    case 'read_settings': return { pkp: {}, controls: {} };
    case 'saved_game_build': return '';
    case 'cloud_signin_state': return { state: 'off' };
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
    case 'pad_poll': return null;
    case 'coop_setup': return { state: 'ready', error: '' };
    case 'zonith_status': return structuredClone(mockZonith);
    case 'zonith_play': return null;
    case 'zonith_download': return null;
    case 'zonith_open_dir': return null;
    case 'crest_status': return structuredClone(mockCrest);
    case 'crest_play': return null;
    case 'crest_download': return null;
    case 'crest_prepare': return null;
    case 'crest_open_dir': return null;
    default: return null;
  }
}, { shouldMockEvents: true });

const { store } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { recompia } = await import('../src/games/recompia.js');
const { zonith } = await import('../src/games/zonith.js');
const { crest } = await import('../src/games/crest.js');
const { resetRecovery } = await import('../src/recover.js');
const { mountCountdown } = await import('../src/shell/countdown.js');
const { resetAutoPlayForTest, setClosingForTest } = await import('../src/play-when-done.js');
const recompiaOverview = await import('../src/pages/recompia-overview.js');
const zonithOverview = await import('../src/pages/zonith-overview.js');
const crestOverview = await import('../src/pages/crest-overview.js');

await store.start();
await crestStore.start();
resetAutoPlayForTest({ intervalMs: 15 });

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (ok, msg) => {
  if (!ok) {
    console.error(`FAIL: ${msg}`);
    bad++;
  }
};

function makeCtx(game) {
  const offs = [];
  return {
    game,
    tab: 'overview',
    mode: 'solo',
    params: {},
    get state() { return store.state; },
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    openTab() {},
    openSubpage() {},
    runBeforePlay: async () => true,
    cleanup() { offs.forEach((f) => f()); },
  };
}

const host = fakeDocument.createElement('div');
bodyEl.appendChild(host);

// =========================================================================
// 1. RECOMPIA: GET GOING AGAIN (step progression, skip mods, rollback, report)
// =========================================================================
resetRecovery('recompia', '0.7.0');
let ctx = makeCtx(recompia);
let dispose = recompiaOverview.render(host, ctx);
await tick(60);

// Crash #1: Start again is main button, others under Other ways
await emit('game-status', { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'retry', 'Crash #1: Start again is main button');
check(host.querySelector('.recover-other')?.textContent.includes('Start without mods'), 'Crash #1: Start without mods under Other ways');
check(host.querySelector('.recover-other')?.textContent.includes('Start with safe graphics'), 'Crash #1: Start with safe graphics under Other ways');
check(host.querySelector('.recover-other')?.textContent.includes('Go back to 0.6.2'), 'Crash #1: Previous version under Other ways');

// Click Report this problem -> calls save_log_bundle + open_link with clean repo issue URL
const linksBefore = calls.filter(([c]) => c === 'open_link').length;
const bundlesBefore = calls.filter(([c]) => c === 'save_log_bundle').length;
host.querySelector('[data-ov="report-problem"]')?.click();
await tick();
check(calls.filter(([c]) => c === 'save_log_bundle').length === bundlesBefore + 1, 'Report this problem saves log bundle');
const openLinkCall = calls.filter(([c]) => c === 'open_link')[linksBefore];
check(openLinkCall?.[1]?.url === 'https://github.com/Dittobyte/Recompia/issues/new?template=bug_report.yml', 'Report this problem opens clean Recompia issue URL');

// Click Start again -> crash #2 -> Start without mods becomes main
host.querySelector('[data-focus-key="recover-main"]')?.click();
await tick();
await emit('game-status', { state: 'exited', code: -1073741819, crashed: true, message: 'crash 2', files: [{ name: 'pkp.log', fresh: true }] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'without-mods', 'Crash #2: Start without mods becomes main button');
check(host.querySelector('#ov-alerts')?.textContent.includes('Stopped 2 times in a row'), 'Crash #2: shows consecutive crash count');

// Click Start without mods -> calls play({ withoutMods: true }) -> crash #3 -> Start with safe graphics becomes main
host.querySelector('[data-focus-key="recover-main"]')?.click();
await tick();
const lastPlayNoMods = calls.filter(([c]) => c === 'play').at(-1);
check(lastPlayNoMods?.[1]?.withoutMods === true, 'Start without mods calls play({ withoutMods: true })');

await emit('game-status', { state: 'exited', code: -1073741819, crashed: true, message: 'crash 3', files: [] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'safe-graphics', 'Crash #3: Start with safe graphics becomes main button');

// Click Start with safe graphics -> calls play({ safeGraphics: true }) -> crash #4 -> Go back to 0.6.2 becomes main
host.querySelector('[data-focus-key="recover-main"]')?.click();
await tick();
const lastPlaySafe = calls.filter(([c]) => c === 'play').at(-1);
check(lastPlaySafe?.[1]?.safeGraphics === true, 'Start with safe graphics calls play({ safeGraphics: true })');

await emit('game-status', { state: 'exited', code: -1073741819, crashed: true, message: 'crash 4', files: [] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'previous-version', 'Crash #4: Go back to previous version becomes main button');

// Click Go back to 0.6.2 -> opens rollback warning dialog -> confirming calls install_version with accepted: true
host.querySelector('[data-focus-key="recover-main"]')?.click();
await tick();
const dlg = fakeDocument.querySelector('dialog[open]');
check(!!dlg && dlg.textContent.includes('rollback-backups'), 'Previous version opens existing rollback confirmation dialog with backup warning');
dlg?.querySelector('[data-answer="ok"]')?.click();
await tick();
const verCall = calls.find(([c]) => c === 'install_version');
check(verCall?.[1]?.tag === 'v0.6.2' && verCall?.[1]?.accepted === true, 'Confirming rollback calls install_version with accepted: true');
store.patch({ update: null }, 'update');
await tick();

// Normal exit resets crash streak -> next crash starts at Start again
await emit('game-status', { state: 'exited', code: 0, crashed: false, message: 'exited normally', files: [] });
await tick();
await emit('game-status', { state: 'exited', code: 1, crashed: true, message: 'new crash', files: [] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'retry', 'Normal exit resets streak back to Start again');

// Skip Start without mods when 0 mods are on
dispose();
ctx.cleanup();
mockModsEnabled = false;
resetRecovery('recompia', '0.7.0');
ctx = makeCtx(recompia);
dispose = recompiaOverview.render(host, ctx);
await tick(60);
await emit('game-status', { state: 'exited', code: 1, crashed: true, message: 'c1', files: [] });
await tick();
host.querySelector('[data-focus-key="recover-main"]')?.click();
await tick();
await emit('game-status', { state: 'exited', code: 1, crashed: true, message: 'c2', files: [] });
await tick();
check(host.querySelector('[data-focus-key="recover-main"]')?.dataset.recoverStep === 'safe-graphics', 'No mods enabled: skips Start without mods straight to Start with safe graphics');
check(!host.querySelector('#ov-alerts')?.textContent.includes('Start without mods'), 'No mods enabled: Start without mods omitted from recovery options');
await emit('game-status', { state: 'idle', code: null, crashed: false, message: '', files: [] });
await tick();

// =========================================================================
// 2. RECOMPIA: UPDATE AND PLAY + PLAY WHEN IT'S DONE (Update & Shader packing)
// =========================================================================
check(!!host.querySelector('[data-ov="update-and-play"]'), 'Update offer shows Update and play button');
check(!host.querySelector('[data-ov="install-update"]'), 'Update offer omits duplicate Update button (kept in game bar)');
check(recompia.secondary(store.state)?.label?.includes('Update'), 'Game bar keeps Update alone button');

// Click Update and play -> calls install_update({ playAfter: true }) and shows switch ON beside update progress
host.querySelector('[data-ov="update-and-play"]')?.click();
await tick();
const updCall = calls.filter(([c]) => c === 'install_update').at(-1);
check(updCall?.[1]?.playAfter === true, 'Update and play calls install_update({ playAfter: true })');
const updPwdSw = host.querySelector('#ov-pwd-update');
check(!!updPwdSw && updPwdSw.getAttribute('aria-checked') === 'true', 'Update progress shows Play when it is done switch ON after Update and play');
// Toggle switch OFF -> calls set_update_play_after({ playAfter: false }) and keeps focus
updPwdSw.focus();
updPwdSw.click();
await tick();
check(fakeDocument.activeElement === updPwdSw && updPwdSw.getAttribute('aria-checked') === 'false', 'Toggling update Play when it is done preserves focus');
check(calls.some(([c, a]) => c === 'set_update_play_after' && a?.playAfter === false), 'Toggling update switch updates Rust play_after flag');
store.patch({ update: null }, 'update');
await tick();

// Shader packing: Play when it's done switch off by default; when turned ON and packing succeeds -> 10s countdown -> launches Play
resetAutoPlayForTest({ intervalMs: 15 });
const playsBeforeRepack = calls.filter(([c]) => c === 'play').length;
const repackPromise = store.compactShaders();
await tick(5);
// compactShaders finishes quickly in mock; test manual countdown start and cancel + completion!
await repackPromise;
resetAutoPlayForTest({ intervalMs: 15 });
const { onJobDone, setPlayWhenDone } = await import('../src/play-when-done.js');
const cdScreen = fakeDocument.createElement('div');
bodyEl.appendChild(cdScreen);
const shellCd = mountCountdown(cdScreen);
const offShellCd = store.subscribe((s) => shellCd.update(s));
setPlayWhenDone('recompia:repack', true);
const startedCd = onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:repack',
  failed: false,
  playableCheck: () => true,
  launch: () => store.play({ automatic: true }),
});
check(startedCd === true, 'Armed repack finishing starts 10s countdown');
await tick(10);
check(!host.querySelector('#ov-countdown'), 'Overview has no duplicate countdown copy');
check(shellCd.el.textContent.includes('Starting Recompia in') && !shellCd.el.hidden, 'Shell shows countdown banner');
// Cancel stops countdown without calling play
shellCd.el.querySelector('[data-pwd-cancel]')?.click();
await tick(250);
check(calls.filter(([c]) => c === 'play').length === playsBeforeRepack, 'Cancel stops countdown without launching Play');
offShellCd();
shellCd.dispose();
cdScreen.remove();

// Guard: open dialog prevents auto-start
resetAutoPlayForTest({ intervalMs: 10 });
setPlayWhenDone('recompia:setup', true);
const openDlg = fakeDocument.createElement('dialog');
openDlg.showModal();
bodyEl.appendChild(openDlg);
const blockedByDlg = onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:setup',
  failed: false,
  playableCheck: () => true,
  launch: () => store.play(),
});
check(blockedByDlg === false, 'Open dialog blocks auto-start');
openDlg.remove();

// Guard: another game running prevents auto-start
resetAutoPlayForTest({ intervalMs: 10 });
store.patch({ zonith: { ...store.state.zonith, running: true } }, 'zonith');
setPlayWhenDone('recompia:setup', true);
const blockedByGame = onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:setup',
  failed: false,
  playableCheck: () => true,
  launch: () => store.play(),
});
check(blockedByGame === false, 'Another game running blocks auto-start');
store.patch({ zonith: { ...store.state.zonith, running: false } }, 'zonith');

// Guard: failed job prevents auto-start
resetAutoPlayForTest({ intervalMs: 10 });
setPlayWhenDone('recompia:setup', true);
const blockedByFail = onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:setup',
  failed: true,
  playableCheck: () => true,
  launch: () => store.play(),
});
check(blockedByFail === false, 'Failed job blocks auto-start');

// Guard: launcher closing cancels active countdown and never starts
resetAutoPlayForTest({ intervalMs: 10 });
setPlayWhenDone('recompia:setup', true);
onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:setup',
  failed: false,
  playableCheck: () => true,
  launch: () => store.play(),
});
setClosingForTest(true);
await tick(200);
check(calls.filter(([c]) => c === 'play').length === playsBeforeRepack, 'Launcher closing prevents auto-start');

// Happy path: countdown reaches 0 and launches Play
resetAutoPlayForTest({ intervalMs: 10 });
setPlayWhenDone('recompia:setup', true);
onJobDone({
  gameId: 'recompia',
  jobKey: 'recompia:setup',
  failed: false,
  playableCheck: () => true,
  launch: () => store.play(),
});
await tick(220);
check(calls.filter(([c]) => c === 'play').length === playsBeforeRepack + 1, 'Completed countdown launches Play');

// =========================================================================
// 3. STUCK SETUP (95% Linking pkp.exe, says "seems", Start this step again)
// =========================================================================
mockReadiness = { kind: 'resume', detail: 'Setup has not finished.' };
mockSetupStatus = {
  progress: { state: 'running', phase: 'link', done: 0, total: 1, message: 'Linking pkp.exe' },
  complete: false, started: true, rebuild: false,
  last_change_ms: Date.now() - 25 * 60 * 1000,
  cpu_active: false,
};
const cancelsBefore = calls.filter(([c]) => c === 'cancel_setup').length;
store.patch({
  app: { ...store.state.app, readiness: mockReadiness },
  setup: structuredClone(mockSetupStatus),
}, 'setup');
await tick(50);

const stuckEl = host.querySelector('#setup-stuck-slot');
check(!!stuckEl?.textContent.includes('seems stuck'), 'Stuck setup shows warning saying step seems stuck');
check(!!stuckEl?.textContent.includes('Nothing is stopped automatically'), 'Stuck setup reassures nothing is stopped automatically');
check(calls.filter(([c]) => c === 'cancel_setup').length === cancelsBefore, 'Stuck setup never stops setup by itself');

const setupPwdSw = host.querySelector('#setup-pwd-sw');
check(!!setupPwdSw && setupPwdSw.getAttribute('aria-checked') === 'false', 'Setup Play when it is done switch is off by default');
setupPwdSw.focus();
setupPwdSw.click();
await tick();
check(fakeDocument.activeElement === setupPwdSw && setupPwdSw.getAttribute('aria-checked') === 'true', 'Setup Play when it is done switch toggles in place without losing focus');

// Click "Start this step again" -> pauses setup, waits for cancelled, then continues with start_setup
const startsBefore = calls.filter(([c]) => c === 'start_setup').length;
host.querySelector('[data-setup-act="restart-step"]')?.click();
await tick(30);
check(calls.filter(([c]) => c === 'cancel_setup').length === cancelsBefore + 1, 'Start this step again calls cancel_setup (pause)');
// Simulate backend reporting paused
mockSetupStatus = { ...mockSetupStatus, progress: { state: 'cancelled', phase: 'link', done: 0, total: 1, message: 'Paused.' } };
await emit('setup-status', mockSetupStatus.progress);
await tick(60);
check(calls.filter(([c]) => c === 'start_setup').length === startsBefore + 1, 'Start this step again continues setup once paused');

dispose();
ctx.cleanup();

// =========================================================================
// 4. ZONITH & CREST: RECOVERY + UPDATE AND PLAY + REPORT
// =========================================================================
mockReadiness = { kind: 'ready', detail: '' };
store.patch({
  app: { ...store.state.app, readiness: mockReadiness },
  setup: { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false },
}, 'app');

// Zonith
resetRecovery('zonith', '0.5.0');
ctx = makeCtx(zonith);
dispose = zonithOverview.render(host, ctx);
await tick(40);
check(!!host.querySelector('[data-game-act="update-and-play"]'), 'Zonith update offer shows Update and play');
check(!host.querySelector('[data-game-act="download"]'), 'Zonith update offer omits duplicate Update button');
check(zonith.secondary(store.state)?.label?.includes('Update'), 'Zonith game bar keeps Update button');
await emit('zonith-game', { state: 'exited', code: -1073741819 });
await tick();
check(zonith.hasCrash(store.state) === true, 'Zonith records abnormal exit as crash');
check(host.querySelector('[data-focus-key="recover-main"]')?.textContent.includes('Start again'), 'Zonith crash shows Start again');
const zLinksBefore = calls.filter(([c]) => c === 'open_link').length;
host.querySelector('[data-focus-key="recover-report"]')?.click();
await tick();
check(calls.filter(([c]) => c === 'open_link')[zLinksBefore]?.[1]?.url === 'https://github.com/Dittobyte/Zonith/issues/new', 'Zonith Report this problem opens clean Zonith issue URL');
dispose();
ctx.cleanup();

// Crest
resetRecovery('crest', '0.1.1');
ctx = makeCtx(crest);
dispose = crestOverview.render(host, ctx);
await tick(40);
check(!!host.querySelector('[data-game-act="update-and-play"]'), 'Crest update offer shows Update and play');
check(!host.querySelector('[data-game-act="download"]'), 'Crest update offer omits duplicate Update button');
check(crest.secondary(store.state)?.label?.includes('Update'), 'Crest game bar keeps Update button');
await emit('crest-game', { state: 'exited', code: 4, message: 'AVX2 required.', setup: true });
await tick();
check(crest.hasCrash(store.state) === true, 'Crest records crash');
check(host.querySelector('[data-focus-key="recover-main"]')?.textContent.includes('Set up again'), 'Crest CPU crash offers Set up again first');
const cLinksBefore = calls.filter(([c]) => c === 'open_link').length;
host.querySelector('[data-focus-key="recover-report"]')?.click();
await tick();
check(calls.filter(([c]) => c === 'open_link')[cLinksBefore]?.[1]?.url === 'https://github.com/Dittobyte/Crest/issues/new', 'Crest Report this problem opens clean Crest issue URL');
dispose();
ctx.cleanup();

console.log(bad ? `RECOVER PAGE TESTS FAILED (${bad})` : 'recover page tests passed');
process.exit(bad ? 1 : 0);
