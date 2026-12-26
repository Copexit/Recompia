// Pure double-click and shifting-button guard logic (Node-runnable: no DOM or Tauri imports).
// Blocks clicks within 500 ms on any button whose action or position under the pointer just changed,
// or inside a dialog that just opened, while never swallowing or delaying a deliberate first click.

export const GUARD_MS = 500;
const MOVE_PX = 4;
const SAME_SPOT_PX = 28;
const STILL_PX = 4;

export function validRect(r) {
  return !!r && Number.isFinite(r.left) && Number.isFinite(r.top) && r.width > 0 && r.height > 0;
}

export function rectsDiffer(a, b, threshold = MOVE_PX) {
  if (!validRect(a) || !validRect(b)) return false;
  return Math.abs(a.left - b.left) > threshold
    || Math.abs(a.top - b.top) > threshold
    || Math.abs(a.right - b.right) > threshold
    || Math.abs(a.bottom - b.bottom) > threshold;
}

export function nearPoint(a, b, radius = SAME_SPOT_PX) {
  if (!a || !b) return false;
  return Math.hypot(a.x - b.x, a.y - b.y) <= radius;
}

/**
 * Stateful click-guard controller. Callers supply element tokens, action signatures, bounding rects,
 * optional pointer coordinates and monotonic timestamps (`now`).
 */
export function createClickGuard({ guardMs = GUARD_MS, moveThresholdPx = MOVE_PX, pointerRadiusPx = SAME_SPOT_PX } = {}) {
  const buttons = new WeakMap(); // el -> { sig, rect, changedAt, movedAt }
  const dialogs = new WeakMap(); // dlg -> { openedAt }
  let lastClick = null;          // { at, el, sig, rect, pt, isPointer }
  let hover = null;              // { at, el, sig, rect, pt }

  function ensureButton(el, sig, rect) {
    let rec = buttons.get(el);
    if (!rec) {
      rec = { sig, rect: validRect(rect) ? rect : null, changedAt: 0, movedAt: 0 };
      buttons.set(el, rec);
    }
    return rec;
  }

  function noteDialogOpen(dlg, now) {
    if (!dlg || typeof dlg !== 'object') return;
    dialogs.set(dlg, { openedAt: now });
  }

  /** `fixed`: the button always does the same, so seeing it for the first time while it is redrawn is not a new action. */
  function noteButtonMutation(el, sig, rect, now, fixed = false) {
    if (!el || typeof el !== 'object') return;
    const prev = buttons.get(el);
    if (!prev) {
      buttons.set(el, { sig, rect: validRect(rect) ? rect : null, changedAt: fixed ? 0 : now, movedAt: 0 });
      return;
    }
    if (prev.sig !== sig) {
      prev.sig = sig;
      prev.changedAt = now;
    }
    if (validRect(rect)) {
      if (prev.rect && rectsDiffer(rect, prev.rect, moveThresholdPx)) {
        prev.movedAt = now;
      }
      prev.rect = rect;
    }
  }

  function notePointerMove(el, sig, rect, pt, now) {
    if (!el || typeof el !== 'object') {
      hover = pt ? { at: now, el: null, sig: '', rect: null, pt } : null;
      return;
    }
    const rec = ensureButton(el, sig, rect);
    if (hover && hover.el && hover.el !== el && nearPoint(pt, hover.pt, STILL_PX)) {
      rec.movedAt = now;
    } else if (hover && hover.el === el) {
      if (hover.sig !== sig) {
        rec.sig = sig;
        rec.changedAt = now;
      }
      if (validRect(rect) && validRect(hover.rect) && rectsDiffer(rect, hover.rect, moveThresholdPx)) {
        rec.movedAt = now;
      }
    }
    if (validRect(rect)) rec.rect = rect;
    hover = { at: now, el, sig, rect: validRect(rect) ? rect : null, pt };
  }

  /**
   * Evaluates a click/activation on `el`. Returns `{ block, reason }`.
   * Never delays a deliberate first click; blocks accidental rapid clicks when the target's action
   * or position under the pointer changed less than `guardMs` ago, or inside a dialog opened < `guardMs` ago.
   */
  function checkClick({ el, sig, rect = null, pt = null, dialog = null, isPointer = false, now }) {
    if (!el || typeof el !== 'object') return { block: false, reason: '' };

    // 1. Click inside a dialog that just opened under the pointer / focus
    if (dialog && typeof dialog === 'object') {
      const dlgRec = dialogs.get(dialog);
      if (dlgRec && (now - dlgRec.openedAt) < guardMs) {
        return { block: true, reason: 'dialog-opened' };
      }
    }

    const rec = ensureButton(el, sig, rect);

    // 2. Button action/label changed < guardMs ago (including changed right before this click)
    if (rec.sig !== sig) {
      rec.sig = sig;
      rec.changedAt = now;
      return { block: true, reason: 'action-changed' };
    }
    if (rec.changedAt > 0 && (now - rec.changedAt) < guardMs) {
      return { block: true, reason: 'action-changed' };
    }

    // 3. Button position under pointer changed < guardMs ago
    if (rec.movedAt > 0 && (now - rec.movedAt) < guardMs) {
      return { block: true, reason: 'position-changed' };
    }
    if (isPointer && pt && hover && nearPoint(pt, hover.pt, STILL_PX)) {
      if (hover.el && hover.el !== el) {
        rec.movedAt = now;
        return { block: true, reason: 'position-changed' };
      }
      if (hover.el === el && validRect(rect) && validRect(hover.rect) && rectsDiffer(rect, hover.rect, moveThresholdPx)) {
        rec.movedAt = now;
        rec.rect = rect;
        return { block: true, reason: 'position-changed' };
      }
    }

    // 4. Rapid follow-up click (< guardMs after previous click) where the target, its action, or its position changed
    if (lastClick && (now - lastClick.at) < guardMs) {
      if (isPointer && pt && lastClick.isPointer && nearPoint(pt, lastClick.pt, pointerRadiusPx)) {
        if (el !== lastClick.el || sig !== lastClick.sig || rectsDiffer(rect, lastClick.rect, moveThresholdPx)) {
          return { block: true, reason: 'double-click-changed' };
        }
      } else if (!isPointer && !lastClick.isPointer) {
        if (el !== lastClick.el || sig !== lastClick.sig) {
          return { block: true, reason: 'repeat-changed' };
        }
      }
    }

    // Allowed: record this activation so any immediate post-click change/shift is guarded.
    if (validRect(rect)) rec.rect = rect;
    lastClick = { at: now, el, sig, rect: validRect(rect) ? rect : null, pt, isPointer };
    return { block: false, reason: '' };
  }

  function reset() {
    lastClick = null;
    hover = null;
  }

  return {
    noteDialogOpen,
    noteButtonMutation,
    notePointerMove,
    checkClick,
    reset,
  };
}
