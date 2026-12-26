// Behaviour tests for the Marquee Co-op Worlds pages (Overview, Own world, Friend's world, New world, Join a world)
// and recompia.primary(state, 'coop'). Runs against the dev mock in plain Node.
// Run: node scripts/test-worlds-page.mjs   (from launcher/)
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

// ---- Minimal DOM shim (same shape as test-pages-render.mjs) ----
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function splitTopLevel(str, sep) {
  const out = []; let depth = 0, quote = '', start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '[' || c === '(') depth++; else if (c === ']' || c === ')') depth--;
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
  s = s.replace(/:not\([^)]+\)/g, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  if (s.includes(':enabled')) { if (el.disabled) return false; s = s.replace(/:enabled/g, ''); }
  s = s.replace(/:(first|last|nth)-child(\([^)]*\))?/g, '').replace(/:(hover|active|visible|empty|root|checked|focus)/g, '');
  const attrRe = /\[\s*([^\s=~|^$*\]]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g;
  for (const m of s.matchAll(attrRe)) {
    const [, name, op, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare ?? '';
    if (!op) { if (!el.hasAttribute(name)) return false; continue; }
    if (!el.hasAttribute(name)) return false;
    const got = el.getAttribute(name) ?? '';
    if (op === '=' && got !== val) return false;
    if (op === '^=' && !got.startsWith(val)) return false;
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
    const tokens = []; let buf = '', depth = 0, quote = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) { buf += c; if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; buf += c; continue; }
      if (c === '[' || c === '(') { depth++; buf += c; continue; }
      if (c === ']' || c === ')') { depth--; buf += c; continue; }
      if (depth === 0 && (c === '>' || /\s/.test(c))) { if (buf) { tokens.push(buf); buf = ''; } if (c === '>') tokens.push('>'); }
      else buf += c;
    }
    if (buf) tokens.push(buf);
    if (!tokens.length) continue;
    let idx = tokens.length - 1;
    if (!matchSimple(el, tokens[idx--])) continue;
    let cur = el, ok = true;
    while (idx >= 0) {
      const direct = tokens[idx] === '>';
      if (direct) idx--;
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
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of ns) this.appendChild(typeof n === 'string' ? new FakeText(n) : n); }
  contains(other) { let n = other; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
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
  const s = String(html ?? ''), stack = [parent]; let i = 0;
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    if (m.index > i) { const tx = decodeHtml(s.slice(i, m.index)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
    i = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === m[1].toLowerCase()) { stack.length = k; break; } continue; }
    const el = new FakeElement(m[2]);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(m[3] || '')) !== null) el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    stack[stack.length - 1].appendChild(el);
    if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
  }
  if (i < s.length) { const tx = decodeHtml(s.slice(i)); if (tx) stack[stack.length - 1].appendChild(new FakeText(tx)); }
}
class FakeElement extends FakeNode {
  constructor(tag) {
    super(1); this.tagName = String(tag).toUpperCase(); this._attrs = new Map(); this._style = new Map(); this._value = undefined;
    this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.open = false; this.returnValue = '';
    this.style = new Proxy(this._style, { get: (t, k) => k === 'setProperty' ? (p, v) => t.set(p, String(v)) : (t.get(String(k)) ?? ''), set: (t, k, v) => { t.set(String(k), String(v)); return true; } });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      _set: (arr) => this.setAttribute('class', arr.join(' ')),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => { const set = new Set(this.classList._list()); cs.forEach((c) => c && set.add(c)); this.classList._set([...set]); },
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
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get checked() { return this.hasAttribute('checked'); }
  set checked(v) { if (v) this.setAttribute('checked', ''); else this.removeAttribute('checked'); }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === 'SELECT') { const o = this.querySelector('option[selected]') || this.querySelector('option'); return o ? (o.getAttribute('value') ?? o.textContent) : ''; }
    return this.getAttribute('value') ?? '';
  }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; const s = String(v ?? ''); if (s) this.appendChild(new FakeText(s)); }
  get innerHTML() { return this.childNodes.map((c) => c.nodeType === 3 ? c.data : `<${c.tagName.toLowerCase()}>${c.innerHTML}</${c.tagName.toLowerCase()}>`).join(''); }
  set innerHTML(html) { this.childNodes = []; parseHtmlInto(this, html); }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let c = this; while (c && c.nodeType === 1) { if (c.matches(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) { const out = []; const w = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); w(c); } }; w(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = null; }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
  scrollIntoView() {}
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(v = '') { this.returnValue = v; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}
class FakeEvent {
  constructor(type, init = {}) {
    this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.clipboardData = init.clipboardData || null;
    this.defaultPrevented = false; this._stop = false; this.target = null; this.currentTarget = null;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

const docEl = new FakeElement('html'), bodyEl = new FakeElement('body');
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
  createElement: (t) => new FakeElement(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);
let clipWritten = '';
let clipToRead = '';
let clipReadCount = 0;
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5315/', search: '', pathname: '/', hash: '', origin: 'http://localhost:5315' },
  localStorage: fakeStorage, sessionStorage: fakeStorage,
  navigator: {
    language: 'en-US',
    languages: ['en-US'],
    clipboard: {
      writeText: async (text) => { clipWritten = String(text ?? ''); },
      readText: async () => { clipReadCount += 1; return clipToRead; },
    },
  },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  HTMLElement: FakeElement, Node: FakeNode, Event: FakeEvent,
};
for (const [k, v] of Object.entries(fakeWindow)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
globalThis.window = fakeWindow;

// ---- Boot mock & modules ----
await import('../src/dev/mock.js');
const { store } = await import('../src/store.js');
const { api } = await import('../src/api.js');
const { recompia } = await import('../src/games/recompia.js');
const { coopStore } = await import('../src/pages/world-state.js');
const overviewMod = await import('../src/pages/recompia-overview.js');
const worldMod = await import('../src/pages/recompia-world.js');
const friendMod = await import('../src/pages/world-friend.js');
const newMod = await import('../src/pages/world-new.js');
const joinMod = await import('../src/pages/world-join.js');
const shared = await import('../src/pages/world-shared.js');
const { encodeLinkPlayInvite, encodeWorldInvite, parseInviteText } = await import('../src/invite-model.js');
const { formatWhen } = await import('../src/saves-model.js');

await store.start();
await coopStore.ensureLoaded();

let bad = 0;
const check = (ok, what) => {
  if (!ok) { console.error(`FAIL ${what}`); bad++; }
};
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

const makeCtx = (overrides = {}) => {
  const nav = [];
  const subs = [];
  let leaveGuard = null;
  return {
    nav,
    get leaveGuard() { return leaveGuard; },
    ctx: {
      game: recompia,
      tab: 'overview',
      subpage: null,
      params: {},
      mode: 'coop',
      get state() { return store.state; },
      on(fn) { const off = store.subscribe(fn); subs.push(off); return off; },
      beforeLeave(fn) { leaveGuard = fn; return () => { if (leaveGuard === fn) leaveGuard = null; }; },
      openTab: (tab) => nav.push(['tab', tab]),
      openSubpage: (id, params = {}) => nav.push(['sub', id, params]),
      back: () => nav.push(['back']),
      ...overrides,
    },
    cleanup() { for (const off of subs) off(); leaveGuard = null; },
  };
};

// 1. Shared text/warning coverage
for (const r of ['no_answer', 'password', 'full', 'other_package', 'server_newer_game', 'server_older_game', 'starting', 'server_stopped', 'lost', 'kicked', 'device_lost', 'house_not_loaded', 'house_memory_full']) {
  check(shared.exitReasonText(r).length > 0, `exitReasonText covers ${r}`);
}
check(shared.relayFaultText('unreachable').length > 0 && shared.relayFaultText('id_in_use').length > 0, 'relayFaultText covers both faults');
check(shared.saveFailsBannerHtml({ running: true, saveFails: true }).includes('The world is not being saved.'), 'saveFails warning text present');
check(shared.stoppedItselfBannerHtml({ running: false, exitCode: 75 }).includes('The server stopped by itself.'), 'EXIT_STUCK warning text present');
// V24: backup stamp uses shared formatWhen date formatter, never raw YYYY-MM-DD HH:MM:SS
const expectedStamp = formatWhen(new Date(2026, 10, 8, 14, 30, 0));
check(shared.formatBackupStamp('20261108-143000') === expectedStamp && !shared.formatBackupStamp('20261108-143000').includes('2026-11-08 14:30:00'), 'formatBackupStamp uses shared date formatter (V24)');

// 2. Co-op Overview (worlds list, Link Play, beta notice, navigation)
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const { ctx, nav, cleanup } = makeCtx();
  const dispose = overviewMod.render(host, ctx);
  await tick();
  check(host.textContent.includes('Demo World'), 'Co-op Overview lists own world');
  check(host.textContent.includes('Yours'), 'Co-op Overview marks own world with Yours');
  check(host.textContent.includes('Moss Hollow') && host.textContent.includes('Old Harbor'), 'Co-op Overview lists saved friends worlds');
  const slot = fakeDocument.createElement('div');
  const { drawRemoteNotices } = await import('../src/shell/remote-notices.js');
  drawRemoteNotices(slot, { view: 'game', gameId: 'recompia', tab: 'overview' }, 'coop');
  check(slot.textContent.includes('Co-op is still in beta.') && Boolean(slot.querySelector('[data-rn="logs"]')) && Boolean(slot.querySelector('[data-rn="report"]')), 'Co-op Overview shows beta notice with its buttons');
  drawRemoteNotices(slot, { view: 'game', gameId: 'recompia', tab: 'overview' }, 'solo');
  check(slot.hidden && !slot.textContent.includes('beta'), 'Solo Overview has no beta notice');
  check(Boolean(host.querySelector('[data-subpage="link-play"]')), 'Co-op Overview links to Link Play sub-page');
  host.querySelector('[data-world-open]')?.click();
  check(nav.some((n) => n[0] === 'sub' && n[1] === 'world' && n[2].path === 'D:/WorldServers/Demo World'), 'Open on own world opens world sub-page');
  host.querySelector('[data-friend-open]')?.click();
  check(nav.some((n) => n[0] === 'sub' && n[1] === 'world-friend' && n[2].id === 'srv-moss'), 'Open on friend world opens world-friend sub-page');
  dispose?.();
  cleanup();
  host.remove();
}

// 3. Co-op primary(state, 'coop')
{
  const pReady = recompia.primary(store.state, 'coop');
  check(pReady.label === 'Play' && !pReady.disabled && pReady.play, 'Co-op primary is Play when ready with worlds');

  // Empty worlds -> leads to New world
  const prevWorlds = store.state.coop.worlds;
  const prevServers = store.state.coop.servers;
  const prevHost = store.state.coop.host;
  store.patch({ coop: { ...store.state.coop, worlds: [], servers: [], host: { ...prevHost, world_dir: '' } } }, 'coop');
  const { ctx, nav, cleanup } = makeCtx();
  await recompia.primary(store.state, 'coop').action(ctx);
  check(nav.some((n) => n[0] === 'sub' && n[1] === 'world-new'), 'Co-op primary with no worlds leads to world-new');
  cleanup();
  store.patch({ coop: { ...store.state.coop, worlds: prevWorlds, servers: prevServers, host: prevHost } }, 'coop');

  // Setup old / missing / none
  store.patch({ coop: { ...store.state.coop, setup: { state: 'old', error: '' } } }, 'coop');
  check(recompia.primary(store.state, 'coop').label === 'Update co-op', 'Co-op primary offers Update co-op when old');
  store.patch({ coop: { ...store.state.coop, setup: { state: 'none', error: '' } } }, 'coop');
  check(recompia.primary(store.state, 'coop').disabled === true, 'Co-op primary disabled when co-op not in download');
  store.patch({ coop: { ...store.state.coop, setup: { state: 'ready', error: '' } } }, 'coop');
}

// 4. Own world detail: start, console command, saveFails warning, backup, stop
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const { ctx, cleanup } = makeCtx({ subpage: 'world', params: { path: 'D:/WorldServers/Demo World', name: 'Demo World' } });
  const dispose = worldMod.render(host, ctx);
  await tick();
  check(host.textContent.includes('demo-world-7f3k'), 'World page shows Server ID');
  check(host.textContent.includes('World backups') && host.textContent.includes('2'), 'World page shows backups count');
  check(host.textContent.includes(expectedStamp) && !host.textContent.includes('2026-11-08 14:30:00'), 'World page formats backup date with shared formatter (V24)');
  check(host.querySelector('#w-settings-sec')?.textContent.includes('For all your worlds'), 'World page labels Server settings block "For all your worlds" (E5)');
  check(Boolean(host.querySelector('.world-share .acts [data-w-act="copy-invite"]')) && Boolean(host.querySelector('.world-share .acts [data-w-act="copy-sid"]')), 'World page groups Copy invite and quiet Copy ID inside one .acts');

