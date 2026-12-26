// Behaviour tests for Round 2 guard fixes: X6 (macOS overlay titlebar/topbar) and X14 (update restart notice).
// Run: node scripts/test-r2-guard.mjs   (from launcher/)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function matchSimple(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let s = sel.trim();
  if (!s || s === '*') return true;
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare;
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && (el.getAttribute(name) ?? '') !== val) return false;
  }
  s = s.replace(attrRe, '');
  for (const p of (s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || [])) {
    if (p[0] === '#') { if (el.id !== p.slice(1)) return false; }
    else if (p[0] === '.') { if (!el.classList.contains(p.slice(1))) return false; }
    else if (el.tagName.toLowerCase() !== p.toLowerCase()) return false;
  }
  return true;
}

class FakeNode {
  constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of ns) this.appendChild(n); }
  contains(o) { let n = o; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(t, fn) { if (!this._listeners.has(t)) this._listeners.set(t, new Set()); this._listeners.get(t).add(fn); }
  removeEventListener(t, fn) { this._listeners.get(t)?.delete(fn); }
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
    if (m.index > i) { const tx = decodeHtml(s.slice(i, m.index)); if (tx) stack.at(-1).appendChild(new FakeText(tx)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === m[1].toLowerCase()) { stack.length = k; break; } continue; }
    const el = new FakeElement(m[2]);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(m[3] || '')) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack.at(-1).appendChild(el);
    if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
  }
  if (i < s.length) { const tx = decodeHtml(s.slice(i)); if (tx) stack.at(-1).appendChild(new FakeText(tx)); }
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this._style = new Map();
    this.style = new Proxy(this._style, { get: (t, k) => t.get(String(k)) ?? '', set: (t, k, v) => { t.set(String(k), String(v)); return true; } });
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
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (sel.split(',').some((p) => matchSimple(c, p))) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const fakeStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: bodyEl,
  createElement: (t) => new FakeElement(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5313/', search: '', pathname: '/', hash: '' },
  localStorage: fakeStorage, sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'], platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false }),
  addEventListener() {}, removeEventListener() {},
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.CSS = { escape: (s) => String(s) };

const { mockIPC, mockWindows } = await import('@tauri-apps/api/mocks');
mockWindows('main');
mockIPC((cmd) => {
  switch (cmd) {
    case 'launcher_state':
      return { readiness: { kind: 'ready', detail: '' }, game_dir: 'C:/Games/Recompia', version: '0.7.0', updated: false };
    case 'setup_status':
      return { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: true, started: true, rebuild: false };
    case 'game_status':
      return { state: 'idle', code: null, crashed: false, files: [], message: '' };
    case 'get_releases':
      return { releases: [], update: { tag: 'v0.7.1', name: 'Recompia 0.7.1', url: '' } };
    case 'get_config':
      return { channel: 'stable', picked_version: '', game: 'recompia' };
    case 'list_builds':
      return [];
    case 'profiles_list':
      return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
    case 'profiles_play_time':
      return { default: 0 };
    case 'mods_list':
      return { mods: [] };
    case 'backup_status':
      return { count: 0, bytes: 0, last: null };
    case 'achievements_view':
      return { list: [], earned: {} };
    case 'read_settings':
      return { pkp: {}, controls: {} };
    case 'saved_game_build':
      return '';
    case 'cloud_signin_state':
      return { state: 'off' };
    case 'shader_storage':
      return null;
    case 'zonith_status':
      return { supported: true, releases: [] };
    default:
      return null;
  }
}, { shouldMockEvents: true });

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    bad++;
  }
};

const { isMacPlatform, mountTopbar } = await import('../src/shell/topbar.js');
const { store } = await import('../src/store.js');
const { recompia } = await import('../src/games/recompia.js');
const overviewMod = await import('../src/pages/recompia-overview.js');
const versionsMod = await import('../src/pages/recompia-versions.js');

await store.start();
await store.refreshNews(false);

