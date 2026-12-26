// Tests for Launcher settings model (src/launcher-settings-model.js) and page behaviour (src/pages/launcher-settings.js).
// Run: node scripts/test-launcher-page.mjs   (from launcher/)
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

// ---- 1. Pure model checks ----
const {
  LAUNCHER_SECTIONS,
  accountView,
  pictureCredits,
  resolveSection,
  steamModel,
  updateStatusText,
} = await import('../src/launcher-settings-model.js');
const { LOOKS } = await import('../src/games.js');
const { getGames } = await import('../src/games/index.js');

check(LAUNCHER_SECTIONS.map((s) => s.id).join(',') === 'general,account,steam,about', 'four launcher sections in order');
check(resolveSection('') === 'general' && resolveSection('unknown') === 'general', 'unknown section defaults to general');
check(resolveSection('account') === 'account' && resolveSection('ACCOUNT') === 'account', 'resolveSection accepts account');
check(resolveSection('steam') === 'steam' && resolveSection('about') === 'about', 'resolveSection accepts steam and about');

check(updateStatusText({ checking: true }) === 'Checking', 'updateStatusText: checking');
check(updateStatusText({ update: { tag: 'v0.7.1' } }).includes('0.7.1'), 'updateStatusText: update available');
check(updateStatusText({ checked: true, releases: [{ tag: 'v0.7.0' }] }) === 'You have the latest version', 'updateStatusText: latest');
check(updateStatusText({ checked: true, releases: [] }) === 'Could not reach GitHub', 'updateStatusText: offline');
check(updateStatusText({ version: '0.7.0' }).includes('0.7.0'), 'updateStatusText: version fallback');

// Steam model states
check(steamModel(null).state === 'loading', 'steamModel: loading');
check(steamModel(null, { error: 'boom' }).state === 'error', 'steamModel: error');
check(steamModel({ found: false }).state === 'missing', 'steamModel: missing');
{
  const notAdded = steamModel({ found: true, running: false, accounts: 1, launcher_added: 0, launcher_other_name: 0, game_added: 0, game_other_name: 0, profiles_out_of_step: 0, launcher_name: 'Recompia Launcher', game_name: 'Recompia' });
  check(notAdded.state === 'ready' && !notAdded.running && notAdded.multiAccountNote === '', 'steamModel: ready single account');
  check(notAdded.launcher.actions.map((a) => a.act).join(',') === 'steam-add-launcher', 'steamModel: offers Add to Steam');
  check(notAdded.oldGame === null, 'steamModel: no old game shortcut');

  const running = steamModel({ found: true, running: true, accounts: 1, launcher_added: 1, launcher_other_name: 0, game_added: 1, game_other_name: 0, profiles_out_of_step: 0, launcher_name: 'Recompia Launcher', game_name: 'Recompia' });
  check(running.running && running.runningNote.includes('Steam is running'), 'steamModel: running warning');
  check(!running.launcher.actions[0].disabled, 'steamModel: buttons stay pressable while Steam runs');
  check(running.oldGame && running.oldGame.actions[0].act === 'steam-remove-game', 'steamModel: old game shortcut removable');

  const multi = steamModel({ found: true, running: false, accounts: 3, launcher_added: 2, launcher_other_name: 0, game_added: 0, game_other_name: 0, profiles_out_of_step: 1, launcher_name: 'Recompia Launcher', game_name: 'Recompia' });
  check(multi.multiAccountNote.includes('3'), 'steamModel: multi-account note');
  check(multi.launcher.detail.includes('2') && multi.launcher.detail.includes('3'), 'steamModel: added count across accounts');
  check(multi.launcher.actions.map((a) => a.act).join(',') === 'steam-add-launcher,steam-remove-launcher', 'steamModel: out-of-step profiles offer Update and Remove');

  const oldName = steamModel({ found: true, running: false, accounts: 1, launcher_added: 0, launcher_other_name: 1, game_added: 0, game_other_name: 0, profiles_out_of_step: 0, launcher_name: 'Recompia Launcher', game_name: 'Recompia' });
  check(oldName.launcher.detail.includes('old file name') && oldName.launcher.actions.map((a) => a.act).join(',') === 'steam-add-launcher', 'steamModel: old launcher file name offers Update');
}

// Picture credits: must name every artist of the art in src/games/*.js
{
  const credits = pictureCredits(getGames(), LOOKS);
  const byId = Object.fromEntries(credits.map((c) => [c.id, c]));
  check(byId.zonith?.artist === 'A21IB, CluckenDip' && byId.zonith.line.includes('A21IB, CluckenDip'), 'pictureCredits: names both Zonith artists');
  check(byId.crest?.artist === 'Graywolf The 45th' && byId.crest.line.includes('Graywolf The 45th'), 'pictureCredits: names Crest artist Graywolf The 45th');
  check(!!byId.recompia, 'pictureCredits: includes Recompia');
}

