// Controller walk and dropdown picker tests (U1/E1):
// - Up/Down never change a value on any control (select, segmented, slider, number, toggle).
// - A opens the launcher's own controller list for <select>; Up/Down choose, A confirms, B restores the old value.
// - Left/Right changes sliders; Up/Down leaves them without changing their value.
// - Full walk over all 5 Recompia Settings groups and Saves (Solo & Co-op): every control is reached, nothing changes, nothing traps.
// Run: node scripts/test-gamepad-walk.mjs   (from launcher/)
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

// ---- Lightweight DOM shim with realistic layout rects for spatial nav ----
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

class TextNode {
  constructor(text) { this.nodeType = 3; this._text = String(text); this.parentNode = null; }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  remove() { this.parentNode?.removeChild(this); }
}

class FakeEvent {
  constructor(type, opts = {}) {
    this.type = type;
    this.bubbles = !!opts.bubbles;
    this.cancelable = !!opts.cancelable;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this._stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
}

class Element {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.attributes = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this._listeners = new Map();
    this._value = null;
    this._selectedIndex = null;
    this._rect = null;
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = new Proxy({}, {
      get: (_, k) => this.attributes.get(`data-${String(k).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_, k, v) => { this.setAttribute(`data-${String(k).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(v)); return true; },
      deleteProperty: (_, k) => { this.removeAttribute(`data-${String(k).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`); return true; },
    });
    this.classList = {
      add: (...cs) => { const set = new Set((this.className || '').split(/\s+/).filter(Boolean)); cs.forEach((c) => set.add(c)); this.className = [...set].join(' '); },
      remove: (...cs) => { const set = new Set((this.className || '').split(/\s+/).filter(Boolean)); cs.forEach((c) => set.delete(c)); this.className = [...set].join(' '); },
      toggle: (c, f) => { const has = this.classList.contains(c); const on = f === undefined ? !has : !!f; on ? this.classList.add(c) : this.classList.remove(c); return on; },
      contains: (c) => (this.className || '').split(/\s+/).includes(c),
    };
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected() { let cur = this; while (cur) { if (cur === this.ownerDocument.body) return true; cur = cur.parentNode; } return false; }
  get id() { return this.attributes.get('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.attributes.get('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get type() { return this.attributes.get('type') || (this.tagName === 'BUTTON' ? 'submit' : 'text'); }
  get min() { return this.attributes.get('min') || ''; }
  get max() { return this.attributes.get('max') || ''; }
  get step() { return this.attributes.get('step') || ''; }
  get label() { return this.attributes.get('label') || ''; }
  get disabled() { return this.attributes.has('disabled'); }
  set disabled(v) { v ? this.setAttribute('disabled', '') : this.removeAttribute('disabled'); }
  get hidden() { return this.attributes.has('hidden'); }
  set hidden(v) { v ? this.setAttribute('hidden', '') : this.removeAttribute('hidden'); }
  get options() {
    if (this.tagName !== 'SELECT') return undefined;
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.tagName === 'OPTION') out.push(c);
        else if (c.tagName === 'OPTGROUP') walk(c);
      }
    };
    walk(this);
    out.forEach((o, i) => { o.index = i; });
    return out;
  }
  get selectedIndex() {
    if (this.tagName !== 'SELECT') return -1;
    const opts = this.options;
    if (!opts.length) return -1;
    if (this._selectedIndex != null && this._selectedIndex >= 0 && this._selectedIndex < opts.length) return this._selectedIndex;
    const sel = opts.findIndex((o) => o.hasAttribute('selected'));
    return sel >= 0 ? sel : 0;
  }
  set selectedIndex(i) {
    if (this.tagName !== 'SELECT') return;
    const opts = this.options;
    if (i < 0 || i >= opts.length) return;
    this._selectedIndex = i;
    this._value = opts[i].value;
    opts.forEach((o, idx) => (idx === i ? o.setAttribute('selected', '') : o.removeAttribute('selected')));
  }
  get value() {
    if (this.tagName === 'SELECT') {
      const opts = this.options;
      return opts[this.selectedIndex]?.value ?? '';
    }
    if (this.tagName === 'OPTION') return this.attributes.get('value') ?? this.textContent;
    if (this._value !== null) return this._value;
    return this.attributes.get('value') || '';
  }
  set value(v) {
    const s = String(v);
    if (this.tagName === 'SELECT') {
      const opts = this.options;
      const idx = opts.findIndex((o) => o.value === s);
      if (idx >= 0) this.selectedIndex = idx;
      else this._value = s;
      return;
    }
    this._value = s;
    this.setAttribute('value', s);
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  removeAttribute(k) { this.attributes.delete(k); }
  hasAttribute(k) { return this.attributes.has(k); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) { this.childNodes.splice(i, 1); child.parentNode = null; }
    return child;
  }
  replaceChildren(...nodes) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    for (const n of nodes) this.appendChild(n);
  }
  replaceWith(other) {
    const p = this.parentNode;
    if (!p) return;
    const i = p.childNodes.indexOf(this);
    if (i < 0) return;
    if (other.parentNode) other.parentNode.removeChild(other);
    other.parentNode = p;
    this.parentNode = null;
    p.childNodes[i] = other;
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) { let cur = node; while (cur) { if (cur === this) return true; cur = cur.parentNode; } return false; }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let cur = this; while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (matchSelector(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new TextNode(v)); }
  get innerHTML() {
    return this.childNodes.map((c) => (c.nodeType === 3 ? c.textContent : c.outerHTML)).join('');
  }
  set innerHTML(html) {
    this.replaceChildren(...parseHtml(String(html), this.ownerDocument));
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [...this.attributes.entries()].map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v.replace(/"/g, '&quot;')}"`)).join('');
    if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
  dispatchEvent(ev) {
    ev.target = this;
    let cur = this;
    while (cur && !ev._stopped) {
      ev.currentTarget = cur;
      for (const fn of [...(cur._listeners.get(ev.type) || [])]) fn.call(cur, ev);
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
  scrollTo() {}
  scrollBy() {}
  click() {
    if (this.disabled) return;
    this.focus();
    this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }));
  }
  showModal() { this.setAttribute('open', ''); }
  close(val = '') {
    this.returnValue = val;
    this.removeAttribute('open');
    this.dispatchEvent(new FakeEvent('close', { bubbles: false }));
  }
  getBoundingClientRect() {
    if (this._rect) return this._rect;
    return { left: 0, top: 0, right: 100, bottom: 36, width: 100, height: 36 };
  }
}

function parseHtml(html, doc) {
  const root = new Element('div', doc);
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = tokenRe.exec(html))) {
    const [, closeTag, openTag, rawAttrs, selfClose, text] = m;
    if (text !== undefined) {
      if (text) stack[stack.length - 1].appendChild(new TextNode(decodeHtml(text)));
      continue;
    }
    if (closeTag) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag.toUpperCase()) { stack.length = i; break; }
      }
      continue;
    }
    if (openTag) {
      const el = new Element(openTag, doc);
      if (rawAttrs) {
        let a;
        while ((a = attrRe.exec(rawAttrs))) el.setAttribute(a[1], decodeHtml(a[2] ?? a[3] ?? a[4] ?? ''));
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClose && !VOID_TAGS.has(openTag.toLowerCase())) stack.push(el);
    }
  }
  return root.childNodes;
}

class FakeDocument {
  constructor() {
    this.body = new Element('body', this);
    this.activeElement = this.body;
    this._listeners = new Map();
    this.defaultView = null;
  }
  createElement(tag) { return new Element(tag, this); }
  getElementById(id) { return this.body.querySelector(`#${id}`); }
  querySelector(s) { return this.body.querySelector(s); }
  querySelectorAll(s) { return this.body.querySelectorAll(s); }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
  hasFocus() { return true; }
}

const doc = new FakeDocument();
const win = {
  document: doc,
  location: { search: '?s=ready&clean=1' },
  localStorage: (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; })(),
  navigator: { getGamepads: () => [] },
  getComputedStyle: (el) => ({ display: el.hidden ? 'none' : 'block', visibility: 'visible', overflowY: 'auto' }),
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame: () => 0,
  CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&') },
  crypto: webcrypto,
};
doc.defaultView = win;

