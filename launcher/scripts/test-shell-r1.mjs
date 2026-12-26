// Regression tests for round-1 shell & library fixes (Package A):
// U2, U4/E12, U5/E9, U6, U7/E8, U12, U13, U18, U20, E3, E16, E18, E21, E24, E26.
// Run: node scripts/test-shell-r1.mjs   (from launcher/)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
let reloads = 0;
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5315/?s=ready', search: '?s=ready', pathname: '/', hash: '', reload: () => { reloads++; } },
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

let failPlay = false;
let failZonithPlay = false;
let failCrestPlay = false;
let playCalls = 0;
let compactCalls = 0;
const savedConfigs = [];
let mockCfg = { game: 'recompia', online_asked: true, backup_minutes: 0, backup_keep: 10, world_host: { world_dir: 'D:/Worlds/Demo World', port: 47620, password: '', max_players: 3, mode: 'relay', relay: '', server_id: 'demo-1' }, world_servers: [] };
let mockPkp = { 'fs.save_dir': '', 'pkp.backup_minutes': '0', 'pkp.backup_keep': '10' };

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
    case 'get_config':
      return structuredClone(mockCfg);
    case 'save_config':
      mockCfg = { ...mockCfg, ...args.config };
      savedConfigs.push(structuredClone(mockCfg));
      return null;
    case 'read_settings':
      return { game_dir: 'C:/Games/Recompia', pkp_exists: true, controls_exists: true, pkp: structuredClone(mockPkp), controls: {} };
    case 'write_settings':
      for (const e of args?.edits ?? []) mockPkp[`${e.section}.${e.key}`] = e.value;
      return null;
    case 'play':
      playCalls++;
      if (failPlay) throw 'Missing Vulkan 1.3 driver';
      return null;
    case 'install_update':
      return new Promise(() => {});
    case 'compact_shaders':
      compactCalls++;
      return { finished: true };
    case 'shader_storage':
      return { mode: 'loose', loose_files: 99012, loose_bytes: 26 * 2 ** 30, archive_shaders: 0, archive_bytes: 0, archive_raw_bytes: 0, free_estimate: 19 * 2 ** 30, complete: true, running: false };
    case 'saved_game_build': return '300';
    case 'cloud_signin_state': return { state: 'off' };
    case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time': return { default: 13104 };
    case 'mods_list': return { mods: [] };
    case 'backup_status': return { count: 0, bytes: 0, last: null };
    case 'backup_list': return [];
    case 'save_sources': return [];
    case 'achievements_view': return { list: [], earned: {} };
    case 'world_server_worlds': return [{ name: 'Demo World', path: 'D:/Worlds/Demo World', has_save: true, game: '3.0.0' }];
    case 'world_server_game': return '3.0.0';
    case 'world_server_has_starter': return true;
    case 'coop_setup': return { state: 'ready', error: '' };
    case 'world_server_status': return { running: false, ready: false, stopping: false, port: 47620, worldDir: '', logTail: [], clientExits: [] };
    case 'world_server_v2_saves': return [];
    case 'zonith_status': return { supported: true, installed: { tag: 'v0.5.1', path: 'C:/Games/Zonith' }, game: { ready: true, release: '0.5.1', path: 'C:/Games/Zonith', stale: false }, latest: { tag: 'v0.5.1' }, releases: [], running: false, job: null };
    case 'zonith_play':
      if (failZonithPlay) throw 'Zonith binary missing';
      return null;
    case 'crest_status': return { supported: true, installed: { tag: 'v0.2.0', path: 'C:/Games/Crest' }, dump: 'D:/Dumps/Crest', host: { state: 'ready', version: '0.2.0', paths: { exe: 'C:/Games/Crest/Crest.exe' } }, latest: { tag: 'v0.2.0' }, releases: [], running: false, job: null, prepare: null };
    case 'crest_play':
      if (failCrestPlay) throw 'Crest exe blocked';
      return null;
    case 'crest_settings':
      return { busy: false, description: { sections: [] }, files: {} };
    case 'dlss_status': return { available: false, present: false };
    case 'get_overview': return { game_dir: 'C:/Games/Recompia', default_game_dir: 'C:/Games/Recompia', can_optimize: false };
    case 'repair_last': return null;
    case 'preflight': return { checks: [], blocked: false, warnings: 0, need_bytes: 0 };
    case 'list_builds': return [];
    case 'pad_poll': return null;
    case 'mods_keep_locked': return [];
    case 'mods_auto_update': return [];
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
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const { setupStepOf, setupStepText, taskOf } = await import('../src/action.js');
const { store, compactNoticeDismissed } = await import('../src/store.js');
const { crestStore } = await import('../src/crest-store.js');
const { createRouter, setReopenRoute, takeReopenRoute } = await import('../src/shell/router.js');
const { mountTopbar } = await import('../src/shell/topbar.js');
const { mountLibrary } = await import('../src/shell/library.js');
const { mountGameView } = await import('../src/shell/game-view.js');
const { getGames } = await import('../src/games/index.js');
const { recompia } = await import('../src/games/recompia.js');
const { zonith } = await import('../src/games/zonith.js');
const { crest } = await import('../src/games/crest.js');
const { coopStore } = await import('../src/pages/world-state.js');
const overviewMod = await import('../src/pages/recompia-overview.js');
const savesMod = await import('../src/pages/recompia-saves.js');
const setupSubMod = await import('../src/pages/recompia-setup.js');
const launcherGeneralMod = await import('../src/pages/launcher-general.js');
const recompiaSettingsMod = await import('../src/pages/recompia-settings.js');
const zonithSettingsMod = await import('../src/pages/zonith-settings.js');
const crestSettingsMod = await import('../src/pages/crest-settings.js');

