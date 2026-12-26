// Regression tests for Round 2 behaviour fixes (Package H):
// U8, U15, U18, U20, U21, X8, X9, X13.
// Run: node scripts/test-r2-behaviour.mjs   (from launcher/)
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
  const notRe = /:not\(([^)]+)\)/g;
  for (const m of s.matchAll(notRe)) if (matchSimple(el, m[1])) return false;
  s = s.replace(notRe, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root)/g, '');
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
  constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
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
  addEventListener(t, fn) { if (!fn) return; if (!this._listeners.has(t)) this._listeners.set(t, new Set()); this._listeners.get(t).add(fn); }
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
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'SELECT') {
      const opt = this.querySelector('option[selected]') || this.querySelector('option');
      return opt ? (opt.getAttribute('value') ?? opt.textContent) : '';
    }
    return this.getAttribute('value') ?? '';
  }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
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
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  scrollIntoView() {}
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(v = '') { this.returnValue = v; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}
class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.defaultPrevented = false; this._stop = false; this.target = null; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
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
  createElement: (tag) => new FakeElement(tag),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel),
  querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5319/?s=ready', search: '?s=ready', pathname: '/', hash: '', reload: () => {} },
  localStorage: localStore,
  sessionStorage: sessionStore,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.CSS = { escape: (s) => String(s) };

const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
mockWindows('main');

let installUpdateCalls = 0;
let zonithDownloadCalls = 0;
const savedConfigs = [];
let mockCfg = { game: 'recompia', online_asked: true, world_host: { world_dir: 'D:/Worlds/Demo World', port: 47620, password: '', max_players: 3, mode: 'relay', relay: '', server_id: 'demo-1' }, world_servers: [] };

mockIPC((cmd, args) => {
  switch (cmd) {
    case 'launcher_state':
      return { readiness: { kind: 'ready', detail: '' }, game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false, exe_exists: true, builds_exe: true, dump: { path: 'D:/Dumps/Game', kind: 'update', version: '3.0.0' }, version: '0.7.0', updated: false };
    case 'setup_status':
      return { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
    case 'game_status':
      return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases':
      return { releases: [{ tag: 'v0.7.0', name: 'Recompia 0.7.0', date: '2026-10-30T18:12:00Z', body: '### Highlights\n- Works' }], update: { tag: 'v0.7.1', name: 'Recompia 0.7.1', url: '' } };
    case 'get_config': return structuredClone(mockCfg);
    case 'save_config':
      mockCfg = { ...mockCfg, ...args.config };
      savedConfigs.push(structuredClone(mockCfg));
      return null;
    case 'read_settings': return { game_dir: 'C:/Games/Recompia', pkp_exists: true, controls_exists: true, pkp: {}, controls: {} };
    case 'install_update':
      installUpdateCalls++;
      return new Promise(() => {});
    case 'zonith_status':
      return { supported: true, installed: null, game: null, latest: { tag: 'v0.5.1', size: 157045707 }, releases: [], running: false, job: null };
    case 'zonith_download':
      zonithDownloadCalls++;
      return null;
    case 'crest_status':
      return { supported: true, installed: { tag: 'v0.2.0', path: 'C:/Games/Crest' }, dump: 'D:/Dumps/Crest', host: { state: 'ready', version: '0.2.0' }, latest: { tag: 'v0.2.0' }, releases: [], running: false, job: null, prepare: null };
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 3600 };
    case 'mods_list': return { mods: [] };
    case 'backup_status': return { count: 0, bytes: 0, last: null };
    case 'achievements_view': return { list: [], earned: {} };
    case 'shader_storage': return { mode: 'compact', complete: true };
    case 'saved_game_build': return '300';
    case 'cloud_signin_state': return { state: 'off' };
    case 'world_server_worlds': return [{ name: 'Demo World', path: 'D:/Worlds/Demo World', has_save: true, game: '3.0.0' }];
    case 'world_server_game': return '3.0.0';
    case 'world_server_has_starter': return true;
    case 'coop_setup': return { state: 'ready', error: '' };
    case 'world_server_status': return { running: false, ready: false, stopping: false, port: 47620, worldDir: '', logTail: [], clientExits: [] };
    case 'world_server_v2_saves': return [];
    case 'pictures_list': return { games: {} };
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
    default: return null;
  }
}, { shouldMockEvents: true });

let bad = 0;
const check = (ok, what) => { if (!ok) { console.error(`FAIL: ${what}`); bad++; } };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const { store } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { createRouter } = await import('../src/shell/router.js');
const { mountTopbar } = await import('../src/shell/topbar.js');
const { mountLibrary } = await import('../src/shell/library.js');
const { mountGameView } = await import('../src/shell/game-view.js');
const { recompia } = await import('../src/games/recompia.js');
const overviewMod = await import('../src/pages/recompia-overview.js');

await store.start();
await crestStore.start();