globalThis.window = win;
globalThis.document = doc;
globalThis.location = win.location;
globalThis.Event = FakeEvent;
globalThis.CSS = win.CSS;
globalThis.localStorage = win.localStorage;
Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
if (!globalThis.crypto) globalThis.crypto = webcrypto;

/** Assigns realistic row-based bounding rects matching Marquee's layout (category bar on top, stacked .row controls below). */
function assignLayoutRects(host) {
  let y = 100;
  // Category buttons + search bar at top
  const tools = host.querySelector('.set-tools');
  if (tools) {
    let x = 24;
    for (const el of tools.querySelectorAll('button, input')) {
      const w = el.tagName === 'INPUT' ? 200 : 88;
      el._rect = { left: x, top: y, right: x + w, bottom: y + 36, width: w, height: 36 };
      x += w + 8;
    }
    y += 56;
  }
  // Every .row places its focusable controls right-aligned on one horizontal row (matching CSS .row), stacked vertically by 56px.
  const placed = new Set();
  for (const row of host.querySelectorAll('.row')) {
    const ctls = [...row.querySelectorAll('button, a[href], input, select, textarea')].filter((c) => !c.disabled && !c.hidden);
    if (!ctls.length) continue;
    const widths = ctls.map((c) => (
      c.tagName === 'SELECT' ? 160
        : c.matches('input[type="range"]') ? 160
        : c.matches('input[type="text"], input.field') ? 180
        : c.classList.contains('sw') ? 46
        : 96
    ));
    const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, ctls.length - 1) * 10;
    let x = 900 - totalW;
    ctls.forEach((c, idx) => {
      const w = widths[idx];
      const h = c.classList.contains('sw') ? 26 : 36;
      const top = y + Math.round((36 - h) / 2);
      c._rect = { left: x, top, right: x + w, bottom: top + h, width: w, height: h };
      placed.add(c);
      x += w + 10;
    });
    y += 56;
  }
  // Any remaining focusable controls outside .row (e.g. action clusters .acts)
  for (const el of host.querySelectorAll('button, a[href], input, select, textarea')) {
    if (placed.has(el) || el._rect || el.disabled || el.hidden) continue;
    el._rect = { left: 24, top: y, right: 164, bottom: y + 36, width: 140, height: 36 };
    y += 52;
  }
}

