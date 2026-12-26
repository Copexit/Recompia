// Behaviour tests for Round 3 experience fixes (Items 1–13) and small new functions (notifications switch + Find "Play <game>").
// Run: node scripts/test-r3-experience.mjs   (from launcher/)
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

// ---- DOM shim with capture-phase dispatch, rect overrides, and dialog support ----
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
  if (s.includes(':first-child')) {
    const sibs = el.parentNode?.children || [];
    if (sibs[0] !== el) return false;
    s = s.replace(/:first-child/g, '');
  }
  s = s.replace(/:(last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root)/g, '');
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
      if (direct) { cur = cur.parentNode; if (!cur || !matchSimple(cur, target)) { ok = false; break; } }
      else { let p = cur.parentNode; while (p && !matchSimple(p, target)) p = p.parentNode; if (!p) { ok = false; break; } cur = p; }
    }
    if (ok) return true;
  }
  return false;
}

class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this._bubble = new Map();
    this._capture = new Map();
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  insertBefore(c, ref) {
    if (!c) return c;
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, c);
    else this.childNodes.push(c);
    return c;
  }
  removeChild(c) {
    const i = this.childNodes.indexOf(c);
    if (i >= 0) {
      if (this.contains(globalThis.document.activeElement) && c.contains?.(globalThis.document.activeElement)) {
        globalThis.document.activeElement = globalThis.document.body;
      }
      this.childNodes.splice(i, 1);
      c.parentNode = null;
    }
    return c;
  }
  remove() { this.parentNode?.removeChild(this); }
  replaceWith(node) {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i < 0) return;
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this.parentNode;
    this.parentNode.childNodes.splice(i, 1, node);
    this.parentNode = null;
  }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of ns) this.appendChild(n); }
  contains(o) { let n = o; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(t, fn, opts) {
    if (!fn) return;
    const cap = opts === true || !!(opts && opts.capture);
    const map = cap ? this._capture : this._bubble;
    if (!map.has(t)) map.set(t, new Set());
    map.get(t).add(fn);
  }
  removeEventListener(t, fn, opts) {
    const cap = opts === true || !!(opts && opts.capture);
    (cap ? this._capture : this._bubble).get(t)?.delete(fn);
  }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    const chain = [];
    for (let n = this; n; n = n.parentNode) chain.push(n);
    // Capture phase (root -> target)
    for (let i = chain.length - 1; i >= 0; i--) {
      if (ev._stop) break;
      const cur = chain[i];
      ev.currentTarget = cur;
      const fns = cur._capture.get(ev.type);
      if (fns) {
        for (const fn of [...fns]) {
          fn.call(cur, ev);
          if (ev._stopImmediate) break;
        }
      }
    }
    // Bubble phase (target -> root)
    for (let i = 0; i < chain.length; i++) {
      if (ev._stop) break;
      const cur = chain[i];
      ev.currentTarget = cur;
      const fns = cur._bubble.get(ev.type);
      if (fns) {
        for (const fn of [...fns]) {
          fn.call(cur, ev);
          if (ev._stopImmediate) break;
        }
      }
      if (!ev.bubbles) break;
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
  const s = String(html ?? ''), stack = [parent];
  let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const t = decodeHtml(s.slice(i, m.index)); if (t) stack.at(-1).appendChild(new FakeText(t)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { const close = m[1].toLowerCase(); for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === close) { stack.length = k; break; } continue; }
    const tag = m[2], attrsRaw = m[3] || '', selfClose = !!m[4] || VOID_TAGS.has(tag.toLowerCase());
    const el = new FakeElement(tag);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrsRaw)) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack.at(-1).appendChild(el);
    if (!selfClose) stack.push(el);
  }
  if (i < s.length) { const t = decodeHtml(s.slice(i)); if (t) stack.at(-1).appendChild(new FakeText(t)); }
}

