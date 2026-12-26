// Behaviour and model tests for the Recompia Saves tab, Save Editor sub-page, and router leave guard.
// Run: node scripts/test-saves-page.mjs   (from launcher/)
import { register } from 'node:module';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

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

// ---- Lightweight DOM shim with dialog returnValue support ----
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeHtml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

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
  for (const m of s.matchAll(notRe)) {
    if (matchSimple(el, m[1])) return false;
  }
  s = s.replace(notRe, '');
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
      } else {
        buf += c;
      }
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
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = new Map();
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get isConnected() {
    let n = this;
    while (n) { if (n === globalThis.document) return true; n = n.parentNode; }
    return false;
  }
  appendChild(child) {
    if (!child) return child;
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
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) {
    for (const c of [...this.childNodes]) this.removeChild(c);
    for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n);
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(typeof n === 'string' ? new FakeText(n) : n);
  }
  contains(other) {
    let n = other;
    while (n) { if (n === this) return true; n = n.parentNode; }
    return false;
  }
  addEventListener(type, fn) {
    if (!fn) return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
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

function parseHtmlInto(parent, html) {
  const s = String(html ?? '');
  const stack = [parent];
  let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) {
      const text = decodeHtml(s.slice(i, m.index));
      if (text) stack[stack.length - 1].appendChild(new FakeText(text));
    }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tagName.toLowerCase() === closeTag) { stack.length = k; break; }
      }
      continue;
    }
    const tag = m[2];
    const attrsRaw = m[3] || '';
    const selfClose = !!m[4] || VOID_TAGS.has(tag.toLowerCase());
    const el = new FakeElement(tag);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrsRaw)) !== null) {
      const val = am[2] ?? am[3] ?? am[4] ?? '';
      el.setAttribute(am[1], decodeHtml(val));
    }
    stack[stack.length - 1].appendChild(el);
    if (!selfClose) stack.push(el);
  }
  if (i < s.length) {
    const text = decodeHtml(s.slice(i));
    if (text) stack[stack.length - 1].appendChild(new FakeText(text));
  }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.key = init.key || '';
    this.defaultPrevented = false;
    this._stop = false;
    this.target = null;
    this.currentTarget = null;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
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
    this.style = new Proxy(this._style, {
      get: (t, k) => {
        if (k === 'setProperty') return (p, v) => t.set(p, String(v));
        if (k === 'getPropertyValue') return (p) => t.get(p) ?? '';
        return t.get(String(k)) ?? '';
      },
      set: (t, k, v) => { t.set(String(k), String(v)); return true; },
    });
    this.dataset = new Proxy({}, {
      get: (_t, k) => {
        const attr = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        return this.hasAttribute(attr) ? this.getAttribute(attr) : undefined;
      },
      set: (_t, k, v) => {
        const attr = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
        this.setAttribute(attr, String(v));
        return true;
      },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      _set: (arr) => this.setAttribute('class', arr.join(' ')),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => { const s = new Set(this.classList._list()); cs.forEach((c) => c && s.add(c)); this.classList._set([...s]); },
      remove: (...cs) => { const drop = new Set(cs); this.classList._set(this.classList._list().filter((c) => !drop.has(c))); },
      toggle: (c, force) => {
        const has = this.classList.contains(c);
        const on = force === undefined ? !has : !!force;
        if (on) this.classList.add(c); else this.classList.remove(c);
        return on;
      },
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
  get placeholder() { return this.getAttribute('placeholder') ?? ''; }
  set placeholder(v) { this.setAttribute('placeholder', v); }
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
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentNode; }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  select() {}
  scrollIntoView() {}
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(val = '') {
    this.returnValue = String(val);
    this.open = false;
    this.removeAttribute('open');
    this.dispatchEvent(new FakeEvent('close'));
  }
}

const docEl = new FakeElement('html');
const headEl = new FakeElement('head');
const bodyEl = new FakeElement('body');
docEl.appendChild(headEl);
docEl.appendChild(bodyEl);

const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => { storageMap.set(String(k), String(v)); },
  removeItem: (k) => { storageMap.delete(String(k)); },
  clear: () => { storageMap.clear(); },
};

const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl,
  head: headEl,
  body: bodyEl,
  title: '',
  activeElement: null,
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (t) => new FakeText(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel),
  querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5313/', search: '', pathname: '/', hash: '', origin: 'http://localhost:5313' },
  localStorage: fakeStorage,
  sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: (n) => (n === '--bg' ? '#1f0e1b' : n === '--acc' ? '#ff8552' : '#fbeef4') }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  dispatchEvent: (ev) => fakeDocument.dispatchEvent(ev),
  HTMLElement: FakeElement,
  Node: FakeNode,
  Event: FakeEvent,
  MutationObserver: class { observe() {} disconnect() {} },
};
fakeWindow.window = fakeWindow;
fakeWindow.self = fakeWindow;
fakeWindow.top = fakeWindow;
fakeWindow.parent = fakeWindow;

