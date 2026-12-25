// End-to-end behaviour tests for the new Marquee setup sub-page and not-ready Overview views.
// Covers all not-ready scenarios, file/package/DLC picking, path typing, preflight warn/block + fix buttons,
// build options with in-place patching (no focus loss), progress ticks, Set up again, and co-op setup.
// Run: node scripts/test-setup-page.mjs   (from launcher/)
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';

// Stub static assets (.css, images, fonts) for Node.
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

// ---- Lightweight DOM shim (mirrors test-pages-render.mjs) ----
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
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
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
  get firstElementChild() { return this.children[0] ?? null; }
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
  close() { this.open = false; this.removeAttribute('open'); }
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
  document: fakeDocument, location: { href: 'http://localhost:5311/', search: '?clean', pathname: '/', hash: '' },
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

// ---- Custom controllable Tauri IPC mock ----
const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
mockWindows('main');

const calls = [];
let mockCfg = { dump_dir: '', gentle_build: false, optimized_build: false, tune_cpu: false, loose_shaders: false };
let mockOverview = { game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', managed: false, exe_exists: false, builds_exe: true, can_optimize: true, optimize_note: 'first_house' };
let mockPreflight = {
  checks: [{ id: 'disk', level: 'ok', title: 'Disk space', detail: '112 GB free' }],
  blocked: false, warnings: 0, need_bytes: 14 * 2 ** 30, suggest_gentle: false,
};
let mockCoop = { state: 'missing', error: '' };
let mockReadiness = { kind: 'no_files', detail: 'Choose your game files first.' };
let mockDump = null;
let mockBackupStatus = { settings: { minutes: 0, keep: 10, on_exit: false }, count: 0, bytes: 0, last: null };
let mockSetupStatus = { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: false, started: false, rebuild: false };

const goodCandidate = {
  kind: 'update', version: '3.0.0', path: 'D:/Dumps/Game/updates/3.0.0', exefs: 'D:/Dumps/Game/updates/3.0.0/exefs', romfs: 'D:/Dumps/Game/updates/3.0.0/romfs',
  romfs_base: '', romfs_files: 48211, romfs_bytes: 13_200_000_000, ok: true,
  checks: [{ label: 'exefs/main', ok: true }, { label: 'romfs/', ok: true }],
};
const baseCandidate = { ...goodCandidate, kind: 'base', version: '', path: 'D:/Dumps/Game/base', ok: false, checks: [{ label: 'romfs/', ok: false }] };

mockIPC((cmd, args) => {
  calls.push([cmd, args]);
  switch (cmd) {
    case 'launcher_state': return { readiness: mockReadiness, ...mockOverview, dump: mockDump, version: '0.8.0', updated: false };
    case 'setup_status': return structuredClone(mockSetupStatus);
    case 'game_status': return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases': return { releases: [], update: null };
    case 'get_config': return structuredClone(mockCfg);
    case 'save_config': mockCfg = { ...mockCfg, ...args.config }; return null;
    case 'get_overview': return structuredClone(mockOverview);
    case 'coop_setup': return structuredClone(mockCoop);
    case 'preflight': return structuredClone(mockPreflight);
    case 'validate_dump':
      if (/bad/i.test(args.path)) {
        return {
          path: args.path, exists: true,
          errors: ['Update 1.1.0 is too old.'],
          candidates: [{ ...goodCandidate, version: '1.1.0', ok: false, checks: [{ label: 'older version', ok: false }] }],
          chosen: null, aoc_dir: '', aoc: [],
        };
      }
      return { path: args.path, exists: true, errors: [], candidates: [goodCandidate, baseCandidate], chosen: goodCandidate, aoc_dir: `${args.path}/aoc`, aoc: ['0100F4300BF2D001'] };
    case 'save_dump':
      mockCfg.dump_dir = args.path;
      mockDump = { path: goodCandidate.path, kind: 'update', version: '3.0.0' };
      mockReadiness = { kind: 'setup', detail: 'Press Set up to build the game and prepare its shaders.' };
      return null;
    case 'pick_folder': return 'D:/Dumps/Game';
    case 'pick_package': return 'D:/Downloads/game-3.0.0.nup';
    case 'pick_nsp': return 'D:/Downloads/dlc.nsp';
    case 'import_dlc': return ['0400A3A01EE4D001'];
    case 'import_package': return 'C:/Games/Recompia/nup_dump';
    case 'cancel_unpack': return null;
    case 'start_setup': return null;
    case 'cancel_setup': return null;
    case 'open_setup_log': return null;
    case 'open_game_dir': return null;
    case 'saved_game_build': return '';
    case 'cloud_signin_state': return { state: 'off' };
    case 'shader_storage': return null;
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 0 };
    case 'mods_list': return { mods: [] };
    case 'backup_status': return structuredClone(mockBackupStatus);
    case 'achievements_view': return { list: [], earned: {} };
    case 'read_settings': return { pkp: {}, controls: {} };
    case 'pad_poll': return null;
    case 'zonith_status': return { supported: true, releases: [] };
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
    default: return null;
  }
}, { shouldMockEvents: true });