// ---- 1. U20: Error badge in topbar shows "!" while update dot is empty ----
{
  const router = createRouter();
  const topHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost);
  const tb = mountTopbar(topHost, router);
  tb.update(store.state, router.route);
  const dot = topHost.querySelector('[data-top-game="recompia"] [data-top-dot]');
  check(!dot.hidden && !dot.classList.contains('err') && dot.textContent === '', 'U20: update dot is visible without "!"');

  store.patch({ game: { state: 'exited', code: -1, crashed: true, message: 'boom', files: [] }, crashDismissed: false }, 'game');
  tb.update(store.state, router.route);
  check(!dot.hidden && dot.classList.contains('err') && dot.textContent === '!', 'U20: error badge shows "!" in top bar');

  store.patch({ game: { state: 'idle', code: null, crashed: false, message: '', files: [] }, crashDismissed: false }, 'game');
  tb.update(store.state, router.route);
  check(!dot.classList.contains('err') && dot.textContent === '', 'U20: clearing error removes "!" from top bar');
}

// ---- 2. U8 & U21: Card with update has Update button beside Play; card buttons have game-specific aria-labels ----
{
  const router = createRouter();
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(libHost);
  const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
  lib.update(store.state);

  const recPlay = libHost.querySelector('[data-card-play="recompia"]');
  const recUpd = libHost.querySelector('[data-card-update="recompia"]');
  const zonPlay = libHost.querySelector('[data-card-play="zonith"]');
  const crestPlay = libHost.querySelector('[data-card-play="crest"]');
  const crestUpd = libHost.querySelector('[data-card-update="crest"]');

  check(!!recUpd && recUpd.textContent.includes('Update'), 'U8: Recompia card with update shows Update button beside Play');
  check(!crestUpd, 'U8: Crest card without update has no Update button');
  check(recPlay?.getAttribute('aria-label') === 'Play Recompia', `U21: Recompia card Play aria-label ("${recPlay?.getAttribute('aria-label')}")`);
  check(recUpd?.getAttribute('aria-label') === 'Update Recompia', `U21: Recompia card Update aria-label ("${recUpd?.getAttribute('aria-label')}")`);
  check(zonPlay?.getAttribute('aria-label') === 'Install Zonith', `U21: Zonith card Install aria-label ("${zonPlay?.getAttribute('aria-label')}")`);
  check(crestPlay?.getAttribute('aria-label') === 'Play Crest', `U21: Crest card Play aria-label ("${crestPlay?.getAttribute('aria-label')}")`);

  const beforeUpd = installUpdateCalls;
  recUpd?.click();
  await tick();
  check(installUpdateCalls === beforeUpd + 1, 'U8: clicking card Update starts update');
  store.patch({ update: null, updateError: null }, 'update');
  lib.dispose();
}

// ---- 3. U18: Failed update block on Overview can be dismissed ----
{
  const ovHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(ovHost);
  store.patch({ updateError: 'Network timed out' }, 'update');
  const dispose = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {}, openSubpage: () => {}, openLauncher: () => {} });
  await tick();
  const dismissBtn = ovHost.querySelector('[data-ov="dismiss-update-error"]');
  check(!!dismissBtn && ovHost.textContent.includes('The update did not finish'), 'U18: update error block renders with Dismiss button');
  dismissBtn?.click();
  await tick();
  check(!store.state.updateError && !ovHost.textContent.includes('The update did not finish'), 'U18: clicking Dismiss closes failed update block');
  dispose?.();
}

// ---- 4. U15 & X8: Opening a game focuses main button (not BODY); Back label and active tab match what Back opens ----
{
  const router = createRouter();
  const gvHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(gvHost);
  const gv = mountGameView(gvHost, router);
  router.subscribe((route, meta) => gv.update(store.state, route, meta));

  fakeDocument.activeElement = bodyEl;
  router.openGame('recompia', { tab: 'overview' });
  await tick();
  check(fakeDocument.activeElement !== bodyEl && fakeDocument.activeElement?.dataset?.focusKey === 'ctl-primary', 'U15: opening a game focuses primary action instead of BODY');

  // X8: Open Pictures from Overview header -> Back opens Overview, so Back says "Overview" and active tab stays Overview
  gvHost.querySelector('[data-open-pictures]')?.click();
  await tick();
  check(gvHost.querySelector('[data-subpage-back]')?.textContent.includes('Overview'), `X8: Pictures opened from Overview has Back="Overview" (got "${gvHost.querySelector('[data-subpage-back]')?.textContent}")`);
  check(gvHost.querySelector('#game-nav [aria-current="page"]')?.dataset?.tab === 'overview', 'X8: Pictures opened from Overview keeps Overview tab active');
  gvHost.querySelector('[data-subpage-back]')?.click();
  await tick();
  check(router.route.tab === 'overview' && !router.route.subpage, 'X8: clicking Back returns to Overview');

  // X8: Open Setup from Settings tab -> Back says "Settings" and active tab stays Settings
  router.openTab('settings');
  await tick();
  router.openSubpage('setup');
  await tick();
  check(gvHost.querySelector('[data-subpage-back]')?.textContent.includes('Settings'), `X8: Setup opened from Settings has Back="Settings" (got "${gvHost.querySelector('[data-subpage-back]')?.textContent}")`);
  check(gvHost.querySelector('#game-nav [aria-current="page"]')?.dataset?.tab === 'settings', 'X8: Setup opened from Settings keeps Settings tab active');
  router.back();
  await tick();
  check(router.route.tab === 'settings' && !router.route.subpage, 'X8: clicking Back returns to Settings');

  // X8: Subpage -> Subpage (Overview -> New world -> Join a world) -> Back says "New world"
  router.openTab('overview');
  await tick();
  router.openSubpage('world-new');
  await tick();
  router.openSubpage('world-join');
  await tick();
  check(gvHost.querySelector('[data-subpage-back]')?.textContent.includes('New world'), `X8: Join a world opened from New world has Back="New world" (got "${gvHost.querySelector('[data-subpage-back]')?.textContent}")`);

  gv.dispose();
}

