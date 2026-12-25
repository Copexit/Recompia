// Find anything overlay (Ctrl+K / Cmd+K, top-bar Search button, or controller Y button).
// Knows no game by name: asks every registered game for its entries via game.findEntries / game.loadFindData.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { getGames } from '../games/index.js';
import { store } from '../store.js';
import { BUG_CHOOSE_URL } from '../launcher-settings-model.js';
import { saveLogs } from '../log-bundle.js';
import { buildFindEntries, emptyStateGroups, recordRecent, searchEntries } from '../find-model.js';
import { errText, esc, icon, metaJoin, toast } from '../ui/index.js';

const RECENT_KEY = 'dittobyte.findRecent';

function readRecent() {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeRecent(ids) {
  try {
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch { /* ignore storage errors */ }
}

export function mountFind(router, { onBeforeOpen } = {}) {
  const dlg = document.createElement('dialog');
  dlg.id = 'find-dialog';
  dlg.className = 'dlg find-dlg';
  dlg.setAttribute('aria-label', t('Find'));
  dlg.innerHTML = `
    <div class="find-head">
      <span class="find-ic" aria-hidden="true">${icon('search')}</span>
      <input
        id="find-input"
        class="find-input"
        type="search"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls="find-list"
        aria-label="${esc(t('Find anything'))}"
        placeholder="${esc(t('Find games, settings, mods, actions'))}"
      />
      <button type="button" id="find-clear" class="btn quiet sm find-clear" hidden>${esc(t('Clear'))}</button>
      <button type="button" id="find-close" class="ib quiet" data-answer="" aria-label="${esc(t('Close'))}" title="${esc(t('Close'))}">${icon('x')}</button>
    </div>
    <div id="find-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="find-list" class="find-list scroll" role="listbox" aria-label="${esc(t('Results'))}" data-pad-scroll></div>
    <div class="find-foot" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd> ${esc(t('Move'))}</span>
      <span><kbd>Enter</kbd> ${esc(t('Open'))}</span>
      <span><kbd>Esc</kbd> ${esc(t('Close'))}</span>
    </div>`;
  document.body.appendChild(dlg);

  const input = dlg.querySelector('#find-input');
  const clearBtn = dlg.querySelector('#find-clear');
  const closeBtn = dlg.querySelector('#find-close');
  const statusEl = dlg.querySelector('#find-status');
  const listEl = dlg.querySelector('#find-list');

  let prevFocus = null;
  let restoreFocusOnClose = true;
  let recentIds = readRecent();
  let asyncExtras = {};      // { [gameId]: data } cached across opens, refreshed quietly on open
  let entries = [];
  let shownItems = [];
  let activeIdx = 0;
  let openSeq = 0;

  const navCtx = {
    openGame: (id, opts = {}) => router.openGame(id, opts),
    openTab: (tabId, params = {}) => router.openTab(tabId, params),
    openSubpage: (subId, params = {}) => router.openSubpage(subId, params),
    openLauncher: (sec = '', params = {}) => router.openLauncher(sec, params),
    openLibrary: () => router.openLibrary({ restore: true }),
    setMode: (gameId, modeId) => router.setMode(gameId, modeId, { persist: false }),
    playGame: (id) => {
      const g = getGames().find((x) => x.id === id);
      if (!g) return;
      const run = () => {
        const fresh = g.primary?.(store.state, router.modeOf(id));
        if (fresh?.play && !fresh.disabled) {
          router.rememberLastGame?.(id);
          fresh.action?.(navCtx);
        }
      };
      if (typeof router.runBeforePlay === 'function') {
        router.runBeforePlay().then((ok) => { if (ok) run(); });
      } else {
        run();
      }
    },
  };

  const shellActions = {
    async checkUpdates() {
      const games = getGames();
      const results = await Promise.allSettled(games.map((g) => g.checkUpdates?.()));
      const failed = results.find((r) => r.status === 'rejected');
      const updates = games.filter((g) => g.hasUpdate?.(store.state)).map((g) => g.name);
      const title = updates.length
        ? t('Updates available: {games}', { games: updates.join(', ') })
        : t('Everything is up to date');
      const tone = failed && !updates.length ? 'error' : 'ok';
      const shown = tone === 'error' ? t('Could not check for updates') : title;
      const detail = tone === 'error' ? errText(failed.reason) : '';
      toast(detail ? `${shown}. ${detail}` : shown, tone);
      store.notifyActivity?.({ kind: 'update-check', tone, title: shown, detail });
    },
    async checkGameUpdate(game, ctx) {
      try {
        await game.checkUpdates?.();
        if (game.hasUpdate?.(store.state)) {
          ctx?.openGame?.(game.id, { tab: 'overview' });
          toast(t('Updates available: {games}', { games: game.name }), 'ok');
        } else {
          toast(t('Everything is up to date'), 'ok');
        }
      } catch (e) {
        toast(`${t('Could not check for updates')}. ${errText(e)}`, 'error');
      }
    },
    reportProblem() {
      api.openLink({ url: BUG_CHOOSE_URL }).catch((e) => toast(errText(e), 'error'));
    },
    saveLogs() {
      saveLogs();
    },
  };

  function rebuildEntries() {
    entries = buildFindEntries(getGames(), store.state, {
      extras: asyncExtras,
      shellActions,
      modeOf: (id) => router.modeOf(id),
    });
  }

  function itemHtml(item, idx) {
    const selected = idx === activeIdx;
    const badgeHtml = item.badge ? `<span class="find-badge">${esc(item.badge)}</span>` : '';
    return `<button
      type="button"
      class="find-item${selected ? ' active' : ''}"
      role="option"
      id="find-opt-${idx}"
      aria-selected="${selected ? 'true' : 'false'}"
      data-find-idx="${idx}"
      data-find-id="${esc(item.id)}"
    >
      <span class="find-item-ic" aria-hidden="true">${icon(item.icon || 'search')}</span>
      <span class="find-item-tx">
        <span class="find-item-title cut">${esc(item.title)}</span>
        ${item.subtitle ? `<span class="find-item-sub cut">${item.subtitle.includes(' · ') ? metaJoin(item.subtitle.split(' · ')) : esc(item.subtitle)}</span>` : ''}
      </span>
      ${badgeHtml}
    </button>`;
  }

  function syncActive(scrollIntoView = false) {
    const btns = listEl.querySelectorAll('.find-item');
    btns.forEach((b, i) => {
      const on = i === activeIdx;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (shownItems.length && activeIdx >= 0 && activeIdx < shownItems.length) {
      input.setAttribute('aria-activedescendant', `find-opt-${activeIdx}`);
      if (scrollIntoView) btns[activeIdx]?.scrollIntoView?.({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function renderList(preserveId = '') {
    const q = input.value;
    clearBtn.hidden = !q;

    let html = '';
    shownItems = [];

    if (!q.trim()) {
      const groups = emptyStateGroups(entries, recentIds);
      for (const grp of groups) {
        html += `<div class="find-group">${esc(grp.label)}</div>`;
        for (const item of grp.items) {
          const idx = shownItems.length;
          shownItems.push(item);
          html += itemHtml(item, idx);
        }
      }
      if (!shownItems.length) {
        html = `<p class="find-empty">${esc(t('Type to search games, settings, mods, and actions.'))}</p>`;
      }
    } else {
      shownItems = searchEntries(entries, q, { recentIds, limit: 40 });
      if (!shownItems.length) {
        html = `<p class="find-empty">${esc(t('No matches for "{query}".', { query: q.trim() }))}</p>`;
      } else {
        html = shownItems.map((item, idx) => itemHtml(item, idx)).join('');
      }
    }

    if (preserveId) {
      const keep = shownItems.findIndex((x) => x.id === preserveId);
      activeIdx = keep >= 0 ? keep : 0;
    } else {
      activeIdx = 0;
    }

    listEl.innerHTML = html;
    if (statusEl) {
      if (!q.trim()) {
        statusEl.textContent = '';
      } else if (!shownItems.length) {
        statusEl.textContent = t('No matches for "{query}".', { query: q.trim() });
      } else if (shownItems.length === 1) {
        statusEl.textContent = t('1 match');
      } else {
        statusEl.textContent = t('{count} matches', { count: shownItems.length });
      }
    }
    syncActive(false);
  }

  async function refreshAsyncData(seq) {
    const games = getGames();
    const tasks = games
      .filter((g) => typeof g.loadFindData === 'function')
      .map(async (g) => {
        const data = await g.loadFindData(store.state);
        return [g.id, data];
      });
    if (!tasks.length) return;
    const results = await Promise.allSettled(tasks);
    if (seq !== openSeq || !dlg.open) return;
    let changed = false;
    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      const [id, data] = r.value;
      if (JSON.stringify(asyncExtras[id]) !== JSON.stringify(data)) {
        asyncExtras[id] = data;
        changed = true;
      }
    }
    if (changed) {
      const curId = shownItems[activeIdx]?.id || '';
      rebuildEntries();
      renderList(curId);
    }
  }

  function runEntry(entry) {
    if (!entry) return;
    recentIds = recordRecent(recentIds, entry.id);
    writeRecent(recentIds);
    // Navigating entries manage their own focus (row/page); harmless actions keep prior focus.
    restoreFocusOnClose = !!entry.harmless;
    close();
    try {
      entry.run?.(navCtx);
    } catch (e) {
      console.error('find run', e);
      toast(errText(e), 'error');
    }
  }

  function open(initialQuery = '') {
    if (dlg.open) {
      input.focus({ preventScroll: true });
      input.select?.();
      return;
    }
    onBeforeOpen?.();
    prevFocus = document.activeElement;
    restoreFocusOnClose = true;
    input.value = initialQuery;
    rebuildEntries();
    renderList();

    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');

    input.focus({ preventScroll: true });
    if (initialQuery) input.select?.();
    refreshAsyncData(++openSeq);
  }

  function close() {
    if (!dlg.open && !dlg.hasAttribute('open')) return;
    if (typeof dlg.close === 'function') dlg.close('');
    else {
      dlg.removeAttribute('open');
      handleClose();
    }
  }

  function toggle() {
    if (dlg.open || dlg.hasAttribute('open')) close();
    else open();
  }

  function handleClose() {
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
    if (e.target === dlg) {
      restoreFocusOnClose = true;
      close();
      return;
    }
    if (e.target.closest('#find-close')) {
      restoreFocusOnClose = true;
      close();
      return;
    }
    if (e.target.closest('#find-clear')) {
      input.value = '';
      renderList();
      input.focus({ preventScroll: true });
      return;
    }
    const itemBtn = e.target.closest('[data-find-idx]');
    if (itemBtn) {
      const idx = Number(itemBtn.dataset.findIdx);
      runEntry(shownItems[idx]);
    }
  });

  listEl.addEventListener('pointermove', (e) => {
    const itemBtn = e.target.closest('[data-find-idx]');
    if (!itemBtn) return;
    const idx = Number(itemBtn.dataset.findIdx);
    if (idx !== activeIdx && idx >= 0 && idx < shownItems.length) {
      activeIdx = idx;
      syncActive(false);
    }
  });

  listEl.addEventListener('focusin', (e) => {
    const itemBtn = e.target.closest('[data-find-idx]');
    if (!itemBtn) return;
    const idx = Number(itemBtn.dataset.findIdx);
    if (idx >= 0 && idx < shownItems.length) {
      activeIdx = idx;
      syncActive(false);
    }
  });

  input.addEventListener('input', () => renderList());

  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      restoreFocusOnClose = true;
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      if (!shownItems.length) return;
      e.preventDefault();
      activeIdx = (activeIdx + 1) % shownItems.length;
      syncActive(true);
      if (document.activeElement !== input) {
        listEl.querySelector(`#find-opt-${activeIdx}`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      if (!shownItems.length) return;
      e.preventDefault();
      activeIdx = (activeIdx - 1 + shownItems.length) % shownItems.length;
      syncActive(true);
      if (document.activeElement !== input) {
        listEl.querySelector(`#find-opt-${activeIdx}`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === 'Home' && document.activeElement !== input && shownItems.length) {
      e.preventDefault();
      activeIdx = 0;
      syncActive(true);
      listEl.querySelector('#find-opt-0')?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'End' && document.activeElement !== input && shownItems.length) {
      e.preventDefault();
      activeIdx = shownItems.length - 1;
      syncActive(true);
      listEl.querySelector(`#find-opt-${activeIdx}`)?.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'Enter' && document.activeElement === input) {
      if (!shownItems.length) return;
      e.preventDefault();
      runEntry(shownItems[activeIdx]);
    }
  });

  return {
    open,
    close,
    toggle,
    isOpen: () => !!(dlg.open || dlg.hasAttribute('open')),
    dispose() {
      close();
      dlg.remove();
    },
  };
}