const { store } = await import('../src/store.js');
const { recompia } = await import('../src/games/recompia.js');
const overviewMod = await import('../src/pages/recompia-overview.js');
const setupSubMod = await import('../src/pages/recompia-setup.js');

await store.start();
const tick = (ms = 35) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const check = (ok, msg) => {
  if (!ok) {
    console.error(`FAIL: ${msg}`);
    bad++;
  }
};

let openedTab = '';
let openedTabParams = null;
function makeCtx(params = {}) {
  const offs = [];
  return {
    game: recompia,
    tab: 'overview',
    mode: 'solo',
    params,
    get state() { return store.state; },
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    openTab(id, p = {}) { openedTab = id; openedTabParams = p; },
    openSubpage() {},
    cleanup() { offs.forEach((f) => f()); },
  };
}

const host = fakeDocument.createElement('div');
bodyEl.appendChild(host);

// 1. First run (no_files): tall header, single column, bar primary hidden, folder guidance + time/space (U11/E10/E11)
let ctx = makeCtx();
let dispose = overviewMod.render(host, ctx);
await tick(60);
check(!recompia.slimHeader(store.state), 'first-run keeps tall header');
check(recompia.primary(store.state).hideOnOverview === true, 'first-run hides duplicate bar button');
check(host.querySelector('#ov-layout')?.className === 'one', 'not-ready Overview uses .one layout');
check(host.textContent.includes('Choose your game files'), 'first-run shows Choose your game files');
check(host.querySelector('.setup-lead')?.textContent.includes("Choose your game file or folder. We'll check it for you."), 'U13: first-run leads with plain prompt without folder names');
check(host.querySelector('#setup-details')?.textContent.includes('Game_v3.0.0') && host.querySelector('#setup-details')?.textContent.includes('base/'), 'U13: folder name example lives under Show details');
check(host.querySelector('#setup-choose-fact')?.textContent.includes('2 hours') && host.querySelector('#setup-choose-fact')?.textContent.includes('14 GB'), 'U11/E10: first-run shows real setup time and preflight space');

// Click "Enter a path", submit a bad path -> shows bad-files + slim header + What was found
host.querySelector('[data-setup-act="type"]')?.click();
await tick();
const pathInput = host.querySelector('#setup-path-input');
check(!!pathInput, 'Enter a path opens input');
pathInput.value = 'D:/Dumps/Bad';
host.querySelector('[data-setup-form="path"]')?.dispatchEvent(new FakeEvent('submit', { bubbles: true }));
await tick();
check(host.textContent.includes('These game files will not work'), 'bad path shows problem banner');
check(host.textContent.includes('What was found') && host.textContent.includes('Update 1.1.0'), 'bad path lists candidate verdict');
check(recompia.slimHeader(store.state), 'bad files switches header to slim');

// Submit a good path -> saves dump, shows setup-check with verdicts, options, estimate, single primary button
host.querySelector('[data-setup-act="type"]')?.click();
await tick();
host.querySelector('#setup-path-input').value = 'D:/Dumps/Game';
host.querySelector('[data-setup-form="path"]')?.dispatchEvent(new FakeEvent('submit', { bubbles: true }));
await tick(60);
check(host.textContent.includes('Set up the game'), 'valid path moves to setup view');
check(host.textContent.includes('Update 3.0.0') && host.textContent.includes('Will be used'), 'shows chosen update verdict');
check(host.textContent.includes('Base game') && host.textContent.includes('Not needed'), 'shows unneeded base verdict');
check(host.textContent.includes('Add-on content: 1 found'), 'shows found DLC count');
check(!host.querySelector('.files')?.textContent.includes('0100F4300BF2D001'), 'U9: hides raw hex DLC id from main files list');
check(host.querySelector('#setup-details')?.textContent.includes('0100F4300BF2D001'), 'U9: keeps raw hex DLC id under Show details');
check(host.innerHTML.indexOf('setup-primary-slot') < host.innerHTML.indexOf('rows files'), 'V19: setup action row appears above the file list');
check(host.textContent.includes('About 2 hours. Needs 14 GB free.'), 'shows space and time estimate');
check(recompia.slimHeader(store.state), 'setup-check uses slim header');
check(recompia.primary(store.state).hideOnOverview === true, 'setup-check hides duplicate Set up in bar');