function snapshotValues(host) {
  const snap = [];
  for (const el of host.querySelectorAll('select, input, button.sw, .seg button')) {
    snap.push([
      el.id || `${el.dataset?.seg || ''}:${el.dataset?.value || ''}:${el.textContent}`,
      el.tagName === 'SELECT' ? `${el.selectedIndex}:${el.value}`
        : el.tagName === 'INPUT' ? el.value
        : el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed') ?? '',
    ]);
  }
  return JSON.stringify(snap);
}

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.log(`FAIL ${what}`);
    bad++;
  }
};

// Load mock + stores + gamepad-nav + pages
await import('../src/dev/mock.js');
const { store } = await import('../src/store.js');
await store.start();
const { padMove, padPress, padBack, isSelectPickerOpen } = await import('../src/gamepad-nav.js');
const settingsPage = await import('../src/pages/recompia-settings.js');
const savesPage = await import('../src/pages/recompia-saves.js');

// ---- 1. Direct control invariants: Up/Down never change any value; A/Up/Down/A/B on <select>; Left/Right on slider ----
{
  const host = doc.createElement('div');
  host.id = 'screen';
  doc.body.replaceChildren(host);
  host.innerHTML = `
    <div class="rows">
      <div class="row"><div class="seg" role="group">
        <button type="button" id="seg-a" data-seg="m" data-value="a" aria-pressed="true">A</button>
        <button type="button" id="seg-b" data-seg="m" data-value="b" aria-pressed="false">B</button>
      </div></div>
      <div class="row"><select id="sel-1" aria-label="Resolution">
        <optgroup label="Standard">
          <option value="720p">720p</option>
          <option value="1080p" selected>1080p</option>
          <option value="1440p" disabled>1440p (off)</option>
        </optgroup>
        <option value="custom">Custom</option>
      </select></div>
      <div class="row"><input type="range" id="rng-1" min="0" max="100" step="10" value="50" /></div>
      <div class="row"><input type="number" id="num-1" min="1" max="200" value="60" /></div>
      <div class="row"><button type="button" class="sw" id="sw-1" role="switch" aria-checked="true"></button></div>
    </div>`;
  assignLayoutRects(host);

  let changes = 0;
  host.addEventListener('change', () => changes++);
  host.addEventListener('click', (e) => {
    if (e.target.id === 'sw-1') e.target.setAttribute('aria-checked', e.target.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
  });

  const before = snapshotValues(host);
  const segA = host.querySelector('#seg-a');
  const sel = host.querySelector('#sel-1');
  const rng = host.querySelector('#rng-1');
  const num = host.querySelector('#num-1');
  const sw = host.querySelector('#sw-1');

  // Walk down through every control: segmented -> select -> slider -> number -> toggle
  segA.focus();
  const downVisited = [doc.activeElement.id];
  for (let i = 0; i < 6; i++) {
    padMove('down');
    downVisited.push(doc.activeElement.id);
  }
  check(downVisited.includes('sel-1'), 'Down reaches select');
  check(downVisited.includes('rng-1'), 'Down passes select (not trapped!) and reaches slider');
  check(downVisited.includes('num-1'), 'Down passes slider and reaches number');
  check(downVisited.includes('sw-1'), 'Down passes number and reaches toggle');
  check(doc.activeElement === sw, 'Down stops at last control');

  // Walk all the way back up
  const upVisited = [doc.activeElement.id];
  for (let i = 0; i < 6; i++) {
    padMove('up');
    upVisited.push(doc.activeElement.id);
  }
  check(upVisited.includes('num-1') && upVisited.includes('rng-1') && upVisited.includes('sel-1'), 'Up returns across every control');
  check(doc.activeElement === segA || doc.activeElement.id === 'seg-b', 'Up returns to segmented row');
  check(snapshotValues(host) === before && changes === 0, 'Up/Down walk changed ZERO values on select/segmented/slider/number/toggle');

  // A opens select picker; Up/Down choose (skipping disabled option); B cancels and restores old value without firing change
  sel.focus();
  padPress();
  check(isSelectPickerOpen(), 'A on <select> opens launcher controller list');
  check(doc.querySelector('dialog.pad-select[open]') !== null, 'controller list is rendered in a modal dialog');
  check(doc.querySelector('.pad-select-group')?.textContent === 'Standard', 'optgroup heading rendered');
  padMove('down'); // skips disabled 1440p -> highlights Custom (index 3)
  check(doc.activeElement?.dataset?.optIndex === '3', 'Down inside list skips disabled option to Custom');
  check(sel.value === '1080p' && changes === 0, 'highlighting an option does not mutate select yet');
  padBack();
  check(!isSelectPickerOpen(), 'B closes controller list');
  check(sel.value === '1080p' && changes === 0, 'B restores old value with no change event');
  check(doc.activeElement === sel, 'B returns focus to the <select>');

  // A opens select picker again; Up chooses 720p; A confirms, updates value, fires change, returns focus to <select>
  padPress();
  padMove('up');
  check(doc.activeElement?.dataset?.optIndex === '0', 'Up inside list highlights 720p');
  padPress();
  check(!isSelectPickerOpen(), 'A closes controller list');
  check(sel.value === '720p' && sel.selectedIndex === 0 && changes === 1, 'A confirms chosen option and fires change');
  check(doc.activeElement === sel, 'A returns focus to the <select>');

  // Left/Right on slider changes value; Up/Down leaves slider without changing it
  rng.focus();
  padMove('right');
  check(rng.value === '60', 'Right nudges slider up');
  padMove('left');
  check(rng.value === '50', 'Left nudges slider down');
  padMove('down');
  check(doc.activeElement === num && rng.value === '50', 'Down leaves slider without changing its value');
}

// ---- 2. Walk over ALL 5 Settings groups: every control is reached, nothing changes, nothing traps ----
{
  const host = doc.createElement('div');
  host.id = 'screen';
  doc.body.replaceChildren(host);
  const ctx = {
    game: { id: 'recompia', name: 'Recompia' },
    tab: 'settings',
    subpage: null,
    params: {},
    mode: 'solo',
    get state() { return store.state; },
    on: (fn) => store.subscribe(fn),
    openTab() {},
    openSubpage() {},
    openLauncher() {},
    openGame() {},
    back() {},
  };
  const cleanup = await settingsPage.render(host, ctx);

  for (const groupId of ['display', 'graphics', 'audio', 'controls', 'files']) {
    const groupBtn = host.querySelector(`[data-set-group="${groupId}"]`);
    check(!!groupBtn, `Settings group button exists: ${groupId}`);
    groupBtn.click();
    assignLayoutRects(host);

    const body = host.querySelector('#set-body');
    const expected = [...body.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => !el.disabled && !el.hidden);
    check(expected.length > 0, `Settings > ${groupId} has focusable controls (${expected.length})`);

    const before = snapshotValues(body);
    let bodyChanges = 0;
    const onChange = () => bodyChanges++;
    body.addEventListener('change', onChange);

    // Start at the first control in body and walk down through every row (and right/left across horizontal rows, skipping sliders' Left/Right).
    const reached = new Set();
    expected[0].focus();
    reached.add(doc.activeElement);

    const rowY = (el) => {
      const r = el.getBoundingClientRect();
      return (r.top + r.bottom) / 2;
    };

    const walkRowHorizontally = () => {
      const start = doc.activeElement;
      if (start.matches('input[type="range"]')) return;
      const y0 = rowY(start);
      for (const dir of ['right', 'left']) {
        start.focus();
        for (let i = 0; i < 8; i++) {
          const prev = doc.activeElement;
          if (prev.matches('input[type="range"]')) break;
          padMove(dir);
          const cur = doc.activeElement;
          if (cur === prev || !body.contains(cur) || Math.abs(rowY(cur) - y0) > 12) break;
          reached.add(cur);
        }
      }
      start.focus();
    };

    const downVisited = new Set([doc.activeElement]);
    walkRowHorizontally();
    let trapped = false;
    for (let step = 0; step < expected.length + 10; step++) {
      const prev = doc.activeElement;
      padMove('down');
      if (doc.activeElement === prev) break; // reached bottom
      if (!body.contains(doc.activeElement)) break;
      if (downVisited.has(doc.activeElement)) { trapped = true; break; }
      downVisited.add(doc.activeElement);
      reached.add(doc.activeElement);
      walkRowHorizontally();
    }

    // Walk back up to top to verify no upward trap
    let upSteps = 0;
    const upSeen = new Set([doc.activeElement]);
    for (let step = 0; step < expected.length + 10; step++) {
      const prev = doc.activeElement;
      padMove('up');
      if (doc.activeElement === prev || !body.contains(doc.activeElement)) break;
      if (upSeen.has(doc.activeElement)) { trapped = true; break; }
      upSeen.add(doc.activeElement);
      upSteps++;
    }

    body.removeEventListener('change', onChange);
    const missing = expected.filter((el) => !reached.has(el)).map((el) => el.id || el.textContent);
    check(missing.length === 0, `Settings > ${groupId}: every control reached (missing: ${missing.join(', ')})`);
    check(!trapped, `Settings > ${groupId}: no navigation trap`);
    check(upSteps > 0 || expected.length <= 1, `Settings > ${groupId}: Up walks back across rows`);
    check(snapshotValues(body) === before && bodyChanges === 0, `Settings > ${groupId}: walking changed no setting values`);
  }

  // Verify A / Down / B and A / Down / A on a real Settings <select> (render_scale in Display)
  host.querySelector('[data-set-group="display"]').click();
  assignLayoutRects(host);
  const resSel = host.querySelector('#render_scale');
  check(!!resSel, 'Display has #render_scale select');
  const origRes = resSel.value;
  resSel.focus();
  padPress();
  check(isSelectPickerOpen(), 'Settings #render_scale opens picker on A');
  padMove('down');
  padBack();
  check(resSel.value === origRes && doc.activeElement === resSel, 'Settings #render_scale B cancels and restores focus');

  cleanup?.();
}

// ---- 3. Walk over Saves (Solo & Co-op): every control reached, backup interval untouched, nothing traps ----
{
  const host = doc.createElement('div');
  host.id = 'screen';
  doc.body.replaceChildren(host);
  const ctx = {
    game: { id: 'recompia', name: 'Recompia' },
    tab: 'saves',
    subpage: null,
    params: {},
    mode: 'solo',
    get state() { return store.state; },
    on: (fn) => store.subscribe(fn),
    openTab() {},
    openSubpage() {},
    openLauncher() {},
    openGame() {},
    back() {},
  };
  const cleanup = await savesPage.render(host, ctx);
  assignLayoutRects(host);

  const expected = [...host.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => !el.disabled && !el.hidden);
  check(expected.length > 0, `Saves (Solo) has focusable controls (${expected.length})`);
  const backupSel = host.querySelector('#backup_minutes');
  check(!!backupSel, 'Saves has #backup_minutes select');
  const origBackup = backupSel.value;
  const before = snapshotValues(host);

  const reached = new Set();
  expected[0].focus();
  reached.add(doc.activeElement);

  const rowY = (el) => {
    const r = el.getBoundingClientRect();
    return (r.top + r.bottom) / 2;
  };

  const walkHorizontal = () => {
    const start = doc.activeElement;
    const y0 = rowY(start);
    for (const dir of ['right', 'left']) {
      start.focus();
      for (let i = 0; i < 8; i++) {
        const prev = doc.activeElement;
        padMove(dir);
        const cur = doc.activeElement;
        if (cur === prev || !host.contains(cur) || Math.abs(rowY(cur) - y0) > 12) break;
        reached.add(cur);
      }
    }
    start.focus();
  };

  const downVisited = new Set([doc.activeElement]);
  walkHorizontal();
  let trapped = false;
  for (let step = 0; step < expected.length + 10; step++) {
    const prev = doc.activeElement;
    padMove('down');
    if (doc.activeElement === prev || !host.contains(doc.activeElement)) break;
    if (downVisited.has(doc.activeElement)) { trapped = true; break; }
    downVisited.add(doc.activeElement);
    reached.add(doc.activeElement);
    walkHorizontal();
  }

  const missing = expected.filter((el) => !reached.has(el)).map((el) => el.id || el.textContent);
  check(missing.length === 0, `Saves (Solo): every control reached (missing: ${missing.join(', ')})`);
  check(!trapped, 'Saves (Solo): no trap');
  check(backupSel.value === origBackup && snapshotValues(host) === before, 'Saves (Solo): walking changed nothing (backups untouched)');

  // Test A -> Down -> B (cancel) and A -> Down -> A (confirm) on #backup_minutes
  backupSel.focus();
  padPress();
  check(isSelectPickerOpen(), 'Saves #backup_minutes opens picker on A');
  padMove('down');
  padBack();
  check(backupSel.value === origBackup, 'Saves #backup_minutes B restores original value');
  padPress();
  padMove('down');
  padPress();
  check(backupSel.value !== origBackup, 'Saves #backup_minutes A confirms new interval');

  cleanup?.();
}

// ---- 4. Walk over Saves (Co-op): Join-as <select> does not change on Down/Up ----
{
  const host = doc.createElement('div');
  host.id = 'screen';
  doc.body.replaceChildren(host);
  const ctx = {
    game: { id: 'recompia', name: 'Recompia' },
    tab: 'saves',
    subpage: null,
    params: {},
    mode: 'coop',
    get state() { return store.state; },
    on: (fn) => store.subscribe(fn),
    openTab() {},
    openSubpage() {},
    openLauncher() {},
    openGame() {},
    back() {},
  };
  const cleanup = await savesPage.render(host, ctx);
  await new Promise((r) => setTimeout(r, 20));
  assignLayoutRects(host);
  const joinSel = host.querySelector('#coop-join-profile');
  check(!!joinSel, 'Saves (Co-op) has #coop-join-profile select');
  const origJoin = joinSel.value;
  joinSel.focus();
  padMove('down');
  padMove('up');
  check(joinSel.value === origJoin, 'Saves (Co-op): Down/Up on Join-as select changes nothing');
  cleanup?.();
}

// ---- 5. U1 & U6: controller reaches <summary> and B leaves a data-pad-frame to #game-nav [aria-current] ----
{
  const host = doc.createElement('div');
  host.id = 'screen';
  doc.body.replaceChildren(host);
  host.innerHTML = `
    <nav id="game-nav">
      <button type="button" id="tab-saves" data-tab="saves" aria-current="page">Saves</button>
    </nav>
    <div id="view">
      <button type="button" id="top-btn">Top</button>
      <details id="det-1">
        <summary id="sum-1">Show details</summary>
        <p>Detail text</p>
      </details>
      <iframe id="ed-frame" data-pad-frame></iframe>
    </div>`;
  const tabSaves = host.querySelector('#tab-saves');
  const topBtn = host.querySelector('#top-btn');
  const det = host.querySelector('#det-1');
  const sum = host.querySelector('#sum-1');
  const frame = host.querySelector('#ed-frame');
  tabSaves._rect = { left: 20, top: 20, right: 120, bottom: 56, width: 100, height: 36 };
  topBtn._rect = { left: 20, top: 80, right: 140, bottom: 116, width: 120, height: 36 };
  sum._rect = { left: 20, top: 140, right: 180, bottom: 176, width: 160, height: 36 };
  frame._rect = { left: 20, top: 200, right: 800, bottom: 500, width: 780, height: 300 };

  let summaryClicked = 0;
  sum.addEventListener('click', () => {
    summaryClicked++;
    det.setAttribute('open', '');
  });

  topBtn.focus();
  padMove('down');
  check(doc.activeElement === sum, 'U1: Down reaches <summary> (Show details / Advanced network settings)');
  padPress();
  check(summaryClicked === 1 && det.hasAttribute('open'), 'U1: A activates <summary> to open <details>');

  // U6: B inside a data-pad-frame (Save Editor) steps out to #game-nav [aria-current]
  const innerDoc = new FakeDocument();
  innerDoc.defaultView = win;
  const innerBtn = innerDoc.createElement('button');
  innerBtn.id = 'inner-btn';
  innerBtn.textContent = 'Inner';
  innerBtn._rect = { left: 10, top: 10, right: 110, bottom: 46, width: 100, height: 36 };
  innerDoc.body.appendChild(innerBtn);
  frame.contentDocument = innerDoc;

  frame.focus();
  innerBtn.focus();
  padBack();
  check(doc.activeElement === tabSaves, 'U6: B inside data-pad-frame leaves iframe and focuses #game-nav [aria-current]');
}

console.log(bad ? `TEST FAILED (${bad})` : 'gamepad walk and select picker tests passed');
process.exit(bad ? 1 : 0);
