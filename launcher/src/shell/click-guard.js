// One shared capture-phase click guard for the entire launcher shell (mouse, touch, keyboard and controller).
// Suppresses clicks on buttons whose action or position under the pointer changed less than 500 ms ago,
// and suppresses key-repeat Enter/Space activations and clicks inside a dialog that just opened.
import { GUARD_MS, createClickGuard } from '../click-guard-model.js';

const BTN_SELECTOR = 'button, [role="button"], [role="switch"]';
const SIG_ATTRS = [
  'id',
  'role',
  'data-card-play',
  'data-card-update',
  'data-ctl-primary',
  'data-ctl-secondary',
  'data-setup-act',
  'data-answer',
  'data-seg',
  'data-value',
  'data-ov',
  'data-game-act',
  'data-tab',
  'data-top-game',
  'data-open-game',
  'aria-label',
];

export function buttonSignature(el) {
  if (!el || el.nodeType !== 1) return '';
  // A game's tab always opens that game, whatever its status says, and a running percentage is not a new action:
  // neither may make a click look accidental, or the tab ignores clicks while a setup or an update runs.
  const game = el.getAttribute?.('data-top-game');
  if (game) return `top-game|${game}`;
  const attrs = SIG_ATTRS.map((k) => el.getAttribute?.(k) ?? '').join('|');
  const label = (el.textContent || '').replace(/\s+/g, ' ').trim();
  return `${el.tagName}|${attrs}|${label}`.replace(/\d+(?:[.,]\d+)?\s*%/g, '%');
}

function readRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

/**
 * Installs the shared click guard on `doc` (defaults to `document`).
 * Returns a `{ dispose, guard }` handle.
 */
export function installClickGuard({
  doc = typeof document !== 'undefined' ? document : null,
  clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  guardMs = GUARD_MS,
} = {}) {
  if (!doc) return { dispose() {}, guard: null };
  const guard = createClickGuard({ guardMs });

  let lastPointerDown = null; // { at, pt, pointerType }

  const onPointerMove = (e) => {
    const pt = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    const btn = e.target?.closest?.(BTN_SELECTOR) || null;
    guard.notePointerMove(btn, btn ? buttonSignature(btn) : '', btn ? readRect(btn) : null, pt, clock());
  };

  const onPointerDown = (e) => {
    const pt = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
    lastPointerDown = { at: clock(), pt, pointerType: e.pointerType || 'mouse' };
  };

  const onKeyDown = (e) => {
    if (!e.repeat) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target?.closest?.(BTN_SELECTOR);
    if (target) {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      e.stopPropagation();
    }
  };

  const onClick = (e) => {
    const btn = e.target?.closest?.(BTN_SELECTOR);
    if (!btn || btn.disabled) return;
    const now = clock();
    const hasCoords = typeof e.clientX === 'number' && typeof e.clientY === 'number' && (e.clientX !== 0 || e.clientY !== 0);
    const isPointer = (typeof e.detail === 'number' && e.detail > 0)
      || (hasCoords && lastPointerDown && (now - lastPointerDown.at) < 400);
    const pt = isPointer
      ? (hasCoords ? { x: e.clientX, y: e.clientY } : lastPointerDown?.pt || null)
      : null;
    const dlg = btn.closest?.('dialog[open]') || null;
    const res = guard.checkClick({
      el: btn,
      sig: buttonSignature(btn),
      rect: readRect(btn),
      pt,
      dialog: dlg,
      isPointer: !!isPointer,
      now,
    });
    if (res.block) {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      e.stopPropagation();
    }
  };

  let observer = null;
  if (typeof MutationObserver !== 'undefined' && doc.body) {
    observer = new MutationObserver((records) => {
      const now = clock();
      const seenButtons = new Set();
      for (const rec of records) {
        if (rec.type === 'attributes' && rec.attributeName === 'open') {
          if (rec.target?.tagName === 'DIALOG' && rec.target.hasAttribute('open')) {
            guard.noteDialogOpen(rec.target, now);
          }
          continue;
        }
        if (rec.type === 'childList') {
          for (const node of rec.addedNodes) {
            if (node?.nodeType !== 1) continue;
            if (node.tagName === 'DIALOG') {
              guard.noteDialogOpen(node, now);
            } else if (typeof node.querySelectorAll === 'function') {
              for (const d of node.querySelectorAll('dialog[open]')) guard.noteDialogOpen(d, now);
            }
          }
        }
        const hostBtn = rec.target?.nodeType === 1
          ? rec.target.closest?.(BTN_SELECTOR)
          : rec.target?.parentElement?.closest?.(BTN_SELECTOR);
        if (hostBtn && !seenButtons.has(hostBtn)) {
          seenButtons.add(hostBtn);
          guard.noteButtonMutation(hostBtn, buttonSignature(hostBtn), readRect(hostBtn), now, !!hostBtn.getAttribute?.('data-top-game'));
        }
      }
    });
    observer.observe(doc.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['open', 'aria-label', 'data-card-play', 'data-setup-act', 'data-ov', 'data-game-act'],
    });
  }

  doc.addEventListener('pointermove', onPointerMove, true);
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('click', onClick, true);

  return {
    guard,
    dispose() {
      observer?.disconnect();
      doc.removeEventListener('pointermove', onPointerMove, true);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('click', onClick, true);
    },
  };
}
