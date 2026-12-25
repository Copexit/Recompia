// Behaviour checks for the three Recompia extras sub-pages: Versions, Achievements, Link Play.
// Run: node scripts/test-extras-page.mjs   (from launcher/)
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

// ---- Lightweight DOM shim (mirrors scripts/test-pages-render.mjs) ----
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
  for (const p of s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || []) {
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
  constructor(t) { this.nodeType = t; this.parentNode = null; this.childNodes = []; this._listeners = new Map(); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { let n = this; while (n) { if (n === globalThis.document) return true; n = n.parentNode; } return false; }
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(n); }
  contains(o) { let n = o; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(type, fn) { if (!this._listeners.has(type)) this._listeners.set(type, new Set()); this._listeners.get(type).add(fn); }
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
    const tag = m[2], attrsRaw = m[3] || '', selfClose = !!m[4] || VOID_TAGS.has(tag.toLowerCase());
    const el = new FakeElement(tag);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrsRaw)) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack[stack.length - 1].appendChild(el);
    if (!selfClose) stack.push(el);
  }
  if (i < s.length) {
    const text = decodeHtml(s.slice(i));
    if (text) stack[stack.length - 1].appendChild(new FakeText(text));
  }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this._attrs = new Map();
    this._style = new Map();
    this._value = undefined;
    this._checked = undefined;
    this.open = false;
    this.returnValue = '';
    this.style = new Proxy(this._style, {
      get: (t, k) => (k === 'setProperty' ? (p, v) => t.set(p, String(v)) : t.get(String(k)) ?? ''),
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
      remove: (...cs) => { const d = new Set(cs); this.classList._set(this.classList._list().filter((c) => !d.has(c))); },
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
  get checked() { return this._checked !== undefined ? this._checked : this.hasAttribute('checked'); }
  set checked(v) { this._checked = !!v; }
  get value() { return this._value !== undefined ? this._value : (this.getAttribute('value') ?? ''); }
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
  closest(sel) { let cur = this; while (cur && cur.nodeType === 1) { if (cur.matches(sel)) return cur; cur = cur.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(rv = '') { this.returnValue = rv; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}

class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.defaultPrevented = false; this._stop = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html');
const headEl = new FakeElement('head');
const bodyEl = new FakeElement('body');
docEl.appendChild(headEl);
docEl.appendChild(bodyEl);
const storageMap = new Map();
const fakeStorage = {
  getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
  setItem: (k, v) => storageMap.set(String(k), String(v)),
  removeItem: (k) => storageMap.delete(String(k)),
  clear: () => storageMap.clear(),
};
const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl, head: headEl, body: bodyEl, activeElement: null, hidden: false,
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (t) => new FakeText(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

let copiedText = '';
let clipReadText = '';
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5316/', search: '', pathname: '/', hash: '' },
  localStorage: fakeStorage,
  sessionStorage: fakeStorage,
  navigator: {
    language: 'en-US',
    languages: ['en-US'],
    clipboard: {
      writeText: async (txt) => { copiedText = txt; },
      readText: async () => clipReadText,
    },
  },
  crypto: webcrypto,
  CSS: { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent, CustomEvent: FakeEvent,
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

await import('../src/dev/mock.js');
const { store } = await import('../src/store.js');
const { api } = await import('../src/api.js');
const versions = await import('../src/pages/recompia-versions.js');
const achievements = await import('../src/pages/recompia-achievements.js');
const linkPlay = await import('../src/pages/recompia-link-play.js');
const { encodeWorldInvite, parseInviteText } = await import('../src/invite-model.js');

await store.start();

let bad = 0;
const check = (ok, what) => {
  if (!ok) { console.error(`FAIL: ${what}`); bad++; }
  else console.log(`PASS: ${what}`);
};
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const makeCtx = () => {
  const offs = [];
  return {
    params: {},
    get state() { return store.state; },
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    cleanup() { offs.forEach((f) => f()); },
  };
};

// ===================== 1. VERSIONS =====================
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx();
  const dispose = versions.render(host, ctx);
  await tick(40);

  check(!!host.querySelector('select#ver-channel') && host.textContent.includes('Update channel') && host.textContent.includes('Stable'), 'V21: versions renders channel dropdown');
  check(host.textContent.includes('Newest') && host.textContent.includes('0.8.0') && host.textContent.includes('0.7.9'), 'versions lists newest and older builds');

  // Expand release notes (rendered through markdown.js)
  const notesBtn = host.querySelector('[data-ver="toggle-notes"][data-tag="v0.8.0"]');
  notesBtn.click();
  await tick(10);
  const md = host.querySelector('.ver-notes .md');
  check(!!md && md.innerHTML.includes('<h3>Highlights</h3>') && md.textContent.includes('Profiles'), 'versions renders release notes through markdown.js');

  // High-risk rollback warning requires checkbox before confirm button enables
  const oldBtn = host.querySelector('[data-ver="install"][data-tag="v0.7.9"]');
  oldBtn.click();
  await tick(10);
  const dlg = bodyEl.querySelector('dialog.dlg');
  check(!!dlg && dlg.textContent.includes('This is a long way back.') && dlg.textContent.includes('rollback-backups'), 'high-risk rollback shows strong warning and backup notice');
  const okBtn = dlg.querySelector('[data-answer="ok"]');
  const tickBox = dlg.querySelector('#ver-rollback-tick');
  check(okBtn.disabled === true, 'high-risk confirm button disabled before checkbox');
  tickBox.checked = true;
  tickBox.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  check(okBtn.disabled === false, 'high-risk confirm button enables after checkbox');
  dlg.querySelector('[data-answer=""]').click();
  await tick(10);

  // Switch to Experimental via dropdown opens notice dialog; cancelling reverts dropdown, accepting previews without saving yet (V21)
  const chSel = host.querySelector('#ver-channel');
  chSel.value = 'experimental';
  chSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(10);
  const cancelExpDlg = bodyEl.querySelector('dialog.dlg');
  check(!!cancelExpDlg && cancelExpDlg.textContent.includes('Try Experimental builds?'), 'switching to Experimental asks notice dialog');
  cancelExpDlg.querySelector('[data-answer=""]').click();
  await tick(10);
  check(host.querySelector('#ver-channel').value === 'stable', 'V21: cancelling Experimental reverts dropdown to stable');

  const chSel2 = host.querySelector('#ver-channel');
  chSel2.value = 'experimental';
  chSel2.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(10);
  const expDlg = bodyEl.querySelector('dialog.dlg');
  expDlg.querySelector('[data-answer="ok"]').click();
  await tick(40);
  check(host.textContent.includes('0.8.1-beta.7') && host.textContent.includes('Keep this build'), 'Experimental builds list shown with Keep this build for installed');
  check((await api.getConfig()).channel === 'stable', 'previewing Experimental does not save channel until a build is picked');

  // Update progress & cancel button appear when store.state.update is active
  store.patch({ update: { phase: 'download', done: 50, total: 100 } }, 'update');
  await tick(10);
  check(host.textContent.includes('50%') && !!host.querySelector('[data-ver="cancel-update"]'), 'versions shows update progress and cancel button');
  store.patch({ update: null }, 'update');

  // Offline / empty list state
  const origListBuilds = api.listBuilds;
  api.listBuilds = async () => { throw new Error('offline'); };
  host.querySelector('[data-ver="refresh"]').click();
  await tick(40);
  check(host.textContent.includes('Check your connection') || host.textContent.includes('No Experimental builds'), 'versions handles offline listBuilds gracefully');
  api.listBuilds = origListBuilds;

  dispose();
  ctx.cleanup();
}

// ===================== 2. ACHIEVEMENTS =====================
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx();
  const dispose = await achievements.render(host, ctx);
  await tick(20);

  check(host.textContent.includes('2 of 6') && host.textContent.includes('Earned'), 'achievements shows earned count');
  check(host.textContent.includes('240') && host.textContent.includes('Players sharing'), 'achievements shows community totals');
  check(host.textContent.includes('Rarest right now') && host.textContent.includes('Living Encyclopedia'), 'achievements shows rarest section');
  check(host.textContent.includes('Modtopia contributors (MIT)'), 'achievements shows pictures licence line');

  // Sharing toggle reveals lock controls when sharing is on
  host.querySelector('[data-act="toggle-sharing"]').click();
  await tick(10);
  check(!!host.querySelector('[data-act="unlock"]') && !!host.querySelector('[data-act="unlock-sharing"]'), 'achievements exposes lock controls under Sharing');

  // Pictures' licence modal
  host.querySelector('[data-act="licence"]').click();
  await tick(10);
  const licDlg = bodyEl.querySelector('dialog.dlg');
  check(!!licDlg && licDlg.textContent.includes('MIT License'), 'achievements opens pictures licence dialog');
  licDlg.querySelector('[data-answer="ok"]').click();
  await tick(10);

  // Stale & offline stats banners + mod off/missing states
  const origAch = api.achievementsView;
  const origMods = api.modsList;
  api.achievementsView = async () => ({
    mod_id: 'community_achievements',
    stats: { players: 240, kept: true },
    earned: {},
    list: [{ id: 'dex_5', name: 'New Neighbors', desc: 'Have 5.', cat: 'collect', goal: 5, picture: '', players: 200 }],
  });
  api.modsList = async () => ({ mods: [], locks: { kept: false, sharing: true } });
  host.querySelector('[data-act="refresh"]').click();
  await tick(30);
  check(host.textContent.includes('last ones the launcher saw'), 'achievements shows stale counts banner');
  check(!!host.querySelector('[data-act="install"]') && !!host.querySelector('[data-act="lock"]'), 'achievements shows missing mod state with Install and Lock');

  api.achievementsView = async () => ({
    mod_id: 'community_achievements',
    stats: null,
    earned: {},
    list: [{ id: 'dex_5', name: 'New Neighbors', desc: 'Have 5.', cat: 'collect', goal: 5, picture: '', players: null }],
  });
  host.querySelector('[data-act="refresh"]').click();
  await tick(30);
  check(host.textContent.includes('not available right now'), 'achievements shows offline/no-counts banner');

  api.achievementsView = origAch;
  api.modsList = origMods;
  dispose();
  ctx.cleanup();
}

// ===================== 3. LINK PLAY =====================
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx();

  // Seed legacy protocol + gameplay mod + recent join address
  await api.writeSettings({ edits: [{ file: 'pkp', section: 'net', key: 'protocol', value: 'linkplay' }] });
  const origMods = api.modsList;
  api.modsList = async () => ({ gameplay: ['bigger_stacks@1.0.0'], mods: [] });

  const dispose = await linkPlay.render(host, ctx);
  await tick(30);

  check(host.textContent.includes('old Link Play protocol') && !!host.querySelector('[data-act="switch"]'), 'link play shows old protocol notice');
  check(host.textContent.includes('bigger_stacks@1.0.0'), 'link play shows gameplay mods notice');
  check(host.textContent.includes('192.0.2.42:47600') && host.textContent.includes('Tailscale'), 'link play LAN shows This PC addresses');

  // Copy button works
  host.querySelector('[data-copy="192.0.2.42:47600"]').click();
  await tick(10);
  check(copiedText === '192.0.2.42:47600', 'link play copy button copies address');

  // Join directly rejects loopback, accepts LAN address and remembers it
  const joinInput = host.querySelector('#lp-join');
  joinInput.value = '127.0.0.1';
  joinInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  joinInput.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
  await tick(20);
  check(host.querySelector('#lp-join-msg').textContent.includes('own PC'), 'link play refuses 127.0.0.1 as join address');

  joinInput.value = '192.168.1.50';
  joinInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  joinInput.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
  await tick(20);
  check(!host.querySelector('#lp-join-msg').textContent, 'link play accepts valid LAN join address');

  // Switch to Internet -> public relay -> toggle own relay -> Host -> run relay on this PC
  host.querySelector('[data-seg="view"][data-value="internet"]').click();
  await tick(20);
  check(host.textContent.includes('public relay'), 'link play internet defaults to public relay');

  host.querySelector('#lp-own').click();
  await tick(30);
  check(!!host.querySelector('[data-seg="role"][data-value="host"]') && !!host.querySelector('[data-seg="role"][data-value="visit"]'), 'link play own mode shows Host and Visit');

  host.querySelector('#lp-run-relay').click();
  await tick(40);
  check(host.textContent.includes('198.51.100.23:47610') && !!host.querySelector('#lp-links'), 'link play host with relay shows public address and Links count');

  // Copy invite on Link Play Internet host and Paste invite on Link Play
  copiedText = '';
  host.querySelector('[data-lp-act="copy-invite"]')?.click();
  await tick(20);
  const lpInv = parseInviteText(copiedText, { expect: 'linkplay' });
  check(lpInv.ok && lpInv.invite.mode === 'relay' && lpInv.invite.address === '198.51.100.23:47610', 'link play Copy invite copies valid DITTO1 Link Play invite');

  clipReadText = `Friend: join my town!\n${copiedText}`;
  host.querySelector('[data-lp-act="paste-invite"]')?.click();
  await tick(30);
  check(host.querySelector('#lp-addr')?.value === '198.51.100.23:47610' && host.querySelector('#lp-through')?.getAttribute('aria-checked') === 'true', 'link play Paste invite fills Visit through relay');
  check(host.querySelector('#lp-invite-status')?.textContent.includes('Invite filled in'), 'link play Paste invite shows what was understood');

  clipReadText = encodeWorldInvite({ name: 'Demo', mode: 'relay', server_id: 'demo-1' }).text;
  host.querySelector('[data-lp-act="paste-invite"]')?.click();
  await tick(20);
  check(host.querySelector('#lp-invite-status')?.textContent.includes('Join a world'), 'link play rejects Co-op world invite with clear message');

  // Switch to Visit and check Through a relay toggle
  host.querySelector('[data-seg="role"][data-value="visit"]').click();
  await tick(20);
  check(!!host.querySelector('#lp-addr') && !!host.querySelector('#lp-through'), 'link play visit shows Address and Through a relay');

  // Visitors can build everywhere toggle
  const interactSw = host.querySelector('#lp-interact');
  interactSw.click();
  await tick(20);
  check(host.querySelector('#lp-interact').getAttribute('aria-checked') === 'true', 'link play toggles Visitors can build everywhere');

  // Switch to Off
  host.querySelector('[data-seg="view"][data-value="off"]').click();
  await tick(20);
  check(!host.querySelector('#lp-lan'), 'link play Off hides network sections');

  api.modsList = origMods;
  dispose();
  ctx.cleanup();
}

console.log(bad ? `EXTRAS PAGE TESTS FAILED (${bad})` : 'all extras page tests passed');
process.exit(bad ? 1 : 0);