let customRectProvider = null;
let customDisplayProvider = null;

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this._style = new Map();
    this._value = undefined;
    this.open = false;
    this.returnValue = '';
    this.scrollTop = 0;
    this.offsetWidth = 110;
    this.style = new Proxy(this._style, {
      get: (t, k) => k === 'setProperty' ? (p, v) => t.set(p, String(v)) : t.get(String(k)) ?? '',
      set: (t, k, v) => { t.set(String(k), String(v)); return true; },
    });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { this.setAttribute('data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), String(v)); return true; },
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
  set disabled(v) {
    if (v) {
      this.setAttribute('disabled', '');
      if (globalThis.document.activeElement === this) globalThis.document.activeElement = globalThis.document.body;
    } else {
      this.removeAttribute('disabled');
    }
  }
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
  set innerHTML(html) {
    if (this.contains(globalThis.document.activeElement) && globalThis.document.activeElement !== this) {
      globalThis.document.activeElement = globalThis.document.body;
    }
    this.childNodes = [];
    parseHtmlInto(this, html);
  }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let c = this; while (c && c.nodeType === 1) { if (c.matches(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { if (!this.disabled) globalThis.document.activeElement = this; }
  click(init = {}) { this.dispatchEvent(new FakeEvent('click', { bubbles: true, ...init })); }
  scrollIntoView() {}
  getBoundingClientRect() {
    if (customRectProvider) {
      const r = customRectProvider(this);
      if (r) return r;
    }
    return { left: 100, top: 200, right: 220, bottom: 246, width: 120, height: 46 };
  }
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(v = '') { this.returnValue = v; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.key = init.key || '';
    this.repeat = !!init.repeat;
    this.detail = init.detail ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.pointerType = init.pointerType || 'mouse';
    this.defaultPrevented = false;
    this._stop = false;
    this._stopImmediate = false;
    this.target = null;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; this._stopImmediate = true; }
}

const makeStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
  };
};
const localStore = makeStorage();
const sessionStore = makeStorage();
const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: bodyEl, hidden: false,
  hasFocus: () => false,
  createElement: (tag) => new FakeElement(tag),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel),
  querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument,
  innerHeight: 600,
  innerWidth: 1040,
  location: { href: 'http://localhost:5371/?s=ready', search: '?s=ready', pathname: '/', hash: '' },
  localStorage: localStore,
  sessionStorage: sessionStore,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false }),
  getComputedStyle: (el) => ({
    display: customDisplayProvider ? (customDisplayProvider(el) ?? 'block') : 'block',
    visibility: 'visible',
  }),
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  addEventListener: (t, fn, opts) => fakeDocument.addEventListener(t, fn, opts),
  removeEventListener: (t, fn, opts) => fakeDocument.removeEventListener(t, fn, opts),
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.CSS = { escape: (s) => String(s) };

const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
mockWindows('main');

const calls = [];
let mockCfg = {
  dump_dir: 'D:/Dumps/Game',
  game_dir: '',
  minimize_on_play: false,
  discord_presence: false,
  notify_on_done: true,
  online_asked: false,
  gentle_build: false,
  loose_shaders: false,
  channel: 'stable',
  picked_version: '',
  game: 'recompia',
};
let mockReadiness = { kind: 'ready', detail: '' };
let mockSetupStatus = { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
let mockPreflight = {
  checks: [{ id: 'disk', level: 'ok', title: 'Free disk space', detail: '112 GB free' }],
  blocked: false, warnings: 0, need_bytes: 14 * 2 ** 30, suggest_gentle: false,
};
let mockZonith = {
  supported: true,
  installed: null,
  game: null,
  latest: { tag: 'v0.5.1', size: 162 * 2 ** 20 },
  releases: [],
  running: false,
  job: null,
};
let mockCrest = {
  supported: true,
  installed: null,
  dump: '',
  host: null,
  latest: { tag: 'v0.2.0', size: 150 * 2 ** 20 },
  releases: [],
  running: false,
  job: null,
  prepare: null,
};

mockIPC((cmd, args) => {
  calls.push([cmd, args]);
  switch (cmd) {
    case 'launcher_state':
      return { readiness: mockReadiness, game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false, exe_exists: true, builds_exe: true, dump: mockReadiness.kind === 'no_files' ? null : { path: 'D:/Dumps/Game/updates/3.0.0', kind: 'update', version: '3.0.0' }, version: '0.8.0', updated: false };
    case 'setup_status': return structuredClone(mockSetupStatus);
    case 'game_status': return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases': return { releases: [{ tag: 'v0.8.0', name: 'Recompia 0.8.0', date: '2026-12-01T00:00:00Z', body: '### Highlights\n- Works' }], update: { tag: 'v0.8.1', name: 'Recompia 0.8.1', url: '' } };
    case 'get_config': return structuredClone(mockCfg);
    case 'save_config': mockCfg = { ...mockCfg, ...args.config }; return null;
    case 'read_settings': return { game_dir: 'C:/Games/Recompia', pkp_exists: true, controls_exists: true, pkp: {}, controls: {} };
    case 'preflight': return structuredClone(mockPreflight);
    case 'validate_dump': return { path: args.path, exists: true, errors: [], candidates: [{ kind: 'update', version: '3.0.0', path: `${args.path}/updates/3.0.0`, ok: true, checks: [] }], chosen: { kind: 'update', version: '3.0.0', path: `${args.path}/updates/3.0.0` }, aoc: [] };
    case 'start_setup': return null;
    case 'cancel_setup': return null;
    case 'play': return null;
    case 'install_update': return new Promise(() => {});
    case 'zonith_status': return structuredClone(mockZonith);
    case 'zonith_download':
      mockZonith.job = { state: 'download', done: 10, total: 100, pct: 10 };
      return null;
    case 'zonith_cancel':
      mockZonith.job = null;
      return null;
    case 'crest_status': return structuredClone(mockCrest);
    case 'crest_download':
      mockCrest.job = { state: 'download', done: 10, total: 100, pct: 10 };
      return null;
    case 'crest_cancel':
      mockCrest.job = null;
      mockCrest.prepare = null;
      return null;
    case 'get_overview': return { game_dir: 'C:/Games/Recompia', can_optimize: false };
    case 'coop_setup': return { state: 'ready', error: '' };
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 3600 };
    case 'mods_list': return { mods: [] };
    case 'backup_status': return { settings: { minutes: 0, keep: 10, on_exit: true }, count: 0, bytes: 0, last: null };
    case 'achievements_view': return { list: [], earned: {} };
    case 'shader_storage': return { mode: 'compact', complete: true };
    case 'saved_game_build': return '300';
    case 'cloud_signin_state': return { state: 'off' };
    case 'list_builds': return [];
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
    case 'pad_poll': return null;
    default: return null;
  }
}, { shouldMockEvents: true });

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    bad++;
  }
};
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const countCmd = (name) => calls.filter(([c]) => c === name).length;