// Toggle options in place without losing focus
const gentleSw = host.querySelector('#setup-opt-gentle');
check(!!gentleSw && gentleSw.getAttribute('aria-checked') === 'false', 'gentle switch defaults off');
gentleSw.focus();
gentleSw.click();
await tick();
check(host.querySelector('#setup-opt-gentle') === gentleSw, 'gentle switch node preserved on toggle');
check(fakeDocument.activeElement === gentleSw, 'focus preserved on option toggle');
check(gentleSw.getAttribute('aria-checked') === 'true', 'gentle switch toggled on');
check(host.textContent.includes('Several hours.'), 'gentle updates time estimate');
check(host.querySelector('#setup-opt-small')?.getAttribute('aria-checked') === 'true', 'packed shaders defaults on');
check(!!host.querySelector('#setup-opt-optimize'), 'can_optimize exposes optimized build option');
check(host.textContent.includes('first house'), 'playTestNote displayed');

// Add DLC action works
host.querySelector('[data-setup-act="dlc"]')?.click();
await tick();
check(calls.some(([c]) => c === 'import_dlc'), 'Add DLC calls import_dlc');

// 2. Preflight block: shows blocking check inside problem banner (V2), U19 copy, danger tag/icon (V16), fix opens Files > game_dir (U3/E7)
mockPreflight = {
  checks: [
    { id: 'disk', level: 'fail', title: 'Not enough disk space', detail: 'Needs 36 GB free, 11 GB free.' },
    { id: 'ram', level: 'ok', title: 'Memory', detail: '16 GB' },
  ],
  blocked: true, warnings: 0, need_bytes: 36 * 2 ** 30, suggest_gentle: false,
};
host.querySelector('#setup-opt-small')?.click(); // triggers preflight refresh
await tick(60);
const blockBanner = host.querySelector('#setup-preflight-banner .problem.danger');
check(!!blockBanner && blockBanner.textContent.includes('Set up cannot start yet'), 'V3: preflight-block uses unified danger problem block');
check(blockBanner?.querySelector('.setup-block-fails')?.textContent.includes('Not enough disk space') && blockBanner?.querySelector('.setup-block-fails')?.textContent.includes('Needs 36 GB free'), 'V7/X12: failed check name and detail appear inside the preflight-block banner');
check(blockBanner?.querySelector('[data-setup-act="open-settings"]')?.textContent.includes('Install on another drive'), 'U12/V7: disk fix button sits inside the red block with Install on another drive label');
check(!host.querySelector('#setup-preflight-top')?.textContent.trim(), 'V7/X12: no checks block above Set up when preflight is blocked');
check(!host.querySelector('#setup-preflight-warn')?.textContent.includes('Not enough disk space'), 'V7/U19/X12: blocking item is not repeated in Checks');
check(host.querySelector('#setup-primary-btn')?.disabled === true, 'preflight-block disables Set up button');
host.querySelector('[data-setup-act="open-settings"]')?.click();
check(openedTab === 'settings' && openedTabParams?.row === 'game_dir', 'U3/E7: disk fix button opens Settings directly to game_dir row');

