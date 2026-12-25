// Top bar: Dittobyte mark, Games, game switcher (with update dot and live task %), launcher settings, window controls.
import { getCurrentWindow } from '@tauri-apps/api/window';
import { t } from '../i18n.js';
import { activeTasks, getGames } from '../games/index.js';
import { dittoMark, esc, icon } from '../ui/index.js';
import { renderTopbarIcon } from './art.js';

/** True on macOS (where the window uses a native overlay title bar with traffic lights on the left). */
export function isMacPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const platform = nav?.userAgentData?.platform || nav?.platform || '';
  const ua = nav?.userAgent || '';
  return /\bmac/i.test(platform) || (/Macintosh|Mac OS X/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua));
}

export function mountTopbar(host, router, { onOpenFind, onOpenActivity, mac = isMacPlatform() } = {}) {
  host.classList.toggle('macos', mac);
  host.innerHTML = `
    <div class="brand" data-tauri-drag-region>${dittoMark()}</div>
    <nav class="sws" id="topbar-sws" aria-label="${esc(t('Games'))}"></nav>
    <div class="sp topbar-drag" data-tauri-drag-region></div>
    <div class="topbar-tools">
      <button class="btn topbar-task num" id="topbar-task" type="button" hidden></button>
      <button class="btn quiet topbar-tool-btn" id="topbar-find" type="button" data-focus-key="topbar-find" aria-label="${esc(t('Find'))}" title="${esc(t('Find'))} (Ctrl+K)">${icon('search')}</button>
      <button class="btn quiet topbar-tool-btn" id="topbar-activity" type="button" data-focus-key="topbar-activity" aria-label="${esc(t('Activity'))}" title="${esc(t('Activity'))}" aria-expanded="false">${icon('activity')}<i class="topbar-act-dot" id="topbar-act-dot" hidden aria-hidden="true"></i></button>
      <button class="btn quiet topbar-settings" id="topbar-settings" type="button" data-focus-key="topbar-settings" aria-label="${esc(t('Launcher settings'))}" title="${esc(t('Launcher settings'))}">${icon('settings')}</button>
    </div>
    <div class="win" id="winbtns" role="group" aria-label="${esc(t('Window'))}">
      <button type="button" id="win-min" tabindex="-1" aria-label="${esc(t('Minimise'))}" title="${esc(t('Minimise'))}">${icon('minus')}</button>
      <button type="button" id="win-max" tabindex="-1" aria-label="${esc(t('Maximise'))}" title="${esc(t('Maximise'))}">${icon('square')}</button>
      <button type="button" id="win-close" class="win-close" tabindex="-1" aria-label="${esc(t('Close'))}" title="${esc(t('Close'))}">${icon('x')}</button>
    </div>`;

  const sws = host.querySelector('#topbar-sws');
  const taskPill = host.querySelector('#topbar-task');
  const activityBtn = host.querySelector('#topbar-activity');
  const activityDot = host.querySelector('#topbar-act-dot');
  const settingsBtn = host.querySelector('#topbar-settings');
  const winBtns = host.querySelector('#winbtns');
  if (winBtns) winBtns.hidden = mac;

  let renderedIds = '';

  function buildSwitcher(games, many) {
    sws.classList.toggle('many', many);
    const items = games.map((g) => `<button type="button" data-top-game="${esc(g.id)}" data-focus-key="top-game:${esc(g.id)}" title="${esc(g.name)}">
      <span class="q-slot" data-top-icon="${esc(g.id)}">${renderTopbarIcon(g)}</span>
      <span class="nm">${esc(g.name)}</span>
      <span class="top-status">
        <span class="num up" data-top-pct hidden></span>
        <i class="dot" data-top-dot hidden aria-hidden="true"></i>
      </span>
    </button>`).join('');
    sws.innerHTML = `<button type="button" data-top-lib data-focus-key="top-lib">${esc(t('Games'))}</button>${items}`;
  }

  function update(state, route) {
    const all = getGames();
    const many = all.length > 5;
    // With >5 games, top bar holds installed games (icons only), up to 8, matching the spec & prototype.
    const visible = many ? all.filter((g) => g.installed(state)).slice(0, 8) : all;
    const key = `${many}:${visible.map((g) => g.id).join(',')}`;
    if (key !== renderedIds) {
      renderedIds = key;
      buildSwitcher(visible, many);
    }

    const libBtn = sws.querySelector('[data-top-lib]');
    if (libBtn) libBtn.setAttribute('aria-current', route.view === 'library' ? 'true' : 'false');

    const visibleIds = new Set(visible.map((g) => g.id));
    for (const g of visible) {
      const btn = sws.querySelector(`[data-top-game="${CSS.escape(g.id)}"]`);
      if (!btn) continue;
      const active = route.view === 'game' && route.gameId === g.id;
      btn.setAttribute('aria-current', active ? 'true' : 'false');
      const tk = g.task(state);
      const upd = !tk && g.hasUpdate(state);
      const st = g.status(state, router.modeOf(g.id));
      const err = !tk && st.tone === 'error';
      btn.setAttribute('aria-label', `${g.name}, ${st.text}`);
      const pctEl = btn.querySelector('[data-top-pct]');
      const dotEl = btn.querySelector('[data-top-dot]');
      if (tk) {
        pctEl.hidden = false;
        pctEl.textContent = tk.pct == null ? '…' : `${tk.pct}%`;
        dotEl.hidden = true;
        dotEl.classList.remove('err');
        dotEl.textContent = '';
      } else {
        pctEl.hidden = true;
        pctEl.textContent = '';
        dotEl.classList.toggle('err', err);
        dotEl.textContent = err ? '!' : '';
        dotEl.hidden = !upd && !err;
      }
    }

    // If a game not listed in the >5 top bar slice is running a task, surface it in the topbar task button.
    const hiddenTask = activeTasks(state).find(({ game }) => !visibleIds.has(game.id));
    if (hiddenTask) {
      const { game, task } = hiddenTask;
      const pct = task.short ? ` · ${task.short}` : task.pct == null ? '' : ` · ${task.pct}%`;
      taskPill.hidden = false;
      taskPill.dataset.gameId = game.id;
      taskPill.dataset.tabId = task.tab || 'overview';
      taskPill.textContent = `${game.name}${pct}`;
      taskPill.title = `${game.name}: ${task.label}${pct}`;
    } else {
      taskPill.hidden = true;
    }

    settingsBtn.setAttribute('aria-current', route.view === 'launcher' ? 'true' : 'false');
  }

  // Click delegation
  host.addEventListener('click', (e) => {
    if (e.target.closest('[data-top-lib]')) {
      router.openLibrary({ restore: true });
      return;
    }
    const gBtn = e.target.closest('[data-top-game]');
    if (gBtn) {
      router.openGame(gBtn.dataset.topGame, { tab: 'overview' });
      return;
    }
    if (e.target.closest('#topbar-find')) {
      onOpenFind?.();
      return;
    }
    if (e.target.closest('#topbar-activity')) {
      onOpenActivity?.();
      return;
    }
    if (e.target.closest('#topbar-settings')) {
      router.openLauncher();
      return;
    }
    const pill = e.target.closest('#topbar-task');
    if (pill && pill.dataset.gameId) {
      router.openGame(pill.dataset.gameId, { tab: pill.dataset.tabId || 'overview' });
    }
  });

  // Window buttons and drag region (Tauri 2)
  const quiet = (p) => Promise.resolve(p).catch(() => {});
  let win = null;
  try {
    win = getCurrentWindow();
  } catch { /* browser dev mode */ }

  if (win) {
    if (!mac) {
      host.querySelector('#win-min').addEventListener('click', () => quiet(win.minimize()));
      host.querySelector('#win-max').addEventListener('click', () => quiet(win.toggleMaximize()));
      host.querySelector('#win-close').addEventListener('click', () => quiet(win.close()));
      const maxBtn = host.querySelector('#win-max');
      const syncMax = () => quiet(win.isMaximized().then((on) => {
        maxBtn.innerHTML = icon(on ? 'copy' : 'square');
        const label = on ? t('Restore') : t('Maximise');
        maxBtn.title = label;
        maxBtn.setAttribute('aria-label', label);
      }));
      quiet(win.onResized(syncMax));
      syncMax();
    }
    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || e.target.closest('button')) return;
      e.preventDefault();
      quiet(win.startDragging());
    });
  }

  function refreshArt() {
    for (const g of getGames()) {
      const slot = sws.querySelector(`[data-top-icon="${CSS.escape(g.id)}"]`);
      if (slot) slot.innerHTML = renderTopbarIcon(g);
    }
  }

  function setActivityBadge(badge = {}, { open = false } = {}) {
    if (!activityBtn || !activityDot) return;
    activityBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    activityDot.hidden = !badge.active;
    activityDot.classList.toggle('err', badge.tone === 'error');
    activityDot.classList.toggle('run', badge.tone === 'running');
    const detail = badge.runningCount > 0
      ? t('Activity ({count} running)', { count: badge.runningCount })
      : badge.unseenCount > 0
        ? t('Activity ({count} new)', { count: badge.unseenCount })
        : t('Activity');
    activityBtn.setAttribute('aria-label', detail);
    activityBtn.title = detail;
  }

  return { update, refreshArt, setActivityBadge };
}