const { store } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { createRouter } = await import('../src/shell/router.js');
const { installClickGuard } = await import('../src/shell/click-guard.js');
const { mountCountdown } = await import('../src/shell/countdown.js');
const { mountTopbar } = await import('../src/shell/topbar.js');
const { mountLibrary } = await import('../src/shell/library.js');
const { mountGameView } = await import('../src/shell/game-view.js');
const { mountFind } = await import('../src/shell/find.js');
const { recompia } = await import('../src/games/recompia.js');
const { zonith } = await import('../src/games/zonith.js');
const { crest } = await import('../src/games/crest.js');
const { setupOverallPct, taskOf } = await import('../src/action.js');
const { fromBackend } = await import('../src/backend-text.js');
const { isMustAskWarning, needsWarningDialog } = await import('../src/setup-model.js');
const { buildFindEntries, searchEntries } = await import('../src/find-model.js');
const { cancelPlayCountdown, getAutoPlayState, onJobDone, resetAutoPlayForTest, setPlayWhenDone } = await import('../src/play-when-done.js');
const { padBack, startGamepadNav } = await import('../src/gamepad-nav.js');
const { mountGeneral } = await import('../src/pages/launcher-general.js');
const { mountSetupView } = await import('../src/pages/setup-view.js');

await store.start();
await crestStore.start();