  // Copy invite: includes world name, mode, server ID, game version, and omits password unless ticked
  const pwInput = host.querySelector('#ws-password');
  pwInput.value = 'hidden-pass';
  pwInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);
  check(Boolean(host.querySelector('#w-invite-pw')) && !host.querySelector('#w-invite-pw').checked, 'Include the password checkbox appears unchecked when password is set');
  clipWritten = '';
  host.querySelector('[data-w-act="copy-invite"]')?.click();
  await tick(20);
  const parsedNoPw = parseInviteText(clipWritten, { expect: 'world' });
  check(parsedNoPw.ok && parsedNoPw.invite.name === 'Demo World' && parsedNoPw.invite.server_id === store.state.coop.host.server_id && parsedNoPw.invite.game === '3.0.0' && !parsedNoPw.invite.hasPassword, 'Own world Copy invite carries world details without password by default');
  const pwCb = host.querySelector('#w-invite-pw');
  pwCb.checked = true;
  pwCb.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  await tick(20);
  check(host.textContent.includes('Anyone with this invite text can join'), 'Ticking Include the password warns plainly that anyone with the text can join');
  clipWritten = '';
  host.querySelector('[data-w-act="copy-invite"]')?.click();
  await tick(20);
  const parsedWithPw = parseInviteText(clipWritten, { expect: 'world' });
  check(parsedWithPw.ok && parsedWithPw.invite.password === 'hidden-pass', 'Own world Copy invite includes password when explicitly ticked');
  pwInput.value = '';
  pwInput.dispatchEvent(new FakeEvent('input', { bubbles: true }));
  await tick(20);

  // E6: New ID confirms before changing Server ID (cancel keeps old ID, confirm generates new ID)
  const oldSid = store.state.coop.host.server_id;
  host.querySelector('[data-w-act="regen-sid"]')?.click();
  await tick(20);
  const sidDlg1 = bodyEl.querySelector('dialog.dlg');
  check(Boolean(sidDlg1), 'New ID opens confirmation dialog (E6)');
  sidDlg1?.querySelector('[data-answer=""]')?.click();
  await tick(20);
  check(store.state.coop.host.server_id === oldSid, 'Cancelling New ID keeps current Server ID (E6)');
  host.querySelector('[data-w-act="regen-sid"]')?.click();
  await tick(20);
  bodyEl.querySelector('dialog.dlg [data-answer="ok"]')?.click();
  await tick(40);
  check(store.state.coop.host.server_id !== oldSid, 'Confirming New ID generates a new Server ID (E6)');

  // Own world is the bar's Play target -> page omits duplicate Start & Join
  check(!host.querySelector('[data-w-act="start-join"]'), 'World page omits Start & Join when bar Play already starts this world');
  check(Boolean(host.querySelector('[data-w-act="start"]')), 'World page still offers Start server');

  // When bar Play targets a different world (friend world), page keeps Start & Join
  coopStore.rememberLastWorld({ kind: 'friend', id: 'srv-moss' });
  await tick(20);
  check(Boolean(host.querySelector('[data-w-act="start-join"]')), 'World page shows Start & Join when bar Play targets another world');
  coopStore.rememberLastWorld({ kind: 'own', path: 'D:/WorldServers/Demo World' });
  await tick(20);

  // Start server
  host.querySelector('[data-w-act="start"]')?.click();
  await tick(80);
  check(store.state.coop.status.running === true, 'Start server starts world server');
  check(recompia.primary(store.state, 'coop').label === 'Join world', 'Co-op primary switches to Join world while server ready');
  check(!host.querySelector('[data-w-act="join-local"]'), 'Running world page omits duplicate Join world when bar already shows Join world');
  check(!host.querySelector('#w-console-sec').hidden, 'Server console becomes visible when running');
  check(host.querySelector('#w-settings-note')?.textContent.includes('To change the ID or settings, stop the server.') && host.querySelector('#w-settings-note')?.classList.contains('disabled-why'), 'V24/U11: running world page shows friendly disabled reason once on Server settings');
  check(host.querySelector('#w-main-why').hidden, 'V24/U11: running world page does not repeat stop-server message under main actions');

  // U8 on Co-op Overview: when one world is running and another own world exists, Worlds section shows visible disabled reason
  {
    const prevWorlds = store.state.coop.worlds;
    store.patch({
      coop: {
        ...store.state.coop,
        worlds: [...prevWorlds, { name: 'Second Island', path: 'D:/WorldServers/Second Island', has_save: true, game: '3.0.0' }],
      },
    }, 'coop');
    const ovHost = fakeDocument.createElement('div');
    bodyEl.appendChild(ovHost);
    const ov = makeCtx();
    const disposeOv = overviewMod.render(ovHost, ov.ctx);
    await tick(20);
    check(Boolean(ovHost.querySelector('.disabled-why')) && ovHost.querySelector('.disabled-why').textContent.includes('Stop the world server first.'), 'Co-op Overview shows visible disabled reason when another world is running (U8)');
    disposeOv?.();
    ov.cleanup();
    ovHost.remove();
    store.patch({ coop: { ...store.state.coop, worlds: prevWorlds } }, 'coop');
  }

  // Send console command without losing input element
  const cmdInput = host.querySelector('#ws-cmd-input');
  cmdInput.value = 'list';
  host.querySelector('[data-w-act="send-cmd"]')?.click();
  await tick(60);
  check(host.querySelector('#ws-cmd-input') === cmdInput, 'Console input element preserved across updates');

  // saveFails warning must be impossible to miss
  store.patch({ coop: { ...store.state.coop, status: { ...store.state.coop.status, saveFails: true } } }, 'coop');
  await tick(20);
  check(host.textContent.includes('The world is not being saved.'), 'World page displays impossible-to-miss saveFails alert');

  // E6: Stop server confirms before stopping (cancel keeps running, confirm stops)
  host.querySelector('[data-w-act="stop"]')?.click();
  await tick(20);
  const stopDlg1 = bodyEl.querySelector('dialog.dlg');
  check(Boolean(stopDlg1), 'Stop server opens confirmation dialog (E6)');
  stopDlg1?.querySelector('[data-answer=""]')?.click();
  await tick(40);
  check(store.state.coop.status.running === true, 'Cancelling Stop server keeps world server running (E6)');
  host.querySelector('[data-w-act="stop"]')?.click();
  await tick(20);
  bodyEl.querySelector('dialog.dlg [data-answer="ok"]')?.click();
  await tick(80);
  check(store.state.coop.status.running === false, 'Confirming Stop server stops world server (E6)');

  // Back up now (stopped)
  const beforeBackups = (store.state.coop.backupsByWorld['D:/WorldServers/Demo World'] || []).length;
  host.querySelector('[data-w-act="backup-now"]')?.click();
  await tick(60);
  const afterBackups = (store.state.coop.backupsByWorld['D:/WorldServers/Demo World'] || []).length;
  check(afterBackups === beforeBackups + 1, 'Back up now creates a world backup');

  // U2: World page lists backups with Restore; confirmation required; creates Before a restore copy
  const restoreBtns = host.querySelectorAll('[data-w-restore]');
  check(restoreBtns.length === afterBackups && !restoreBtns[0].disabled, 'U2: World page renders enabled Restore buttons for backups when server is stopped');
  restoreBtns[0]?.click();
  await tick(20);
  const restoreDlg1 = bodyEl.querySelector('dialog.dlg');
  check(Boolean(restoreDlg1) && restoreDlg1.textContent.includes('Before a restore'), 'U2: Restore asks confirmation and explains Before a restore safety copy');
  restoreDlg1?.querySelector('[data-answer=""]')?.click();
  await tick(20);
  check((store.state.coop.backupsByWorld['D:/WorldServers/Demo World'] || []).length === afterBackups, 'U2: Cancelling Restore leaves backups unchanged');

  restoreBtns[0]?.click();
  await tick(20);
  bodyEl.querySelector('dialog.dlg [data-answer="ok"]')?.click();
  await tick(60);
  const afterRestoreBackups = store.state.coop.backupsByWorld['D:/WorldServers/Demo World'] || [];
  check(afterRestoreBackups.length === afterBackups + 1 && afterRestoreBackups.some((b) => b.name.includes('-before-restore')), 'U2: Confirming Restore runs world_server_restore_backup and lists Before a restore safety copy');
  check(host.textContent.includes('Before a restore'), 'U2: Before a restore safety copy is labelled in the backup list');

  dispose?.();
  cleanup();
  host.remove();
}