// Account view model states
check(accountView(null).step === 'off' && accountView({ state: 'off' }).step === 'off', 'accountView: off');
check(accountView({ state: 'signed_out', device_name: 'PC' }).step === 'signed_out', 'accountView: signed_out');
check(accountView({ state: 'signed_out', error: 'declined' }).error === 'declined', 'accountView: failed error');
check(accountView({ state: 'expired', device_name: 'PC' }).step === 'expired', 'accountView: expired');
check(accountView({ state: 'waiting', phase: { phase: 'browser' } }).step === 'browser', 'accountView: browser waiting');
check(accountView({ state: 'waiting', phase: { phase: 'phone', user_code: 'ABCD' } }).step === 'phone', 'accountView: phone waiting');
check(accountView({ state: 'waiting', phase: { phase: 'finishing' } }).step === 'busy', 'accountView: finishing');
check(accountView({ state: 'signed_in', account_name: 'Ana' }).step === 'signed_in', 'accountView: signed_in');
check(accountView({ state: 'signed_in', account_name: 'Ana', needs_passkey: true }).step === 'passkey', 'accountView: needs_passkey');

// ---- 2. DOM integration checks against dev mock ----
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
    this.open = false;
    this.returnValue = '';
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
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close(v = '') { this.returnValue = v; this.open = false; this.removeAttribute('open'); this.dispatchEvent(new FakeEvent('close')); }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.key = init.key || '';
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

let reloaded = 0;
const copied = [];
const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5317/?v=launcher', search: '?v=launcher', reload: () => { reloaded++; } },
  localStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'], clipboard: { writeText: async (s) => { copied.push(s); } } },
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
const { store } = await import('../src/store.js');
const { api } = await import('../src/api.js');
const launcherSettings = await import('../src/pages/launcher-settings.js');
await store.start();

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const makeCtx = (section = '') => {
  const offs = [];
  return {
    section,
    on(fn) { const off = store.subscribe(fn); offs.push(off); return off; },
    cleanup() { offs.forEach((f) => f()); },
  };
};

// 2a. General section
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx('');
  const dispose = launcherSettings.render(host, ctx);
  await tick();

  check(host.querySelector('[data-ls-sec="general"]').getAttribute('aria-current') === 'true', 'General is active by default');
  const langSel = host.querySelector('#launcher-language');
  check(!!langSel && langSel.querySelectorAll('option').length >= 12, 'Language selector lists Auto + all languages');
  langSel.value = 'de';
  langSel.dispatchEvent(new FakeEvent('change', { bubbles: true }));
  check(fakeStorage.getItem('language') === 'de' && reloaded === 1, 'Changing language saves and reloads immediately');

  const minSw = host.querySelector('#launcher-minimize');
  const discSw = host.querySelector('#launcher-discord');
  const modsSw = host.querySelector('#launcher-mods-auto');
  check(!!minSw && !!discSw && !!modsSw, 'General has minimise, Discord and mod auto-update switches');
  minSw.click();
  discSw.click();
  modsSw.click();
  await tick();
  const cfg = await api.getConfig();
  check(cfg.minimize_on_play === true && cfg.discord_presence === true && cfg.mods_auto_update === true, 'General toggles persist via save_config');
  check(!!host.querySelector('[data-lg="check-updates"]') && !!host.querySelector('#channel-pick'), 'General has launcher updates and channel picker');

  dispose();
  ctx.cleanup();
}

