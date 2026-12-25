// Recompia Save Editor sub-page: embeds PokoHex (GPL-3.0, github.com/berichan/PokoHex) in a Marquee-styled iframe.
// Handles "built without the editor", first-time game data preparation, unsaved changes indicator, Discard,
// Write to the game (with before-edit backup first via Rust saveedit.rs), and leaving with unsaved changes.
import '../style/saves.css';
import { convertFileSrc } from '@tauri-apps/api/core';
import { emit as tauriEmit } from '@tauri-apps/api/event';
import frameCss from '../style/saves-editor-frame.css?inline';
import fontCss from '@fontsource-variable/instrument-sans/wdth.css?url';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import {
  activeProfileName, isGameBusy, isPokoHexHtml, parseEditorFrameState, preparePercent,
} from '../saves-model.js';
import { button, confirm, errCode, errText, esc, problem, progress, toast } from '../ui/index.js';

const SAVE_CHANGED = 'save_changed';

const FRAME = 'pokohex/index.html';
const TOKENS = [...new Set([...frameCss.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];

/** Injects Instrument Sans and the Marquee stylesheet into PokoHex's iframe and copies launcher tokens. */
function dress(frame) {
  let doc;
  try { doc = frame.contentDocument; } catch { return; }
  if (!doc?.head) return;
  if (!doc.getElementById('launcher-look')) {
    const font = doc.createElement('link');
    font.rel = 'stylesheet';
    font.href = new URL(fontCss, location.href).href;
    const style = doc.createElement('style');
    style.id = 'launcher-look';
    style.textContent = frameCss;
    doc.head.append(font, style);
  }
  const from = getComputedStyle(document.documentElement);
  for (const name of TOKENS) {
    const val = from.getPropertyValue(name);
    if (val) doc.documentElement.style.setProperty(name, val);
  }
}

/** Rejections shown in PokoHex's error bar use the launcher's translated message. */
const asError = (e) => new Error(errText(e));

/** Where PokoHex fetches extracted game data (names, tables, sprites). */
function gameDataUrl() {
  try {
    return convertFileSrc('', 'pokohex-data');
  } catch {
    return 'pokohex-data://localhost/';
  }
}

async function isEditorBundled() {
  try {
    const r = await fetch(FRAME);
    if (!r.ok) return false;
    return isPokoHexHtml(await r.text());
  } catch {
    return false;
  }
}

export async function render(el, ctx) {
  let gone = false;
  let themeObserver = null;
  let frameObserver = null;
  let dirtyFlag = null;   // explicit boolean from pokohex.setDirty when hooked, else null (DOM-inferred)
  let editorState = { loaded: false, dirty: false, busy: false };
  let openedFingerprint = '';
  let saveChangedOnDisk = false;
  let lastReportedDirty = false;
  let gameBusy = isGameBusy(ctx?.state ?? store.state);
  let profileName = '';
  let activeHost = null;
  let restoreConfirm = null;

  const reportDirty = (dirty) => {
    const next = Boolean(dirty);
    if (next === lastReportedDirty) return;
    lastReportedDirty = next;
    Promise.resolve(tauriEmit('editor-dirty', { dirty: next })).catch(() => {});
  };

  const clearConfirmBypass = () => {
    if (!restoreConfirm) return;
    const fn = restoreConfirm;
    restoreConfirm = null;
    fn();
  };

  const onBeforeUnload = (e) => {
    if (!editorState.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  };

  const leaveGuard = async () => {
    if (!editorState.dirty) return true;
    return confirm({
      title: t('Leave without saving?'),
      body: t('You have unsaved changes in the save editor. Leaving now will discard them. Your save on disk has not been changed.'),
      ok: t('Leave'),
      cancel: t('Cancel'),
      danger: true,
      focusCancel: true,
    });
  };

  const playGuard = async (opts = {}) => {
    if (!editorState.dirty) return true;
    if (opts.automatic) return false;
    return confirm({
      title: t('Play with unsaved save edits?'),
      body: t('You have unsaved changes in the save editor. Starting the game will not include them, and saving in the game will make them out of date.'),
      ok: t('Play anyway'),
      cancel: t('Cancel'),
      danger: true,
      focusCancel: true,
    });
  };

  const cleanup = () => {
    gone = true;
    reportDirty(false);
    clearConfirmBypass();
    themeObserver?.disconnect();
    frameObserver?.disconnect();
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (activeHost && window.pokohexHost === activeHost) delete window.pokohexHost;
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', onBeforeUnload);
  }
  ctx?.beforeLeave?.(leaveGuard);
  ctx?.beforePlay?.(playGuard);

  // Load active profile name in parallel so the heading names whose save is being edited
  api.profilesList().then((p) => {
    if (gone) return;
    profileName = activeProfileName(p);
    updateTitle();
  }).catch(() => {});

  function updateTitle() {
    const titleEl = el.querySelector('#ed-title');
    if (titleEl) {
      titleEl.textContent = profileName ? t('Edit save: {name}', { name: profileName }) : t('Save Editor');
    }
  }

  function syncToolbar() {
    reportDirty(editorState.dirty);
    const warnEl = el.querySelector('#ed-busy-warn');
    if (warnEl) {
      warnEl.hidden = !gameBusy;
    }
    const changedEl = el.querySelector('#ed-changed-warn');
    if (changedEl) {
      changedEl.hidden = !saveChangedOnDisk;
    }
    const reloadBtn = el.querySelector('#ed-reload-save');
    if (reloadBtn) {
      const off = editorState.busy || gameBusy;
      const why = gameBusy ? t('The game must be closed.') : editorState.busy ? t('One moment') : '';
      reloadBtn.disabled = off;
      reloadBtn.title = off ? why : '';
    }
    const statusEl = el.querySelector('#ed-status');
    if (statusEl) {
      const text = editorState.dirty
        ? t('Unsaved changes')
        : editorState.loaded
          ? t('No pending changes')
          : '';
      if (statusEl.textContent !== text) statusEl.textContent = text;
      statusEl.classList.toggle('dirty', editorState.dirty);
    }
    const discardBtn = el.querySelector('#ed-discard');
    if (discardBtn) {
      const off = !editorState.dirty || editorState.busy || !editorState.loaded;
      const why = !editorState.loaded
        ? t('Load a save in the editor first.')
        : editorState.busy
          ? t('One moment')
          : !editorState.dirty
            ? t('No pending changes')
            : '';
      discardBtn.disabled = off;
      discardBtn.title = off ? why : '';
    }
    const writeBtn = el.querySelector('#ed-write');
    if (writeBtn) {
      const off = !editorState.loaded || editorState.busy || gameBusy;
      const why = gameBusy
        ? t('The game must be closed.')
        : editorState.busy
          ? t('One moment')
          : !editorState.loaded
            ? t('Load a save in the editor first.')
            : '';
      writeBtn.disabled = off;
      writeBtn.title = off ? why : '';
    }
  }

  function readFrameState(frame) {
    let doc;
    try { doc = frame?.contentDocument; } catch { return; }
    if (!doc?.body) return;
    const statusText = doc.querySelector('.statusbar span:last-child')?.textContent ?? '';
    const hostButtons = doc.querySelectorAll('.menubar .host-button');
    const writeBtn = hostButtons[1] ?? null;
    const writeDisabled = writeBtn ? writeBtn.disabled : true;
    const main = doc.querySelector('main.application');
    const busy = main?.getAttribute('aria-busy') === 'true';
    editorState = parseEditorFrameState({ dirtyFlag, statusText, writeDisabled, busy });
    syncToolbar();
  }

  function hookDirtyApi(frame) {
    let win;
    try { win = frame?.contentWindow; } catch { return; }
    const pk = win?.pokohex;
    if (!pk || pk.__launcherHooked) return;
    pk.__launcherHooked = true;
    let current = Boolean(pk.dirty);
    Object.defineProperty(pk, 'dirty', {
      configurable: true,
      enumerable: true,
      get() { return current; },
      set(v) {
        current = Boolean(v);
        dirtyFlag = current;
        readFrameState(frame);
      },
    });
    if (current) {
      dirtyFlag = true;
      readFrameState(frame);
    }
  }

  function triggerHostButton(frame, index, { bypassConfirm = false } = {}) {
    let doc;
    let win;
    try {
      doc = frame?.contentDocument;
      win = frame?.contentWindow;
    } catch { return false; }
    const btns = doc?.querySelectorAll('.menubar .host-button') ?? [];
    const target = btns[index];
    if (!target || target.disabled) return false;
    if (bypassConfirm && win && typeof win.confirm === 'function') {
      clearConfirmBypass();
      // Blazor checks `confirm instanceof iframeWindow.Function` and CSP forbids eval/new Function,
      // so replace confirm only with a function owned by the iframe's own realm that always returns true.
      const frameTrue = typeof win.Boolean === 'function'
        ? win.Boolean.bind(null, true)
        : typeof win.pokohex?.host?.available === 'function'
          ? win.pokohex.host.available
          : null;
      if (frameTrue) {
        const hasOwn = Object.prototype.hasOwnProperty.call(win, 'confirm');
        const origConfirm = win.confirm;
        const timer = setTimeout(clearConfirmBypass, 2000);
        restoreConfirm = () => {
          clearTimeout(timer);
          try {
            if (win.confirm === frameTrue) {
              if (hasOwn) win.confirm = origConfirm;
              else delete win.confirm;
            }
          } catch { /* frame navigated away */ }
        };
        win.confirm = frameTrue;
      }
    }
    target.click();
    return true;
  }

  const bundled = await isEditorBundled();
  if (gone) return cleanup;
  if (!bundled) {
    el.innerHTML = `<div class="one">
      ${problem({
        tone: 'info',
        title: t('Save Editor'),
        body: t('This launcher was built without the save editor. Build it with scripts/build-pokohex.sh, then build the launcher again.'),
        cls: 'saves-banner',
      })}
    </div>`;
    return cleanup;
  }

  const hostBridge = {
    name: 'Game',
    gameData: null,
    opened: [],
    bags() {
      return hostBridge.opened;
    },
    async read() {
      clearConfirmBypass();
      try {
        const r = await api.saveEditRead();
        hostBridge.opened = r.bags ?? [];
        openedFingerprint = r.fingerprint ?? '';
        saveChangedOnDisk = false;
        dirtyFlag = false;
        editorState = { loaded: true, dirty: false, busy: false };
        syncToolbar();
        return r.files;
      } catch (e) {
        throw asError(e);
      }
    },
    async write(files) {
      let written;
      try {
        written = await api.saveEditWrite({ files, fingerprint: openedFingerprint });
      } catch (e) {
        if (errCode(e) === SAVE_CHANGED) {
          saveChangedOnDisk = true;
          syncToolbar();
        }
        throw asError(e);
      }
      if (written?.fingerprint) openedFingerprint = written.fingerprint;
      saveChangedOnDisk = false;
      dirtyFlag = false;
      editorState = { loaded: true, dirty: false, busy: false };
      syncToolbar();
      toast(t('The edited save is written. The save as it was is kept in Saves > Backups.'), 'ok');
      return t('Written to the game. A backup was made first.');
    },
  };

  function showEditor() {
    if (gone) return;
    hostBridge.gameData = gameDataUrl();
    hostBridge.opened = [];
    activeHost = hostBridge;
    window.pokohexHost = hostBridge;

    el.innerHTML = `<div class="ed-root">
      ${problem({
        tone: 'warn',
        role: 'alert',
        id: 'ed-busy-warn',
        hidden: !gameBusy,
        title: t('The game must be closed.'),
        body: t('The game is running. Close it first, then edit the save.'),
      })}
      ${problem({
        tone: 'warn',
        role: 'alert',
        id: 'ed-changed-warn',
        hidden: !saveChangedOnDisk,
        title: t('Your save changed on disk'),
        body: t('Another change was saved since you opened this save. Nothing was written so your newer progress is kept.'),
        actions: button(t('Reload save'), { variant: 'sm', icon: 'refresh-cw', id: 'ed-reload-save' }),
      })}
      <div class="ed-tools">
        <span class="ed-title" id="ed-title">${esc(profileName ? t('Edit save: {name}', { name: profileName }) : t('Save Editor'))}</span>
        <span class="sp"></span>
        <span class="ed-status" id="ed-status" role="status"></span>
        ${button(t('Discard'), { variant: 'sm', id: 'ed-discard', disabled: true, reason: t('Load a save in the editor first.') })}
        ${button(t('Write to the game'), { variant: 'primary', icon: 'save', id: 'ed-write', disabled: true, reason: t('Load a save in the editor first.') })}
      </div>
      <div class="ed-frame-wrap">
        <iframe class="ed-frame" data-pad-frame src="${FRAME}" title="${esc(t('Save Editor'))}"></iframe>
      </div>
      <p class="ed-foot">${esc(t('A backup is made first. The game must be closed.'))}</p>
    </div>`;

    const frame = el.querySelector('iframe');
    const wireFrame = () => {
      if (gone) return;
      dress(frame);
      hookDirtyApi(frame);
      readFrameState(frame);
      frameObserver?.disconnect();
      try {
        if (frame.contentDocument?.body) {
          frameObserver = new MutationObserver(() => {
            hookDirtyApi(frame);
            readFrameState(frame);
          });
          frameObserver.observe(frame.contentDocument.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['disabled', 'aria-busy', 'class'],
          });
        }
      } catch { /* cross-origin not possible for same-origin frame */ }
    };
    frame.addEventListener('load', wireFrame);

    themeObserver?.disconnect();
    themeObserver = new MutationObserver(() => dress(frame));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

    el.querySelector('#ed-discard')?.addEventListener('click', async () => {
      if (!editorState.dirty || editorState.busy) return;
      const yes = await confirm({
        title: t('Discard changes to the opened save?'),
        body: t('Your unsaved edits in the editor will be lost. Your save on disk has not been changed.'),
        ok: t('Discard'),
        danger: true,
        focusCancel: true,
      });
      if (!yes || gone) return;
      triggerHostButton(frame, 0, { bypassConfirm: true });
    });

    el.querySelector('#ed-reload-save')?.addEventListener('click', async () => {
      if (editorState.busy || gameBusy) return;
      if (editorState.dirty) {
        const yes = await confirm({
          title: t('Reload the latest save?'),
          body: t('Your unsaved edits in the editor will be lost. The latest save on disk will be loaded.'),
          ok: t('Reload save'),
          danger: true,
          focusCancel: true,
        });
        if (!yes || gone) return;
      }
      triggerHostButton(frame, 0, { bypassConfirm: true });
    });

    el.querySelector('#ed-write')?.addEventListener('click', async () => {
      if (!editorState.loaded || editorState.busy || gameBusy) return;
      const yes = await confirm({
        title: t('Write to the game?'),
        body: t('Your current save is backed up first as "Before a save edit", then replaced with your edited save. The game must be closed.'),
        ok: t('Write to the game'),
        focusCancel: true,
      });
      if (!yes || gone) return;
      triggerHostButton(frame, 1);
    });

    syncToolbar();
  }

  function updatePrepProgress(data) {
    const bar = el.querySelector('#saveedit-bar');
    if (!bar) return;
    const pct = preparePercent(data);
    const fill = bar.querySelector('i');
    if (pct == null) {
      bar.setAttribute('data-indeterminate', '');
      bar.removeAttribute('aria-valuenow');
    } else {
      bar.removeAttribute('data-indeterminate');
      bar.setAttribute('aria-valuenow', String(pct));
      if (fill) fill.style.width = `${pct}%`;
    }
    const pctEl = el.querySelector('#saveedit-pct');
    if (pctEl) pctEl.textContent = pct == null ? '…' : `${pct}%`;
  }

  ctx?.on?.((s, why) => {
    const nextBusy = isGameBusy(s);
    if (nextBusy !== gameBusy) {
      gameBusy = nextBusy;
      syncToolbar();
    }
    if (why === 'saveedit' && s.saveEditData) {
      updatePrepProgress(s.saveEditData);
    }
  });

  async function prepare() {
    if (gone) return;
    el.innerHTML = `<div class="one">
      <section class="task-block">
        <h2>${esc(t('Save Editor'))}</h2>
        <p class="task-pc num" id="saveedit-pct">…</p>
        ${progress(null, { label: t('Save Editor'), id: 'saveedit-bar' })}
        <p class="task-msg">${esc(t("Making the editor's names and pictures from your game files. This happens once."))}</p>
      </section>
    </div>`;
    try {
      await api.saveEditPrepare();
    } catch (e) {
      if (gone) return;
      el.innerHTML = `<div class="one">
        ${problem({
          tone: 'danger',
          icon: 'circle-x',
          title: t('Save Editor'),
          body: errText(e),
          cls: 'saves-banner',
          actions: button(t('Try again'), { icon: 'refresh-cw', id: 'saveedit-retry' }),
        })}
      </div>`;
      el.querySelector('#saveedit-retry')?.addEventListener('click', prepare);
      return;
    }
    if (!gone) showEditor();
  }

  try {
    if (await api.saveEditDataReady()) showEditor();
    else await prepare();
  } catch (e) {
    if (!gone) {
      el.innerHTML = `<div class="one">
        ${problem({
          tone: 'danger',
          icon: 'circle-x',
          title: t('Save Editor'),
          body: errText(e),
          cls: 'saves-banner',
        })}
      </div>`;
    }
  }

  return cleanup;
}