// 4b. E25: Fresh world needing one-time setup puts Set up fresh world button inside the guide block (no "above")
{
  const prevWorlds = store.state.coop.worlds;
  const freshWorlds = [{ name: 'Fresh Island', path: 'D:/WorldServers/Fresh Island', has_save: false, game: '3.0.0' }, ...prevWorlds];
  const origWorldsApi = api.worldServerWorlds;
  api.worldServerWorlds = async () => freshWorlds;
  store.patch({ coop: { ...store.state.coop, worlds: freshWorlds } }, 'coop');
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const { ctx, cleanup } = makeCtx({ subpage: 'world', params: { path: 'D:/WorldServers/Fresh Island', name: 'Fresh Island' } });
  const dispose = worldMod.render(host, ctx);
  await tick();
  const guideBlock = host.querySelector('#w-banners .prob');
  check(Boolean(guideBlock?.querySelector('[data-w-act="init-world"]')), 'Fresh world guide puts Set up fresh world button inside the guide block (E25)');
  check(guideBlock && !guideBlock.textContent.includes('above'), 'Fresh world guide text does not say "above" (E25)');
  check(!host.querySelector('#w-main-acts [data-w-act="init-world"]'), 'Fresh world does not duplicate Set up fresh world in #w-main-acts (E25)');
  dispose?.();
  cleanup();
  host.remove();
  api.worldServerWorlds = origWorldsApi;
  store.patch({ coop: { ...store.state.coop, worlds: prevWorlds } }, 'coop');
}

