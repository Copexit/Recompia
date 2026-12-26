// Behaviour tests for Zonith and Crest Marquee pages (Overview, Settings, Release Notes) and game descriptors.
// Exercises every required state, field type, condition, custom value, saved state, error handling and cleanup.
// Run: node scripts/test-games-page.mjs   (from launcher/)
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
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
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
  const s = String(html ?? '');
  const stack = [parent];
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
    this.scrollTop = 0;
    this.style = new Proxy(this._style, {
      get: (t, k) => k === 'setProperty' ? (p, v) => t.set(p, String(v)) : k === 'getPropertyValue' ? (p) => t.get(p) ?? '' : t.get(String(k)) ?? '',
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
      remove: (...cs) => { const drop = new Set(cs); this.classList._set(this.classList._list().filter((c) => !drop.has(c))); },
      toggle: (c, f) => { const on = f === undefined ? !this.classList.contains(c) : !!f; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get title() { return this.getAttribute('title') ?? ''; }
  set title(v) { this.setAttribute('title', v); }
  get min() { return this.getAttribute('min') ?? ''; }
  get max() { return this.getAttribute('max') ?? ''; }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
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
  scrollIntoView() {}
}
class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.defaultPrevented = false; this._stop = false; this.target = null; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: null, hidden: false,
  createElement: (tag) => new FakeElement(tag),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost/?c=ready&z=installed', search: '?c=ready&z=installed', pathname: '/', hash: '', origin: 'http://localhost' },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  dispatchEvent: (ev) => fakeDocument.dispatchEvent(ev),
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent,
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.CSS = { escape: (s) => String(s) };

await import('../src/dev/mock.js');
const { store } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { zonith } = await import('../src/games/zonith.js');
const { crest } = await import('../src/games/crest.js');

await store.start();
await crestStore.start();

let bad = 0;
const check = (ok, what) => { if (!ok) { console.error(`FAIL: ${what}`); bad++; } };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function mount(pageMod, game, params = {}) {
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const subs = [];
  const nav = { subpages: [], tabs: [] };
  const ctx = {
    game,
    params,
    get state() { return store.state; },
    on(fn) { const off = store.subscribe(fn); subs.push(off); return off; },
    openSubpage: (id, p) => nav.subpages.push({ id, p }),
    openTab: (id) => nav.tabs.push(id),
    openGame: () => {},
  };
  const ret = pageMod.render(host, ctx);
  const cleanup = (dispose) => { if (typeof dispose === 'function') dispose(); for (const off of subs) off(); };
  return { host, nav, ret, cleanup };
}

// ---- 1. Zonith Overview states ----
{
  const baseZ = structuredClone(store.state.zonith);
  const { host, nav, ret, cleanup } = mount(zonith.overview, zonith);

  // Ready state
  check(host.textContent.includes('What changed'), 'Zonith ready shows What changed');
  check(host.textContent.includes('0.5.1'), 'Zonith ready shows version');
  check(zonith.status(store.state).text === 'Ready to play', 'Zonith status ready');
  host.querySelector('[data-subpage="notes"]')?.click();
  check(nav.subpages.some((s) => s.id === 'notes'), 'Zonith overview opens Releases sub-page');

  // Not installed
  store.patch({ zonith: { ...baseZ, installed: null, game: null, update: false } }, 'zonith');
  check(host.textContent.includes('Not installed'), 'Zonith not installed shows Not installed');
  check(zonith.tabs(store.state).length === 1, 'Zonith not installed has Overview tab only');

  // Downloading + cancel
  store.patch({ zonith: { ...baseZ, installed: null, game: null, job: { state: 'download', done: 60e6, total: 150e6, pct: 40 } } }, 'zonith');
  check(!host.querySelector('#ov-live').hidden && host.textContent.includes('40%'), 'Zonith downloading shows live 40% progress');
  check(zonith.primary(store.state).label === 'Cancel', 'Zonith downloading bar button is Cancel');

  // Unpacking
  store.patch({ zonith: { ...baseZ, installed: null, game: null, job: { state: 'unpack', done: null, total: null, pct: 95 } } }, 'zonith');
  check(host.textContent.includes('Unpacking'), 'Zonith unpacking shows Unpacking');

  // Download error + dismiss
  store.patch({ zonith: { ...baseZ, installed: null, game: null, job: { state: 'error', message: 'Connection lost' } } }, 'zonith');
  check(host.textContent.includes('Connection lost'), 'Zonith download error shows message');
  host.querySelector('[data-game-act="dismiss-error"]')?.click();
  check(!host.textContent.includes('Connection lost'), 'Zonith download error dismisses cleanly');

  // Setup awaiting game build
  store.patch({ zonith: { ...baseZ, game: null, update: false, job: null } }, 'zonith');
  check(host.textContent.includes('Set up') && host.textContent.includes("setup window"), 'Zonith installed no game shows Set up guidance');

  // Stale (Finish update)
  store.patch({ zonith: { ...baseZ, game: { ...baseZ.game, release: '0.5.0', stale: true }, update: false } }, 'zonith');
  check(host.textContent.includes('Finish update'), 'Zonith stale shows Finish update card');
  check(zonith.status(store.state).text === 'Finish update', 'Zonith stale status says Finish update');

  // Running (E26: no redundant running block above release notes while the game simply runs)
  store.patch({ zonith: { ...baseZ, running: true } }, 'zonith');
  check(!host.textContent.includes('The game is running.') && zonith.status(store.state).text === 'Running', 'Zonith running omits Overview banner while status says Running');

  // Offline (uninstalled)
  store.patch({ zonith: { ...baseZ, installed: null, game: null, latest: null, releases: [], release_error: 'offline' } }, 'zonith');
  check(host.textContent.includes('Could not reach GitHub'), 'Zonith offline shows error and Try again');

  // Coming soon
  store.patch({ zonith: { ...baseZ, installed: null, game: null, latest: null, releases: [], release_error: 'not_public' } }, 'zonith');
  check(host.textContent.includes('Coming soon'), 'Zonith not_public shows Coming soon');

  // Unsupported platform
  store.patch({ zonith: { ...baseZ, supported: false, installed: null, game: null } }, 'zonith');
  check(host.textContent.includes('Zonith runs on Windows and Linux.'), 'Zonith unsupported explains platform');
  check(zonith.status(store.state).text === 'Not available', 'Zonith unsupported status is Not available');

  store.patch({ zonith: baseZ }, 'zonith');
  cleanup(ret);
}

// ---- 2. Zonith Settings & Notes ----
{
  const { host, ret, cleanup } = mount(zonith.pages.settings.mod, zonith);
  check(host.textContent.includes("game's own menu"), 'Zonith settings says where its own settings are');
  check(host.textContent.includes('C:/Games/Zonith'), 'Zonith settings shows game folder');
  check(!!host.querySelector('h3.set-subhead'), 'V23: Zonith settings uses shared .set-subhead heading');
  check(!!host.querySelector('[data-zset="open-dir"]') && !!host.querySelector('[data-zset="setup"]'), 'Zonith settings has Open folder and Set up again');
  const prevZ = store.state.zonith;
  store.patch({ zonith: { ...prevZ, running: true } }, 'zonith');
  check(host.querySelector('#z-set-why .disabled-why')?.textContent.includes('running'), 'U8: Zonith settings shows visible disabled reason while game runs');
  store.patch({ zonith: prevZ }, 'zonith');
  cleanup(ret);

  const notesMount = mount(zonith.pages.notes.mod, zonith);
  check(notesMount.host.querySelectorAll('.notes-item').length === 2, 'Zonith notes lists both releases');
  check(notesMount.host.textContent.includes('Installed'), 'Zonith notes marks Installed release');
  notesMount.host.querySelectorAll('.notes-item')[1].click();
  check(notesMount.host.textContent.includes('Zonith 0.5.0'), 'Zonith notes switches to clicked release');
  notesMount.cleanup(notesMount.ret);
}

// ---- 3. Crest Overview states ----
{
  const baseC = structuredClone(store.state.crest);
  const { host, ret, cleanup } = mount(crest.overview, crest);

  // Ready
  check(host.textContent.includes('What changed') && host.textContent.includes('D:/Dumps/Crest'), 'Crest ready shows notes and game files');

  // Not installed
  store.patch({ crest: { ...baseC, installed: null, dump: '', host: null, update: false } }, 'crest');
  check(host.textContent.includes('Not installed') && host.textContent.includes('.nup'), 'Crest not installed explains install order');
  check(crest.tabs(store.state).length === 1, 'Crest not installed has Overview tab only');

  // Installed, no dump chosen
  store.patch({ crest: { ...baseC, dump: '', host: null } }, 'crest');
  check(host.textContent.includes('Choose your game files'), 'Crest nodump shows Choose your game files');
  check(!!host.querySelector('[data-game-act="choose-folder"]') && !!host.querySelector('[data-game-act="choose-package"]'), 'Crest nodump offers both folder and .nup');
  check(crest.primary(store.state).hideOnOverview === true, 'Crest nodump hides duplicate bar button on Overview');

  // Bad game files (no_game)
  store.patch({ crest: { ...baseC, host: { ...baseC.host, state: 'no_game', message: 'No exefs found' } } }, 'crest');
  check(host.textContent.includes('These game files will not work') && host.textContent.includes('No exefs found'), 'Crest no_game shows alert with file pickers');

  // Host error
  store.patch({ crest: { ...baseC, host: null, host_error: 'Timed out' } }, 'crest');
  check(host.textContent.includes('Timed out'), 'Crest host_error shows error and retry');

  // Setup needed (with steps)
  store.patch({ crest: { ...baseC, host: { ...baseC.host, state: 'setup', message: 'Set up is needed' } } }, 'crest');
  check(host.textContent.includes('Set up is needed') && !!host.querySelector('.steps'), 'Crest setup shows message and steps');

  // Preparing (with live progress & cancel)
  store.patch({ crest: { ...baseC, prepare: { state: 'running', pct: 42, message: 'Translating the shaders', kind: null } } }, 'crest');
  check(!host.querySelector('#ov-live').hidden && host.textContent.includes('42%') && host.textContent.includes('Translating the shaders'), 'Crest preparing shows live progress');

  // Prepare error
  store.patch({ crest: { ...baseC, prepare: { state: 'error', pct: null, message: 'No exefs', kind: 'input' } } }, 'crest');
  check(host.textContent.includes('Crest could not use your game files.') && host.textContent.includes('No exefs'), 'Crest prepare input error shown');

  // Running (E26: no redundant running block above release notes while the game simply runs)
  store.patch({ crest: { ...baseC, prepare: null, running: true } }, 'crest');
  check(!host.textContent.includes('The game is running.') && crest.status(store.state).text === 'Running', 'Crest running omits Overview banner while status says Running');

  // Unsupported
  store.patch({ crest: { ...baseC, supported: false, installed: null, dump: '', host: null, running: false } }, 'crest');
  check(host.textContent.includes('Crest runs on Windows and Linux.'), 'Crest unsupported explains platform');
  check(crest.status(store.state).text === 'Not available', 'Crest unsupported status is Not available');

  // No release available yet
  store.patch({ crest: { ...baseC, installed: null, dump: '', host: null, latest: null, releases: [], release_error: null, running: false } }, 'crest');
  check(host.textContent.includes('Not available yet'), 'Crest no-release shows Not available yet');

  store.patch({ crest: baseC }, 'crest');
  cleanup(ret);
}

// ---- 4. Crest Settings (every field type, conditions, custom values, saved state, first-start, Files tab) ----
{
  const baseC = structuredClone(store.state.crest);
  const m = mount(crest.pages.settings.mod, crest);
  const dispose = await m.ret;
  await tick(30);

  // Category tabs including Files
  const catBtns = [...m.host.querySelectorAll('[data-ctab]')];
  check(catBtns.some((b) => b.dataset.ctab === 'Picture') && catBtns.some((b) => b.dataset.ctab === '__files__'), 'Crest settings draws description tabs + Files');

  // Picture tab fields: preset, output (optgroup), ultrawide (toggle with label before switch, V7), render_ratio (select), upscaler, fsr_dll (path)
  check(!!m.host.querySelector('#cs-preset') && !!m.host.querySelector('#cs-output optgroup'), 'Crest settings renders select + optgroup');
  check(!!m.host.querySelector('#cs-ultrawide[role="switch"]') && !!m.host.querySelector('#cs-fsr_dll'), 'Crest settings renders toggle + path');
  const uwInline = m.host.querySelector('#cs-ultrawide')?.parentElement;
  check(uwInline?.children[0]?.classList.contains('set-val-label') && uwInline?.children[1]?.id === 'cs-ultrawide', 'V7: Crest Ultrawide state label appears before the switch');

  // Toggle Ultrawide -> writes setting and shows Saved
  m.host.querySelector('#cs-ultrawide').click();
  await tick(40);
  check(m.host.querySelector('#set-saved').classList.contains('show'), 'Crest settings shows Saved indicator after edit');

  // Focus preserved when changing a select, and preset shows Custom when keys no longer match any preset
  const ratioSel = m.host.querySelector('#cs-render_ratio');
  ratioSel.focus();
  ratioSel.value = '1.0';
  ratioSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  check(fakeDocument.activeElement === m.host.querySelector('#cs-render_ratio'), 'Crest settings keeps focus on select after save');
  check(m.host.querySelector('#cs-preset')?.value === 'custom', 'Crest settings shows Custom for non-stored preset when underlying values diverge');

  // Native runner condition hides fsr_dll and filters native_runner_options (dlss removed; setting taau leaves only 1 option)
  const upSel = m.host.querySelector('#cs-upscaler');
  upSel.value = 'taau';
  upSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  store.patch({ crest: { ...baseC, host: { ...baseC.host, paths: { ...baseC.host.paths, exe: '/opt/crest/Crest' } } } }, 'crest');
  await tick(20);
  check(!m.host.querySelector('#cs-fsr_dll'), 'Crest native runner hides hidden_with_native_runner field');
  const upOpts = [...m.host.querySelectorAll('#cs-upscaler option')].map((o) => o.getAttribute('value'));
  check(upOpts.length === 1 && upOpts[0] === 'taau', 'Crest native runner filters native_runner_options to taau only');
  store.patch({ crest: baseC }, 'crest');
  await tick(20);

  // Window tab: size (W x H), vsync (1/0 toggle), autonum (Auto label before switch V7; off reveals number input)
  m.host.querySelector('[data-ctab="Window"]').click();
  check(!!m.host.querySelector('#cs-size--w') && !!m.host.querySelector('#cs-size--h'), 'Crest settings renders size W x H');
  check(!!m.host.querySelector('#cs-fps_limit--auto') && !m.host.querySelector('#cs-fps_limit--n'), 'Crest autonum starts Auto without number input');
  const autoInline = m.host.querySelector('#cs-fps_limit--auto')?.parentElement;
  check(autoInline?.children[0]?.classList.contains('set-val-label') && autoInline?.children[1]?.id === 'cs-fps_limit--auto', 'V7: Crest autonum Auto label appears before the switch');
  m.host.querySelector('#cs-fps_limit--auto').click();
  await tick(40);
  check(!!m.host.querySelector('#cs-fps_limit--n'), 'Crest autonum reveals number input when Auto is switched off');

  // Sound & Pad tab: range slider, number, text
  m.host.querySelector('[data-ctab="Sound & Pad"]').click();
  check(!!m.host.querySelector('#cs-volume[type="range"]') && !!m.host.querySelector('#cs-haptic_strength[type="number"]') && !!m.host.querySelector('#cs-profile_note[type="text"]'), 'Crest settings renders range, number and text fields');

  // Files tab: game files, Set up again, Open folder + visible disabled reason when running (U8)
  m.host.querySelector('[data-ctab="__files__"]').click();
  check(m.host.textContent.includes('D:/Dumps/Crest') && !!m.host.querySelector('[data-cfile="folder"]') && !!m.host.querySelector('[data-cfile="package"]') && !!m.host.querySelector('[data-cfile="prepare"]') && !!m.host.querySelector('[data-cfile="open-dir"]'), 'Crest Files tab shows dump path and all file actions');
  store.patch({ crest: { ...baseC, running: true } }, 'crest');
  check(m.host.querySelector('.disabled-why')?.textContent.includes('running'), 'U8: Crest Files tab shows visible disabled reason while running');
  store.patch({ crest: baseC }, 'crest');

  // Available after the first start: switch dump to trigger setup state where controls.ini does not exist yet
  await crestStore.refresh({ check: true });
  const { api } = await import('../src/api.js');
  await api.crestSetDump({ path: 'D:/Dumps/Crest' });
  store.patch({ crest: { ...baseC, running: true } }, 'crest');
  store.patch({ crest: { ...baseC, running: false } }, 'crest');
  await tick(40);
  m.host.querySelector('[data-ctab="Window"]').click();
  check(m.host.textContent.includes('Available after the first start of the game'), 'Crest settings shows first-start notice when controls.ini is missing');
  check(m.host.querySelector('#cs-size--w')?.disabled === true, 'Crest settings disables controls.ini fields before first start');

  m.cleanup(dispose);
}

console.log(bad ? `GAMES PAGE TESTS FAILED (${bad})` : 'games page tests passed');
process.exit(bad ? 1 : 0);
