// End-to-end DOM + dev-mock behaviour tests for Recompia Settings and Repair pages.
// Tests all 5 groups, every row type, conditions, fast repeated saves, failed writes, external game edits,
// presets, DLSS download, shader storage (compact/progress/cancel/expand), cross-group + built-in extra search,
// and Repair (choose -> group validation -> review every file -> apply/result -> undo).
// Run: node scripts/test-settings-page.mjs   (from launcher/)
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

// ---- Lightweight DOM shim (matching test-pages-render.mjs, plus Event/dialog helpers) ----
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
  if (s.includes(':checked')) { if (!el.checked) return false; s = s.replace(/:checked/g, ''); }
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
  get firstChild() { return this.childNodes[0] ?? null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(child) {
    if (!child) return child;
    if (child.nodeType === 11) { for (const c of [...child.childNodes]) this.appendChild(c); return child; }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this; this.childNodes.push(child); return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const i = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (i < 0) this.childNodes.push(child); else this.childNodes.splice(i, 0, child);
    return child;
  }
  removeChild(child) { const i = this.childNodes.indexOf(child); if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null; } return child; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceWith(node) { if (this.parentNode) { this.parentNode.insertBefore(node, this); this.remove(); } }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
  contains(other) { let n = other; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(type, fn) { if (!fn) return; if (!this._listeners.has(type)) this._listeners.set(type, new Set()); this._listeners.get(type).add(fn); }
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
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
  constructor(text) { super(3); this.data = String(text ?? ''); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v ?? ''); }
}
class FakeFragment extends FakeNode { constructor() { super(11); } }
class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.defaultPrevented = false; this._stop = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