// 5. Friend's world: hydrate, paste Copy details, validate, save, unsaved guard (U14), remove copy (U15)
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const helper = makeCtx({ subpage: 'world-friend', params: { id: 'srv-moss', name: 'Moss Hollow' } });
  const { ctx, cleanup } = helper;
  const dispose = friendMod.render(host, ctx);
  await tick();
  check(host.querySelector('#wf-name').value === 'Moss Hollow', 'Friend page hydrates World name');
  check(host.querySelector('#wf-sid').value === 'moss-hollow-4a9c', 'Friend page hydrates Server ID');
  check(Boolean(host.querySelector('[data-wf-act="join"]')), 'Friend page shows Join when bar Play targets another world');
  coopStore.rememberLastWorld({ kind: 'friend', id: 'srv-moss' });
  await tick(20);
  check(!host.querySelector('[data-wf-act="join"]'), 'Friend page omits Join when bar Play already targets this friend world');
  coopStore.rememberLastWorld({ kind: 'own', path: 'D:/WorldServers/Demo World' });
  await tick(20);

  // U14: clean form allows leaving immediately without prompting
  check(Boolean(helper.leaveGuard) && (await helper.leaveGuard()) === true, 'Friend page allows leaving when clean (U14)');

  // Paste Copy details into Server ID (makes form dirty)
  const sidInput = host.querySelector('#wf-sid');
  sidInput.dispatchEvent(new FakeEvent('paste', {
    bubbles: true,
    clipboardData: { getData: () => 'Server ID: pine-cove-99\nRelay: relay.example:47621\nPassword: birch' },
  }));
  check(host.querySelector('#wf-sid').value === 'pine-cove-99', 'Pasting Copy details fills Server ID');
  check(host.querySelector('#wf-relay').value === 'relay.example:47621', 'Pasting Copy details fills Relay');
  check(host.querySelector('#wf-pass').value === 'birch', 'Pasting Copy details fills Password');

  // Friend world Copy invite omits password unless Include the password is ticked
  check(Boolean(host.querySelector('[data-wf-act="copy-invite"]')) && Boolean(host.querySelector('#wf-invite-pw-cb')), 'Friend page offers Copy invite and opt-in password checkbox');
  clipWritten = '';
  host.querySelector('[data-wf-act="copy-invite"]')?.click();
  await tick(20);
  const friendInv = parseInviteText(clipWritten, { expect: 'world' });
  check(friendInv.ok && friendInv.invite.server_id === 'pine-cove-99' && !friendInv.invite.hasPassword, 'Friend world Copy invite omits password by default');

  // U14: leaving while dirty asks before discarding edits
  const guardP1 = helper.leaveGuard();
  await tick(10);
  const unsavedDlg = bodyEl.querySelector('dialog.dlg');
  check(Boolean(unsavedDlg) && unsavedDlg.textContent.includes('Unsaved changes'), 'Friend page asks before leaving with unsaved edits (U14)');
  unsavedDlg?.querySelector('[data-answer=""]')?.click();
  check((await guardP1) === false, 'Choosing Stay keeps user on Friend page (U14)');

  // Save changes clears dirty state so leaving no longer prompts
  host.querySelector('[data-wf-act="save"]')?.click();
  await tick(50);
  check(store.state.coop.servers.find((s) => s.id === 'srv-moss')?.server_id === 'pine-cove-99', 'Friend page saves updated Server ID');
  check((await helper.leaveGuard()) === true, 'Friend page allows leaving after Save changes (U14)');

  // U15: Remove friend's world dialog explains what is forgotten and that the world stays
  host.querySelector('[data-wf-act="remove"]')?.click();
  await tick(15);
  const rmDlg = bodyEl.querySelector('dialog.dlg');
  check(
    Boolean(rmDlg)
      && rmDlg.textContent.includes('Remove Moss Hollow from your list?')
      && rmDlg.textContent.includes('Its Server ID and password are forgotten. The world itself stays.'),
    'Remove friend world dialog uses clear U15 wording',
  );
  rmDlg?.querySelector('[data-answer=""]')?.click();
  await tick(15);

  dispose?.();
  cleanup();
  host.remove();
}