await store.start();
await crestStore.start();
await coopStore.ensureLoaded();

// ---- 1. U5/E9: one overall percentage everywhere, the step as text ----
{
  const p1 = { state: 'running', phase: 'compile', done: 284, total: 284 };
  const p2 = { state: 'running', phase: 'extract', done: 4, total: 4 };
  const pNone = { state: 'running', phase: 'warmup', done: 0, total: 0 };
  check(setupStepOf(p1).step === 0 && setupStepOf(p1).total === 3 && setupStepOf(p1).pct === 95, 'U5: setupStepOf step 1 95%');
  check(setupStepText(p1) === 'Step 1 of 3', 'U5: setupStepText names the step only, never a second percentage');
  check(setupStepText(p2) === 'Step 2 of 3', 'U5: setupStepText step 2');
  check(setupStepText(pNone) === 'Step 3 of 3', 'U5: setupStepText omits % when unknown');
  const sSetup = { ...store.state, setup: { progress: p1, complete: false, started: true } };
  const tk = taskOf(sSetup);
  check(tk.short === 'Step 1 of 3' && tk.pct === 31, 'U5: taskOf has the step and the overall percentage');
  store.patch({ setup: sSetup.setup }, 'setup');
  check(recompia.status(store.state, 'solo').text.endsWith('Step 1 of 3'), 'card status names the step, the button beside it the overall percentage');

  const topHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost);
  const router = createRouter();
  const tb = mountTopbar(topHost, router);
  tb.update(store.state, router.route);
  check(
    topHost.querySelector('[data-top-game="recompia"] .top-status [data-top-pct]')?.textContent === '31%',
    'V12/R3-11: top bar shows overall percentage inside fixed-width .top-status slot',
  );

  // Setup view shows the same overall percentage as the top bar
  const setupHost = fakeDocument.createElement('div');
  bodyEl.appendChild(setupHost);
  const disposeSetup = setupSubMod.render(setupHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {} });
  await tick();
  check(setupHost.querySelector('#setup-pct')?.textContent === '31%', 'U5: setup view shows the overall 31%');
  disposeSetup();
  store.patch({ setup: { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true } }, 'setup');
}

// ---- 2. U20: Gear icon in top bar & Launcher settings link on all games' Settings ----
{
  const topHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost);
  const router = createRouter();
  mountTopbar(topHost, router);
  check(!!topHost.querySelector('#topbar-settings .i-settings'), 'U20: top bar uses gear icon (settings)');

  for (const [name, mod, game] of [
    ['Recompia', recompiaSettingsMod, recompia],
    ['Zonith', zonithSettingsMod, zonith],
    ['Crest', crestSettingsMod, crest],
  ]) {
    const h = fakeDocument.createElement('div');
    bodyEl.replaceChildren(h);
    let opened = 0;
    const subs = [];
    const dispose = await mod.render(h, {
      game, params: {}, state: store.state,
      on: (fn) => { const off = store.subscribe(fn); subs.push(off); return off; },
      openLauncher: () => { opened++; },
      openTab: () => {}, openSubpage: () => {},
    });
    const linkBtn = h.querySelector('[data-open-launcher]');
    check(!!linkBtn && linkBtn.textContent.includes('Launcher settings'), `U20: ${name} Settings has Launcher settings link`);
    linkBtn?.click();
    await tick();
    check(opened === 1, `U20: ${name} Settings Launcher settings link opens Launcher settings`);
    dispose?.();
    subs.forEach((f) => f());
  }
}