// 2b. ctx.openLauncher('account') opens Account directly + Cloud Islands + Sign in (browser & phone/code & cancel) + Online settings
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx('account');
  const dispose = launcherSettings.render(host, ctx);
  await tick();

  check(host.querySelector('[data-ls-sec="account"]').getAttribute('aria-current') === 'true', "ctx.openLauncher('account') opens Account directly");
  const cloudSw = host.querySelector('#launcher-cloud-islands');
  check(!!cloudSw && cloudSw.getAttribute('aria-checked') === 'false', 'Cloud Islands starts off by default');
  cloudSw.click();
  await tick(50);
  check(cloudSw.getAttribute('aria-checked') === 'true', 'Cloud Islands turns on');

  const openSignin = host.querySelector('[data-acc="open-signin"]');
  check(!!openSignin, 'Sign in button appears when Cloud Islands is on');
  openSignin.click();
  await tick();
  check(!host.querySelector('#ls-sub-host').hidden, 'Sign in sub-view opens');

  // Phone / code flow
  host.querySelector('[data-acc="signin-phone"]').click();
  await tick(50);
  check(host.querySelector('.ls-code')?.textContent === 'KXMR-PLWT', 'Phone sign-in shows short code');
  check(!!host.querySelector('.ls-qr svg'), 'Phone sign-in renders safe QR SVG');
  host.querySelector('[data-acc="copy-code"]').click();
  await tick();
  check(copied.includes('KXMR-PLWT'), 'Copy button copies sign-in code');

  // Switch to browser waiting and cancel
  host.querySelector('[data-acc="signin-browser"]').click();
  await tick(50);
  check(host.querySelector('#la-signin-body').textContent.includes('Finish in your browser'), 'Browser waiting state shown');
  host.querySelector('[data-acc="signin-cancel"]').click();
  await tick(50);
  check(!!host.querySelector('[data-acc="signin-browser"]') && !!host.querySelector('[data-acc="signin-phone"]'), 'Cancel returns to sign-in choices');

  // Escape closes Sign in back to Account
  fakeDocument.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick();
  check(host.querySelector('#ls-sub-host').hidden, 'Escape returns from Sign in to Account');

  // Online presence, name, events, ID reset
  const nameInput = host.querySelector('#launcher-online-name');
  check(nameInput.disabled === true, 'Online name disabled while online presence is off');
  host.querySelector('#launcher-online-presence').click();
  await tick();
  check(nameInput.disabled === false, 'Online name enables when online presence is switched on');
  nameInput.value = 'Ditto';
  nameInput.dispatchEvent(new FakeEvent('blur'));
  await tick();
  check((await api.getConfig()).online_name === 'Ditto', 'Online name saves on blur');

  host.querySelector('#launcher-online-events').click();
  await tick();
  check((await api.readSettings()).pkp['pkp.online_events'] === '0', 'Online events switch writes pkp.ini');

  // Online ID reset (confirm dialog)
  host.querySelector('[data-acc="online-reset"]').click();
  await tick();
  const okBtn = bodyEl.querySelector('dialog[open] [data-answer="ok"]');
  check(!!okBtn, 'Online ID reset asks for confirmation');
  okBtn?.click();
  await tick();
  check((await api.getConfig()).online_salt === '', 'Online ID reset clears online_salt');

  dispose();
  ctx.cleanup();
}

// 2c. Steam section
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx('steam');
  const dispose = launcherSettings.render(host, ctx);
  await tick();

  check(host.querySelector('[data-ls-sec="steam"]').getAttribute('aria-current') === 'true', 'Steam section opens');
  const addBtn = host.querySelector('[data-st="steam-add-launcher"]');
  check(!!addBtn, 'Add to Steam button shown');
  addBtn.click();
  await tick(50);
  check(!!host.querySelector('[data-st="steam-remove-launcher"]'), 'After adding, Remove button is shown');
  check(host.textContent.includes('Recompia') && host.textContent.includes('Zonith') && host.textContent.includes('Crest'), 'Steam lists games');
  host.querySelector('[data-st="steam-remove-launcher"]').click();
  await tick(50);
  check(!!host.querySelector('[data-st="steam-add-launcher"]'), 'After removing, Add to Steam returns');

  dispose();
  ctx.cleanup();
}

// 2d. About section
{
  const host = fakeDocument.createElement('div');
  bodyEl.replaceChildren(host);
  const ctx = makeCtx('about');
  const dispose = launcherSettings.render(host, ctx);
  await tick();

  check(host.querySelector('[data-ls-sec="about"]').getAttribute('aria-current') === 'true', 'About section opens');
  check(host.textContent.includes('0.7.0'), 'About shows launcher version');
  check(host.textContent.includes('A21IB, CluckenDip') && host.textContent.includes('Graywolf The 45th'), 'About shows picture artist credits');

  host.querySelector('[data-ab="toggle-notes"]').click();
  await tick();
  check(!!host.querySelector('.ls-md'), 'What changed expands release notes');

  host.querySelector('[data-ab="toggle-credits"]').click();
  await tick();
  check(host.textContent.includes('Hero art: A21IB, CluckenDip on SteamGridDB') && host.textContent.includes('Hero art: Graywolf The 45th on SteamGridDB'), 'Picture credits box shows each artist credit');

  host.querySelector('[data-ab="save-logs"]').click();
  await tick(50);
  check(!!host.querySelector('[data-ab="licences"]') && host.querySelectorAll('[data-ab="open-url"]').length >= 5, 'About has Save logs, Licences and external links');

  dispose();
  ctx.cleanup();
}

console.log(bad ? `LAUNCHER PAGE TESTS FAILED (${bad})` : 'launcher page tests passed');
process.exit(bad ? 1 : 0);