// 6. New world: lists v2 saves & creates fresh world
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const { ctx, nav, cleanup } = makeCtx({ subpage: 'world-new' });
  const dispose = newMod.render(host, ctx);
  await tick();
  check(host.textContent.includes('Saves from the first online co-op'), 'New world offers v2 online co-op saves');
  host.querySelector('#wn-name').value = 'Coral Bay';
  host.querySelector('[data-wn-act="create"]')?.click();
  await tick(60);
  check(store.state.coop.worlds.some((w) => w.name === 'Coral Bay'), 'New world creates fresh world');
  check(nav.some((n) => n[0] === 'sub' && n[1] === 'world' && n[2].name === 'Coral Bay'), 'New world opens newly created world page');
  dispose?.();
  cleanup();
  host.remove();
}

// 7. Join a world: invites (Paste invite, paste anywhere, version warning, errors, no auto-join, no unprompted clipboard read),
// validation, draft kept across Escape/unmount (E22), mode switch, add saved world
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const { ctx, nav, cleanup } = makeCtx({ subpage: 'world-join' });
  const readsBefore = clipReadCount;
  const origJoinApi = api.worldServerJoin;
  let joinApiCalls = 0;
  api.worldServerJoin = async (...args) => { joinApiCalls += 1; return origJoinApi(...args); };
  let dispose = joinMod.render(host, ctx);
  await tick();

  // Nothing reads the clipboard without a press or paste
  check(clipReadCount === readsBefore, 'Join page never reads clipboard on mount');

  // Paste invite button fills fields from chat-wrapped invite, shows summary + version mismatch warning, never auto-joins
  const oldVerEnc = encodeWorldInvite({
    name: '<Coral> Cove',
    mode: 'relay',
    server_id: 'coral-cove-88',
    relay: 'relay.coral.example:47621',
    game: '2.0.1a',
    password: 'shell',
    includePassword: true,
  });
  clipToRead = `Alex: join us!\n"${oldVerEnc.text}"\nsee ya`;
  host.querySelector('[data-wj-act="paste-invite"]')?.click();
  await tick(20);
  check(clipReadCount === readsBefore + 1, 'Paste invite reads clipboard on button press');
  check(host.querySelector('#wj-name').value === '<Coral> Cove', 'Paste invite fills world name');
  check(host.querySelector('#wj-sid').value === 'coral-cove-88', 'Paste invite fills Server ID');
  check(host.querySelector('#wj-relay').value === 'relay.coral.example:47621', 'Paste invite fills custom relay');
  check(host.querySelector('#wj-pass').value === 'shell', 'Paste invite fills included password');
  check(host.querySelector('#wj-invite-status').textContent.includes('Invite filled in') && host.querySelector('#wj-invite-status').textContent.includes('<Coral> Cove') && !host.querySelector('#wj-invite-status coral'), 'Paste invite shows escaped summary of what was understood');
  check(host.querySelector('#wj-ver-warn').textContent.includes('Different game version') && host.querySelector('#wj-ver-warn').textContent.includes('2.0.1a'), 'Join page warns before joining when invite needs another game version');
  check(joinApiCalls === 0, 'Pasting an invite never joins by itself');

  // Pasting anywhere in the form (e.g. while focused on World name) switches to Direct mode and fills fields
  const directEnc = encodeWorldInvite({
    name: 'Direct Reef',
    mode: 'direct',
    address: '198.51.100.77',
    port: 47710,
    game: '3.0.0',
  });
  host.querySelector('#wj-name').dispatchEvent(new FakeEvent('paste', {
    bubbles: true,
    clipboardData: { getData: () => `here is the direct invite: ${directEnc.token}` },
  }));
  await tick(20);
  check(host.querySelector('#wj-addr')?.value === '198.51.100.77' && host.querySelector('#wj-port')?.value === '47710', 'Pasting Direct invite anywhere in form switches mode and fills address & port');
  check(!host.querySelector('#wj-ver-warn').textContent.includes('Different game version'), 'Matching game version clears mismatch warning');

  // Newer version & Link Play invites give clear errors without overwriting form values
  clipToRead = 'DITTO2:eyJraW5kIjoid29ybGQifQ';
  host.querySelector('[data-wj-act="paste-invite"]')?.click();
  await tick(20);
  check(host.querySelector('#wj-invite-status').textContent.includes('newer launcher'), 'Newer invite version shows clear error');
  check(host.querySelector('#wj-addr')?.value === '198.51.100.77', 'Failed invite does not clobber existing fields');

  clipToRead = encodeLinkPlayInvite({ mode: 'relay', address: '198.51.100.23:47610' }).text;
  host.querySelector('[data-wj-act="paste-invite"]')?.click();
  await tick(20);
  check(host.querySelector('#wj-invite-status').textContent.includes('Link Play'), 'Link Play invite in Join a world directs player to Link Play');

  // Reset form to test empty validation & E22 draft behavior
  dispose?.();
  joinMod.resetJoinDraft();
  dispose = joinMod.render(host, ctx);
  await tick();
  api.worldServerJoin = origJoinApi;

  // Empty Server ID -> inline error
  host.querySelector('[data-wj-act="save"]')?.click();
  check(!host.querySelector('#wj-err').hidden, 'Join page rejects empty Server ID with inline error');

  // E22: half-filled join form survives Escape/unmount and remount
  host.querySelector('#wj-sid').value = 'cedar-bay-42';
  host.querySelector('#wj-sid').dispatchEvent(new FakeEvent('input', { bubbles: true }));
  host.querySelector('#wj-name').value = 'Cedar Bay';
  host.querySelector('#wj-name').dispatchEvent(new FakeEvent('input', { bubbles: true }));
  dispose?.();
  dispose = joinMod.render(host, ctx);
  await tick();
  check(host.querySelector('#wj-sid')?.value === 'cedar-bay-42' && host.querySelector('#wj-name')?.value === 'Cedar Bay', 'Join page keeps draft after leaving/remounting (E22)');

  // Direct mode
  host.querySelector('[data-seg="wj-mode"][data-value="direct"]')?.click();
  check(Boolean(host.querySelector('#wj-addr') && host.querySelector('#wj-port')), 'Join page switches to Direct connect fields');
  host.querySelector('#wj-addr').value = '192.0.2.50';
  host.querySelector('#wj-port').value = '47620';
  host.querySelector('#wj-name').value = 'LAN Island';
  host.querySelector('[data-wj-act="save"]')?.click();
  await tick(60);
  check(store.state.coop.servers.some((s) => s.name === 'LAN Island' && s.address === '192.0.2.50'), 'Join page adds Direct world to saved servers');
  check(nav.some((n) => n[0] === 'back'), 'Add world returns to Worlds overview');

  // E22: draft is cleared once the world is added
  dispose?.();
  dispose = joinMod.render(host, ctx);
  await tick();
  check(host.querySelector('#wj-sid')?.value === '' && host.querySelector('#wj-name')?.value === '', 'Join page clears draft after world is added (E22)');

  dispose?.();
  cleanup();
  host.remove();
}