// ---- 3. U7/E8 & U12: Solo/Co-op persisted per game + card says "Co-op: Demo World" + sublabel under Play ----
{
  localStore.clear();
  const r1 = createRouter();
  check(r1.modeOf('recompia') === 'solo', 'U7: default mode is solo');
  r1.setMode('recompia', 'coop');
  const r2 = createRouter();
  check(r2.modeOf('recompia') === 'coop', 'U7: second router restores saved coop mode');

  const st = recompia.status(store.state, 'coop');
  // Without update, status shows Co-op: Demo World
  const prevNews = store.state.news;
  store.patch({ news: { releases: prevNews.releases, update: null } }, 'news');
  check(recompia.status(store.state, 'coop').text === 'Co-op: Demo World', 'E8: Recompia status says "Co-op: Demo World"');

  const pri = recompia.primary(store.state, 'coop');
  check(pri.sublabel === 'Demo World', 'U12: Co-op Play primary exposes world sublabel');

  // Game bar renders sublabel under Play and V13 meta-dot
  const gvHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(gvHost);
  const gv = mountGameView(gvHost, r2);
  r2.openGame('recompia', { tab: 'overview' });
  gv.update(store.state, r2.route);
  await tick();
  gv.update(store.state, r2.route);
  check(gvHost.querySelector('#ctl-primary .btn-sub')?.textContent === 'Demo World', 'U12: Game bar Play shows world name under label');
  check(!!gvHost.querySelector('#stage-meta .meta-dot'), 'V13: stage-meta separates items with .meta-dot element');
  gv.dispose();

  // Library card shows "Co-op: Demo World" and world name under Play
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(libHost);
  const lib = mountLibrary(libHost, r2, () => ({ state: store.state, openGame: () => {} }));
  lib.update(store.state);
  check(libHost.querySelector('[data-card="recompia"] [data-card-status]')?.textContent === 'Co-op: Demo World', 'E8: Games card shows "Co-op: Demo World"');
  check(libHost.querySelector('[data-card-play="recompia"] .btn-sub')?.textContent === 'Demo World', 'U12: Games card Co-op Play shows world sublabel');
  lib.dispose();

  r2.setMode('recompia', 'solo');
  store.patch({ news: prevNews }, 'news');
}

// ---- 4. U2: Focus does not fall to BODY after Play, Update, or "Back up automatically" ----
{
  const router = createRouter();
  router.setMode('recompia', 'solo');
  const gvHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(gvHost);
  const gv = mountGameView(gvHost, router);
  router.openGame('recompia', { tab: 'overview' });
  gv.update(store.state, router.route);

  // Focus Play button, then state transitions to starting (button disabled)
  const playBtn = gvHost.querySelector('[data-focus-key="ctl-primary"]');
  playBtn.focus();
  check(fakeDocument.activeElement === playBtn, 'U2 setup: focus on Play');
  store.patch({ starting: true }, 'task');
  gv.update(store.state, router.route);
  check(fakeDocument.activeElement !== bodyEl, 'U2: focus does not fall to BODY after Play disables button');
  store.patch({ starting: false }, 'task');
  gv.update(store.state, router.route);

  // Focus Update button, then update starts (secondary button disappears)
  const updBtn = gvHost.querySelector('[data-focus-key="ctl-secondary"]');
  updBtn.focus();
  check(fakeDocument.activeElement === updBtn, 'U2 setup: focus on Update');
  store.patch({ update: { phase: 'download', done: 10, total: 100 } }, 'update');
  gv.update(store.state, router.route);
  check(fakeDocument.activeElement !== bodyEl && fakeDocument.activeElement?.dataset?.focusKey === 'ctl-primary', 'U2: focus moves to Play (not BODY) when Update disappears');
  store.patch({ update: null }, 'update');
  gv.dispose();

  // Saves: arrow key / change on "Back up automatically" keeps focus on #backup_minutes
  const savesHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(savesHost);
  const disposeSaves = await savesMod.render(savesHost, { mode: 'solo', state: store.state, on: (fn) => store.subscribe(fn) });
  await tick();
  const sel = savesHost.querySelector('#backup_minutes');
  sel.focus();
  sel.value = '10';
  sel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick();
  check(fakeDocument.activeElement?.id === 'backup_minutes', 'U2: changing Back up automatically keeps focus on #backup_minutes');
  disposeSaves?.();
}