// ---- 5. X9: Looking at a game does NOT make it last-used; Play or Install DOES ----
{
  const router = createRouter();
  router.setLastGameId('recompia');
  savedConfigs.length = 0;

  const topHost = fakeDocument.createElement('div');
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost, libHost);
  const tb = mountTopbar(topHost, router);
  const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
  tb.update(store.state, router.route);
  lib.update(store.state);

  // Looking at Crest via Library card or Topbar or stepGame must NOT change lastGameId
  libHost.querySelector('[data-open-game="crest"]')?.click();
  await tick();
  check(router.lastGameId === 'recompia', 'X9: opening Crest from Library does not change lastGameId');
  topHost.querySelector('[data-top-game="zonith"]')?.click();
  await tick();
  check(router.lastGameId === 'recompia', 'X9: opening Zonith from Topbar does not change lastGameId');
  router.stepGame(1);
  await tick();
  check(router.lastGameId === 'recompia', 'X9: stepGame does not change lastGameId');
  check(savedConfigs.length === 0, 'X9: looking at games never saves config.game');

  // Installing Zonith from its card DOES remember Zonith as lastGameId
  libHost.querySelector('[data-card-play="zonith"]')?.click();
  await tick();
  check(zonithDownloadCalls === 1, 'X9 setup: Zonith Install invoked download');
  check(router.lastGameId === 'zonith' && savedConfigs.some((c) => c.game === 'zonith'), 'X9: installing Zonith remembers it as lastGameId');

  lib.dispose();
}

// ---- 6. X13: Switching Solo/Co-op from New world leaves co-op subpage for Overview (asking only when typed) ----
{
  const router = createRouter();
  router.setMode('recompia', 'coop', { persist: false });
  const gvHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(gvHost);
  const gv = mountGameView(gvHost, router);
  router.subscribe((route, meta) => gv.update(store.state, route, meta));

  router.openGame('recompia', { tab: 'overview' });
  await tick();
  router.openSubpage('world-new');
  await tick();
  check(router.route.subpage?.id === 'world-new', 'X13 setup: on world-new in coop');

  // With typed name, switching to Solo asks; Stay keeps world-new & coop
  const nameInp = gvHost.querySelector('#wn-name');
  nameInp.value = 'Draft Island';
  router.setMode('recompia', 'solo', { persist: false });
  await tick();
  const dlg1 = bodyEl.querySelector('dialog[open]');
  check(!!dlg1, 'X13: switching Solo/Co-op asks when New world has typed text');
  dlg1?.querySelector('[data-answer=""]')?.click();
  await tick();
  check(router.modeOf('recompia') === 'coop' && router.route.subpage?.id === 'world-new', 'X13: Stay keeps Co-op and New world form');

  // Confirming Leave switches to Solo and goes to Overview (not keeping world-new)
  router.setMode('recompia', 'solo', { persist: false });
  await tick();
  bodyEl.querySelector('dialog[open] [data-answer="ok"]')?.click();
  await tick();
  check(router.modeOf('recompia') === 'solo' && router.route.tab === 'overview' && !router.route.subpage, 'X13: switching to Solo goes to Solo Overview instead of keeping co-op subpage');

  // Blank New world switches to Solo Overview without asking
  router.setMode('recompia', 'coop', { persist: false });
  await tick();
  router.openSubpage('world-new');
  await tick();
  router.setMode('recompia', 'solo', { persist: false });
  await tick();
  check(!bodyEl.querySelector('dialog[open]') && router.modeOf('recompia') === 'solo' && !router.route.subpage, 'X13: blank New world switches to Solo Overview without prompting');

  gv.dispose();
}

console.log(bad ? `R2 BEHAVIOUR TESTS FAILED (${bad})` : 'r2 behaviour tests passed');
process.exit(bad ? 1 : 0);
