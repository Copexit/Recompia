// Unit and interaction tests for game-pictures-model.js, src/shell/art.js, game-pictures.js and game-pictures-browse.js.
// Run: node scripts/test-pictures-page.mjs   (from launcher/)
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
    const clean = decodeURIComponent(url.replace('stub-asset:///', ''));
    const val = clean.endsWith('.css') ? '' : '/assets/' + clean.split('/').pop();
    return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(val) + ';' };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(LOADER_SRC)}`);

// ---- Lightweight DOM shim (mirrors test-pages-render.mjs) ----
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const decodeHtml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

function matchSimple(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let s = sel.trim();
  if (!s || s === '*') return true;
  for (const m of s.matchAll(/:not\(([^)]+)\)/g)) if (matchSimple(el, m[1])) return false;
  s = s.replace(/:not\(([^)]+)\)/g, '');
  if (s.includes(':disabled')) { if (!el.disabled) return false; s = s.replace(/:disabled/g, ''); }
  for (const m of s.matchAll(/\[\s*([^\s=~|^$*\]]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/g)) {
    const [, name, dq, sq, bare] = m;
    const val = dq ?? sq ?? bare;
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && el.getAttribute(name) !== val) return false;
  }
  s = s.replace(/\[[^\]]*\]/g, '');
  for (const p of s.match(/^[a-zA-Z0-9_-]+|[#.][a-zA-Z0-9_-]+/g) || []) {
    if (p[0] === '#') { if (el.id !== p.slice(1)) return false; }
    else if (p[0] === '.') { if (!el.classList.contains(p.slice(1))) return false; }
    else if (el.tagName.toLowerCase() !== p.toLowerCase()) return false;
  }
  return true;
}

function matchSelector(el, selector) {
  for (const raw of selector.split(',')) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length || !matchSimple(el, tokens[tokens.length - 1])) continue;
    let cur = el;
    let ok = true;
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
  appendChild(c) { if (!c) return c; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...ns) { this.childNodes = []; for (const n of ns) this.appendChild(n); }
  addEventListener(t, fn) { if (!this._listeners.has(t)) this._listeners.set(t, new Set()); this._listeners.get(t).add(fn); }
  removeEventListener(t, fn) { this._listeners.get(t)?.delete(fn); }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    let cur = this;
    while (cur) {
      ev.currentTarget = cur;
      const fns = cur._listeners.get(ev.type);
      if (fns) for (const fn of [...fns]) fn.call(cur, ev);
      if (!ev.bubbles) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
}

class FakeText extends FakeNode {
  constructor(d) { super(3); this.data = String(d ?? ''); }
  get textContent() { return this.data; }
}

function parseHtml(parent, html) {
  const s = String(html ?? '');
  const stack = [parent];
  let i = 0;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > i) stack[stack.length - 1].appendChild(new FakeText(decodeHtml(s.slice(i, m.index))));
    i = re.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const close = m[1].toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].tagName.toLowerCase() === close) { stack.length = k; break; }
      continue;
    }
    const tag = m[2];
    const el = new FakeElement(tag);
    for (const am of (m[3] || '').matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      el.setAttribute(am[1], decodeHtml(am[2] ?? am[3] ?? am[4] ?? ''));
    }
    stack[stack.length - 1].appendChild(el);
    if (!m[4] && !VOID_TAGS.has(tag.toLowerCase())) stack.push(el);
  }
  if (i < s.length) stack[stack.length - 1].appendChild(new FakeText(decodeHtml(s.slice(i))));
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super(1);
    this.tagName = tag.toUpperCase();
    this._attrs = new Map();
    this._style = new Map();
    this._value = undefined;
    this.style = new Proxy(this._style, { get: (t, k) => t.get(String(k)) ?? '', set: (t, k, v) => { t.set(String(k), String(v)); return true; } });
    this.dataset = new Proxy({}, {
      get: (_t, k) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); return this.hasAttribute(a) ? this.getAttribute(a) : undefined; },
      set: (_t, k, v) => { const a = 'data-' + String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); this.setAttribute(a, String(v)); return true; },
    });
    this.classList = {
      _list: () => (this.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean),
      contains: (c) => this.classList._list().includes(c),
      add: (...cs) => { const s = new Set(this.classList._list()); cs.forEach((c) => c && s.add(c)); this.setAttribute('class', [...s].join(' ')); },
      remove: (...cs) => { const drop = new Set(cs); this.setAttribute('class', this.classList._list().filter((c) => !drop.has(c)).join(' ')); },
      toggle: (c, f) => { const on = f === undefined ? !this.classList.contains(c) : !!f; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
    };
  }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstElementChild() { return this.children[0] ?? null; }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get value() { return this._value !== undefined ? this._value : (this.getAttribute('value') ?? ''); }
  set value(v) { this._value = String(v ?? ''); }
  getAttribute(k) { const v = this._attrs.get(k.toLowerCase()); return v === undefined ? null : v; }
  setAttribute(k, v) { this._attrs.set(k.toLowerCase(), String(v ?? '')); }
  removeAttribute(k) { this._attrs.delete(k.toLowerCase()); }
  hasAttribute(k) { return this._attrs.has(k.toLowerCase()); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(new FakeText(v)); }
  get innerHTML() {
    return this.childNodes.map((c) => c.nodeType === 3 ? c.data : `<${c.tagName.toLowerCase()}${[...c._attrs].map(([k, v]) => ` ${k}="${v}"`).join('')}>${VOID_TAGS.has(c.tagName.toLowerCase()) ? '' : `${c.innerHTML}</${c.tagName.toLowerCase()}>`}`).join('');
  }
  set innerHTML(html) { this.childNodes = []; parseHtml(this, html); }
  matches(sel) { return matchSelector(this, sel); }
  closest(sel) { let c = this; while (c && c.nodeType === 1) { if (c.matches(sel)) return c; c = c.parentNode; } return null; }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 1) { if (c.matches(sel)) out.push(c); walk(c); } } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { globalThis.document.activeElement = this; }
  setSelectionRange() {}
  showModal() { this.open = true; this.setAttribute('open', ''); }
  close() { this.open = false; this.removeAttribute('open'); }
  click() { this.dispatchEvent(new FakeEvent('click', { bubbles: true })); }
}

class FakeEvent {
  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; this.key = init.key || ''; this.defaultPrevented = false; }
  preventDefault() { this.defaultPrevented = true; }
}

const docEl = new FakeElement('html');
const bodyEl = new FakeElement('body');
docEl.appendChild(bodyEl);
const toastHost = new FakeElement('div');
toastHost.id = 'toast';
bodyEl.appendChild(toastHost);

const storage = new Map();
const fakeStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  clear: () => storage.clear(),
};

const fakeDocument = Object.assign(new FakeNode(9), {
  documentElement: docEl,
  body: bodyEl,
  activeElement: null,
  createElement: (t) => new FakeElement(t),
  getElementById: (id) => docEl.querySelector(`#${id}`),
  querySelector: (s) => docEl.querySelector(s),
  querySelectorAll: (s) => docEl.querySelectorAll(s),
});
docEl.parentNode = fakeDocument;
fakeDocument.childNodes.push(docEl);