// =========================================================================
// 1. ITEM 1: Double-click guard (100, 200, 300 ms) + Update slot width hold
// =========================================================================
{
  let now = 10_000;
  const { dispose: disposeGuard, guard } = installClickGuard({ doc: fakeDocument, clock: () => now, guardMs: 500 });

  const pointerClick = (el, x, y, pointerType = 'mouse') => {
    el.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerType }));
    el.dispatchEvent(new FakeEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y, pointerType }));
  };

  // 1a. Install -> Cancel double-click at 100, 200, 300 ms on Zonith card (mouse & touch)
  for (const [delay, pType] of [[100, 'mouse'], [200, 'mouse'], [300, 'touch']]) {
    now += 1000;
    mockZonith.job = null;
    store.patch({ zonith: structuredClone(mockZonith) }, 'zonith');
    const router = createRouter();
    const libHost = fakeDocument.createElement('div');
    bodyEl.replaceChildren(libHost);
    const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
    lib.update(store.state);

    const zBtn = libHost.querySelector('[data-card-play="zonith"]');
    const dlBefore = countCmd('zonith_download');
    const cancelBefore = countCmd('zonith_cancel');

    // First deliberate click works immediately
    pointerClick(zBtn, 520, 520, pType);
    await tick(10);
    store.patch({ zonith: structuredClone(mockZonith) }, 'zonith');
    lib.update(store.state);
    check(countCmd('zonith_download') === dlBefore + 1, `1a(${delay}ms ${pType}): first Install click starts immediately`);
    check(zBtn.textContent.includes('Cancel'), `1a(${delay}ms): button became Cancel`);

    // Second click at +delay ms is blocked
    now += delay;
    pointerClick(zBtn, 520, 520, pType);
    await tick(10);
    check(countCmd('zonith_cancel') === cancelBefore, `1a(${delay}ms ${pType}): second click on Cancel does nothing`);

    // Deliberate click after 550 ms works
    now += 550;
    pointerClick(zBtn, 520, 520, pType);
    await tick(10);
    check(countCmd('zonith_cancel') === cancelBefore + 1, `1a(${delay}ms): deliberate Cancel after 550 ms works`);
    lib.dispose();
  }

  // 1b. Update on Recompia card holds slot width and double-click at 100/200/300 ms never presses Play
  {
    now += 1000;
    mockCfg.online_asked = true;
    const router = createRouter();
    const libHost = fakeDocument.createElement('div');
    bodyEl.replaceChildren(libHost);
    const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
    lib.update(store.state);

    const updBtn = libHost.querySelector('[data-card-update="recompia"]');
    const playBtn = libHost.querySelector('[data-card-play="recompia"]');
    const updSlot = libHost.querySelector('[data-card-upd-slot="recompia"]');
    const playsBefore = countCmd('play');
    const updsBefore = countCmd('install_update');

    pointerClick(updBtn, 340, 520);
    await tick(10);
    lib.update(store.state);
    check(countCmd('install_update') === updsBefore + 1, '1b: card Update starts immediately');
    check(updSlot.classList.contains('slot-hold') && !!updSlot.style.width, '1b: card Update slot keeps its width after click');

    for (const delay of [100, 200, 300]) {
      const clickAt = now + delay;
      const savedNow = now;
      now = clickAt;
      pointerClick(playBtn, 340, 520);
      await tick(5);
      now = savedNow;
    }
    check(countCmd('play') === playsBefore, '1b: rapid follow-up clicks at 100/200/300 ms never press Play');
    store.patch({ update: null }, 'update');
    lib.dispose();
  }

  // 1c. Update in game bar holds slot width and double-click at 100/200/300 ms never switches to Co-op
  {
    now += 1000;
    const router = createRouter();
    router.setMode('recompia', 'solo', { persist: false });
    const gvHost = fakeDocument.createElement('div');
    bodyEl.replaceChildren(gvHost);
    const gv = mountGameView(gvHost, router);
    router.openGame('recompia', { tab: 'overview' });
    gv.update(store.state, router.route);

    const secBtn = gvHost.querySelector('[data-ctl-secondary]');
    const coopBtn = gvHost.querySelector('[data-seg="game-mode"][data-value="coop"]');
    const secSlot = gvHost.querySelector('#ctl-secondary');

    pointerClick(secBtn, 810, 295);
    await tick(10);
    gv.update(store.state, router.route);
    check(secSlot.classList.contains('slot-hold') && !!secSlot.style.width, '1c: game bar Update slot keeps its width');

    for (const delay of [100, 200, 300]) {
      const savedNow = now;
      now += delay;
      pointerClick(coopBtn, 810, 295);
      now = savedNow;
    }
    check(router.modeOf('recompia') === 'solo', '1c: double-click on bar Update never switches to Co-op');
    store.patch({ update: null }, 'update');
    gv.dispose();
  }

  // 1d. Play / Set up + Dialog opening under the pointer: clicks at 100, 200, 300 ms blocked; at 550 ms allowed
  {
    now += 1000;
    const dlg = fakeDocument.createElement('dialog');
    dlg.innerHTML = `<button type="button" data-answer="ok">OK</button>`;
    bodyEl.replaceChildren(dlg);
    dlg.showModal();
    guard.noteDialogOpen(dlg, now);
    let okHits = 0;
    const okBtn = dlg.querySelector('[data-answer="ok"]');
    okBtn.addEventListener('click', () => { okHits++; });

    for (const delay of [100, 200, 300]) {
      const saved = now;
      now += delay;
      pointerClick(okBtn, 520, 300);
      now = saved;
    }
    check(okHits === 0, '1d: clicks at 100/200/300 ms inside a dialog that just opened are ignored');
    now += 550;
    pointerClick(okBtn, 520, 300);
    check(okHits === 1, '1d: deliberate click inside dialog after 550 ms works');
  }

  // 1e. Keyboard repeat (e.repeat = true) and rapid controller/keyboard action change blocked
  {
    now += 1000;
    const btn = fakeDocument.createElement('button');
    btn.textContent = 'Set up';
    bodyEl.replaceChildren(btn);
    let keyHits = 0;
    btn.addEventListener('keydown', () => { keyHits++; });
    btn.dispatchEvent(new FakeEvent('keydown', { bubbles: true, key: 'Enter', repeat: true }));
    check(keyHits === 0, '1e: keyboard repeat Enter on a button is blocked');

    let clicks = 0;
    btn.addEventListener('click', () => { clicks++; btn.textContent = 'Pause'; });
    btn.click({ detail: 0 }); // deliberate first keyboard/pad activation
    now += 150;
    btn.click({ detail: 0 }); // rapid repeat after action changed
    check(clicks === 1, '1e: keyboard/controller activation works first time and ignores repeat after action change');
  }

  disposeGuard();
}