// 3. Preflight warn: shows warnings, fix buttons, and skips duplicate warning dialog (E17)
mockPreflight = {
  checks: [
    { id: 'disk', level: 'ok', title: 'Disk space', detail: '112 GB free' },
    { id: 'av', level: 'warn', title: 'Windows Security is scanning the game folder', detail: 'Add exclusion.' },
  ],
  blocked: false, warnings: 1, need_bytes: 14 * 2 ** 30, suggest_gentle: false,
};
host.querySelector('[data-setup-act="recheck-preflight"]')?.click();
await tick(60);
check(host.textContent.includes('Windows Security is scanning the game folder'), 'preflight-warn shows warning check');
check(host.querySelector('#setup-primary-btn')?.disabled === false, 'preflight-warn keeps Set up enabled');
host.querySelector('[data-setup-act="open-game-dir"]')?.click();
check(calls.some(([c]) => c === 'open_game_dir'), 'AV fix button calls open_game_dir');
const startCallsBefore = calls.filter(([c]) => c === 'start_setup').length;
host.querySelector('#setup-primary-btn')?.click();
await tick(60);
check(!fakeDocument.querySelector('dialog[open]'), 'E17: clicking Set up skips duplicate warning dialog when page already shows the same warnings');
check(calls.filter(([c]) => c === 'start_setup').length === startCallsBefore + 1, 'E17: setup starts immediately without second warning prompt');

// 4. Running setup: patches in place without losing focus on Pause button, Pause beside pct (E20), plain lift text (U9)
store.patch({ setup: { ...mockSetupStatus, progress: { state: 'running', phase: 'lift', done: 100, total: 280000, message: 'Translating the game code: main (1 of 4), working out the flags' } } }, 'setup');
await tick();
check(host.textContent.includes('Setting up'), 'running shows Setting up');
const pauseBtn = host.querySelector('#setup-pause-btn');
check(!!pauseBtn && !!pauseBtn.closest('.setup-pc-row')?.querySelector('#setup-pct'), 'E20: Pause button sits beside percentage in .setup-pc-row');
check(!host.querySelector('#setup-msg')?.textContent.includes('working out the flags'), 'U9: running lift progress hides technical jargon from headline');
check(host.querySelector('#setup-raw-msg')?.textContent.includes('working out the flags'), 'U9: raw lift text available under Show details');
pauseBtn.focus();
store.patch({ setup: { ...mockSetupStatus, progress: { state: 'running', phase: 'compile', done: 142, total: 284, message: 'Compiling: 142 of 284' } } }, 'setup');
await tick();
check(host.querySelector('#setup-pause-btn') === pauseBtn && fakeDocument.activeElement === pauseBtn, 'running ticks keep Pause button node and focus');
check(host.querySelector('#setup-msg')?.textContent === 'Compiling: 142 of 284', 'running tick patches message in place');

// 5. Paused and Error states (U9 plain error summary + os error 112 under Show details)
store.patch({
  app: { ...store.state.app, readiness: { kind: 'resume', detail: 'Setup has not finished.' } },
  setup: { ...mockSetupStatus, progress: { state: 'cancelled', phase: 'compile', done: 142, total: 284, message: 'Paused.' } },
}, 'setup');
await tick();
check(host.textContent.includes('Setup paused') && host.textContent.includes('Finished work is kept.'), 'paused shows paused screen');

store.patch({
  setup: { ...mockSetupStatus, progress: { state: 'error', phase: 'translate', done: 0, total: 0, message: 'unique.tsv could not be read: The disk is full. (os error 112)' } },
}, 'setup');
await tick();
check(host.textContent.includes('Setup stopped'), 'error shows problem block');
check(!host.querySelector('.problem-body')?.textContent.includes('os error 112'), 'U9: setup error shows plain sentence first without os error 112');
check(host.querySelector('.tech-details-pre')?.textContent.includes('os error 112'), 'U9: raw os error 112 tucked under Show details');

