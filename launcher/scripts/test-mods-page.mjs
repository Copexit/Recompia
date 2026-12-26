// Behaviour tests for the new Marquee Mods tab (recompia-mods.js) and Browse mods sub-page (mods-browse.js).
// Run: node scripts/test-mods-page.mjs   (from launcher/)
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';

const LOADER_SRC = `
const ASSET_RE = /\\.(css|png|webp|svg|jpe?g|gif|ico|woff2?)(\\?.*)?$/i;
export async function resolve(specifier, context, nextResolve) {
  if (ASSET_RE.test(specifier)) {
    return { url: 'stub-asset:///' + encodeURIComponent(specifier), shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.startsWith('stub-asset:///') || ASSET_RE.test(url)) {
    return { format: 'module', shortCircuit: true, source: 'export default "";' };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(LOADER_SRC)}`);

// ---- Minimal DOM shim (same shape as test-pages-render.mjs) ----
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
  if (s.includes(':checked')) { if (!el.checked) return false; s = s.replace(/:checked/g, ''); }
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root|focus)/g, '');
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, op, dq, sq, bare] = m;
    const val = (dq ?? sq ?? bare ?? '').replace(/\\(.)/g, '$1');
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
  const parts = s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_\\-]+/g) || [];
  for (const p of parts) {
    if (p[0] === '#') { if (el.id !== p.slice(1).replace(/\\(.)/g, '$1')) return false; }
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
  constructor(t) { this.nodeType = t; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
  contains(o) { let n = o; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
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
  const s = String(html ?? '');
  const stack = [parent];
  let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const tx = decodeHtml(s.slice(i, m.index)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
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
  if (i < s.length) { const tx = decodeHtml(s.slice(i)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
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
    this.scrolledIntoView = false;
    this.style = new Proxy(this._style, {
      get: (t, k) => (k === 'setProperty' ? (p, v) => t.set(p, String(v)) : t.get(String(k)) ?? ''),
      set: (t, k, v) => { t.set(String(k), String(v)); return true; },
    });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      _set: (a) => this.setAttribute('class', a.join(' ')),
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
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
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
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  get innerHTML() {
    return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : `<${c.tagName.toLowerCase()}>${c.innerHTML}</${c.tagName.toLowerCase()}>`)).join('');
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
  focus() { globalThis.document.activeElement = this; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  scrollIntoView() { this.scrolledIntoView = true; }
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(val = '') { this.returnValue = val; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}

class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.defaultPrevented = false; this._stop = false; this.target = null; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => storageMap.set(String(k), String(v)),
  removeItem: (k) => storageMap.delete(String(k)),
  clear: () => storageMap.clear(),
};
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, body: bodyEl, activeElement: null,
  createElement: (t) => new FakeElement(t),
  createTextNode: (t) => new FakeText(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5312/', search: '?s=ready', pathname: '/', hash: '', origin: 'http://localhost:5312' },
  localStorage: fakeStorage, sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'], userAgent: 'node-test' },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent, CustomEvent: FakeEvent,
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };

await import('../src/dev/mock.js');
const { store } = await import('../src/store.js');
const { api } = await import('../src/api.js');
const modsPage = await import('../src/pages/recompia-mods.js');
const browsePage = await import('../src/pages/mods-browse.js');

await store.start();

let bad = 0;
const check = (ok, what) => { if (!ok) { console.log(`FAIL: ${what}`); bad++; } };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

function makeCtx(extra = {}) {
  const offs = [];
  return {
    mode: 'solo',
    params: {},
    openedSubpages: [],
    openSubpage(id, params) { this.openedSubpages.push({ id, params }); },
    openTab() {},
    back() {},
    get state() { return store.state; },
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    cleanup() { for (const off of offs) off(); },
    ...extra,
  };
}

// ---- 1. Solo Mods tab: installed mods, expand, settings, load order, locks, auto-update, built-in extras, deep-link ----
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx({ params: { row: 'camera_aim_reach' } });
  const dispose = modsPage.render(host, ctx);
  await tick(60);

  const items = host.querySelectorAll('.mod-item');
  check(items.length === 3, `renders 3 installed mods (got ${items.length})`);
  check(!host.querySelector('#mods-scope'), 'U7/X10: hides Solo scope picker when only one profile exists');
  check(host.querySelector('#mods-scope-note').hidden, 'U7/X10: hides scope note when only one profile exists');
  check(!!host.querySelector('#mods-auto-update'), 'renders automatic mod updates switch');
  check(host.textContent.includes('Update mods automatically'), 'U16: says Update mods automatically');
  check(host.textContent.includes('Update 1.1.0'), 'shows hub update badge on Bigger Stacks');

  // U7: adding a second profile reveals the scope picker and plain summary
  await api.profileAdd({ name: 'Second' });
  host.querySelector('[data-act="reload"]').click();
  await tick(60);
  check(!!host.querySelector('#mods-scope'), 'U7: renders Solo scope picker with multiple profiles');
  check(
    host.querySelector('#mods-scope-note').textContent === 'These settings apply to every profile. Pick a profile to change only that one.',
    'U7: multi-profile summary uses plain wording',
  );
  await api.profileRemove({ id: 'p1' });
  host.querySelector('[data-act="reload"]').click();
  await tick(60);

  // Deep-link param { row: 'camera_aim_reach' } scrolled to and focused its select
  const deepRow = host.querySelector('[data-row="camera_aim_reach"]');
  check(deepRow && deepRow.scrolledIntoView, 'deep-link scrolls to requested built-in extra row');
  check(fakeDocument.activeElement?.id === 'extra-camera_aim_reach', `deep-link focuses row control (got ${fakeDocument.activeElement?.id})`);

  // Toggle auto-update
  host.querySelector('#mods-auto-update').click();
  await tick(40);
  check((await api.getConfig()).mods_auto_update === true, 'automatic mod updates persists to config');

  // Expand Field of View: details, settings, load order, remove
  host.querySelector('[data-act="fold"][data-id="field_of_view"]').click();
  await tick(20);
  check(!!host.querySelector('[data-mod="field_of_view"][data-key="scale"]'), 'expanded mod shows its settings');
  check(host.querySelector('[data-act="up"][data-id="field_of_view"]').disabled === true, 'first mod Earlier button is disabled');
  check(host.querySelector('[data-act="down"][data-id="field_of_view"]').disabled === false, 'first mod Later button is enabled');

  // Move Field of View later
  host.querySelector('[data-act="down"][data-id="field_of_view"]').click();
  await tick(40);
  const afterOrder = host.querySelectorAll('.mod-item').map((n) => n.dataset.modId);
  check(afterOrder[0] === 'bigger_stacks' && afterOrder[1] === 'field_of_view', `load order moves mod down (got ${afterOrder.join(',')})`);

  // Locked mod: Community Achievements switch is disabled, neutral Locked tag with lock icon (V17), visible reason on row (U8)
  const caBefore = host.querySelector('[data-mod-id="community_achievements"]');
  check(caBefore.querySelector('[data-act="toggle-mod"]').disabled === true, 'locked mod switch is disabled while on');
  const lockTag = caBefore.querySelector('.mod-tag');
  check(!!lockTag && !lockTag.classList.contains('ok') && !!lockTag.querySelector('.i-lock'), 'locked mod tag is neutral with a lock icon (V17)');
  check(!!caBefore.querySelector('.mod-row .disabled-why') && caBefore.querySelector('.mod-row .disabled-why').textContent.includes('Locked:'), 'locked mod shows visible lock reason on collapsed row (U8)');
  caBefore.querySelector('[data-act="fold"]').click();
  await tick(20);
  const caAfter = host.querySelector('[data-mod-id="community_achievements"]');
  check(!!caAfter.querySelector('[data-act="unlock"][data-id="mod"]'), 'locked mod offers Unlock');
  check(!!caAfter.querySelector('[data-act="unlock"][data-id="sharing"]'), 'locked sharing setting offers Unlock');
  check(caAfter.querySelectorAll('.mod-settings .disabled-why').some((n) => n.textContent.includes('Sharing is locked on')), 'locked sharing setting shows visible disabled reason (U8)');

  // Background task shows visible disabled reason banner on Installed mods (U8)
  store.patch({ update: { phase: 'download', done: 50, total: 100 } }, 'update');
  await tick(20);
  check(host.querySelector('#mods-banners').textContent.includes(store.state.task.label), 'installed mods shows visible task banner when disabled by a task (U8)');
  store.patch({ update: null }, 'update');
  await tick(20);

  // Built-in extras: toggle camera_aim off hides camera_aim_reach and saves to pkp.ini
  check(!!host.querySelector('[data-row="camera_aim_reach"]'), 'camera_aim_reach shown while camera_aim is on');
  host.querySelector('[data-extra-toggle="camera_aim"]').click();
  await tick(50);
  check(!host.querySelector('[data-row="camera_aim_reach"]'), 'camera_aim_reach hides when camera_aim is switched off');
  const dumped = await api.readSettings({});
  check(dumped.pkp['pkp.camera_aim'] === '0', 'built-in extra writes through write_settings');

  // Browse mods button opens mods-browse subpage
  host.querySelector('[data-act="browse"]').click();
  check(ctx.openedSubpages[0]?.id === 'mods-browse', 'Browse mods button opens mods-browse subpage');

  dispose();
  ctx.cleanup();
}

// ---- 2. Co-op mode: follows Solo/Co-op switch, hides Browse/order/remove, explains set ----
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx({ mode: 'coop' });
  const dispose = modsPage.render(host, ctx);
  await tick(60);

  check(!host.querySelector('[data-act="browse"]'), 'Co-op mode hides Browse mods');
  check(!host.querySelector('#mods-auto-update'), 'Co-op mode hides auto-update toggle');
  check(host.querySelector('#mods-scope-note').textContent.includes('Solo'), 'Co-op mode explains which mod set is shown');
  host.querySelector('[data-act="fold"][data-id="field_of_view"]').click();
  await tick(20);
  check(!host.querySelector('[data-act="remove"]'), 'Co-op mode hides Remove');
  check(!host.querySelector('[data-act="up"]'), 'Co-op mode hides load order');
  check(!!host.querySelector('[data-row="jump_momentum"]'), 'Co-op mode still shows Built-in extras');

  dispose();
  ctx.cleanup();
}

// ---- 3. Browse mods sub-page: categories, search, sort, ratings, game version, details ----
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx();
  const dispose = browsePage.render(host, ctx);
  await tick(60);

  check(host.textContent.includes('Works with your game version (2.0.1)'), 'Browse shows game version compatibility');
  check(host.querySelectorAll('.mg-card').length === 5, `Browse renders all 5 mock cards (got ${host.querySelectorAll('.mg-card').length})`);
  check(host.querySelectorAll('#browse-cats button').length >= 3, 'Browse renders category filter buttons');

  // V20: "Runs code on your PC" is neutral, while "Changes gameplay" stays warn
  const runsCodeTags = host.querySelectorAll('.mg-card .mod-tag').filter((n) => n.textContent.includes('Runs code on your PC'));
  check(runsCodeTags.length > 0 && runsCodeTags.every((n) => !n.classList.contains('warn')), '"Runs code on your PC" tag is neutral, not yellow (V20)');
  const gameplayTags = host.querySelectorAll('.mg-card .mod-tag').filter((n) => n.textContent.includes('Changes gameplay'));
  check(gameplayTags.length > 0 && gameplayTags.every((n) => n.classList.contains('warn')), '"Changes gameplay" tag stays yellow warning (V20)');

  // V19: Browse cards show only author, not licence
  const byTexts = host.querySelectorAll('.mg-card .mg-by').map((n) => n.textContent);
  check(byTexts.some((t) => t.startsWith('By ')) && byTexts.every((t) => !t.includes('Licence:')), 'V19: Browse cards show only author, keeping licence in Details');

  // U8: background task shows visible banner on Browse mods
  store.patch({ update: { phase: 'download', done: 50, total: 100 } }, 'update');
  await tick(20);
  check(host.querySelector('#browse-banners').textContent.includes(store.state.task.label), 'Browse mods shows visible banner when disabled by a task (U8)');
  store.patch({ update: null }, 'update');
  await tick(20);

  // Search filters cards and keeps search element intact
  const search = host.querySelector('#browse-search');
  search.focus();
  search.value = 'Bigger';
  search.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);
  check(host.querySelectorAll('.mg-card').length === 1, 'Search narrows Browse cards');
  check(fakeDocument.activeElement === search, 'Search does not lose focus while typing');

  // Clear search and test category filter
  search.value = '';
  search.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  host.querySelector('#browse-cats [data-tag="camera"]').click();
  await tick(20);
  check(host.querySelectorAll('.mg-card').length === 1 && host.textContent.includes('Field of View'), 'Category filter filters by tag');

  // Reset category and test Name sort
  host.querySelector('#browse-cats [data-tag=""]').click();
  const sortSel = host.querySelector('#browse-sort');
  sortSel.value = 'name';
  sortSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(20);
  const firstCardName = host.querySelector('.mg-card .mg-name')?.textContent;
  check(firstCardName === 'Auto-Run', `Name sort puts Auto-Run first (got ${firstCardName})`);

  // Vote on a card
  const upBtn = host.querySelector('.mg-card [data-act="rate"][data-vote="1"]');
  const beforeVotes = Number(upBtn.querySelector('.num').textContent);
  upBtn.click();
  await tick(40);
  const afterVotes = Number(host.querySelector('.mg-card [data-act="rate"][data-vote="1"] .num').textContent);
  check(afterVotes !== beforeVotes, `Rating toggles vote count (${beforeVotes} -> ${afterVotes})`);

  dispose();
  ctx.cleanup();
}

console.log(bad ? `MODS PAGE TESTS FAILED (${bad})` : 'mods page tests passed');
process.exit(bad ? 1 : 0);