// =========================================================================
// 2. ITEM 2: Shell countdown visible on every page; Esc & controller B cancel it
// =========================================================================
{
  resetAutoPlayForTest({ intervalMs: 500 });
  const appWrap = fakeDocument.createElement('div');
  const screenEl = fakeDocument.createElement('div');
  appWrap.appendChild(screenEl);
  bodyEl.replaceChildren(appWrap);
  const cd = mountCountdown(screenEl);
  const off = store.subscribe((s) => cd.update(s));

  setPlayWhenDone('recompia:setup', true);
  onJobDone({
    gameId: 'recompia',
    jobKey: 'recompia:setup',
    failed: false,
    playableCheck: () => true,
    launch: () => store.play({ automatic: true }),
  });
  check(!cd.el.hidden && cd.el.textContent.includes('Starting Recompia in'), '2: shell countdown shows on Games / any page');

  // Controller B cancels countdown
  startGamepadNav({
    cancelCountdown: () => {
      if (!getAutoPlayState().countdown) return false;
      cancelPlayCountdown();
      return true;
    },
    back: () => { throw new Error('back should not run when cancelling countdown'); },
  });
  padBack();
  check(!getAutoPlayState().countdown && cd.el.hidden, '2: controller B cancels countdown without navigating back');

  // Re-arm and verify Cancel button cancels
  setPlayWhenDone('recompia:setup', true);
  onJobDone({
    gameId: 'recompia',
    jobKey: 'recompia:setup',
    failed: false,
    playableCheck: () => true,
    launch: () => store.play({ automatic: true }),
  });
  check(!cd.el.hidden, '2: countdown visible again');
  cd.el.querySelector('[data-pwd-cancel]')?.click();
  check(!getAutoPlayState().countdown && cd.el.hidden, '2: Cancel button hides shell countdown');

  off();
  cd.dispose();
}