// 6. Rebuild, retranslate, rebase, mixed_release, no_exe, api-down
for (const [kind, expectText] of [
  ['rebuild', 'Finish the update'],
  ['retranslate', 'Finish the update'],
  ['rebase', 'Finish the update'],
  ['mods', 'Set up again'],
  ['mixed_release', 'Not ready'],
  ['no_exe', 'The game is missing'],
]) {
  store.patch({
    app: { ...store.state.app, readiness: { kind, detail: `Detail for ${kind}` } },
    setup: { ...mockSetupStatus, progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' } },
  }, 'app');
  await tick();
  check(host.textContent.includes(expectText) && host.textContent.includes(`Detail for ${kind}`), `${kind} renders "${expectText}" and detail`);
  check(recompia.slimHeader(store.state), `${kind} uses slim header`);
}

store.patch({ app: null, loadError: 'Backend unavailable' }, 'app');
await tick();
check(host.textContent.includes('The launcher is not answering') && host.textContent.includes('Backend unavailable'), 'api-down shows error block');

dispose();
ctx.cleanup();

// 7. Ready state on recompia-setup.js sub-page: Set up again + Co-op setup
mockReadiness = { kind: 'ready', detail: '' };
store.patch({ app: { readiness: mockReadiness, ...mockOverview, dump: mockDump, version: '0.8.0' }, loadError: null }, 'app');
ctx = makeCtx();
dispose = setupSubMod.render(host, ctx);
await tick(60);
check(host.textContent.includes('Ready to play'), 'setup sub-page shows Ready to play');
check(host.textContent.includes('Co-op is not set up yet') && host.textContent.includes('Set up co-op'), 'setup sub-page shows co-op setup section');
host.querySelector('[data-setup-act="again"]')?.click();
await tick(60);
check(host.textContent.includes('Set up again') && !!host.querySelector('#setup-opt-gentle'), 'Set up again reveals options and action');
host.querySelector('[data-setup-act="not-again"]')?.click();
await tick();
check(host.textContent.includes('Ready to play'), 'Cancel returns from Set up again');

dispose();
ctx.cleanup();

// 8. Ready Overview checks: U10/E13 notices above body, U16 Last backup None turn on, U9/E19 crash & running plain text
ctx = makeCtx();
dispose = overviewMod.render(host, ctx);
await tick(60);
check(host.innerHTML.indexOf('id="ov-notices"') < host.innerHTML.indexOf('id="ov-body"'), 'U10/E13: #ov-notices renders above #ov-body');
const backupFact = host.querySelector('[data-focus-key="fact-saves"]');
check(!!backupFact && backupFact.textContent.includes('None, turn on') && backupFact.dataset.openTab === 'saves', 'U16: At a glance always shows Last backup with None, turn on linking to Saves');

store.patch({ game: { state: 'running', code: null, crashed: false, files: [], message: 'pkp.exe started (process 18244)' } }, 'game');
await tick(20);
check(!host.querySelector('#ov-body').textContent.includes('18244') && !host.querySelector('#ov-body .problem'), 'U9/E26: a game that simply runs shows no banner and no process number');


store.patch({ game: { state: 'exited', code: -1073741819, crashed: true, files: [{ name: 'pkp_crash.txt', fresh: true }], message: 'pkp.exe exited with code -1073741819 (0xC0000005).' } }, 'game');
await tick(20);
const crashBody = host.querySelector('#ov-alerts .problem-body')?.textContent || '';
check(crashBody.includes('last in-game save') && crashBody.includes('Saves') && !crashBody.includes('0xC0000005'), 'U9/E19: crash block leads with plain save/backup info, not hex code');
check(host.querySelector('#ov-alerts .tech-details-pre')?.textContent.includes('0xC0000005'), 'U9/E19: crash exit code is under Show details');

store.patch({ game: { state: 'exited', code: 0, crashed: false, files: [], message: 'pkp.exe exited normally.', backup_error: 'Could not back up the save: the drive is full. Free some space, then try again under Saves.' } }, 'game');
await tick(20);
check(host.querySelector('#ov-alerts')?.textContent.includes('Could not back up your save') && host.querySelector('#ov-alerts')?.textContent.includes('the drive is full'), 'Overview shows failed closing backup error');
host.querySelector('[data-ov="dismiss-backup-error"]')?.click();
await tick(20);
check(!host.querySelector('#ov-alerts')?.textContent.includes('Could not back up your save'), 'Dismiss hides backup error alert');

// Default on-close backup setting shows Copies on close when no backup exists yet
mockBackupStatus = { settings: { minutes: 0, keep: 10, on_exit: true }, count: 0, bytes: 0, last: null };
store.patch({ game: { state: 'running', code: null, crashed: false, files: [], message: 'pkp.exe started (process 18244)' } }, 'game');
store.patch({ game: { state: 'idle', code: null, crashed: false, files: [], message: '' } }, 'game');
await tick(40);
check(host.querySelector('[data-focus-key="fact-saves"]')?.textContent.includes('Copies on close'), 'Overview Last backup shows Copies on close when backups are on by default');

dispose();
ctx.cleanup();

console.log(bad ? `SETUP PAGE TESTS FAILED (${bad})` : 'setup page tests passed');
process.exit(bad ? 1 : 0);
