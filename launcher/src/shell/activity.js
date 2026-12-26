// Activity panel: live running tasks across all games (with Pause/Cancel) and everything that ended
// since the launcher started (with time, result and its one matching action button).
// Reads existing store events only (no second source of truth); opening never removes Overview failures.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { getGames } from '../games/index.js';
import { store } from '../store.js';
import { crestStore } from '../crest-store.js';
import { coopStore } from '../pages/world-state.js';
import { createActivityTracker, deriveRunningTasks, formatActivityTime } from '../activity-model.js';
import { button, errText, esc, icon, metaJoin, patchHtml, progress, toast } from '../ui/index.js';

const TONE_ICON = {
  ok: 'circle-check',
  error: 'circle-x',
  warn: 'triangle-alert',
  info: 'info',
};

export function mountActivity(router, { onBadge, onBeforeOpen } = {}) {
  const tracker = createActivityTracker({ games: getGames });

  const dlg = document.createElement('dialog');
  dlg.id = 'activity-dialog';
  dlg.className = 'dlg act-dlg';
  dlg.setAttribute('aria-label', t('Activity'));
  dlg.innerHTML = `
    <div class="act-head">
      <h2>${esc(t('Activity'))}</h2>
      <button type="button" id="act-close" class="ib quiet" data-answer="" aria-label="${esc(t('Close'))}" title="${esc(t('Close'))}">${icon('x')}</button>
    </div>
    <div class="act-body scroll" id="act-body" data-pad-scroll>
      <div id="act-running"></div>
      <div id="act-ended"></div>
    </div>`;
  document.body.appendChild(dlg);

  const runningEl = dlg.querySelector('#act-running');
  const endedEl = dlg.querySelector('#act-ended');

  let prevFocus = null;
  let restoreFocusOnClose = true;

  function isOpen() {
    return !!(dlg.open || dlg.hasAttribute('open'));
  }

  function renderRunningHtml(tasks) {
    if (!tasks.length) return '';
    const rows = tasks.map((tk) => {
      const cancelBtn = tk.cancel
        ? button(tk.cancel.label, {
            variant: 'sm',
            icon: tk.cancel.icon,
            attrs: { 'data-act-cancel': tk.cancel.id, 'data-focus-key': `act-cancel:${tk.id}` },
          })
        : '';
      return `<div class="act-task" data-task-id="${esc(tk.id)}">
        <div class="act-task-top">
          <button type="button" class="act-task-go" data-focus-key="act-open:${esc(tk.id)}" data-act-open-game="${esc(tk.open.gameId)}" data-act-open-tab="${esc(tk.open.tab || 'overview')}" data-act-open-row="${esc(tk.open.params?.row || '')}" data-act-open-mode="${esc(tk.open.mode || '')}">
            <span class="act-task-title">${esc(tk.label)}</span>
            <span class="act-task-meta">${metaJoin([tk.gameName, tk.short])}</span>
          </button>
          ${cancelBtn}
        </div>
        ${tk.detail ? `<p class="act-detail cut" title="${esc(tk.detail)}">${esc(tk.detail)}</p>` : ''}
        ${tk.steady ? '' : progress(tk.pct, { label: `${tk.gameName}: ${tk.label}` })}
      </div>`;
    }).join('');
    return `<section class="act-sec">
      <h3>${esc(t('Running'))}</h3>
      <div class="act-list">${rows}</div>
    </section>`;
  }

  function renderEndedHtml(items, hasRunning) {
    if (!items.length) {
      if (hasRunning) return '';
      return `<p class="act-empty">${esc(t('Nothing has run yet. Setup, updates, backups and crashes appear here.'))}</p>`;
    }
    const rows = items.map((it) => {
      const ic = TONE_ICON[it.tone] || 'info';
      const timeStr = formatActivityTime(it.at);
      const metaParts = [it.gameName, timeStr].filter(Boolean);
      const actBtn = it.action
        ? button(it.action.label, {
            variant: 'sm',
            icon: it.action.icon || '',
            attrs: { 'data-act-run': it.id, 'data-focus-key': `act-run:${it.id}` },
          })
        : '';
      return `<div class="act-item tone-${esc(it.tone)}" data-act-id="${esc(it.id)}">
        <span class="act-item-ic" aria-hidden="true">${icon(ic)}</span>
        <div class="act-item-tx">
          <span class="act-item-title">${esc(it.title)}</span>
          ${metaParts.length ? `<span class="act-item-meta num">${metaJoin(metaParts)}</span>` : ''}
          ${it.detail ? `<span class="act-detail cut" title="${esc(it.detail)}">${esc(it.detail)}</span>` : ''}
        </div>
        ${actBtn ? `<div class="act-item-act">${actBtn}</div>` : ''}
      </div>`;
    }).join('');
    return `<section class="act-sec">
      <h3>${esc(t('Recent'))}</h3>
      <div class="act-list">${rows}</div>
    </section>`;
  }

  function syncPanel() {
    const running = deriveRunningTasks(store.state, getGames());
    const items = tracker.items;
    patchHtml(runningEl, renderRunningHtml(running), { fallback: '#act-close' });
    patchHtml(endedEl, renderEndedHtml(items, running.length > 0), { fallback: '#act-close' });
  }

  function syncBadge() {
    const open = isOpen();
    if (open) tracker.markSeen();
    onBadge?.(tracker.badge(store.state), { open });
  }

  function onStoreUpdate(state) {
    tracker.observe(state);
    if (isOpen()) {
      tracker.markSeen();
      syncPanel();
    }
    syncBadge();
  }

  const offStore = store.subscribe(onStoreUpdate);
  tracker.observe(store.state);
  syncBadge();

  const playCtx = {
    openGame: (id, opts = {}) => router.openGame(id, opts),
    openTab: (tabId, params = {}) => router.openTab(tabId, params),
    openSubpage: (subId, params = {}) => router.openSubpage(subId, params),
  };

  function runCancel(id) {
    switch (id) {
      case 'stop-world': return coopStore.stopServer();
      case 'pause-setup': return store.pauseSetup();
      case 'cancel-update': return store.cancelUpdate();
      case 'cancel-unpack': return store.cancelUnpack().catch((e) => toast(errText(e), 'error'));
      case 'cancel-repack': return store.cancelRepack();
      case 'cancel-zonith': return store.zonithCancel();
      case 'cancel-crest': return crestStore.cancel();
    }
  }

  function runItemAction(item) {
    const act = item?.action;
    if (!act) return;
    const p = act.payload || {};
    const closeAndGo = (fn) => {
      restoreFocusOnClose = false;
      close();
      fn();
    };
    switch (act.id) {
      case 'play-recompia':
        return closeAndGo(async () => {
          // as the Play button does it: unsaved edits are asked about first, and Co-op mode joins its world
          if (!(await router.runBeforePlay())) return;
          if (p.solo) return store.play();
          const play = getGames().find((g) => g.id === 'recompia')?.primary?.(store.state, router.modeOf('recompia'));
          if (play?.play && !play.disabled) play.action?.(playCtx);
          else router.openGame('recompia', { tab: 'overview' });
        });
      case 'play-zonith':
        return closeAndGo(() => store.zonithPlay());
      case 'play-crest':
        return closeAndGo(() => crestStore.play());
      case 'retry-setup':
        return closeAndGo(() => {
          router.openGame('recompia', { tab: 'overview' });
          store.startSetup();
        });
      case 'retry-update':
        return closeAndGo(() => store.installUpdate());
      case 'retry-zonith':
        return closeAndGo(() => store.zonithDownload());
      case 'retry-crest-download':
        return closeAndGo(() => crestStore.download());
      case 'retry-crest-prepare':
        return closeAndGo(() => crestStore.prepare());
      case 'retry-crest-play':
        return closeAndGo(() => crestStore.play());
      case 'retry-compact':
        return closeAndGo(() => store.compactShaders());
      case 'retry-expand':
        return closeAndGo(() => store.expandShaders());
      case 'show-setup-log':
        return api.openSetupLog().catch((e) => toast(errText(e), 'error'));
      case 'show-game-log':
        return api.openGameFile({ name: p.file || 'pkp.log' }).catch((e) => toast(errText(e), 'error'));
      case 'open-saves':
        return closeAndGo(() => {
          router.openGame('recompia', { tab: 'saves', params: { section: 'backups' }, mode: 'solo' });
        });
      case 'open-mods':
        return closeAndGo(() => router.openGame('recompia', { tab: 'mods' }));
      case 'open-dlss':
        return closeAndGo(() => router.openGame('recompia', { tab: 'settings', params: { row: 'dlss_file' } }));
      case 'open-recompia-files':
        return closeAndGo(() => router.openGame('recompia', { tab: 'settings', params: { row: 'shader_storage' } }));
      case 'open-world':
        return closeAndGo(() => {
          if (p.path) router.openGame('recompia', { subpage: 'world', params: { path: p.path, name: p.name || '' }, mode: 'coop' });
          else router.openGame('recompia', { tab: 'overview', mode: 'coop' });
        });
      case 'open-game':
        return closeAndGo(() => router.openGame(p.gameId || item.gameId || 'recompia', { tab: p.tab || 'overview' }));
    }
  }

  function open() {
    if (isOpen()) return;
    onBeforeOpen?.();
    prevFocus = document.activeElement;
    restoreFocusOnClose = true;
    tracker.markSeen();
    syncPanel();

    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    syncBadge();

    const firstBtn = dlg.querySelector('.act-body button:not(:disabled)') || dlg.querySelector('#act-close');
    firstBtn?.focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    if (typeof dlg.close === 'function') dlg.close('');
    else {
      dlg.removeAttribute('open');
      handleClose();
    }
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  function handleClose() {
    syncBadge();
    if (restoreFocusOnClose && prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
      prevFocus.focus({ preventScroll: true });
    }
    prevFocus = null;
    restoreFocusOnClose = true;
  }

  dlg.addEventListener('close', handleClose);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    restoreFocusOnClose = true;
    close();
  });

  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('#act-close')) {
      restoreFocusOnClose = true;
      close();
      return;
    }
    const cancelBtn = e.target.closest('[data-act-cancel]');
    if (cancelBtn) {
      runCancel(cancelBtn.dataset.actCancel);
      return;
    }
    const openGameBtn = e.target.closest('[data-act-open-game]');
    if (openGameBtn) {
      restoreFocusOnClose = false;
      close();
      const params = openGameBtn.dataset.actOpenRow ? { row: openGameBtn.dataset.actOpenRow } : {};
      router.openGame(openGameBtn.dataset.actOpenGame, { tab: openGameBtn.dataset.actOpenTab || 'overview', params, mode: openGameBtn.dataset.actOpenMode || null });
      return;
    }
    const runBtn = e.target.closest('[data-act-run]');
    if (runBtn) {
      const item = tracker.items.find((x) => x.id === runBtn.dataset.actRun);
      if (item) runItemAction(item);
    }
  });

  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      restoreFocusOnClose = true;
      close();
    }
  });

  return {
    open,
    close,
    toggle,
    isOpen,
    badge: () => tracker.badge(store.state),
    tracker,
    dispose() {
      offStore();
      close();
      dlg.remove();
    },
  };
}