// 8. Failed or paused co-op setup while readiness.kind is 'ready': Solo Overview stays normal, Co-op shows error/pause with Try again & Open setup log
{
  const prevSetup = store.state.setup;
  const prevCoopSetup = store.state.coop.setup;
  store.patch({
    setup: { ...prevSetup, progress: { state: 'error', phase: '', done: 0, total: 0, message: 'Co-op compiler failed' } },
    coop: { ...store.state.coop, setup: { state: 'missing', error: '' } },
  }, 'setup');

  // Solo Overview must stay normal (not the setup screen)
  const soloHost = fakeDocument.createElement('div');
  bodyEl.appendChild(soloHost);
  const soloCtx = makeCtx({ mode: 'solo' });
  const disposeSolo = overviewMod.render(soloHost, soloCtx.ctx);
  await tick();
  check(soloHost.querySelector('#ov-layout')?.className === 'two', 'Solo Overview stays normal .two layout on co-op setup error');
  check(!soloHost.textContent.includes('Setup stopped'), 'Solo Overview does not turn into setup error screen');
  disposeSolo?.();
  soloCtx.cleanup();
  soloHost.remove();

  // Co-op Overview shows the error with Try again and Open setup log
  const coopHost = fakeDocument.createElement('div');
  bodyEl.appendChild(coopHost);
  const coopCtx = makeCtx({ mode: 'coop' });
  const disposeCoop = overviewMod.render(coopHost, coopCtx.ctx);
  await tick();
  check(coopHost.textContent.includes('Co-op compiler failed'), 'Co-op Overview shows progress error message');
  check(coopHost.textContent.includes('Try again') && Boolean(coopHost.querySelector('[data-world-common="setup-coop"]')), 'Co-op error banner offers Try again');
  check(coopHost.textContent.includes('Open setup log') && Boolean(coopHost.querySelector('[data-world-common="open-setup-log"]')), 'Co-op error banner offers Open setup log');

  // Also covers error saved in build/coop-error.txt when setup.progress ended Done
  store.patch({
    setup: { ...prevSetup, progress: { state: 'done', phase: 'finish', done: 0, total: 0, message: 'Setup finished.' } },
    coop: { ...store.state.coop, setup: { state: 'old', error: 'Zig exited 1' } },
  }, 'setup');
  await tick();
  check(coopHost.textContent.includes('Zig exited 1') && coopHost.textContent.includes('Try again') && coopHost.textContent.includes('Open setup log'), 'Co-op coop-error.txt error shows Try again and Open setup log');

  // Paused co-op setup keeps Solo normal and shows paused banner with Open setup log in Co-op
  store.patch({
    setup: { ...prevSetup, progress: { state: 'cancelled', phase: '', done: 0, total: 0, message: 'Setup paused. Set up again continues where it stopped.' } },
    coop: { ...store.state.coop, setup: { state: 'missing', error: '' } },
  }, 'setup');
  await tick();
  check(coopHost.textContent.includes('Setup paused') && coopHost.textContent.includes('Open setup log'), 'Paused co-op setup shows paused banner and Open setup log');

  disposeCoop?.();
  coopCtx.cleanup();
  coopHost.remove();
  store.patch({ setup: prevSetup, coop: { ...store.state.coop, setup: prevCoopSetup } }, 'setup');
}