// =========================================================================
// 3. ITEM 3: Setup warnings above Set up button, seen tracking, "cannot start" always asks
// =========================================================================
{
  // Pure model checks
  const vulkanWarn = { id: 'vulkan', level: 'warn', title: 'No Vulkan GPU found', detail: 'Setup can finish without it, but the game cannot start.' };
  const cpuWarn = { id: 'cpu', level: 'warn', title: 'Intel CPU', detail: 'Turn on "Slower, keeps the PC usable".' };
  const avWarn = { id: 'av', level: 'warn', title: 'Antivirus', detail: 'Slow.' };
  check(isMustAskWarning(vulkanWarn) === true, '3: Vulkan "cannot start" warning is must-ask');
  check(isMustAskWarning(cpuWarn) === false, '3: CPU warning is not must-ask');
  check(needsWarningDialog({ checks: [vulkanWarn] }, ['vulkan']) === true, '3: "cannot start" warning ALWAYS asks even if seen');
  check(needsWarningDialog({ checks: [cpuWarn, avWarn] }, ['cpu']) === true, '3: unseen second warning triggers dialog');
  check(needsWarningDialog({ checks: [cpuWarn, avWarn] }, ['cpu', 'av']) === false, '3: all normal warnings seen skips duplicate dialog');

  // DOM order & off-screen warning is NOT seen
  mockReadiness = { kind: 'setup', detail: 'Press Set up.' };
  mockSetupStatus = { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: false, started: false, rebuild: false };
  mockPreflight = {
    checks: [{ id: 'disk', level: 'ok', title: 'Disk space', detail: '112 GB' }, cpuWarn, avWarn],
    blocked: false, warnings: 2, need_bytes: 14 * 2 ** 30, suggest_gentle: true,
  };
  await store.refresh();

  const viewEl = fakeDocument.createElement('main');
  viewEl.id = 'view';
  const host = fakeDocument.createElement('div');
  viewEl.appendChild(host);
  bodyEl.replaceChildren(viewEl);

  // Pretend 2nd warning (av) is below the window bottom (y=650 > 600)
  customRectProvider = (el) => {
    if (el.id === 'view') return { left: 0, top: 188, right: 1040, bottom: 600, width: 1040, height: 412 };
    if (el.dataset?.warnId === 'cpu') return { left: 20, top: 220, right: 900, bottom: 270, width: 880, height: 50 };
    if (el.dataset?.warnId === 'av') return { left: 20, top: 650, right: 900, bottom: 700, width: 880, height: 50 };
    return null;
  };

  const disposeSetup = mountSetupView(host, { game: recompia, mode: 'solo', openTab: () => {} }, { mode: 'overview' });
  await tick(50);

  const html = host.innerHTML;
  check(
    html.indexOf('id="setup-preflight-banner"') < html.indexOf('id="setup-preflight-top"')
    && html.indexOf('id="setup-preflight-top"') < html.indexOf('id="setup-primary-slot"'),
    '3: order is blockers -> warnings -> Set up button',
  );
  check(!!host.querySelector('#setup-preflight-top [data-warn-id="cpu"]'), '3: warnings render in #setup-preflight-top above Set up');
  check(!!host.querySelector('.setup-warn-toggle')?.textContent.includes('1 more warning'), '3: short-viewport toggle shows count of remaining warnings');

  // Clicking Set up with off-screen 2nd warning MUST open dialog
  const startsBefore = countCmd('start_setup');
  host.querySelector('#setup-primary-btn')?.click();
  await tick(40);
  const dlg1 = bodyEl.querySelector('dialog[open]');
  check(!!dlg1 && countCmd('start_setup') === startsBefore, '3: off-screen warning is not seen, so setup dialog asks');
  dlg1?.querySelector('[data-answer=""]')?.click();
  await tick(20);

  // Now put Vulkan "cannot start" warning ON SCREEN: clicking Set up MUST STILL ask!
  mockPreflight = { checks: [vulkanWarn], blocked: false, warnings: 1, need_bytes: 14 * 2 ** 30, suggest_gentle: false };
  customRectProvider = (el) => {
    if (el.id === 'view') return { left: 0, top: 188, right: 1040, bottom: 600, width: 1040, height: 412 };
    if (el.dataset?.warnId === 'vulkan') return { left: 20, top: 220, right: 900, bottom: 270, width: 880, height: 50 };
    return null;
  };
  host.querySelector('[data-setup-act="recheck-preflight"]')?.click();
  await tick(50);
  host.querySelector('#setup-primary-btn')?.click();
  await tick(40);
  const dlg2 = bodyEl.querySelector('dialog[open]');
  check(!!dlg2, '3: "the game cannot start" warning always asks even when visible on screen');
  dlg2?.querySelector('[data-answer=""]')?.click();
  await tick(20);

  customRectProvider = null;
  disposeSetup();
}