const fakeWindow = {
  document: fakeDocument,
  location: { href: 'http://localhost:5319/', search: '', pathname: '/', hash: '', origin: 'http://localhost:5319' },
  localStorage: fakeStorage,
  sessionStorage: fakeStorage,
  navigator: { language: 'en-US', languages: ['en-US'] },
  crypto: webcrypto,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener: (t, fn) => fakeDocument.addEventListener(t, fn),
  removeEventListener: (t, fn) => fakeDocument.removeEventListener(t, fn),
};
fakeWindow.window = fakeWindow;
for (const [k, v] of Object.entries(fakeWindow)) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}
globalThis.HTMLElement = FakeElement;
globalThis.Node = FakeNode;

// Boot dev mock and modules under test
await import('../src/dev/mock.js');
const model = await import('../src/pages/game-pictures-model.js');
const { getGames, getGame } = await import('../src/games/index.js');
const art = await import('../src/shell/art.js');
const picturesPage = await import('../src/pages/game-pictures.js');
const browsePage = await import('../src/pages/game-pictures-browse.js');

let bad = 0;
const check = (ok, msg) => { if (!ok) { console.error(`FAIL ${msg}`); bad++; } };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// 1. Model tests
check(model.SLOTS.map((s) => s.id).join(',') === 'bg,card,logo,icon', 'all four picture slots exist');
check(model.isSteamGridDbUrl('https://cdn2.steamgriddb.com/hero/2ae92c49c7bf7541caa804e8c47b28a8.png'), 'recognizes SteamGridDB URL');
check(!model.isSteamGridDbUrl('/assets/recompia-hero.webp'), 'distinguishes bundled URL from SteamGridDB');
check(model.positionCss('top', '50% 58%') === '50% 0%', 'top preset maps to 50% 0%');
check(model.positionCss('', '50% 58%') === '50% 58%', 'empty position keeps game default');
check(model.displayPositionId('', '50% 58%') === 'middle' || model.displayPositionId('', '50% 67%') === 'lower', 'displayPositionId maps game defaults cleanly');
check(model.displayPositionId('', '50% 26%') === 'upper', 'displayPositionId maps 26% to upper');
check(model.stepPosition('top', -1) === 'bottom' && model.stepPosition('bottom', 1) === 'top', 'stepPosition wraps both ways');
check(!model.hasCustomPictures({ bg: null, card: null, logo: null, icon: null, header: 'logo', bg_position: '' }), 'default state is not customized');
check(model.hasCustomPictures({ bg: null, card: null, logo: null, icon: null, header: 'name', bg_position: '' }), 'header=name counts as customized');
check(model.mergeBrowseItems([{ url: 'a' }], [{ url: 'a' }, { url: 'b' }]).length === 2, 'mergeBrowseItems deduplicates by url');