// 9. U4/X5: Failed Start server / Join persists in problem block on Overview & world pages until dismissed or retried
{
  const origStart = api.worldServerStart;
  const origJoin = api.worldServerJoin;
  api.worldServerStart = async () => { throw 'Port 47620 is already in use.'; };
  api.worldServerJoin = async () => { throw 'Could not start game client: missing exe'; };
  try {
    const ovHost = fakeDocument.createElement('div');
    bodyEl.appendChild(ovHost);
    const ov = makeCtx();
    const disposeOv = overviewMod.render(ovHost, ov.ctx);
    await tick();

    // Failed Start server persists in Overview problem block
    const okStart = await coopStore.startServer({ worldDir: 'D:/WorldServers/Demo World', andJoin: false });
    await tick();
    check(okStart === false && store.state.coop.actionError?.message === 'Port 47620 is already in use.', 'U4/X5: startServer records actionError on failure');
    check(ovHost.textContent.includes('Could not start the world server') && ovHost.textContent.includes('Port 47620 is already in use.'), 'U4/X5: Co-op Overview displays startServer error in problem block');

    // Dismiss clears the problem block
    ovHost.querySelector('[data-world-common="dismiss-error"]')?.click();
    await tick();
    check(!store.state.coop.actionError && !ovHost.textContent.includes('Port 47620 is already in use.'), 'U4/X5: Dismiss clears Co-op actionError');

    // Failed Join persists in problem block and retry clears/succeeds
    const entry = store.state.coop.servers[0];
    const okJoin = await coopStore.joinFriend(entry);
    await tick();
    check(okJoin === false && ovHost.textContent.includes('Could not join the world') && ovHost.textContent.includes('missing exe'), 'U4/X5: joinFriend failure persists on Overview');

    api.worldServerJoin = origJoin;
    ovHost.querySelector('[data-world-common="retry-error"]')?.click();
    await tick(40);
    check(!store.state.coop.actionError, 'U4/X5: Try again clears error on successful retry');

    disposeOv?.();
    ov.cleanup();
    ovHost.remove();
  } finally {
    api.worldServerStart = origStart;
    api.worldServerJoin = origJoin;
  }
}