function parseHtmlInto(parent, html) {
  const s = String(html ?? '');
  const stack = [parent];
  let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const text = decodeHtml(s.slice(i, m.index)); if (text) stack[stack.length - 1].appendChild(new FakeText(text)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) { if (stack[k].tagName.toLowerCase() === closeTag) { stack.length = k; break; } }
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
    this._checked = undefined;
    this.scrollTop = 0;
    this.open = false;
    this.returnValue = '';
    this.style = { setProperty: (p, v) => this._style.set(p, String(v)) };
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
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
  get name() { return this.getAttribute('name') ?? ''; }
  get type() { return this.getAttribute('type') ?? ''; }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
  set checked(v) { this._checked = !!v; }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'SELECT') { const opt = this.querySelector('option[selected]') || this.querySelector('option'); return opt ? (opt.getAttribute('value') ?? opt.textContent) : ''; }
    return this.getAttribute('value') ?? '';
  }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(new FakeText(v)); }
  get innerHTML() {
    return this.childNodes.map((c) => {
      if (c.nodeType === 3) return c.data;
      const attrs = [...c._attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
      const tag = c.tagName.toLowerCase();
      return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${c.innerHTML}</${tag}>`;
    }).join('');
  }
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  get outerHTML() {
    const attrs = [...this._attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
    const tag = this.tagName.toLowerCase();
    return VOID_TAGS.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let cur = this; while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } } };
    walk(this); return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = null; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  scrollIntoView() {}
  scrollTo() {}
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(val = '') { this.returnValue = val; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
const toastEl = new FakeElement('div');
toastEl.id = 'toast';
bodyEl.appendChild(toastEl);
docEl.appendChild(bodyEl);

const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => { storageMap.set(String(k), String(v)); },
  removeItem: (k) => { storageMap.delete(String(k)); },
  clear: () => { storageMap.clear(); },
};
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: null,
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (t) => new FakeText(t),
  createDocumentFragment: () => new FakeFragment(),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel),
  querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5314/?s=ready', search: '?s=ready', reload() {} },
  localStorage: fakeStorage,
  sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'], userAgent: 'node-test' },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  scrollTo() {},
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent,
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) {
  if (!(k in globalThis) || k === 'location' || k === 'navigator' || k === 'crypto') {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
}
globalThis.window = fakeWindow;
globalThis.document = fakeDocument;
globalThis.localStorage = fakeStorage;

await import('../src/dev/mock.js');
const { emit } = await import('@tauri-apps/api/event');
const { api } = await import('../src/api.js');
const { store } = await import('../src/store.js');
const settingsPage = await import('../src/pages/recompia-settings.js');
const repairPage = await import('../src/pages/recompia-repair.js');

await store.start();

let bad = 0;
const check = (ok, msg) => { if (!ok) { console.error(`FAIL ${msg}`); bad++; } };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const view = fakeDocument.createElement('main');
view.id = 'view';
bodyEl.appendChild(view);

function makeCtx(params = {}) {
  const calls = { openTab: [], openSubpage: [], back: 0 };
  const leaving = [];
  return {
    calls,
    leaving,
    ctx: {
      game: { id: 'recompia', name: 'Recompia' },
      tab: 'settings',
      subpage: null,
      params,
      mode: 'solo',
      get state() { return store.state; },
      on(fn) { const off = store.subscribe(fn); leaving.push(off); return off; },
      openTab: (tabId, p = {}) => calls.openTab.push({ tabId, params: p }),
      openSubpage: (id, p = {}) => calls.openSubpage.push({ id, params: p }),
      back: () => { calls.back++; },
    },
  };
}

function autoConfirm(answer = 'ok') {
  const dlg = bodyEl.querySelector('dialog.dlg');
  if (!dlg) return false;
  dlg.close(answer);
  return true;
}

// ---- Test 1: Settings groups, row types, conditions, fast repeated saves ----
{
  const host = fakeDocument.createElement('div');
  view.replaceChildren(host);
  const { ctx, calls, leaving } = makeCtx();
  const dispose = await settingsPage.render(host, ctx);
  await tick(40);

  // Display is shown by default; window_mode is borderless so window_size is hidden
  check(!!host.querySelector('[data-row="window_mode"]'), 'display: window_mode rendered');
  check(!host.querySelector('[data-row="window_size"]'), 'display: window_size hidden while borderless');

  // Switch segmented window_mode to windowed -> reveals window_size
  host.querySelector('button[data-seg="window_mode"][data-value="windowed"]').click();
  await tick(30);
  check(!!host.querySelector('[data-row="window_size"]'), 'display: window_size shown when windowed');

  // Switch window_size to custom -> opens width & height number inputs and saves custom size
  const ws = host.querySelector('#window_size');
  ws.value = 'custom';
  ws.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(30);
  check(!!host.querySelector('#window_size--w') && !!host.querySelector('#window_size--h'), 'size: custom w/h inputs open');
  host.querySelector('#window_size--w').value = '1600';
  host.querySelector('#window_size--h').value = '900';
  host.querySelector('#window_size--h').dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  const afterSize = await api.readSettings();
  check(afterSize.controls['display.width'] === '1600' && afterSize.controls['display.height'] === '900', 'size: custom width/height saved');

  // Fast repeated toggles in Display -> all persist in order
  host.querySelector('#vsync').click();
  host.querySelector('#fps_show').click();
  host.querySelector('#compile_note').click();
  await tick(50);
  const afterFast = await api.readSettings();
  check(afterFast.controls['display.vsync'] === '0', 'fast save: vsync persisted');
  check(afterFast.controls['fps.show'] === '1', 'fast save: fps_show persisted');
  check(afterFast.controls['display.compile_note'] === '0', 'fast save: compile_note persisted');

  // Switch to Graphics -> quality preset applies multiple keys; editing fps_limit marks preset custom
  host.querySelector('[data-set-group="graphics"]').click();
  await tick(30);
  const presetSel = host.querySelector('#quality_preset');
  check(!!presetSel, 'graphics: quality_preset rendered');
  presetSel.value = 'steamdeck';
  presetSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  const afterPreset = await api.readSettings();
  check(
    afterPreset.controls['display.quality_preset'] === 'steamdeck'
      && afterPreset.controls['display.render_scale'] === '75'
      && afterPreset.controls['display.fps_limit'] === '40',
    'preset: steamdeck wrote quality + frame keys',
  );

  // Switch back to Display and change fps_limit -> marks quality_preset custom
  host.querySelector('[data-set-group="display"]').click();
  await tick(30);
  const fpsSel = host.querySelector('#fps_limit');
  fpsSel.value = '120';
  fpsSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  const afterFps = await api.readSettings();
  check(afterFps.controls['display.fps_limit'] === '120' && afterFps.controls['display.quality_preset'] === 'custom', 'preset: frame edit marked preset custom');

  // Graphics: DLSS pick opens confirm dialog and triggers fetch_dlss, reveals upscale_quality and dlss_file
  const origFetchDlss = api.fetchDlss;
  let dlssFetched = 0;
  api.fetchDlss = async () => {
    dlssFetched++;
    await emit('dlss-progress', { done: 1, total: 2, message: 'Downloading nvngx_dlss.dll' });
    await tick(20);
    return null;
  };
  host.querySelector('[data-set-group="graphics"]').click();
  await tick(30);
  const upSel = host.querySelector('#upscale_mode');
  upSel.value = 'dlss';
  upSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(20);
  check(autoConfirm('ok'), 'dlss: picking dlss opened confirm dialog');
  await tick(60);
  api.fetchDlss = origFetchDlss;
  check(dlssFetched === 1, 'dlss: fetch_dlss invoked');
  check(!!host.querySelector('[data-row="upscale_quality"]'), 'dlss: upscale_quality visible for dlss');
  check(!!host.querySelector('[data-row="dlss_file"]'), 'dlss: dlss_file row visible');

  // Audio: slider + toggle
  host.querySelector('[data-set-group="audio"]').click();
  await tick(30);
  const vol = host.querySelector('#volume');
  check(!!vol && !!host.querySelector('#mute_unfocused'), 'audio: volume slider and mute toggle rendered');
  vol.value = '65';
  vol.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  check((await api.readSettings()).controls['audio.volume'] === '0.65', 'audio: slider saved volume');

  // Controls: prompt_style + prompt_preview + f1_bindings + pad_controller
  host.querySelector('[data-set-group="controls"]').click();
  await tick(30);
  check(
    !!host.querySelector('[data-row="prompt_style"]')
      && !!host.querySelector('[data-row="prompt_preview"]')
      && !!host.querySelector('[data-row="f1_bindings"]')
      && !!host.querySelector('[data-row="pad_controller"]'),
    'controls: prompt style, preview, keycap and controller rendered',
  );
  const ps = host.querySelector('#prompt_style');
  ps.value = 'xbox';
  ps.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  check(host.querySelector('[data-row="prompt_preview"]').textContent.includes('No icon pack'), 'controls: prompt preview reacts to xbox');

  // Files: game_files, shader_storage, repair, game_language, events & game_clock
  host.querySelector('[data-set-group="files"]').click();
  await tick(40);
  check(!!host.querySelector('[data-row="game_files"]'), 'files: game_files rendered');
  check(!!host.querySelector('[data-row="romfs_mod"]'), 'files: romfs_mod rendered');
  check(!!host.querySelector('[data-row="shader_storage"]'), 'files: shader_storage rendered');
  check(!!host.querySelector('[data-row="game_language"]'), 'files: game_language rendered');
  check(!!host.querySelector('[data-row="game_clock"]'), 'files: game_clock rendered');

  // Event toggle disables game_clock; turning it off re-enables game_clock; changing clock + Real time resets clock
  host.querySelector('#event_copycat').click();
  await tick(40);
  check(host.querySelector('#game_clock').disabled === true, 'clock: timed event disables game_clock');
  host.querySelector('#event_copycat').click();
  await tick(40);
  check(host.querySelector('#game_clock').disabled === false, 'clock: turning event off re-enables game_clock');
  const clockInput = host.querySelector('#game_clock');
  const future = new Date(Date.now() + 2 * 3600 * 1000);
  clockInput.value = new Date(future.getTime() - future.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  clockInput.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(40);
  check(Number((await api.readSettings()).pkp['time.clock_offset']) > 0, 'clock: custom date writes non-zero clock_offset');
  host.querySelector('[data-act="clock-real"]').click();
  await tick(40);
  check((await api.readSettings()).pkp['time.clock_offset'] === '0', 'clock: Real time resets clock_offset to 0');

  // Shader storage: compact -> progress + Stop (cancelShaderStorage)
  const compactPromise = store.compactShaders();
  await tick(80);
  check(!!host.querySelector('.set-progress .bar'), 'shaders: progress bar shown during repack');
  const stopBtn = host.querySelector('[data-act="stop-repack"]');
  check(!!stopBtn, 'shaders: Stop button shown during repack');
  stopBtn.click();
  await compactPromise;
  await tick(50);
  check(!host.querySelector('[data-act="stop-repack"]'), 'shaders: Stop cancelled repack cleanly');

  // Repair link opens subpage('repair')
  host.querySelector('[data-act="repair-open"]').click();
  await tick(20);
  check(calls.openSubpage.some((c) => c.id === 'repair'), 'files: Repair button opens repair subpage');

  // External game edit reload: game runs, controls.ini changes externally, game exits -> UI reflects new value
  await emit('game-status', { state: 'running', code: null, crashed: false, files: [], message: 'running' });
  await tick(20);
  await api.writeSettings({ edits: [{ file: 'controls', section: 'display', key: 'vsync', value: '1' }] });
  await emit('game-status', { state: 'exited', code: 0, crashed: false, files: [], message: 'exited' });
  await tick(50);
  host.querySelector('[data-set-group="display"]').click();
  await tick(30);
  check(host.querySelector('#vsync').getAttribute('aria-checked') === 'true', 'reload: external change by game picked up after exit');

  // Failed write reverts UI and shows unified danger problem block (V3)
  const origWrite = api.writeSettings;
  api.writeSettings = async () => { throw new Error('Disk read-only'); };
  host.querySelector('#vsync').click();
  await tick(60);
  api.writeSettings = origWrite;
  check(host.querySelector('#vsync').getAttribute('aria-checked') === 'true', 'failed write: reverted switch to disk value');
  check(host.querySelector('.problem.danger')?.textContent.includes('Disk read-only'), 'V3 failed write: inline error shown in unified .problem.danger');

  // Cross-group search: finds by note, group name, Saves links (E23), and built-in extras without losing search focus
  const search = host.querySelector('#set-search');
  search.focus();
  search.value = 'resizable BAR';
  search.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);
  check(fakeDocument.activeElement === search, 'search: typing preserves focus on search input');
  check(!!host.querySelector('[data-row="pool_residency"]'), 'search: note match surfaces pool_residency');

  search.value = 'backup';
  search.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);
  const savesBtn = host.querySelector('[data-open-saves="backups"]');
  check(!!savesBtn, 'E23: searching "backup" shows Saves backup link');
  savesBtn.click();
  await tick(20);
  check(
    calls.openTab.some((c) => c.tabId === 'saves' && c.params?.section === 'backups'),
    'E23: clicking backup search link opens Saves tab to backups section',
  );

  search.value = 'Camera aim';
  search.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);
  const extraBtn = host.querySelector('[data-open-extra="camera_aim"]');
  check(!!extraBtn, 'search: built-in extra camera_aim found');
  extraBtn.click();
  await tick(20);
  check(
    calls.openTab.some((c) => c.tabId === 'mods' && c.params?.row === 'camera_aim'),
    'search: clicking built-in extra calls openTab("mods", { row: "camera_aim" })',
  );

  dispose();
  leaving.forEach((off) => off());
}

// ---- Test 1b: U3/E7 deep-linking to game_dir and game_language opens Files and focuses the row; U8 visible disabled reason ----
{
  const host = fakeDocument.createElement('div');
  view.replaceChildren(host);
  const { ctx, leaving } = makeCtx({ row: 'game_dir' });
  const dispose = await settingsPage.render(host, ctx);
  await tick(30);
  check(host.querySelector('[data-set-group="files"]')?.getAttribute('aria-pressed') === 'true', 'U3/E7: row=game_dir opens Files group');
  check(fakeDocument.activeElement?.id === 'game_dir', 'U3/E7: row=game_dir focuses #game_dir input');
  dispose();
  leaving.forEach((off) => off());

  const host2 = fakeDocument.createElement('div');
  view.replaceChildren(host2);
  const ctx2 = makeCtx({ row: 'game_language' });
  const dispose2 = await settingsPage.render(host2, ctx2.ctx);
  await tick(30);
  check(host2.querySelector('[data-set-group="files"]')?.getAttribute('aria-pressed') === 'true', 'U3: row=game_language opens Files group');
  check(fakeDocument.activeElement?.id === 'game_language', 'U3: row=game_language focuses #game_language select');

  // U8: while game is running, disabled info rows in Files show visible .disabled-why text
  await emit('game-status', { state: 'running', code: null, crashed: false, files: [], message: 'running' });
  await tick(30);
  check(host2.querySelector('[data-row="repair"] .disabled-why')?.textContent.includes('running'), 'U8: disabled Repair row in Settings shows visible reason');
  await emit('game-status', { state: 'idle', code: null, crashed: false, files: [], message: '' });
  await tick(30);
  dispose2();
  ctx2.leaving.forEach((off) => off());
}

// ---- Test 2: controls_exists === false shows banner and disables controls.ini fields ----
{
  const origRead = api.readSettings;
  api.readSettings = async (a) => ({ ...(await origRead(a)), controls_exists: false, controls: {} });
  const host = fakeDocument.createElement('div');
  view.replaceChildren(host);
  const { ctx, leaving } = makeCtx({ group: 'display' });
  const dispose = await settingsPage.render(host, ctx);
  await tick(40);
  api.readSettings = origRead;

  check(host.querySelector('.problem')?.textContent.includes('Available after the first start of the game'), 'V3 no-controls: banner shown in unified .problem');
  check(host.querySelector('#vsync')?.disabled === true, 'no-controls: controls.ini field disabled');

  dispose();
  leaving.forEach((off) => off());
}

// ---- Test 3: Repair sub-page (choose -> group validation -> review every file -> result -> undo) ----
{
  const host = fakeDocument.createElement('div');
  view.replaceChildren(host);
  const { ctx, calls, leaving } = makeCtx();
  const dispose = await repairPage.render(host, ctx);
  await tick(30);

  // Step 1: Review disabled initially until something is ticked, with visible reason (U8)
  check(host.querySelector('[data-repair="review"]').disabled === true, 'repair: Review disabled with no selection');
  check(host.querySelector('.disabled-why')?.textContent.includes('Pick at least one thing to fix'), 'U8: repair shows visible disabled reason for Review');

  // Tick game_settings -> sub-groups appear
  const gs = host.querySelector('input[name="repair"][value="game_settings"]');
  gs.checked = true;
  gs.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(20);
  check(host.querySelectorAll('input[name="group"]').length === 6, 'repair: 6 game setting groups shown');

  // Untick all 6 groups -> Review stays blocked and shows warning
  for (const g of host.querySelectorAll('input[name="group"]')) {
    g.checked = false;
    g.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  }
  await tick(20);
  host.querySelector('[data-repair="review"]').click();
  await tick(20);
  check(!!host.querySelector('.repair-warn'), 'repair: warning shown when game_settings ticked with 0 groups');

  // Re-tick graphics group and caches -> Review moves to Step 2
  const gr = host.querySelector('input[name="group"][value="graphics"]');
  gr.checked = true;
  gr.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  const caches = host.querySelector('input[name="repair"][value="caches"]');
  caches.checked = true;
  caches.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(20);
  host.querySelector('[data-repair="review"]').click();
  await tick(40);

  // Step 2: Review lists every changing file
  const reviewText = host.textContent;
  check(reviewText.includes('pkp.ini') && reviewText.includes('Graphics and performance'), 'repair review: lists pkp.ini and group label');
  check(reviewText.includes('pipeline_cache.bin') && reviewText.includes('removed'), 'repair review: lists removed cache file');

  // Back returns to Step 1 preserving ticks
  host.querySelector('[data-repair="edit"]').click();
  await tick(20);
  check(host.querySelector('input[name="repair"][value="caches"]').checked === true, 'repair: Back keeps selections');

  // Review again and Repair now -> Step 3 Result
  host.querySelector('[data-repair="review"]').click();
  await tick(40);
  host.querySelector('[data-repair="apply"]').click();
  await tick(50);
  check(host.textContent.includes('Repaired') && host.textContent.includes('pkp.ini'), 'repair result: shows completed changes');

  // Undo last repair confirms and restores backup
  const undoBtn = host.querySelector('[data-repair="undo"]');
  check(!!undoBtn && !undoBtn.disabled, 'repair result: Undo last repair enabled');
  undoBtn.click();
  await tick(20);
  check(autoConfirm('ok'), 'repair undo: opened confirm dialog');
  await tick(50);
  check(host.textContent.includes('pkp.ini restored'), 'repair undo: shows restored result');

  dispose();
  leaving.forEach((off) => off());
}

console.log(bad ? `SETTINGS PAGE TESTS FAILED (${bad})` : 'settings and repair page tests passed');
process.exit(bad ? 1 : 0);
