// Controller navigation for the launcher (Steam Deck, ROG Ally and other handhelds, or any pad): the d-pad or left stick moves between
// controls, A presses the focused one, B goes back (closes a question, presses a page's own way out marked data-pad-back, such as the
// sign-in screen's Skip or Back, or returns Home), LB and RB switch pages (the tabs in sight), LT and RT switch games,
// Start presses the shown Home's Play, the right stick scrolls. While a pad is in use a bar along the bottom shows these (main.js).
// The pad is read from the webview's Gamepad API; where it has none (WebKitGTK on Linux and the Steam Deck), from the launcher's own reader
// (src-tauri/src/pad.rs), whose events store.js passes to feedNativePad.
// A slider moves with left and right; up and down always move focus (never change a value). Pressing A on a drop-down opens
// the launcher's own option list (works on every webview including WebKitGTK): up and down choose, A confirms, B restores the
// old value. It works beside touch and the mouse: the focus ring only shows while a pad is being used. The logic that needs no
// page is in gamepad-nav-model.js.
//
// A frame of the launcher's own (same origin) marked data-pad-frame, such as the Save Editor's, is navigated like the page: moving onto it
// goes to its first control, the pad then moves among its controls, past its edge on to the launcher's, and B steps out of it to the
// page's entry in the sidebar (B never leaves a page from inside a frame, which may hold unsaved work).
import { BTN, readPad, newlyDown, repeatStep, pickNext, cycle, nativePad, padFamily, padLabel } from './gamepad-nav-model.js';
import { t } from './i18n.js';
import { esc, icon } from './ui/icons.js';

const FOCUSABLE = 'button, a[href], summary, input, select, textarea, [tabindex], iframe[data-pad-frame]';
let started = false;
let native = null;   // the last pad-state from pad.rs, as a Gamepad-like object (null: none)
let hooks = { switchGame: () => {}, play: () => {} };
let padActive = false;   // a pad has been used since the mouse or a finger last was
let family = 'xbox';     // the pad in use's button labels (padFamily): the glyphs show them
let openPicker = null;   // { el, doc, dlg, oldIndex, confirm, cancel, step } while a controller <select> list is open
const watched = new WeakSet();   // the frame documents whose mouse and touch turn the pad's focus ring off

const isPadFrame = (el) => !!el && el.tagName === 'IFRAME' && el.hasAttribute('data-pad-frame');

/** A pad frame's document, when it is loaded and of the launcher's own origin. */
function frameDoc(frame) {
  try {
    const doc = frame.contentDocument;
    return doc?.body ? doc : null;
  } catch {
    return null;
  }
}

/** Where the pad works now: inside a pad frame while the focus is in it, else the launcher's page. */
function root() {
  const frame = isPadFrame(document.activeElement) ? document.activeElement : null;
  const doc = frame && frameDoc(frame);
  return doc ? { doc, frame } : { doc: document, frame: null };
}