for (const [k, v] of Object.entries(fakeWindow)) {
  if (!(k in globalThis) || k === 'location' || k === 'navigator' || k === 'crypto') {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
}
globalThis.window = fakeWindow;
globalThis.document = fakeDocument;
globalThis.localStorage = fakeStorage;
globalThis.sessionStorage = fakeStorage;
globalThis.Event = FakeEvent;
globalThis.MutationObserver = fakeWindow.MutationObserver;
globalThis.getComputedStyle = fakeWindow.getComputedStyle;
globalThis.CSS = { escape: (s) => String(s).replace(/[^\w-]/g, '\\$&') };

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => {
  if (!ok) {
    console.error(`FAIL: ${label}`);
    failures++;
  }
};

// ---- 1. Pure model checks (src/saves-model.js) ----
const model = await import('../src/saves-model.js');
const { makeSource } = await import('../src/settings-schema.js');

check(model.backupKindLabel('auto') === 'Automatic', 'backupKindLabel auto');
check(model.backupKindLabel('exit') === 'When the game closed', 'backupKindLabel exit');
check(model.backupKindLabel('manual') === 'Back up now', 'backupKindLabel manual');
check(model.backupKindLabel('before-restore') === 'Before a restore', 'backupKindLabel before-restore');
check(model.backupKindLabel('before-edit') === 'Before a save edit', 'backupKindLabel before-edit');
check(model.formatBytes(512) === '512 B' && model.formatBytes(2048) === '2 KB' && model.formatBytes(17825792) === '17.0 MB', 'formatBytes');
check(model.backupSummaryText(null) === 'Checking', 'backupSummaryText null');
check(model.backupSummaryText({ count: 0 }) === 'None yet', 'backupSummaryText 0');
check(model.backupSummaryText({ count: 1 }) === '1 backup', 'backupSummaryText 1');
check(model.backupSummaryText({ count: 4 }) === '4 backups', 'backupSummaryText N');
check(model.backupDetailText({ count: 0 }) === '', 'backupDetailText empty');
check(model.backupDetailText({ count: 2, bytes: 17825792, last: { created: '2026-11-08T19:30:00Z' } }).includes('17.0 MB'), 'backupDetailText non-empty');
check(model.backupEntryMeta({ kind: 'before-edit', bytes: 1048576, profile: 'Player' }) === 'Before a save edit · 1.0 MB · Player', 'backupEntryMeta');
check(model.profileDetailLine({ id: 'default', name: 'Player' }, 'default', { default: 13104 }) === 'Playing · Play time: 3 h 38 min', 'profileDetailLine active');
check(model.profileDetailLine({ id: 'p1', name: 'Guest' }, 'default', {}) === '', 'profileDetailLine inactive no playtime');
check(model.isPokoHexHtml('<title>PokoHex</title><script src="_framework/blazor.webassembly.js"></script>'), 'isPokoHexHtml real');
check(!model.isPokoHexHtml('<title>Dittobyte</title><div id="app"></div>'), 'isPokoHexHtml rejects SPA fallback');
check(model.parseEditorFrameState({ dirtyFlag: null, statusText: 'Unsaved changes', writeDisabled: false, busy: false }).dirty === true, 'parseEditorFrameState dirty via status');
check(model.parseEditorFrameState({ dirtyFlag: null, statusText: 'Ungespeicherte Änderungen', writeDisabled: false, busy: false }).dirty === true, 'parseEditorFrameState dirty DE');
check(model.parseEditorFrameState({ dirtyFlag: true, statusText: 'No pending changes', writeDisabled: false, busy: false }).dirty === true, 'parseEditorFrameState dirtyFlag wins');
check(model.parseEditorFrameState({ dirtyFlag: false, statusText: 'No pending changes', writeDisabled: false, busy: false }).loaded === true, 'parseEditorFrameState loaded clean');
check(model.preparePercent({ done: 50, total: 200 }) === 25 && model.preparePercent(null) === null, 'preparePercent');
const testSrc = makeSource({ pkp: { 'fs.save_dir': 'save', 'backup.interval_minutes': '5', 'backup.keep': '20' }, controls: {}, controls_exists: true }, {});
check(model.saveSettingsValues(testSrc).backup_minutes === '5' && model.saveSettingsValues(testSrc).backup_keep === '20', 'saveSettingsValues timed');
const defaultSrc = makeSource({ pkp: { 'fs.save_dir': 'save' }, controls: {}, controls_exists: true }, {});
check(model.saveSettingsValues(defaultSrc).backup_minutes === 'exit', 'saveSettingsValues defaults to exit (When the game closes)');
const offSrc = makeSource({ pkp: { 'backup.interval_minutes': '0' }, controls: {}, controls_exists: true }, {});
check(model.saveSettingsValues(offSrc).backup_minutes === '0', 'saveSettingsValues respects explicit 0 (Off)');
check(model.saveSettingEdits('backup_minutes', 'exit', offSrc)[0]?.value === '', 'choosing When the game closes clears interval_minutes');
check(model.backupsEnabled({ settings: { minutes: 0, keep: 10, on_exit: true } }) === true, 'backupsEnabled true for on-close default');
check(model.backupsEnabled({ settings: { minutes: 0, keep: 10, on_exit: false } }) === false, 'backupsEnabled false for explicit Off');
check(model.overviewBackupLabel({ settings: { minutes: 0, on_exit: true }, last: null }, (x) => x) === 'Copies on close', 'overviewBackupLabel shows Copies on close when on');
check(model.overviewBackupLabel({ settings: { minutes: 0, on_exit: false }, last: null }, (x) => x) === 'None, turn on', 'overviewBackupLabel shows None, turn on when off');
check(model.saveSettingEdits('save_dir', 'D:\\MySaves', testSrc)[0]?.value === 'D:/MySaves', 'saveSettingEdits normalizes slashes');
check(model.importResultState({ files: 12, backup: 'C:/b' }).path === 'C:/b', 'importResultState with backup');
check(model.importResultState({ files: 12, backup: null }).path === '', 'importResultState without backup');
check(model.saveDirWarning({ path: 'D:/Ok', exists: true, has_save: true }) === null, 'U3 model: existing folder with save has no warning');
check(model.saveDirWarning({ path: 'D:/Gone', exists: false, has_save: false })?.kind === 'missing', 'U3 model: missing folder returns missing warning');
check(model.saveDirWarning({ path: 'D:/Empty', exists: true, has_save: false })?.kind === 'no_save', 'U3 model: empty folder returns no_save warning');

// ---- 2. Mock Tauri IPC + trace command order ----
const { mockIPC } = await import('@tauri-apps/api/mocks');
const { listen } = await import('@tauri-apps/api/event');
const calls = [];
let mockReady = false;
let prepareShouldFail = false;
let mockSaveFingerprint = 'fp-v1';
let mockSaveChangedOnDisk = false;
const editorDirtyEvents = [];
let mockProfiles = { active: 'default', profiles: [{ id: 'default', name: 'Player', uid: '', nickname: 'Player', net_uid: '' }] };
let mockPlayTimes = { default: 13104 };
let mockPkp = { 'fs.save_dir': '', 'backup.keep': '10' };
let mockBackupLastError = null;
let mockBackups = [
  { version: 1, name: '20261108-143000-auto', created: '2026-11-08T19:30:00Z', kind: 'auto', key: 'k', profile: 'Player', files: 6, bytes: 17825792, hash: 'a' },
];
let mockWorlds = [{ name: 'Demo World', path: 'D:/WorldServers/Demo World', has_save: true }];

mockIPC((cmd, args) => {
  calls.push({ cmd, args: structuredClone(args ?? null) });
  switch (cmd) {
    case 'read_settings': return { game_dir: 'C:/Games/Recompia', pkp_exists: true, controls_exists: true, pkp: { ...mockPkp }, controls: {} };
    case 'write_settings':
      for (const e of args.edits) if (e.file === 'pkp') mockPkp[`${e.section}.${e.key}`] = e.value;
      return null;
    case 'get_config': return { dump_dir: '', game_dir: '', game: 'recompia' };
    case 'save_config': return null;
    case 'profiles_list': return structuredClone(mockProfiles);
    case 'profiles_play_time': return { ...mockPlayTimes };
    case 'profile_add':
      mockProfiles.profiles.push({ id: `p${mockProfiles.profiles.length}`, name: args.name, uid: '', nickname: args.name, net_uid: '' });
      return structuredClone(mockProfiles);
    case 'profile_select':
      mockProfiles.active = args.id;
      return structuredClone(mockProfiles);
    case 'profile_rename':
      mockProfiles.profiles.find((p) => p.id === args.id).name = args.name;
      return structuredClone(mockProfiles);
    case 'profile_remove':
      mockProfiles.profiles = mockProfiles.profiles.filter((p) => p.id !== args.id);
      mockProfiles.active = 'default';
      return structuredClone(mockProfiles);
    case 'backup_status': {
      const raw = String(mockPkp['backup.interval_minutes'] ?? '').trim();
      const minutes = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
      const on_exit = raw === '' || minutes > 0;
      return {
        settings: { minutes, keep: Number(mockPkp['backup.keep'] || 10), on_exit },
        count: mockBackups.length,
        bytes: mockBackups.reduce((n, b) => n + b.bytes, 0),
        last: mockBackups[0] ?? null,
        ...(mockBackupLastError ? { last_error: mockBackupLastError } : {}),
      };
    }
    case 'backup_list': return structuredClone(mockBackups);
    case 'backup_now':
      mockBackupLastError = null;
      mockBackups.unshift({ version: 1, name: '20261108-150000-manual', created: '2026-11-08T20:00:00Z', kind: 'manual', key: 'k', profile: 'Player', files: 6, bytes: 17825792, hash: 'b' });
      return { result: 'made', entry: mockBackups[0] };
    case 'backup_restore':
      return { restored: mockBackups.find((b) => b.name === args.name), safety: null };
    case 'open_backup_dir': return null;
    case 'open_save_dir': return null;
    case 'check_save_dir': {
      const raw = String(args?.path ?? '').trim().replaceAll('\\', '/');
      const missing = /missing/i.test(raw);
      const empty = /empty/i.test(raw);
      return { path: raw || 'C:/Games/Recompia/save', exists: !missing, has_save: !missing && !empty };
    }
    case 'save_sources': return [{ label: 'Eden', path: 'C:/Eden/save/0000' }];
    case 'import_save': return { source: args.source, files: 12, backup: 'C:/Games/Recompia/save.before-1', target: 'C:/Games/Recompia/save' };
    case 'pick_folder': return 'D:/Picked/Save';
    case 'save_edit_data_ready': return mockReady;
    case 'save_edit_prepare':
      if (prepareShouldFail) throw 'Missing tools/pokohex';
      mockReady = true;
      return null;
    case 'save_edit_read': return { files: [{ path: 'G00/CMNDAT.BIN', data: 'AA==' }], bags: [], fingerprint: mockSaveFingerprint };
    case 'save_edit_write':
      if (mockSaveChangedOnDisk || (args.fingerprint && args.fingerprint !== mockSaveFingerprint)) {
        throw { code: 'save_changed', message: 'The save on disk changed since you opened it in the editor. Nothing was written. Reload the save to edit the latest version.' };
      }
      mockSaveFingerprint = 'fp-v2';
      return { files: args.files.length, safety: null, fingerprint: mockSaveFingerprint };
    case 'world_server_worlds': return structuredClone(mockWorlds);
    case 'world_server_open_dir': return null;
    case 'saved_game_build': return '';
    case 'cloud_signin_state': return { state: 'off' };
    default: return null;
  }
}, { shouldMockEvents: true });

await listen('editor-dirty', (ev) => {
  editorDirtyEvents.push(Boolean(ev.payload?.dirty));
});

const { store } = await import('../src/store.js');
const savesPage = await import('../src/pages/recompia-saves.js');
const editorPage = await import('../src/pages/recompia-save-editor.js');
const { createRouter } = await import('../src/shell/router.js');

const toastRoot = fakeDocument.createElement('div');
toastRoot.id = 'toast';
fakeDocument.body.appendChild(toastRoot);

function openDialogs() {
  return fakeDocument.querySelectorAll('dialog[open]');
}

// ---- 3. Recompia Saves (Solo mode) ----
{
  const host = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(host);
  let openedSub = null;
  const subs = [];
  const ctx = {
    mode: 'solo',
    get state() { return store.state; },
    on: (fn) => { subs.push(fn); return () => {}; },
    openSubpage: (id) => { openedSub = id; },
    openTab: () => {},
  };

  const dispose = await savesPage.render(host, ctx);
  await tick();

  check(host.textContent.includes('Player') && host.textContent.includes('3 h 38 min'), 'Solo renders active profile and play time');
  check(host.textContent.includes('Automatic') && host.textContent.includes('17.0 MB'), 'Solo renders backup list entry');
  check(host.textContent.includes('Eden'), 'Solo renders found save source');
  check(host.textContent.includes('A copy of your save is made when the game closes'), 'Saves backup note explains default copy on close');
  check(host.textContent.includes('Manual and safety copies are never removed automatically.'), 'Saves backup note clarifies manual and safety copies are never pruned');
  check(!!host.querySelector('h2.page-title'), 'V18: Saves page heading uses .page-title');

  // Add a profile
  host.querySelector('[data-act="profile-new"]').click();
  await tick();
  let dlg = openDialogs()[0];
  check(dlg && dlg.textContent.includes('Your other saves are not touched.'), 'New profile dialog warns other saves untouched');
  dlg.querySelector('#ask-text').value = 'Second';
  dlg.querySelector('form').dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
  await tick();
  check(mockProfiles.profiles.some((p) => p.name === 'Second'), 'profile_add created Second');
  check(host.textContent.includes('Second'), 'New profile appears in DOM');

  // Remove Second profile (verify cancel first, then confirm)
  const removeBtn = host.querySelector('[data-act="profile-remove"][data-name="Second"]');
  check(!!removeBtn && !removeBtn.disabled, 'Remove button enabled for non-active non-default profile');
  removeBtn.click();
  await tick();
  dlg = openDialogs()[0];
  check(dlg && dlg.textContent.includes('Its save stays in the save folder, so nothing is lost.'), 'Remove dialog explains save stays on disk');
  dlg.querySelector('[data-answer=""]').click();
  await tick();
  check(mockProfiles.profiles.some((p) => p.name === 'Second'), 'Cancel remove keeps profile');

  host.querySelector('[data-act="profile-remove"][data-name="Second"]').click();
  await tick();
  openDialogs()[0].querySelector('[data-answer="ok"]').click();
  await tick();
  check(!mockProfiles.profiles.some((p) => p.name === 'Second'), 'Confirm remove calls profile_remove');

  // Default (no interval_minutes) is When the game closes and shows Backups to keep; Off hides Backups to keep
  const minSel = host.querySelector('#backup_minutes');
  check(minSel.value === 'exit', 'backup_minutes defaults to exit (When the game closes)');
  check(!!host.querySelector('#backup_keep'), 'Backups to keep shown when When the game closes is active');
  minSel.value = '0';
  minSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick();
  check(mockPkp['backup.interval_minutes'] === '0', 'Off writes backup.interval_minutes = 0');
  check(!host.querySelector('#backup_keep'), 'Backups to keep hidden when interval is Off');
  minSel.value = '10';
  minSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick();
  check(mockPkp['backup.interval_minutes'] === '10', 'backup_minutes written to pkp.ini');
  check(!!host.querySelector('#backup_keep'), 'Backups to keep appears when interval > 0');
  minSel.value = 'exit';
  minSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick();
  check(mockPkp['backup.interval_minutes'] === '', 'When the game closes clears backup.interval_minutes');
  check(!!host.querySelector('#backup_keep'), 'Backups to keep remains visible for When the game closes');

  // Failed backup error from backend status is shown in Saves and cleared after Back up now succeeds
  mockBackupLastError = 'Could not back up the save: the drive is full. Free some space, then try again under Saves.';
  store.patch({ game: { state: 'running', message: 'pkp.exe' } }, 'game');
  for (const fn of subs) fn(store.state, 'game');
  store.patch({ game: { state: 'exited', code: 0, crashed: false, message: '' } }, 'game');
  for (const fn of subs) fn(store.state, 'game');
  await tick();
  check(host.textContent.includes('the drive is full'), 'Saves displays failed backup error from backend status');

  // Back up now
  host.querySelector('[data-act="backup-now"]').click();
  await tick();
  check(mockBackups.length === 2 && host.textContent.includes('2 backups'), 'Back up now adds backup and refreshes list');

  // Restore confirmation says beforehand what happens, cancel does not restore, ok restores
  const restoreCountBefore = calls.filter((c) => c.cmd === 'backup_restore').length;
  host.querySelector('[data-act="backup-restore"]').click();
  await tick();
  dlg = openDialogs()[0];
  check(dlg && dlg.textContent.includes('Before a restore') && dlg.textContent.includes('The game must be closed.'), 'Restore dialog explains safety backup beforehand');
  dlg.querySelector('[data-answer=""]').click();
  await tick();
  check(calls.filter((c) => c.cmd === 'backup_restore').length === restoreCountBefore, 'Cancel restore does not call backup_restore');

  host.querySelector('[data-act="backup-restore"]').click();
  await tick();
  openDialogs()[0].querySelector('[data-answer="ok"]').click();
  await tick();
  check(calls.filter((c) => c.cmd === 'backup_restore').length === restoreCountBefore + 1, 'Confirm restore calls backup_restore');

  // Save folder browse + open
  host.querySelector('[data-act="save-dir-browse"]').click();
  await tick();
  check(mockPkp['fs.save_dir'] === 'D:/Picked/Save', 'Save folder browse writes fs.save_dir');
  host.querySelector('[data-act="save-dir-open"]').click();
  await tick();
  check(calls.some((c) => c.cmd === 'open_save_dir'), 'Open save folder calls open_save_dir');

  // U3: typing in Save folder NEVER saves on input; Enter/focusout checks and asks on missing/empty folder
  const saveDirInput = host.querySelector('#save_dir');
  saveDirInput.value = 'D:/Missing/Folder';
  saveDirInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(700);
  check(mockPkp['fs.save_dir'] === 'D:/Picked/Save', 'U3: typing into Save folder does not save while typing');

  // Pressing Enter on missing folder prompts; cancelling keeps previous setting and restores input
  saveDirInput.dispatchEvent(new FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
  await tick();
  dlg = openDialogs()[0];
  check(!!dlg && dlg.textContent.includes('does not exist'), 'U3: missing save folder asks before changing setting');
  check(mockPkp['fs.save_dir'] === 'D:/Picked/Save', 'U3: setting has not changed before user answers');
  dlg.querySelector('[data-answer=""]').click();
  await tick();
  check(mockPkp['fs.save_dir'] === 'D:/Picked/Save' && saveDirInput.value === 'D:/Picked/Save', 'U3: cancelling keeps old save_dir and restores input');

  // Leaving field with empty (no-save) folder prompts; confirming saves it
  saveDirInput.value = 'D:/Empty/Folder';
  saveDirInput.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
  await tick();
  dlg = openDialogs()[0];
  check(!!dlg && dlg.textContent.includes('holds no game save'), 'U3: empty save folder asks before changing setting');
  dlg.querySelector('[data-answer="ok"]').click();
  await tick();
  check(mockPkp['fs.save_dir'] === 'D:/Empty/Folder', 'U3: confirming writes save_dir after answer');

  // Clearing to empty resets to default folder without prompting
  saveDirInput.value = '';
  saveDirInput.dispatchEvent(new FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
  await tick();
  check(openDialogs().length === 0 && mockPkp['fs.save_dir'] === '', 'U3: empty field means default folder and saves without warning');

  // Import from found source
  host.querySelector('[data-act="import-source"]').click();
  await tick();
  dlg = openDialogs()[0];
  check(dlg && dlg.textContent.includes('Your current save moves to a backup folder first'), 'Import dialog warns about backup beforehand');
  dlg.querySelector('[data-answer="ok"]').click();
  await tick();
  check(calls.some((c) => c.cmd === 'import_save' && c.args.source === 'C:/Eden/save/0000'), 'Confirm import calls import_save');
  check(host.textContent.includes('Imported 12 files') && host.textContent.includes('save.before-1'), 'Import result shows file count and backup path');

  // Open Save Editor sub-page
  host.querySelector('[data-subpage="save-editor"]').click();
  await tick();
  check(openedSub === 'save-editor', 'Save Editor button opens save-editor sub-page');

  // Game running disables destructive controls and shows visible per-section disabled reasons (U8)
  store.patch({ game: { state: 'running', message: 'pkp.exe' } }, 'game');
  for (const fn of subs) fn(store.state, 'game');
  await tick();
  check(host.querySelector('[data-act="backup-restore"]').disabled === true, 'Restore disabled while game runs');
  check(host.querySelector('[data-act="import-source"]').disabled === true, 'Import disabled while game runs');
  check(host.querySelector('#saves-profiles .disabled-why')?.textContent.includes('Close the game'), 'U8: Profiles section shows visible disabled reason while game runs');
  check(host.querySelector('#saves-backup-list .disabled-why')?.textContent.includes('Close the game'), 'U8: Backups section shows visible disabled reason while game runs');
  check(host.querySelector('#saves-import .disabled-why')?.textContent.includes('Close the game'), 'U8: Import section shows visible disabled reason while game runs');
  store.patch({ game: { state: 'idle', message: '' } }, 'game');

  dispose();
  host.remove();

  // E23: deep-linking to Saves backups section focuses #backup_minutes
  const hostJump = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(hostJump);
  const disposeJump = await savesPage.render(hostJump, {
    mode: 'solo',
    params: { section: 'backups', row: 'backup_minutes' },
    get state() { return store.state; },
    on: () => () => {},
    openSubpage: () => {},
    openTab: () => {},
  });
  await tick();
  check(fakeDocument.activeElement?.id === 'backup_minutes', 'E23: deep-link to Saves backups focuses #backup_minutes');
  disposeJump();
  hostJump.remove();
}

// ---- 4. Recompia Saves (Co-op mode) ----
{
  const host = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(host);
  let openedSub = null;
  let openedTab = null;
  const ctx = {
    mode: 'coop',
    get state() { return store.state; },
    on: () => () => {},
    openSubpage: (id, params) => { openedSub = { id, params }; },
    openTab: (id) => { openedTab = id; },
  };
  const dispose = await savesPage.render(host, ctx);
  await tick();
  check(host.textContent.includes('co-op worlds are kept apart'), 'Co-op mode explains where co-op saves live');
  check(host.textContent.includes('Demo World'), 'Co-op mode lists co-op worlds');
  host.querySelector('[data-world-open]').click();
  check(openedSub?.id === 'world' && openedSub?.params?.name === 'Demo World', 'Co-op world Open navigates to world subpage');
  host.querySelector('[data-open-tab="overview"]').click();
  check(openedTab === 'overview', 'Co-op Worlds button opens overview tab');
  dispose();
  host.remove();
}

// ---- 5. Recompia Save Editor: built without editor, prepare + retry, dirty & leave guard ----
{
  // 5a. Built without editor (SPA fallback HTML)
  globalThis.fetch = async () => ({ ok: true, text: async () => '<html><title>Dittobyte</title><div id="app"></div></html>' });
  const host = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(host);
  const dispose = await editorPage.render(host, { on: () => () => {}, beforeLeave: () => () => {} });
  check(host.textContent.includes('built without the save editor'), 'Built without editor message shown when SPA fallback returned');
  dispose();
  host.remove();

  // 5b. Bundled + first preparation failure + Try again -> succeeds and mounts frame
  globalThis.fetch = async () => ({ ok: true, text: async () => '<html><title>PokoHex</title><script src="_framework/blazor.webassembly.js"></script></html>' });
  mockReady = false;
  prepareShouldFail = true;
  const host2 = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(host2);
  let guardFn = null;
  let playGuardFn = null;
  const dispose2 = await editorPage.render(host2, {
    get state() { return store.state; },
    on: () => () => {},
    beforeLeave: (fn) => { guardFn = fn; return () => {}; },
    beforePlay: (fn) => { playGuardFn = fn; return () => {}; },
  });
  await tick();
  check(host2.textContent.includes('Missing tools/pokohex') && !!host2.querySelector('#saveedit-retry'), 'Prepare error shows error and Try again button');

  prepareShouldFail = false;
  host2.querySelector('#saveedit-retry').click();
  await tick();
  const iframe = host2.querySelector('iframe.ed-frame');
  check(!!iframe && iframe.hasAttribute('data-pad-frame'), 'Retry prepare mounts PokoHex iframe with data-pad-frame');
  check(typeof window.pokohexHost?.read === 'function' && typeof window.pokohexHost?.write === 'function', 'window.pokohexHost bridge installed');

  // Simulate PokoHex iframe document + cross-realm pokohex.setDirty/confirm + host read/write
  const frameDoc = new FakeElement('html');
  frameDoc.head = new FakeElement('head');
  frameDoc.body = new FakeElement('body');
  frameDoc.documentElement = frameDoc;
  frameDoc.appendChild(frameDoc.head);
  frameDoc.appendChild(frameDoc.body);
  frameDoc.getElementById = (id) => frameDoc.querySelector(`#${id}`);
  frameDoc.createElement = (tag) => new FakeElement(tag);
  frameDoc.body.innerHTML = `<main class="application" aria-busy="false">
    <div class="menubar"><button class="host-button">Load</button><button class="host-button">Write</button></div>
    <footer class="statusbar"><span>Loaded</span><span>No pending changes</span></footer>
  </main>`;
  let nativeConfirmCalled = false;
  const frameWin = vm.runInNewContext(`({
    Function,
    Boolean,
    pokohex: {
      dirty: false,
      setDirty(value) { this.dirty = value; },
    },
    confirm() { onNativeConfirm(); return false; },
  })`, { onNativeConfirm: () => { nativeConfirmCalled = true; } });
  const origSetDirty = frameWin.pokohex.setDirty;
  const origConfirm = frameWin.confirm;
  iframe.contentDocument = frameDoc;
  iframe.contentWindow = frameWin;
  iframe.dispatchEvent(new FakeEvent('load'));
  await tick();

  check(!!frameDoc.getElementById('launcher-look'), 'dress() injected Marquee #launcher-look into PokoHex iframe');
  check(frameWin.pokohex.setDirty === origSetDirty, 'hookDirtyApi keeps pokohex.setDirty as the exact same function object');
  check(frameWin.pokohex.setDirty instanceof frameWin.Function, 'pokohex.setDirty remains an iframe-realm Function for Blazor');
  check(await guardFn() === true, 'Clean editor allows leaving without dialog');

  // Mark dirty via PokoHex setDirty (which sets this.dirty) -> emits editor-dirty: true (X2)
  editorDirtyEvents.length = 0;
  frameWin.pokohex.setDirty(true);
  await tick();
  check(frameWin.pokohex.dirty === true, 'pokohex.dirty reflects true after setDirty(true)');
  check(editorDirtyEvents.at(-1) === true, 'X2: dirty transition emits editor-dirty: true');
  check(host2.querySelector('#ed-status').textContent === 'Unsaved changes', 'Toolbar displays Unsaved changes when dirty');
  check(!host2.querySelector('#ed-discard').disabled, 'Discard enabled when dirty');
  check(!host2.querySelector('#ed-write').disabled, 'Write to the game enabled when loaded');

  // X3: beforePlay guard asks before launching with unsaved edits
  check(typeof playGuardFn === 'function', 'X3: save editor registers ctx.beforePlay');
  const playCancelPromise = playGuardFn();
  await tick();
  const playDlg = openDialogs()[0];
  check(!!playDlg && playDlg.textContent.includes('Play with unsaved save edits?'), 'X3: beforePlay opens confirmation when dirty');
  playDlg.querySelector('[data-answer=""]').click();
  check((await playCancelPromise) === false, 'X3: cancelling beforePlay blocks Play');

  const playAllowPromise = playGuardFn();
  await tick();
  openDialogs()[0].querySelector('[data-answer="ok"]').click();
  check((await playAllowPromise) === true, 'X3: Play anyway allows Play');

  // Discard bypasses PokoHex confirm using an iframe-realm Function (no native confirm popup)
  let discardConfirmInRealm = false;
  let discardConfirmResult = false;
  const loadHostBtn = frameDoc.querySelectorAll('.menubar .host-button')[0];
  loadHostBtn.addEventListener('click', () => {
    discardConfirmInRealm = frameWin.confirm instanceof frameWin.Function;
    discardConfirmResult = frameWin.confirm('Discard changes to the opened save?');
    window.pokohexHost.read().then(() => frameWin.pokohex.setDirty(false));
  });
  host2.querySelector('#ed-discard').click();
  await tick();
  const discardDlg = openDialogs()[0];
  check(!!discardDlg && discardDlg.textContent.includes('Discard changes'), 'Discard opens launcher confirmation dialog');
  discardDlg.querySelector('[data-answer="ok"]').click();
  await tick();
  check(discardConfirmInRealm, 'Discard bypass keeps iframe confirm as an iframe-realm Function for Blazor');
  check(discardConfirmResult === true && !nativeConfirmCalled, 'Discard bypass returns true without calling native confirm');
  check(frameWin.confirm === origConfirm, 'Discard restores original iframe confirm after host read');
  check(frameWin.pokohex.dirty === false && host2.querySelector('#ed-status').textContent === 'No pending changes', 'Discard clears dirty state');
  check(editorDirtyEvents.at(-1) === false, 'X2: clean transition emits editor-dirty: false');
  check((await playGuardFn()) === true, 'X3: clean editor allows Play without dialog');

  // Mark dirty again to test leave guard
  frameWin.pokohex.setDirty(true);
  await tick();

  // Attempt to leave while dirty -> Cancel keeps user on page; Leave allows leaving
  const stayPromise = guardFn();
  await tick();
  const leaveDlg = openDialogs()[0];
  check(!!leaveDlg && leaveDlg.textContent.includes('unsaved changes'), 'Leave guard opens confirmation when dirty');
  leaveDlg.querySelector('[data-answer=""]').click();
  check((await stayPromise) === false, 'Cancelling leave guard keeps user in editor');

  const leavePromise = guardFn();
  await tick();
  openDialogs()[0].querySelector('[data-answer="ok"]').click();
  check((await leavePromise) === true, 'Confirming leave guard allows leaving');

  // Write via host bridge sends fingerprint, clears dirty state, and updates stored fingerprint
  frameWin.pokohex.setDirty(true);
  const writeReply = await window.pokohexHost.write([{ path: 'G00/CMNDAT.BIN', data: 'AA==' }]);
  check(writeReply.includes('backup was made first'), 'pokohexHost.write confirms backup first');
  const lastWrite = calls.filter((c) => c.cmd === 'save_edit_write').at(-1);
  check(!!lastWrite && lastWrite.args.fingerprint === 'fp-v1', 'X3: pokohexHost.write passes opened fingerprint');
  check(host2.querySelector('#ed-status').textContent === 'No pending changes', 'Write clears dirty status');
  check(toastRoot.textContent.includes('Saves > Backups') && !toastRoot.textContent.includes('Settings > Saves > Backups'), 'Write toast directs user to Saves > Backups');

  // X3: If save changed on disk, write refuses, shows #ed-changed-warn with Reload save, and stays dirty
  mockSaveFingerprint = 'fp-newer-on-disk';
  frameWin.pokohex.setDirty(true);
  await tick();
  let conflictErr = null;
  try {
    await window.pokohexHost.write([{ path: 'G00/CMNDAT.BIN', data: 'AA==' }]);
  } catch (e) {
    conflictErr = e;
  }
  check(!!conflictErr && conflictErr.message.includes('changed since you opened it'), 'X3: conflict rejects write with message');
  check(!host2.querySelector('#ed-changed-warn').hidden, 'X3: save-changed warning banner becomes visible');
  check(host2.querySelector('#ed-status').textContent === 'Unsaved changes', 'X3: failed write keeps dirty status');

  // Clicking Reload save confirms (when dirty), reloads latest save, and clears warning
  host2.querySelector('#ed-reload-save').click();
  await tick();
  const reloadDlg = openDialogs()[0];
  check(!!reloadDlg && reloadDlg.textContent.includes('Reload the latest save?'), 'X3: Reload save confirms discarding unsaved edits');
  reloadDlg.querySelector('[data-answer="ok"]').click();
  await tick();
  check(host2.querySelector('#ed-changed-warn').hidden, 'X3: reloading clears save-changed warning');
  check(host2.querySelector('#ed-status').textContent === 'No pending changes', 'X3: reloading clears dirty state');

  // Mark dirty before unmount to confirm cleanup resets editor-dirty: false (X2)
  frameWin.pokohex.setDirty(true);
  await tick();
  check(editorDirtyEvents.at(-1) === true, 'X2: dirty before cleanup');
  dispose2();
  check(editorDirtyEvents.at(-1) === false, 'X2: cleanup resets editor-dirty: false');
  check(!window.pokohexHost, 'Cleanup removes window.pokohexHost');
  host2.remove();
}

// ---- 6. Router leave guard integration ----
{
  const router = createRouter();
  router.openGame('recompia', { tab: 'saves', subpage: 'save-editor' });
  let allow = false;
  router.setLeaveGuard(async () => allow);
  router.back();
  await tick();
  check(router.route.subpage?.id === 'save-editor', 'Router stays on save-editor when leave guard returns false');
  router.openTab('overview');
  await tick();
  check(router.route.subpage?.id === 'save-editor', 'Router blocks openTab when leave guard returns false');
  allow = true;
  router.back();
  await tick();
  check(router.route.subpage === null && router.route.tab === 'saves', 'Router navigates back once leave guard returns true');
}

console.log(failures ? `SAVES PAGE TESTS FAILED (${failures})` : 'saves page tests passed');
process.exit(failures ? 1 : 0);