// ---- 5. U18: Play from a card calls rememberLastGame ----
{
  const router = createRouter();
  savedConfigs.length = 0;
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(libHost);
  const lib = mountLibrary(libHost, router, (g) => ({ game: g, state: store.state, openGame: () => {} }));
  lib.update(store.state);
  libHost.querySelector('[data-card-play="zonith"]')?.click();
  await tick();
  check(router.lastGameId === 'zonith', 'U18: Play from Zonith card updates router.lastGameId');
  check(savedConfigs.some((c) => c.game === 'zonith'), 'U18: Play from card persists game in config');
  lib.dispose();
}

// ---- 6. E3: Crash status on Games card, opens Overview, top bar dot, cleared on dismiss ----
{
  const router = createRouter();
  store.patch({ game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819.', files: [] }, crashDismissed: false }, 'game');
  const st = recompia.status(store.state, 'solo');
  check(st.text === 'Stopped unexpectedly' && st.tone === 'error', 'E3: crashed Recompia status is "Stopped unexpectedly" with error tone');

  const topHost = fakeDocument.createElement('div');
  const libHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(topHost, libHost);
  const tb = mountTopbar(topHost, router);
  tb.update(store.state, router.route);
  const dot = topHost.querySelector('[data-top-game="recompia"] [data-top-dot]');
  check(!dot.hidden && dot.classList.contains('err'), 'E3: top bar shows error dot on crash');

  let openedOverview = false;
  const lib = mountLibrary(libHost, router, (g) => ({
    game: g,
    state: store.state,
    openGame: (id, opts) => { if (id === 'recompia' && opts.tab === 'overview') openedOverview = true; },
  }));
  lib.update(store.state);
  const cardSt = libHost.querySelector('[data-card="recompia"] [data-card-status]');
  check(cardSt?.textContent === 'Stopped unexpectedly' && cardSt.classList.contains('err'), 'E3: Games card shows Stopped unexpectedly with .err');
  const prevPlayCalls = playCalls;
  libHost.querySelector('[data-card-play="recompia"]')?.click();
  await tick();
  check(openedOverview && playCalls === prevPlayCalls, 'E3: clicking crashed card action opens Overview instead of launching');

  // Dismissing crash on Overview clears crash status on card and top bar
  const ovHost = fakeDocument.createElement('div');
  bodyEl.appendChild(ovHost);
  const disposeOv = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {}, openSubpage: () => {}, openLauncher: () => {} });
  ovHost.querySelector('[data-ov="dismiss-crash"]')?.click();
  await tick();
  tb.update(store.state, router.route);
  check(!recompia.hasCrash(store.state) && !dot.classList.contains('err'), 'E3: dismissing crash clears top bar error dot and crash status');
  disposeOv?.();
  lib.dispose();
  store.patch({ game: { state: 'idle', code: null, crashed: false, files: [], message: '' }, crashDismissed: false }, 'game');
}