// ---- X6: macOS platform detection, topbar class & window button visibility, tauri.macos.conf.json ----
{
  check(isMacPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }) === true, 'X6: detects macOS via platform/UA');
  check(isMacPlatform({ userAgentData: { platform: 'macOS' }, platform: '', userAgent: '' }) === true, 'X6: detects macOS via userAgentData');
  check(isMacPlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }) === false, 'X6: Windows is not macOS');
  check(isMacPlatform({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }) === false, 'X6: Linux is not macOS');
  check(isMacPlatform({ platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }) === false, 'X6: iPhone is not macOS');

  const fakeRouter = { modeOf: () => 'solo', openLibrary() {}, openGame() {}, openLauncher() {} };

  const winHost = fakeDocument.createElement('header');
  winHost.className = 'topbar';
  mountTopbar(winHost, fakeRouter, { mac: false });
  check(!winHost.classList.contains('macos'), 'X6: non-macOS topbar has no .macos class');
  check(winHost.querySelector('#winbtns')?.hidden === false, 'X6: non-macOS topbar keeps custom window buttons visible');

  const macHost = fakeDocument.createElement('header');
  macHost.className = 'topbar';
  mountTopbar(macHost, fakeRouter, { mac: true });
  check(macHost.classList.contains('macos'), 'X6: macOS topbar gets .macos class');
  check(macHost.querySelector('#winbtns')?.hidden === true, 'X6: macOS topbar hides custom right-hand window buttons');

  const baseConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  check(baseConf.app.windows[0].decorations === false, 'X6: base tauri.conf.json keeps decorations: false for Windows and Linux');
  const macConf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.macos.conf.json'), 'utf8'));
  const mw = macConf.app.windows[0];
  check(mw.title === 'Dittobyte', 'X6: tauri.macos.conf.json title is Dittobyte');
  check(mw.decorations === true && mw.titleBarStyle === 'Overlay' && mw.hiddenTitle === true, 'X6: tauri.macos.conf.json enables native overlay title bar');
  check(typeof mw.trafficLightPosition?.x === 'number' && typeof mw.trafficLightPosition?.y === 'number', 'X6: tauri.macos.conf.json sets trafficLightPosition');
}

// ---- X14: Update tells the player the launcher restarts by itself ----
{
  const RESTART_SENTENCE = 'The launcher then restarts by itself.';
  const sec = recompia.secondary(store.state);
  check(!!sec && sec.title.includes(RESTART_SENTENCE), 'X14: Update button title mentions launcher restarts by itself');

  const ovHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(ovHost);
  const disposeOv = overviewMod.render(ovHost, { game: recompia, mode: 'solo', on: (fn) => store.subscribe(fn) });
  store.patch({ update: { phase: 'download', done: 50, total: 100 } }, 'update');
  check(ovHost.querySelector('#ov-task-sub')?.textContent.includes(RESTART_SENTENCE), 'X14: Overview live update (download) states launcher restarts by itself');
  store.patch({ update: { phase: 'apply', done: 0, total: 0 } }, 'update');
  check(ovHost.querySelector('#ov-task-sub')?.textContent === RESTART_SENTENCE, 'X14: Overview live update (apply) states launcher restarts by itself');
  disposeOv?.();

  const verHost = fakeDocument.createElement('div');
  bodyEl.replaceChildren(verHost);
  const disposeVer = versionsMod.render(verHost, { game: recompia, on: (fn) => store.subscribe(fn) });
  check(verHost.querySelector('#ver-live')?.textContent.includes(RESTART_SENTENCE), 'X14: Versions live update (apply) states launcher restarts by itself');
  store.patch({ update: { phase: 'download', done: 50, total: 100 } }, 'update');
  check(verHost.querySelector('#ver-live')?.textContent.includes(RESTART_SENTENCE), 'X14: Versions live update (download) states launcher restarts by itself');
  disposeVer?.();
  store.patch({ update: null }, 'update');
}

console.log(bad ? `R2 GUARD TESTS FAILED (${bad})` : 'r2 guard tests passed');
process.exit(bad ? 1 : 0);