function usable(el, scope) {
  if (!scope.contains(el) || el.disabled || el.getAttribute('tabindex') === '-1' || el.type === 'hidden') return false;
  if (el.closest('[hidden], [inert]') || el.closest('#winbtns')) return false;   // the window buttons are for the mouse and touch
  const s = el.ownerDocument.defaultView.getComputedStyle(el);
  if (s.visibility === 'hidden' || s.display === 'none') return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function candidates(doc = document) {
  const scope = doc.querySelector('dialog[open]') || doc.body;   // a question owns the pad while it is open
  return { scope, list: [...scope.querySelectorAll(FOCUSABLE)].filter((el) => usable(el, scope)) };
}

function rectOf(el) {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/** `from` and `dir`: where the pad came from (a launcher control's rect) and which way it moved, for a pad frame to enter near it. */
function focusEl(el, from = null, dir = null) {
  if (isPadFrame(el)) return enter(el, from, dir);
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * Into a pad frame (the focus moves into it with its control): coming from a launcher control, the frame's nearest control that way
 * (its rects measured in this window); otherwise its first control.
 */
function enter(frame, from = null, dir = null) {
  const doc = frameDoc(frame);
  if (!doc) return;
  watch(doc);
  setPadClass(doc, padActive);
  const { list } = candidates(doc);
  if (!list.length) return;
  const at = frame.getBoundingClientRect();
  const outer = (el) => {
    const r = rectOf(el);
    return { left: r.left + at.left, top: r.top + at.top, right: r.right + at.left, bottom: r.bottom + at.top };
  };
  const i = from && dir ? pickNext(from, list.map(outer), dir) : -1;
  frame.focus({ preventScroll: true });
  frame.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  focusEl(list[i >= 0 ? i : 0]);
}

/** Out of a pad frame towards `dir`: the launcher's nearest control that way, or the current page's entry in the sidebar. */
function leave(frame, dir) {
  const { list } = candidates(document);
  const others = list.filter((el) => el !== frame);
  const i = dir ? pickNext(rectOf(frame), others.map(rectOf), dir) : -1;
  const to = i >= 0
    ? others[i]
    : document.querySelector('#game-nav [aria-current], #screen [data-pad-back], #nav [aria-current]') || others[0];
  if (to) focusEl(to);
}

function move(dir) {
  if (openPicker) {
    if (!openPicker.dlg.isConnected) openPicker = null;
    else {
      if (dir === 'up' || dir === 'down') openPicker.step(dir === 'down' ? 1 : -1);
      return;
    }
  }
  const { doc, frame } = root();
  const { list } = candidates(doc);
  const cur = doc.activeElement;
  if (!cur || !list.includes(cur)) {   // nothing focused yet: the page's main action or its pad frame, else the first control
    if (frame) return enter(frame);
    if (!list.length) return;
    focusEl(document.querySelector('dialog[open] .btn.primary, #screen .btn.primary, #view iframe[data-pad-frame]') || list[0]);
    return;
  }
  // Only sliders change with left/right; up and down always move focus and never change any control's value.
  if (cur.matches('input[type="range"]') && !cur.disabled && (dir === 'left' || dir === 'right')) {
    return nudgeRange(cur, dir === 'right' ? 1 : -1);
  }
  const i = pickNext(rectOf(cur), list.map(rectOf), dir);
  if (i >= 0) focusEl(list[i], frame ? null : rectOf(cur), dir);
  else if (frame) leave(frame, dir);   // past the frame's edge: on to the launcher's controls that way
}

function fire(el, type) {
  el.dispatchEvent(new Event(type, { bubbles: true }));
}

function nudgeRange(el, step) {
  const lo = Number(el.min || 0), hi = Number(el.max || 100);
  const unit = Number(el.step) > 0 ? Number(el.step) : Math.max(1, (hi - lo) / 20);
  el.value = String(Math.min(hi, Math.max(lo, Number(el.value) + step * unit)));
  fire(el, 'input');
  fire(el, 'change');
}

function selectLabel(el, doc) {
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const byId = el.getAttribute('aria-labelledby')?.trim();
  if (byId) {
    const lbl = doc.getElementById(byId)?.textContent?.trim();
    if (lbl) return lbl;
  }
  if (el.id) {
    const safe = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id.replace(/["\\]/g, '\\$&');
    const lbl = doc.querySelector(`label[for="${safe}"]`)?.textContent?.trim();
    if (lbl) return lbl;
  }
  return t('Choose');
}

function setSelectIndex(el, idx) {
  if (idx < 0 || !el.options || idx >= el.options.length) return;
  el.selectedIndex = idx;
  const opt = el.options[idx];
  if (opt && el.value !== opt.value) el.value = opt.value;
}

/**
 * Cross-platform controller dropdown list for `<select>` (WebKitGTK cannot open native select popups by script).
 * While open: Up/Down choose, A confirms and fires `change` if changed, B restores the old value without firing `change`.
 */
function openSelectPicker(el) {
  if (!el || el.disabled || openPicker) return;
  const doc = el.ownerDocument || document;
  const oldIndex = el.selectedIndex >= 0 ? el.selectedIndex : 0;
  const title = selectLabel(el, doc);
  const items = [];
  let optIdx = 0;

  const pushOption = (opt, groupDisabled = false) => {
    const i = optIdx++;
    const dis = !!(groupDisabled || opt.disabled);
    const sel = i === oldIndex;
    items.push(
      `<button type="button" class="pad-select-opt" role="option" data-opt-index="${i}" aria-selected="${sel ? 'true' : 'false'}"${dis ? ' disabled' : ''}>`
      + `<span>${esc(opt.textContent ?? '')}</span>`
      + `${sel ? `<span class="pad-select-check" aria-hidden="true">${icon('check')}</span>` : ''}`
      + `</button>`,
    );
  };

  const kids = [...(el.children || [])];
  if (kids.length) {
    for (const child of kids) {
      if (child.tagName === 'OPTGROUP') {
        const grpLabel = child.getAttribute('label') ?? child.label ?? '';
        if (grpLabel) items.push(`<div class="pad-select-group">${esc(grpLabel)}</div>`);
        for (const opt of [...(child.children || [])]) {
          if (opt.tagName === 'OPTION') pushOption(opt, !!child.disabled);
        }
      } else if (child.tagName === 'OPTION') {
        pushOption(child, false);
      }
    }
  } else if (el.options) {
    for (const opt of [...el.options]) pushOption(opt, false);
  }
  if (!items.length) return;

  const dlg = doc.createElement('dialog');
  dlg.className = 'dlg pad-select';
  dlg.setAttribute('aria-label', title);
  dlg.innerHTML = `
    <div class="pad-select-head"><h2>${esc(title)}</h2></div>
    <div class="pad-select-list" role="listbox" aria-label="${esc(title)}">${items.join('')}</div>`;
  doc.body.appendChild(dlg);

  let closed = false;
  const finish = () => {
    if (closed) return false;
    closed = true;
    if (openPicker?.dlg === dlg) openPicker = null;
    if (typeof dlg.close === 'function' && dlg.hasAttribute('open')) {
      try { dlg.close(); } catch { /* ignore */ }
    }
    dlg.remove();
    return true;
  };

  const cancel = () => {
    if (!finish()) return;
    setSelectIndex(el, oldIndex);
    if (el.isConnected) focusEl(el);
  };

  const confirm = (nextIndex) => {
    if (!finish()) return;
    // Restore focus to `<select>` before dispatching `change` so page re-renders keep focus on it.
    if (el.isConnected) focusEl(el);
    setSelectIndex(el, nextIndex);
    if (nextIndex !== oldIndex) {
      fire(el, 'input');
      fire(el, 'change');
    }
  };

  const enabledOpts = () => [...dlg.querySelectorAll('.pad-select-opt:not(:disabled)')];

  const step = (delta) => {
    const opts = enabledOpts();
    if (!opts.length) return;
    let idx = opts.indexOf(doc.activeElement);
    if (idx < 0) idx = Math.max(0, opts.findIndex((b) => b.getAttribute('aria-selected') === 'true'));
    const next = Math.min(opts.length - 1, Math.max(0, idx + delta));
    focusEl(opts[next]);
  };

  dlg.addEventListener('click', (e) => {
    const opt = e.target.closest?.('.pad-select-opt:not(:disabled)');
    if (opt) {
      confirm(Number(opt.dataset.optIndex));
      return;
    }
    if (e.target === dlg) cancel();
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    cancel();
  });

  openPicker = { el, doc, dlg, oldIndex, confirm, cancel, step };
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');

  const start = dlg.querySelector(`.pad-select-opt[data-opt-index="${oldIndex}"]:not(:disabled)`) || enabledOpts()[0];
  if (start) focusEl(start);
}

function press() {
  if (openPicker) {
    if (!openPicker.dlg.isConnected) {
      openPicker = null;
    } else {
      const active = openPicker.doc.activeElement;
      const btn = active?.matches?.('.pad-select-opt:not(:disabled)') && openPicker.dlg.contains(active)
        ? active
        : openPicker.dlg.querySelector('.pad-select-opt[aria-selected="true"]:not(:disabled), .pad-select-opt:not(:disabled)');
      if (btn) openPicker.confirm(Number(btn.dataset.optIndex));
      else openPicker.cancel();
      return;
    }
  }
  const { doc } = root();
  const el = doc.activeElement;
  if (!el || !candidates(doc).list.includes(el)) return move(null);   // no control focused (the page area itself): as a first move
  if (el.matches('select')) return openSelectPicker(el);
  el.click();
}

function back() {
  if (openPicker) {
    openPicker.cancel();
    return;
  }
  const { doc, frame } = root();
  const dlg = doc.querySelector('dialog[open]');
  if (dlg) {
    const cancel = dlg.querySelector('[data-answer=""], [value="cancel"], .btn.quiet');
    if (cancel) cancel.click();
    else dlg.close('');
    return;
  }
  if (typeof hooks.cancelCountdown === 'function' && hooks.cancelCountdown()) return;
  if (frame) return leave(frame, null);   // out of the frame first; B again then goes Home
  const out = document.querySelector('#screen [data-pad-back]');   // a screen's own way out
  if (out && usable(out, document.body)) return out.click();
  if (typeof hooks.back === 'function') return hooks.back();
  const home = document.querySelector('#game-nav [data-home], #nav [data-home]');
  if (home && !home.hasAttribute('aria-current')) home.click();
}

function switchPage(step) {
  if (openPicker || root().doc.querySelector('dialog[open]')) return;
  if (typeof hooks.switchPage === 'function') return hooks.switchPage(step);
  const items = [...document.querySelectorAll('#game-nav [data-tab], #nav [data-page]')].filter((b) => b.getClientRects().length);
  const at = items.findIndex((b) => b.hasAttribute('aria-current'));
  const to = cycle(at, items.length, step);
  if (to >= 0 && to !== at) items[to].click();
}

/** The nearest box around `el` that scrolls up and down. */
function scroller(el) {
  for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
    const s = e.ownerDocument.defaultView.getComputedStyle(e);
    if (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight) return e;
  }
  return null;
}

function scroll(amount) {
  if (openPicker && openPicker.dlg.isConnected) {
    openPicker.dlg.querySelector('.pad-select-list')?.scrollBy({ top: amount * 22 });
    return;
  }
  const { doc, frame } = root();
  const dlg = doc.querySelector('dialog[open]');
  const target = (dlg ? dlg.querySelector('[data-pad-scroll]') || dlg : null)   // a long question or overlay scrolls itself
    || (frame ? scroller(doc.activeElement) || doc.scrollingElement : document.querySelector('#view, #screen .scroll'));
  target?.scrollBy({ top: amount * 22 });
}

/** Exports for automated controller walk tests (scripts/test-gamepad-nav.mjs). */
export const padMove = move;
export const padPress = press;
export const padBack = back;
export const padScroll = scroll;
export const isSelectPickerOpen = () => !!openPicker;

function setPadClass(doc, on) {
  doc.body?.classList.toggle('pad-nav', on);
  if (on) doc.body?.classList.remove('pointer-nav');
}

function setPadActive(on) {
  if (padActive === on) return;
  padActive = on;
  setPadClass(document, on);
  for (const frame of document.querySelectorAll('iframe[data-pad-frame]')) {
    const doc = frameDoc(frame);
    if (doc) setPadClass(doc, on);
  }
}

/** The mouse and touch inside a frame turn the pad's focus ring off there too (their events do not reach this window). */
function watch(doc) {
  if (watched.has(doc)) return;
  watched.add(doc);
  doc.addEventListener('pointerdown', () => setPadActive(false), true);
  doc.addEventListener('mousemove', (e) => { if (e.movementX || e.movementY) setPadActive(false); }, true);
}

/** A pad-state event from the launcher's own pad reader (pad.rs). */
export function feedNativePad(state) {
  native = nativePad(state);
  if (native) native.id = padNativeId(state);
}

/** pad.rs's name and vendor as a Gamepad-API-like id, so padFamily reads both the same way. */
const padNativeId = (state) => `${state.name ?? ''}${state.vendor != null ? ` (Vendor: ${state.vendor.toString(16).padStart(4, '0')})` : ''}`;

/** The pad to read this frame: the webview's first connected pad, else the launcher's own reader's. */
function currentPad() {
  const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
  return pads.find((p) => p && p.connected) || native;
}

/** A pad button's glyph, as the hints and the tab row show it, with the label of the pad in use (padLabel). `button` is a PAD_LABELS
 *  key; `cls`: 'round a' and the like (components.css .pad-glyph, coloured per family by body[data-pad]). */
export const padGlyph = (button, cls = '') =>
  `<span class="pad-glyph ${cls}" data-pad-btn="${button}" aria-hidden="true">${padLabel(family, button)}</span>`;

/** A pad of another family is in use: every glyph already drawn takes its labels (the glyphs are the shell's, main.js). */
function setFamily(next) {
  if (next === family) return;
  family = next;
  document.body.dataset.pad = family;
  for (const g of document.querySelectorAll('[data-pad-btn]')) g.textContent = padLabel(family, g.dataset.padBtn);
}

/** hooks: { switchGame(step), play() }: what LT/RT and Start do (main.js). */
export function startGamepadNav(opts = {}) {
  hooks = { ...hooks, ...opts };
  if (started) return;
  started = true;
  let prev = null;
  const rep = { dir: null, since: 0, last: 0 };

  watch(document);

  const tick = (now) => {
    requestAnimationFrame(tick);
    if (!document.hasFocus()) { prev = null; return; }   // true too while the focus is inside a frame of this window
    const pad = currentPad();
    if (!pad) { prev = null; return; }
    const cur = readPad(pad);
    const fresh = prev ? newlyDown(prev, cur) : [];   // the first frame only records what is held (a button held while the launcher opened)
    prev = cur;
    const used = cur.dir || cur.scroll || fresh.length;
    if (used) setPadActive(true);
    if (used) setFamily(padFamily(pad.id));   // the pad pressed last decides, as the game's own prompts do
    if (!padActive) return;
    if (repeatStep(rep, cur.dir, now)) move(cur.dir);
    for (const b of fresh) {
      if (b === BTN.A) press();
      else if (b === BTN.B) back();
      else if (b === BTN.Y) {
        const dlg = root().doc.querySelector('dialog[open]');
        if (!dlg || dlg.id === 'find-dialog') hooks.find?.();
      }
      else if (b === BTN.LB) switchPage(-1);
      else if (b === BTN.RB) switchPage(1);
      else if (b === BTN.LT && !root().doc.querySelector('dialog[open]')) hooks.switchGame(-1);
      else if (b === BTN.RT && !root().doc.querySelector('dialog[open]')) hooks.switchGame(1);
      else if (b === BTN.START && !root().doc.querySelector('dialog[open]')) hooks.play();
    }
    if (cur.scroll) scroll(cur.scroll);
  };
  requestAnimationFrame(tick);
}