// 2. Shared game registration + Recompia WebP hero + Zonith/Crest SteamGridDB defaults
for (const g of getGames()) {
  check(!!g.pages?.pictures?.mod && !!g.pages?.['pictures-browse']?.mod, `${g.id} registers pictures and pictures-browse via shared helper`);
  check(g.pages.pictures.parentTab === 'settings', `${g.id} pictures parentTab is settings`);
}
const recompia = getGame('recompia');
const zonith = getGame('zonith');
const crest = getGame('crest');
check(recompia.art.hero.endsWith('recompia-hero.webp'), 'Recompia uses bundled recompia-hero.webp');
check(recompia.art.heroPosition === '50% 58%' && recompia.art.slimPosition === '50% 67%' && recompia.art.cardPosition === '81% 50%', 'Recompia uses design positions');
check(model.isSteamGridDbUrl(zonith.art.hero) && zonith.art.griddbGame === 5303117, 'Zonith names SteamGridDB default and game id');
check(model.isSteamGridDbUrl(crest.art.hero) && crest.art.griddbGame === 5501959, 'Crest names SteamGridDB default and game id');
check(model.curatedForSlot(zonith, 'bg').length >= 1 && model.curatedForSlot(crest, 'bg').length >= 1, 'Zonith and Crest expose curated bg heroes');

// 3. Unified art lookup (player -> default -> fallback)
await art.loadPictures();
check(art.resolvePicture(recompia, 'bg').source === 'default' && art.resolvePicture(recompia, 'bg').src.includes('recompia-hero.webp'), 'Recompia default bg resolves bundled WebP');
check(art.resolvePicture(recompia, 'card').source === 'default' && art.resolvePicture(recompia, 'card').src.includes('recompia-hero.webp'), 'Recompia default card resolves bundled WebP');
check(art.heroObjectPosition(recompia, { slim: false }) === '50% 58%' && art.heroObjectPosition(recompia, { slim: true }) === '50% 67%', 'Recompia tall/slim header positions');
check(art.renderStageTitle(recompia).includes('stage-title-logo') && art.renderStageTitle(recompia).includes('alt="Recompia"'), 'default stage title is the logo, named for screen readers');
check(!art.renderStageArt(recompia).includes('logo'), 'the header art never repeats the logo');
check(art.renderCardTitle(recompia).includes('card-logo'), 'a card shows the logo too');

const bareGame = { id: 'bare', name: 'Bare', colour: '#334455', colourSoft: '#ffffff', icon: null, logo: null, art: { hero: null, motif: 0 } };
check(art.resolvePicture(bareGame, 'bg').source === 'none', 'game without art resolves to none fallback');
check(art.renderCover(bareGame).includes('cv-motif'), 'no-art cover renders finished motif fallback');
check(art.renderTopbarIcon(bareGame).includes('q-fallback'), 'no-art icon renders coloured initial fallback');

// 4. Pictures page interactions (pick file, layout, reset, live notifications)
let artNotifies = 0;
const offNotify = art.onArtLoaded(() => { artNotifies++; });
const openedSubs = [];
const host = new FakeElement('div');
bodyEl.appendChild(host);
const disposePics = picturesPage.render(host, {
  game: recompia,
  openSubpage: (id, params) => openedSubs.push({ id, params }),
});

check(host.querySelectorAll('[data-slot-row]').length === 4, 'Pictures page renders 4 picture rows');
check(host.querySelector('[data-pic-reset-all]').disabled, 'Reset all starts disabled when using defaults');