// 10. U5: Failed Join retries reuse same entry even when ID/address changes; existing world is never duplicated
{
  const { resolveJoinEntryTarget, sameServerTarget } = await import('../src/world-server-model.js');
  check(sameServerTarget({ server_id: 'ABC', relay: '' }, { server_id: 'abc', relay: '' }), 'U5 model: same relay server_id matches case-insensitively');
  check(sameServerTarget({ mode: 'direct', address: '1.2.3.4', port: 47620 }, { mode: 'direct', address: '1.2.3.4', port: '47620' }), 'U5 model: same direct address+port matches');
  check(!sameServerTarget({ mode: 'direct', address: '1.2.3.4', port: 47620 }, { mode: 'direct', address: '1.2.3.4', port: 47621 }), 'U5 model: different port does not match');
  const existing = [{ id: 'srv-1', name: 'Old', server_id: 'oak-bay', relay: '' }];
  check(resolveJoinEntryTarget(existing, { server_id: 'oak-bay', relay: '' }, null).id === 'srv-1', 'U5 model: reuses existing server id');

  const origJoin = api.worldServerJoin;
  let shouldFailJoin = true;
  api.worldServerJoin = async () => { if (shouldFailJoin) throw 'Connection refused'; return null; };
  try {
    const startCount = store.state.coop.servers.length;
    const host = fakeDocument.createElement('div');
    bodyEl.appendChild(host);
    const { ctx, cleanup } = makeCtx({ subpage: 'world-join' });
    const dispose = joinMod.render(host, ctx);
    await tick();

    // First failed Join creates 1 entry
    host.querySelector('#wj-sid').value = 'typo-island';
    host.querySelector('#wj-name').value = 'Typo Island';
    host.querySelector('[data-wj-act="join"]')?.click();
    await tick(60);
    check(store.state.coop.servers.length === startCount + 1, 'U5: first failed Join saves 1 entry');
    const firstId = store.state.coop.servers.at(-1)?.id;

    // Retry with changed Server ID updates the SAME entry (no duplicate!)
    host.querySelector('#wj-sid').value = 'fixed-island';
    host.querySelector('#wj-name').value = 'Fixed Island';
    host.querySelector('[data-wj-act="join"]')?.click();
    await tick(60);
    check(store.state.coop.servers.length === startCount + 1, 'U5: retry with changed Server ID keeps same count (no duplicate)');
    const updated = store.state.coop.servers.find((s) => s.id === firstId);
    check(updated?.server_id === 'fixed-island' && updated?.name === 'Fixed Island', 'U5: retry updated original entry in place');

    // Retry changing to an ALREADY-existing world removes the temp failed entry and updates existing without duplicating
    shouldFailJoin = false;
    host.querySelector('#wj-sid').value = 'old-harbor-22';
    host.querySelector('#wj-name').value = 'Old Harbor Updated';
    host.querySelector('[data-wj-act="join"]')?.click();
    await tick(60);
    check(store.state.coop.servers.length === startCount, 'U5: matching an existing world does not duplicate and drops orphaned retry entry');
    check(store.state.coop.servers.find((s) => s.id === 'srv-harbor')?.name === 'Old Harbor Updated', 'U5: existing world entry updated in place');

    dispose?.();
    cleanup();
    host.remove();
  } finally {
    api.worldServerJoin = origJoin;
    coopStore.dismissError();
  }
}

// 11. X13: New world asks before leaving ONLY when something was typed
{
  const host = fakeDocument.createElement('div');
  bodyEl.appendChild(host);
  const helper = makeCtx({ subpage: 'world-new' });
  const dispose = newMod.render(host, helper.ctx);
  await tick();

  // Nothing typed -> leaves immediately without dialog
  check(Boolean(helper.leaveGuard) && (await helper.leaveGuard()) === true, 'X13: New world leaves without asking when nothing was typed');
  check(!bodyEl.querySelector('dialog[open]'), 'X13: no dialog opened for blank New world');

  // Something typed -> asks before leaving
  host.querySelector('#wn-name').value = 'Sunlit Cove';
  const p = helper.leaveGuard();
  await tick(15);
  const dlg = bodyEl.querySelector('dialog[open]');
  check(Boolean(dlg) && dlg.textContent.includes('Leave without creating this world?'), 'X13: New world asks before leaving when name was typed');
  dlg?.querySelector('[data-answer=""]')?.click();
  check((await p) === false, 'X13: choosing Stay keeps user on New world');

  dispose?.();
  helper.cleanup();
  host.remove();
}

// 12. A picked world keeps its own version even outside the managed library.
{
  const path = 'E:/Other worlds/Demo World';
  api.pickFolder = async () => path;
  for (const game of ['2.0.1a', '3.0.0', 'newer', null]) {
    api.worldServerFolder = async ({ worldDir }) => ({ name: 'Demo World', path: worldDir, has_save: game !== null, game });
    await coopStore.pickWorldFolder();
    const selected = () => shared.allOwnWorlds(coopStore.state).find((w) => w.path === path);
    check(selected()?.custom && selected().game === game, 'Picked folder keeps exact path and version: ' + game);
    await coopStore.reload();
    check(selected()?.custom && selected().game === game && !coopStore.state.worlds.some((w) => w.path === path),
      'Reload keeps picked folder separate from library: ' + game);
    const host = fakeDocument.createElement('div');
    bodyEl.appendChild(host);
    const { ctx, cleanup } = makeCtx({ subpage: 'world', params: { path } });
    const dispose = worldMod.render(host, ctx);
    await tick();
    const start = host.querySelector('[data-w-act="start"]');
    const copy = host.querySelector('[data-w-act="copy-newer"]');
    if (game === '2.0.1a') check(copy && !start, 'Older external world offers Copy instead of Start');
    if (game === '3.0.0') check(start && !start.disabled && !copy, 'Current external world can start');
    if (game === 'newer') check(start?.disabled && !copy, 'Newer external world cannot start or copy');
    if (!game) check(host.querySelector('[data-w-act="init-world"]') && !start, 'Uninitialized external folder needs setup');
    dispose?.();
    cleanup();
    host.remove();
  }
}

console.log(bad ? `WORLDS PAGE TESTS FAILED (${bad})` : 'worlds page tests passed');
process.exit(bad ? 1 : 0);