// ---- 7. U13: Failed Play persists on Overview until next Play or dismissed (Recompia, Zonith, Crest) ----
{
  const ovHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(ovHost);
  const disposeOv = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {}, openSubpage: () => {}, openLauncher: () => {} });
  failPlay = true;
  await store.play();
  await tick();
  check(store.state.playError === 'Missing Vulkan 1.3 driver', 'U13: store.play records playError on failure');
  check(ovHost.textContent.includes('Could not start the game') && ovHost.textContent.includes('Missing Vulkan 1.3 driver'), 'U13: Recompia Overview keeps Play failure block');
  ovHost.querySelector('[data-ov="dismiss-play-error"]')?.click();
  await tick();
  check(!store.state.playError && !ovHost.textContent.includes('Missing Vulkan 1.3 driver'), 'U13: Dismiss clears Recompia playError');
  await store.play();
  failPlay = false;
  await store.play();
  check(!store.state.playError, 'U13: next Play clears previous playError');
  disposeOv?.();

  // Zonith & Crest failed Play
  const zHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(zHost);
  const disposeZ = zonith.overview.render(zHost, { game: zonith, on: (fn) => store.subscribe(fn) });
  failZonithPlay = true;
  await store.zonithPlay();
  await tick();
  check(zHost.textContent.includes('Could not start the game') && zHost.textContent.includes('Zonith binary missing'), 'U13: Zonith Overview keeps Play failure');
  zHost.querySelector('[data-game-act="dismiss-error"]')?.click();
  check(!store.state.zonithPlayError, 'U13: Zonith Play failure dismisses');
  failZonithPlay = false;
  disposeZ?.();

  const cHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(cHost);
  const disposeC = crest.overview.render(cHost, { game: crest, on: (fn) => store.subscribe(fn) });
  failCrestPlay = true;
  await crestStore.play();
  await tick();
  check(cHost.textContent.includes('Could not start the game') && cHost.textContent.includes('Crest exe blocked'), 'U13: Crest Overview keeps Play failure');
  cHost.querySelector('[data-game-act="dismiss-error"]')?.click();
  check(!store.state.crestPlayError, 'U13: Crest Play failure dismisses');
  failCrestPlay = false;
  disposeC?.();
}

// ---- 8. E16: "Play" on "Setup stopped" starts the game ----
{
  const setupHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(setupHost);
  store.patch({ setup: { progress: { state: 'error', phase: 'translate', done: 0, total: 0, message: 'Disk full' }, complete: true, started: true } }, 'setup');
  const dispose = setupSubMod.render(setupHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {} });
  await tick();
  const playBtn = setupHost.querySelector('[data-setup-act="play"]');
  check(!!playBtn, 'E16: Setup stopped renders Play action with data-setup-act="play"');
  const before = playCalls;
  playBtn?.click();
  await tick();
  check(playCalls === before + 1, 'E16: clicking Play on Setup stopped starts the game');
  dispose?.();
  store.patch({ setup: { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true } }, 'setup');
}

// ---- 9. E18 & E21: Packing notice opens askCompact with "You can't play meanwhile." and dismissal is per version ----
{
  localStore.clear();
  const ovHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(ovHost);
  const dispose = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {}, openSubpage: () => {}, openLauncher: () => {} });
  await tick();
  const actBtn = ovHost.querySelector('[data-notice-act="shader-compact"]');
  check(!!actBtn, 'E18 setup: shader-compact notice shown');
  const beforeCompact = compactCalls;
  actBtn?.click();
  await tick();
  const dlg = bodyEl.querySelector('dialog[open]');
  check(!!dlg && dlg.textContent.includes("You can't play meanwhile."), 'E18: Free up space opens askCompact dialog with "You can\'t play meanwhile."');
  check(compactCalls === beforeCompact, 'E18: clicking Free up space does not start compacting before confirmation');
  dlg?.querySelector('[data-answer=""]')?.click();
  await tick();

  // E21: Dismissing remembers per version
  ovHost.querySelector('[data-notice-dismiss="shader-compact"]')?.click();
  await tick();
  check(compactNoticeDismissed('0.7.0') === true && compactNoticeDismissed('0.7.1') === false, 'E21: dismissal remembered for 0.7.0 only');
  check(!recompia.notices(store.state, { openLauncher: () => {} }).some((n) => n.id === 'shader-compact'), 'E21: packing notice stays dismissed on same version');
  const newerState = { ...store.state, app: { ...store.state.app, version: '0.7.1' } };
  check(recompia.notices(newerState, { openLauncher: () => {} }).some((n) => n.id === 'shader-compact'), 'E21: packing notice returns on a newer version');
  dispose?.();
}

// ---- 10. E24: Changing language sets reopen route for Launcher settings ----
{
  sessionStore.clear();
  const lgHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(lgHost);
  const dispose = launcherGeneralMod.mountGeneral(lgHost, { on: (fn) => store.subscribe(fn) });
  await tick();
  const sel = lgHost.querySelector('#launcher-language');
  sel.value = 'ja';
  const beforeReloads = reloads;
  sel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  check(reloads === beforeReloads + 1, 'E24: changing language triggers reload');
  const reopen = takeReopenRoute();
  check(reopen?.view === 'launcher' && reopen?.section === 'general', 'E24: reopen route points to Launcher settings > General');
  check(takeReopenRoute() === null, 'E24: reopen route is one-shot');
  setReopenRoute(null);
  dispose?.();
}

