// Page behaviour tests for update notices, Check now, Last checked, failed checks, disk-newer restart and manual download link.
// Run: node scripts/test-updates-page.mjs   (from launcher/)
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
    return { format: 'module', shortCircuit: true, source: 'export default "stub.png";' };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(LOADER_SRC)}`);

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    bad++;
  }
};

// Minimal DOM harness (mirrors test-launcher-page.mjs)
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function matchSimple(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let s = sel.trim();
  if (!s || s === '*') return true;
  const notRe = /:not\(([^)]+)\)/g;
  for (const m of s.matchAll(notRe)) if (matchSimple(el, m[1])) return false;
  s = s.replace(notRe, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root)/g, '');
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, op, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare ?? '';
    if (!el.hasAttribute(name)) return false;
    if (!op) continue;
    const got = el.getAttribute(name) ?? '';
    if (op === '=' && got !== val) return false;
  }
  s = s.replace(attrRe, '');
  for (const p of s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || []) {
    if (p[0] === '#' && el.id !== p.slice(1)) return false;
    else if (p[0] === '.' && !el.classList.contains(p.slice(1))) return false;
    else if (p[0] !== '#' && p[0] !== '.' && el.tagName.toLowerCase() !== p.toLowerCase()) return false;
  }
  return true;
}

function matchSelector(el, selector) {
  for (const raw of selector.split(',')) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    if (!matchSimple(el, tokens[tokens.length - 1])) continue;
    let cur = el, ok = true;
    for (let i = tokens.length - 2; i >= 0; i--) {
      let p = cur.parentNode;
      while (p && !matchSimple(p, tokens[i])) p = p.parentNode;
      if (!p) { ok = false; break; }
      cur = p;
    }
    if (ok) return true;
  }
  return false;
}

class FakeNode {
  constructor(t) { this.nodeType = t; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(n); }
  addEventListener(type, fn, cap = false) { const key = `${type}:${!!cap}`; if (!this._listeners.has(key)) this._listeners.set(key, new Set()); this._listeners.get(key).add(fn); }
  removeEventListener(type, fn, cap = false) { this._listeners.get(`${type}:${!!cap}`)?.delete(fn); }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    const path = [];
    for (let cur = this; cur; cur = cur.parentNode) path.push(cur);
    for (let i = path.length - 1; i >= 0 && !ev._stopImm; i--) {
      const fns = path[i]._listeners.get(`${ev.type}:true`);
      if (fns) for (const fn of [...fns]) { if (ev._stopImm) break; fn.call(path[i], ev); }
    }
    for (let i = 0; i < path.length && !ev._stop && !ev._stopImm; i++) {
      const fns = path[i]._listeners.get(`${ev.type}:false`);
      if (fns) for (const fn of [...fns]) { if (ev._stopImm) break; fn.call(path[i], ev); }
      if (!ev.bubbles) break;
    }
    return !ev.defaultPrevented;
  }
}

class FakeText extends FakeNode {
  constructor(d) { super(3); this.data = String(d ?? ''); }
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
    if (m.index > i) stack[stack.length - 1].appendChild(new FakeText(decodeHtml(s.slice(i, m.index))));
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tagName.toLowerCase() === m[1].toLowerCase()) { stack.length = k; break; }
      }
      continue;
    }
    const el = new FakeElement(m[2]);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(m[3] || '')) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack[stack.length - 1].appendChild(el);
    if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
  }
  if (i < s.length) stack[stack.length - 1].appendChild(new FakeText(decodeHtml(s.slice(i))));
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this._value = undefined;
    this.scrollTop = 0;
    this.style = {};
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => this.setAttribute('class', [...new Set([...this.classList._list(), ...cs])].join(' ')),
      remove: (...cs) => this.setAttribute('class', this.classList._list().filter((c) => !cs.includes(c)).join(' ')),
    };
  }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(new FakeText(v)); }
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  get innerHTML() { return this.textContent; }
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
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.defaultPrevented = false;
    this._stop = false;
    this._stopImm = false;
    this.target = null;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stopImm = true; }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => storageMap.set(String(k), String(v)),
  removeItem: (k) => storageMap.delete(String(k)),
};
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl,
  body: bodyEl,
  activeElement: null,
  createElement: (tag) => new FakeElement(tag),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (sel) => docEl.querySelector(sel),
  querySelectorAll: (sel) => docEl.querySelectorAll(sel),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5314/?s=update-check-error', search: '?s=update-check-error', reload: () => {} },
  localStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
};
Object.assign(globalThis, { window: fakeWindow, document: fakeDocument, localStorage: fakeStorage });
Object.defineProperty(globalThis, 'location', { value: fakeWindow.location, configurable: true, writable: true });
Object.defineProperty(globalThis, 'navigator', { value: fakeWindow.navigator, configurable: true, writable: true });
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true });

await import('../src/dev/mock.js');
const { emit } = await import('@tauri-apps/api/event');
const { store } = await import('../src/store.js');
const { api } = await import('../src/api.js');
const launcherSettings = await import('../src/pages/launcher-settings.js');
const overview = await import('../src/pages/recompia-overview.js');
const { recompia } = await import('../src/games/recompia.js');

const openedUrls = [];
let restarted = 0;
const origOpenLink = api.openLink;
const origRestart = api.restartLauncher;
api.openLink = async (args) => { openedUrls.push(args.url); return null; };
api.restartLauncher = async () => { restarted++; return null; };

await store.start();
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
await tick();

const makeCtx = (extra = {}) => {
  const offs = [];
  return {
    game: recompia,
    mode: 'solo',
    section: '',
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    cleanup() { offs.forEach((f) => f()); },
    ...extra,
  };
};

// 1. Launcher settings > General shows "Last checked: ..." and "Check now", failed-check notice with Try again + Download it yourself, never "up to date"
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx({ section: 'general' });
  const dispose = launcherSettings.render(host, ctx);
  await tick();

  const text = host.textContent;
  check(text.includes('Last checked:'), `General shows Last checked: ${text}`);
  const checkBtn = host.querySelector('#lg-updates-rows [data-lg="check-updates"]');
  check(!!checkBtn && checkBtn.textContent.includes('Check now'), 'General has Check now button');
  check(!text.includes('You have the latest version'), 'Failed check must never say up to date');
  check(text.includes('Could not check for updates'), 'Failed check notice rendered in General');
  checkBtn?.click();
  await tick();
  check(!host.textContent.includes('You have the latest version'), 'Manual Check now on failure never says up to date');

  const dlBtn = host.querySelector('[data-lg="download-manual"]');
  check(!!dlBtn && dlBtn.textContent.includes('Download it yourself'), 'General failed check notice offers Download it yourself');
  dlBtn?.click();
  await tick();
  check(openedUrls.some((u) => u.includes('Dittobyte/Recompia/releases')), 'Download it yourself opens release page');

  dispose();
  ctx.cleanup();
}

// 2. Overview renders failed-check notice, dismisses it, shows disk-newer notice, and reacts to background update arrival
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx();
  const dispose = overview.render(host, ctx);
  await tick();

  check(host.textContent.includes('Could not check for updates'), 'Overview shows failed check notice');
  check(!!host.querySelector('[data-ov="retry-check"]') && !!host.querySelector('[data-ov="download-manual"]'), 'Overview failed notice has Try again and Download it yourself');

  host.querySelector('[data-ov="dismiss-check-error"]')?.click();
  await tick();
  check(!host.textContent.includes('Could not check for updates'), 'Dismiss hides failed check notice');

  // Simulate background check discovering a newer version + binary on disk replaced
  await emit('update-check', {
    state: 'available',
    last_checked_at: Math.floor(Date.now() / 1000),
    last_ok_at: Math.floor(Date.now() / 1000),
    update: { tag: 'v0.7.2', name: 'Recompia 0.7.2', url: 'https://github.com/Dittobyte/Recompia/releases/tag/v0.7.2', size: 150_000_000 },
    pending_tag: null,
    error_kind: null,
    error_message: null,
    show_error: false,
    consecutive_failures: 0,
    next_check_at: 0,
    releases_url: 'https://github.com/Dittobyte/Recompia/releases',
    disk_newer: true,
  });
  await tick();

  check(recompia.hasUpdate(store.state) === true, 'Background update-check event lights up hasUpdate(state)');
  check(store.state.news?.update?.tag === 'v0.7.2', 'Background update-check populates store.state.news.update');
  check(host.textContent.includes('A newer version is installed. Restart the launcher'), 'Overview shows disk-newer restart notice');

  host.querySelector('[data-ov="restart-launcher"]')?.click();
  await tick();
  check(restarted === 1, 'Restart launcher button calls api.restartLauncher');

  // Install error offers Download it yourself
  store.patch({ updateError: 'The launcher folder is not writable. Nothing was changed.' }, 'update');
  await tick();
  check(host.textContent.includes('The update did not finish') && host.textContent.includes('Download it yourself'), 'Update install error offers release page');

  dispose();
  ctx.cleanup();
}

api.openLink = origOpenLink;
api.restartLauncher = origRestart;

console.log(bad ? `UPDATES PAGE TESTS FAILED (${bad})` : 'updates page tests passed');
process.exit(bad ? 1 : 0);
