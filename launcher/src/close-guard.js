// Close-window confirmation when setup, shader packing, downloads/updates, a hosted world, a running game, or unsaved save edits are active.
// Rust (src-tauri/src/window.rs) holds CloseRequested, emits "close-requested" { id, reasons }, waits briefly
// for "close-ack" { id } (closing automatically if the page is dead/unloaded), then waits for "close-answer" { id, close }.
import { emit as tauriEmit, listen as tauriListen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { t } from './i18n.js';
import { confirm as uiConfirm, esc } from './ui/index.js';

const REASON_TEXT = {
  setup: () => t('Setup stops and continues next time.'),
  world: () => t('Your world closes for everyone.'),
  storage: () => t('Shader packing stops and continues next time.'),
  update: () => t('The update stops and can be started again next time.'),
  download: () => t('The download stops.'),
  game: () => t('Backups while you play and crash reports stop. The game keeps running.'),
  editor: () => t('Unsaved changes in the save editor will be lost.'),
};

function defaultMinimize() {
  try {
    return getCurrentWindow().minimize();
  } catch {
    return Promise.resolve();
  }
}

/** Builds the close-confirmation dialog copy for the active Rust reasons. */
export function closePrompt(reasons = [], { finishing = false } = {}) {
  // the game has ended and only its backup and shaders are left: seconds, after which Rust closes the window without an answer
  if (finishing && reasons.length === 1 && reasons[0] === 'game') {
    return {
      title: t('Finishing up'),
      lines: [t('Your save is being backed up. Dittobyte closes by itself when that is done.')],
      ok: t('Close anyway'),
      cancel: t('Keep open'),
      minimise: '',
    };
  }
  const seen = new Set();
  const lines = [];
  for (const r of reasons) {
    if (seen.has(r)) continue;
    seen.add(r);
    const fn = REASON_TEXT[r];
    if (fn) lines.push(fn());
  }
  if (!lines.length) lines.push(t('Work in progress will stop.'));
  return {
    title: t('Close Dittobyte?'),
    lines,
    ok: t('Close anyway'),
    cancel: t('Keep open'),
    minimise: seen.has('game') ? t('Minimise') : '',
  };
}

/**
 * Listens for Rust's "close-requested" event, immediately acknowledges it so Rust knows the page is responsive,
 * asks once with "Keep open" as the default, and replies with "close-answer". Rust closes the window by itself when the work the
 * question is about ends before it is answered.
 */
export function startCloseGuard({ listen = tauriListen, emit = tauriEmit, confirm = uiConfirm, minimize = defaultMinimize, finishing = () => false } = {}) {
  let asking = false;
  let currentId = 0;

  const send = (event, payload) => Promise.resolve(emit(event, payload)).catch(() => {});

  return listen('close-requested', async (ev) => {
    const payload = ev?.payload ?? {};
    const id = Number(payload.id) || 0;
    const reasons = Array.isArray(payload.reasons) ? payload.reasons : [];
    currentId = id;

    // Acknowledge immediately so Rust does not time out while the player reads the dialog.
    await send('close-ack', { id });

    // Ask once: if the close dialog is already open, keep it open rather than stacking a second one.
    if (asking) return;
    asking = true;

    let shouldClose = false;
    let shouldMinimize = false;
    try {
      const p = closePrompt(reasons, { finishing: finishing() });
      shouldClose = await confirm({
        title: p.title,
        body: p.lines.length === 1 ? p.lines[0] : '',
        html: p.lines.length > 1 ? p.lines.map((line) => `<p>${esc(line)}</p>`).join('') : '',
        ok: p.ok,
        cancel: p.cancel,
        extra: p.minimise ? { label: p.minimise, onClick: () => { shouldMinimize = true; } } : null,
        danger: true,
        focusCancel: true,
      });
    } finally {
      const replyId = currentId;
      asking = false;
      await send('close-answer', { id: replyId, close: !!shouldClose });
      if (!shouldClose && shouldMinimize) {
        await Promise.resolve(minimize()).catch(() => {});
      }
    }
  });
}