// =========================================================================
// 4. ITEM 4: Automatic start never opens "Share that you are online?"
// =========================================================================
{
  mockReadiness = { kind: 'ready', detail: '' };
  mockSetupStatus = { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
  mockCfg.online_asked = false;
  await store.refresh();

  const playsBefore = countCmd('play');
  await store.play({ automatic: true });
  await tick(20);
  check(!bodyEl.querySelector('dialog[open]'), '4: automatic Play opens no dialog');
  check(countCmd('play') === playsBefore + 1, '4: automatic Play launches the game immediately');
  check(mockCfg.online_asked === false, '4: online_asked remains false so manual Play will ask later');

  // Next manual Play DOES ask "Share that you are online?"
  const manualPlay = store.play();
  await tick(30);
  const onlineDlg = bodyEl.querySelector('dialog[open]');
  check(!!onlineDlg && onlineDlg.textContent.includes('Share that you are online?'), '4: next Play by hand opens "Share that you are online?"');
  onlineDlg?.querySelector('[data-answer=""]')?.click();
  await manualPlay;
}

// =========================================================================
// 5. ITEM 5 & 11: Setup progress on card/bar, one-click Continue setup, unified overall %
// =========================================================================
{
  // Item 11: 13% of step 1 of 3 (lift 12/100 -> 13%) is 4% overall
  const pLift = { state: 'running', phase: 'lift', done: 12, total: 100, message: 'Lifting' };
  check(setupOverallPct(pLift) === 4, `11: 13% of step 1 of 3 is 4% overall (got ${setupOverallPct(pLift)})`);
  check(setupOverallPct({ ...pLift, overall_pct: 12 }) === 12, '11: Rust overall_pct is used directly when present');

  store.patch({ setup: { progress: { state: 'running', phase: 'compile', done: 50, total: 100, overall_pct: 21, message: 'Compiling' }, complete: false, started: true } }, 'setup');
  const pri = recompia.primary(store.state, 'solo');
  check(pri.label === 'Setting up 21%' && !pri.disabled && pri.busy === true, `5: running setup button shows "Setting up 21%" (got "${pri.label}")`);
  let openedOv = false;
  pri.action({ openGame: (id, opts) => { if (id === 'recompia' && opts.tab === 'overview') openedOv = true; } });
  check(openedOv, '5: clicking "Setting up 21%" opens setup page (Overview)');

  const router = createRouter();
  const topHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost);
  const tb = mountTopbar(topHost, router);
  tb.update(store.state, router.route);
  check(topHost.querySelector('[data-top-game="recompia"] [data-top-pct]')?.textContent === '21%', '11: top tab shows overall 21%');

  // Crest preparing also shows progress on card/bar and opens Crest Overview
  store.patch({ crest: { ...mockCrest, installed: { tag: 'v0.2.0' }, dump: 'D:/Dumps/Crest', prepare: { state: 'running', pct: 42, message: 'Shaders' } } }, 'crest');
  const cPri = crest.primary(store.state);
  check(cPri.label === 'Setting up 42%' && cPri.hideOnOverview === true, `5: Crest preparing shows "Setting up 42%" (got "${cPri.label}")`);

  // One-click "Continue setup" on Recompia card (clean preflight -> starts at once; with warning -> asks first)
  mockReadiness = { kind: 'resume', detail: 'Setup paused.' };
  mockSetupStatus = { progress: { state: 'cancelled', phase: 'compile', done: 50, total: 100, message: 'Paused.' }, complete: false, started: true, rebuild: false };
  mockPreflight = { checks: [{ id: 'disk', level: 'ok', title: 'Disk', detail: '100 GB' }], blocked: false, warnings: 0, need_bytes: 14 * 2 ** 30, suggest_gentle: false };
  await store.refresh();

  const startsBefore = countCmd('start_setup');
  const contPri = recompia.primary(store.state, 'solo');
  check(contPri.label === 'Continue setup', '5: paused setup card primary says Continue setup');
  await contPri.action({ openGame: () => { throw new Error('Continue setup should continue at once'); } });
  check(countCmd('start_setup') === startsBefore + 1, '5: Continue setup on card continues setup at once when clean');

  // With a warning, Continue setup asks before starting
  mockPreflight = { checks: [{ id: 'av', level: 'warn', title: 'AV', detail: 'Slow.' }], blocked: false, warnings: 1, need_bytes: 14 * 2 ** 30, suggest_gentle: false };
  const startsBeforeWarn = countCmd('start_setup');
  const pendingCont = contPri.action({ openGame: () => {} });
  await tick(30);
  const warnDlg = bodyEl.querySelector('dialog[open]');
  check(!!warnDlg && countCmd('start_setup') === startsBeforeWarn, '5: Continue setup asks when preflight has warnings');
  warnDlg?.querySelector('[data-answer=""]')?.click();
  await pendingCont;
}