// ---- 11. E26: Running block dropped while game simply runs; Starting still shows ----
{
  const ovHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(ovHost);
  const dispose = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn), openTab: () => {}, openSubpage: () => {}, openLauncher: () => {} });
  store.patch({ game: { state: 'running', code: null, crashed: false, files: [], message: 'pkp.exe started (process 18244)' } }, 'game');
  await tick();
  check(!ovHost.textContent.includes('18244') && !ovHost.querySelector('#ov-body .problem'), 'E26: no Running process block above news while game simply runs');
  store.patch({ game: { state: 'running', code: null, crashed: false, files: [], message: 'Checking the shaders the game builds while it runs...' } }, 'game');
  await tick();
  check(!!ovHost.querySelector('#ov-body .problem') && ovHost.textContent.includes('Starting'), 'E26: Starting shader step still shows status banner');
  dispose?.();
  store.patch({ game: { state: 'idle', code: null, crashed: false, files: [], message: '' } }, 'game');
}

// ---- 12. U6: 6+ games grid round button updates icon & busy state via patchActionButton ----
{
  const list = getGames();
  const extra = Array.from({ length: 4 }, (_, i) => ({
    ...recompia,
    id: `grid-demo-${i}`,
    name: `Grid Demo ${i}`,
    installed: () => true,
    hasUpdate: () => false,
    hasCrash: () => false,
    running: () => false,
    task: () => null,
    status: () => ({ text: 'Ready to play', tone: 'normal' }),
    primary: () => ({ label: 'Play', icon: 'play', disabled: false, busy: false, play: true, action: () => {} }),
  }));
  list.push(...extra);
  try {
    const router = createRouter();
    router.setMode('recompia', 'solo');
    const libHost = fakeDocument.createElement('div');
    bodyEl.replaceChildren(libHost);
    const lib = mountLibrary(libHost, router, () => ({ state: store.state, openGame: () => {} }));
    lib.update(store.state);
    const btn = libHost.querySelector('[data-item="recompia"] [data-card-play="recompia"]');
    check(!!btn && !!btn.querySelector('.i-play'), 'U6: 6+ grid renders round play icon button');

    // Transition to starting -> spinner icon & aria-busy
    store.patch({ starting: true }, 'task');
    lib.update(store.state);
    check(!!btn.querySelector('.i-loader-circle.spin') && btn.getAttribute('aria-busy') === 'true' && btn.disabled === true, 'U6: 6+ grid round button updates to spinning loader when starting');

    // Transition to running -> gamepad-2 icon & not busy
    store.patch({ starting: false, game: { state: 'running', code: null, crashed: false, files: [], message: 'pkp.exe started (process 123)' } }, 'game');
    lib.update(store.state);
    check(!!btn.querySelector('.i-gamepad-2') && !btn.hasAttribute('aria-busy') && btn.disabled === true, 'U6: 6+ grid round button updates to gamepad-2 when running');

    // Back to idle -> play icon restored
    store.patch({ game: { state: 'idle', code: null, crashed: false, files: [], message: '' } }, 'game');
    lib.update(store.state);
    check(!!btn.querySelector('.i-play') && btn.disabled === false, 'U6: 6+ grid round button restores play icon when idle');
    lib.dispose();
  } finally {
    list.splice(list.length - extra.length, extra.length);
  }
}

// ---- 13. U4/E12: No removed UI places remain in user-facing strings in src/ ----
{
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const forbidden = [
    /Settings > Game/,
    /Settings > About/,
    /in What's New/,
    /change it with Edit/,
    /on Home, in Settings/,
    /co-op Home page/,
    /version next to Play/,
  ];
  const hits = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'i18n' || ent.name === 'dev') continue;
        walk(full);
      } else if (ent.name.endsWith('.js') && ent.name !== 'backend-text.js') {
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
          for (const re of forbidden) {
            if (re.test(line)) hits.push(`${path.relative(srcDir, full)}:${idx + 1}: ${trimmed}`);
          }
        });
      }
    }
  }
  walk(srcDir);
  check(hits.length === 0, `U4/E12: no stale UI place references in src (${hits.join('; ')})`);
}

console.log(bad ? `SHELL R1 TESTS FAILED (${bad})` : 'shell r1 tests passed');
process.exit(bad ? 1 : 0);