// Pick a local file for Background
host.querySelector('[data-pic-file="bg"]').click();
await tick(40);
check(art.resolvePicture(recompia, 'bg').custom === true, 'From this PC sets custom bg immediately');
check(host.querySelector('[data-slot-row="bg"] .pics-tag') !== null, 'Custom slot shows Yours tag');
check(host.querySelector('[data-pic-reset="bg"]') !== null, 'Custom slot shows Reset button');
check(!host.querySelector('[data-pic-reset-all]').disabled, 'Reset all enables once customized');
check(artNotifies > 0, 'onArtLoaded fires immediately on picture change');

// Switch the title to Name and step background position
host.querySelector('[data-seg="pics-header"][data-value="name"]').click();
await tick(30);
check(art.resolveLayout(recompia).header === 'name', 'The title switches to Name');
check(art.renderStageTitle(recompia).includes('<h1>Recompia</h1>') && art.renderCardTitle(recompia) === 'Recompia', 'page and card immediately show the name');

host.querySelector('[data-step="pics-bg-pos"][data-delta="1"]').click();
await tick(30);
check(art.resolveLayout(recompia).bgPosition !== '', 'Background position stepper updates layout');

// Open SteamGridDB browse from Card row
host.querySelector('[data-pic-browse="card"]').click();
check(openedSubs.length === 1 && openedSubs[0].id === 'pictures-browse' && openedSubs[0].params.slot === 'card', 'SteamGridDB button opens pictures-browse for the slot');

// Reset all pictures dialog uses "Reset all" as confirm button label (U17)
host.querySelector('[data-pic-reset-all]').click();
await tick(20);
const resetDlg = bodyEl.querySelector('dialog[open]');
check(resetDlg !== null && resetDlg.querySelector('[data-answer="ok"]')?.textContent === 'Reset all', 'U17: Reset all pictures dialog button says "Reset all" (not OK)');
resetDlg?.querySelector('[data-answer=""]')?.click();
await tick(20);

// Reset bg slot
host.querySelector('[data-pic-reset="bg"]').click();
await tick(30);
check(art.resolvePicture(recompia, 'bg').custom === false, 'Slot Reset returns bg to default');
check(host.querySelector('[data-pic-reset="bg"]') === null, 'Reset button disappears after reset');

disposePics();

// 5. SteamGridDB browse page interactions (no key -> save key -> browse -> pick -> paginate -> remove key)
const browseHost = new FakeElement('div');
bodyEl.appendChild(browseHost);
const disposeBrowse = browsePage.render(browseHost, { game: zonith, params: { slot: 'card' } });
await tick(40);

check(browseHost.querySelector('#pb-api-key') !== null, 'Without key, SteamGridDB browse shows API key field');
check(browseHost.querySelector('[data-pb-open-key]') !== null, 'Without key, shows Get a key link button');

// Try invalid key -> error shown, still no key
browseHost.querySelector('#pb-api-key').value = 'bad';
browseHost.querySelector('[data-pb-save-key]').click();
await tick(30);
check(browseHost.querySelector('.form-error') !== null, 'Invalid key shows inline error');

// Save valid key -> key field clears and disappears, 6 cards load from SteamGridDB
browseHost.querySelector('#pb-api-key').value = '0123456789abcdef0123456789abcdef';
browseHost.querySelector('[data-pb-save-key]').click();
await tick(60);
check(browseHost.querySelector('#pb-api-key') === null, 'After saving key, key panel hides');
check(browseHost.querySelectorAll('[data-pb-pick]').length === 6, 'Page 0 loads 6 SteamGridDB cards');
check(browseHost.querySelector('[data-pb-more]') !== null, 'Show more button appears when more pages exist');

// Pick first tile -> updates zonith card immediately and checks radio
browseHost.querySelector('[data-pb-pick="0"]').click();
await tick(40);
check(art.resolvePicture(zonith, 'card').custom === true && art.resolvePicture(zonith, 'card').source === 'griddb', 'Picking SteamGridDB card updates art lookup immediately');
check(browseHost.querySelector('[data-pb-pick="0"]').getAttribute('aria-checked') === 'true', 'Picked tile has aria-checked="true"');

// Show more -> loads page 1 (12 tiles total)
browseHost.querySelector('[data-pb-more]').click();
await tick(60);
check(browseHost.querySelectorAll('[data-pb-pick]').length === 12, 'Show more appends second page');

// Remove key -> key panel returns
browseHost.querySelector('[data-pb-remove-key]').click();
await tick(40);
check(browseHost.querySelector('#pb-api-key') !== null, 'Removing key brings back API key input');

disposeBrowse();
offNotify();

console.log(bad ? `PICTURES PAGE TESTS FAILED (${bad})` : 'pictures page tests passed');
process.exit(bad ? 1 : 0);