// =========================================================================
// 6, 7, 8, 9, 12 + NEW FUNCTIONS (Notify switch & Find "Play <game>")
// =========================================================================
{
  // Restore ready state
  mockReadiness = { kind: 'ready', detail: '' };
  mockSetupStatus = { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
  mockZonith = { ...mockZonith, installed: null, game: null, job: null };
  mockCrest = { ...mockCrest, installed: null, dump: '', host: null, job: null, prepare: null };
  await store.refresh();
  store.patch({ zonith: structuredClone(mockZonith), crest: structuredClone(mockCrest) }, 'app');

  // Item 6: slim header on every tab except Overview
  const router = createRouter();
  const gvHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(gvHost);
  const gv = mountGameView(gvHost, router);
  router.subscribe((route, meta) => gv.update(store.state, route, meta));
  router.openGame('recompia', { tab: 'overview' });
  await tick(20);
  check(!gvHost.querySelector('#stage')?.classList.contains('slim'), '6: Overview keeps tall header');
  for (const tab of ['mods', 'saves', 'settings']) {
    router.openTab(tab);
    await tick(20);
    check(gvHost.querySelector('#stage')?.classList.contains('slim'), `6: ${tab} tab uses slim 76 px header`);
  }
  gv.dispose();

  // Item 7: first-run choose page has always-visible decrypted/folder/.nup/.nx line
  mockReadiness = { kind: 'no_files', detail: 'Choose files.' };
  await store.refresh();
  const sHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(sHost);
  const dSetup = mountSetupView(sHost, { game: recompia, mode: 'solo', openTab: () => {} }, { mode: 'overview' });
  await tick(30);
  const needLine = sHost.querySelector('#setup-choose-need')?.textContent || '';
  check(/decrypted/i.test(needLine) && /\.nup/i.test(needLine) && /\.nx/i.test(needLine), `7: visible files line explains decrypted + folder + .nup/.nx ("${needLine}")`);
  dSetup();
  mockReadiness = { kind: 'ready', detail: '' };
  await store.refresh();

  // Item 8: Zonith and Crest pre-Install copy shows real space/time info
  const zHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(zHost);
  const dZ = zonith.overview.render(zHost, { game: zonith, on: (fn) => store.subscribe(fn) });
  check(zHost.textContent.includes('36 GB') && zHost.textContent.includes('20 GB'), '8: Zonith pre-Install shows 36 GB / 20 GB free space');
  dZ?.();

  const cHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(cHost);
  const dC = crest.overview.render(cHost, { game: crest, on: (fn) => store.subscribe(fn) });
  check(cHost.textContent.includes('30 GB') && cHost.textContent.includes('an hour or more'), '8: Crest pre-Install shows 30 GB free space and hour-or-more note');
  dC?.();

  // Item 9: Intel warning uses "Slower, keeps the PC usable"
  const intelMsg = 'Intel Core i9-14900K runs microcode 0x123. These CPUs can become unstable, and crash Windows under long heavy loads like the shader translation (1 to 2 hours on every core), until the motherboard\'s BIOS carries Intel\'s microcode fix (0x12B or newer). Update the BIOS from your motherboard maker first, and turn on "Slower, keeps the PC usable" below.';
  check(fromBackend(intelMsg).includes('"Slower, keeps the PC usable"'), '9: backend-text recognizes updated Intel switch name');

  // Item 12: initial focus lands on first card's Play button
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(libHost);
  fakeDocument.activeElement = bodyEl;
  const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
  lib.update(store.state);
  check(fakeDocument.activeElement?.dataset?.cardPlay === 'recompia', '12: initial focus lands on first card Play button');
  lib.dispose();

  // New function A: Settings > General has Notify switch ON by default and saves notify_on_done
  const lgHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(lgHost);
  const dLg = mountGeneral(lgHost, { on: (fn) => store.subscribe(fn) });
  await tick(30);
  const nSw = lgHost.querySelector('#launcher-notify');
  check(!!nSw && nSw.getAttribute('aria-checked') === 'true', 'NewA: Settings > General notification switch defaults ON');
  nSw?.click();
  await tick(30);
  check(mockCfg.notify_on_done === false && nSw.getAttribute('aria-checked') === 'false', 'NewA: toggling notification switch persists notify_on_done');
  dLg?.();

  // New function B: Find box puts "Play <game>" first for ready games (and not for uninstalled games)
  const entries = buildFindEntries([recompia, zonith, crest], store.state, { modeOf: () => 'solo' });
  const hitByName = searchEntries(entries, 'recompia');
  const hitByPrefix = searchEntries(entries, 'rec');
  const hitByPlay = searchEntries(entries, 'play');
  const hitUninstalled = searchEntries(entries, 'zonith');
  check(hitByName[0]?.id === 'play:recompia' && hitByName[0]?.title === 'Play Recompia', `NewB: "recompia" ranks "Play Recompia" first (got "${hitByName[0]?.title}")`);
  check(hitByPrefix[0]?.id === 'play:recompia', `NewB: "rec" ranks "Play Recompia" first (got "${hitByPrefix[0]?.id}")`);
  check(hitByPlay[0]?.id === 'play:recompia', `NewB: "play" ranks "Play Recompia" first (got "${hitByPlay[0]?.id}")`);
  check(hitUninstalled[0]?.id === 'game:zonith', `NewB: uninstalled Zonith has no "Play Zonith" (got "${hitUninstalled[0]?.id}")`);

  // Clicking "Play Recompia" in Find launches Recompia
  mockCfg.online_asked = true;
  const find = mountFind(router);
  find.open('recompia');
  await tick(20);
  const firstOpt = fakeDocument.querySelector('#find-dialog .find-item');
  check(firstOpt?.dataset?.findId === 'play:recompia', 'NewB: Find dialog displays "Play Recompia" as first option');
  const playsBefore = countCmd('play');
  firstOpt?.click();
  await tick(30);
  check(countCmd('play') === playsBefore + 1, 'NewB: selecting "Play Recompia" in Find starts the game');
  find.dispose();
}

console.log(bad ? `R3 EXPERIENCE TESTS FAILED (${bad})` : 'r3 experience tests passed');
process.exit(bad ? 1 : 0);
