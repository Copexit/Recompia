// Marquee shell coordinator: mounts top bar, library/game screens, hints, keyboard and controller nav.
import { api } from '../api.js';
import { defaultGame, getGame, getGames } from '../games/index.js';
import { store } from '../store.js';
import { crestStore } from '../crest-store.js';
import { emit } from '@tauri-apps/api/event';
import { gamePhase } from '../action.js';
import { startCloseGuard } from '../close-guard.js';
import { startGamepadNav } from '../gamepad-nav.js';
import { cancelPlayCountdown, getAutoPlayState, setAutoLaunchResolver, setBeforePlayCheck } from '../play-when-done.js';
import { loadPictures, onArtLoaded } from './art.js';
import { mountActivity } from './activity.js';
import { installClickGuard } from './click-guard.js';
import { mountCountdown } from './countdown.js';
import { mountFind } from './find.js';
import { mountGameView } from './game-view.js';
import { mountHints } from './hints.js';
import { mountLibrary } from './library.js';
import { startRemoteNotices } from './remote-notices.js';
import { createRouter, takeReopenRoute } from './router.js';
import { mountTopbar } from './topbar.js';

export async function startShell() {
  installClickGuard();
  const topbarHost = document.getElementById('topbar');
  const screenHost = document.getElementById('screen');
  const hintsHost = document.getElementById('padbar');

  const router = createRouter();
  setBeforePlayCheck((opts) => router.runBeforePlay(opts));
  setAutoLaunchResolver((gameId) => getGame(gameId)?.autoLaunch?.(store.state, router.modeOf(gameId), { modeOf: (id) => router.modeOf(id) }));
  let find = null;
  let activity = null;
  const countdown = mountCountdown(screenHost);
  const topbar = mountTopbar(topbarHost, router, {
    onOpenFind: () => find?.toggle(),
    onOpenActivity: () => activity?.toggle(),
  });
  activity = mountActivity(router, {
    onBeforeOpen: () => find?.close(),
    onBadge: (b, opts) => topbar.setActivityBadge(b, opts),
  });
  find = mountFind(router, {
    onBeforeOpen: () => activity?.close(),
  });
  const hints = mountHints(hintsHost);

  let activeScreen = null;   // 'library' | 'game'
  let screenCtrl = null;

  const makeLibCtx = (game = null) => ({
    game,
    get state() { return store.state; },
    openGame: (id, opts = {}) => router.openGame(id, opts),
    openLauncher: (sec = '') => router.openLauncher(sec),
    openLibrary: () => router.openLibrary({ restore: true }),
    back: () => router.back(),
  });

  function syncDocumentTitle(route) {
    if (route.view === 'game') {
      const g = getGame(route.gameId);
      document.title = g ? g.name : 'Dittobyte';
    } else {
      document.title = 'Dittobyte';
    }
  }

  function renderAll(meta = {}) {
    const route = router.route;
    const state = store.state;
    document.body.classList.toggle('view-library', route.view === 'library');
    syncDocumentTitle(route);
    topbar.update(state, route);
    countdown.update(state);
    hints.update(route);

    const want = route.view === 'library' ? 'library' : 'game';
    if (activeScreen !== want) {
      screenCtrl?.dispose();
      screenHost.replaceChildren();
      activeScreen = want;
      screenCtrl = want === 'library'
        ? mountLibrary(screenHost, router, makeLibCtx)
        : mountGameView(screenHost, router);
    }

    screenCtrl.update(state, route, meta);

    if (want === 'library' && meta.restore) {
      router.restoreViewState(meta.focusFallback);
    }
  }

  const activeRunState = (g, s) => {
    const tk = g.task(s);
    const installing = !!tk && ['setup', 'unpack', 'zonith', 'crest'].includes(tk.kind);
    return g.running(s) || installing;
  };
  const prevActive = new Map();
  let seededActive = false;

  function trackLastUsed(state) {
    const games = getGames();
    if (!seededActive) {
      for (const g of games) prevActive.set(g.id, activeRunState(g, state));
      if (state.app) seededActive = true;
      return;
    }
    for (const g of games) {
      const now = activeRunState(g, state);
      if (now && !prevActive.get(g.id)) router.rememberLastGame(g.id);
      prevActive.set(g.id, now);
    }
  }

  router.subscribe((_route, meta) => renderAll(meta));
  store.subscribe((s) => {
    trackLastUsed(s);
    renderAll({});
  });
  startRemoteNotices(() => renderAll({}));
  onArtLoaded(() => {
    topbar.refreshArt();
    screenCtrl?.refreshArt?.(store.state);
  });

  // Track input modality: keep moving focus on navigation, but hide the focus ring when the last input was mouse/touch.
  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
  document.addEventListener('pointerdown', () => document.body.classList.add('pointer-nav'), true);
  document.addEventListener('keydown', (e) => {
    if (!MODIFIER_KEYS.has(e.key)) document.body.classList.remove('pointer-nav');
  }, true);

  // Global keyboard shortcuts (Ctrl+K / Cmd+K opens Find; Escape goes back; arrow keys move across tab/segment/library rows)
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      const openDlg = document.querySelector('dialog[open]');
      if (openDlg && openDlg.id !== 'find-dialog' && openDlg.id !== 'activity-dialog') return;
      e.preventDefault();
      find?.toggle();
      return;
    }

    if (document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT');

    if (e.key === 'Escape') {
      if (getAutoPlayState().countdown) {
        cancelPlayCountdown();
        e.preventDefault();
        return;
      }
      if (typing && active.id === 'lib-search' && active.value) {
        active.value = '';
        active.dispatchEvent(new Event('input', { bubbles: true }));
        e.preventDefault();
        return;
      }
      if (!typing && router.back()) {
        e.preventDefault();
      }
      return;
    }

    if (typing) return;

    // Horizontal arrow navigation inside top bar, tab bar, segmented pickers, filters and library cards
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const cardsEl = active?.closest?.('.cards, .lib-grid');
      if (cardsEl) {
        const isOpen = active.matches?.('[data-open-game], .lib-item-open');
        const raw = isOpen
          ? [...cardsEl.querySelectorAll('[data-open-game]:not(:disabled), .lib-item-open:not(:disabled)')]
          : [...cardsEl.querySelectorAll('.card, .lib-item')].flatMap((card) => {
              const acts = [...card.querySelectorAll('[data-card-play]:not(:disabled), [data-card-update]:not(:disabled)')];
              return acts.length ? acts : [...card.querySelectorAll('[data-open-game]:not(:disabled), .lib-item-open:not(:disabled)')];
            });
        const items = raw.filter((b) => b.offsetParent !== null);
        const idx = items.indexOf(active);
        if (idx >= 0 && items.length > 1) {
          e.preventDefault();
          const next = items[(idx + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length];
          next.focus();
          return;
        }
      }
      const group = active?.closest?.('.sws, .topbar-tools, .nav, .seg, .lib-filters');
      if (group) {
        const items = [...group.querySelectorAll('button:not(:disabled)')].filter((b) => b.offsetParent !== null);
        const idx = items.indexOf(active);
        if (idx >= 0 && items.length > 1) {
          e.preventDefault();
          const next = items[(idx + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length];
          next.focus();
        }
      }
    }
  });

  // Controller navigation
  startGamepadNav({
    switchGame: (step) => router.stepGame(step),
    switchPage: (step) => router.stepTab(step),
    cancelCountdown: () => {
      if (!getAutoPlayState().countdown) return false;
      cancelPlayCountdown();
      return true;
    },
    back: () => router.back(),
    play: () => document.querySelector('[data-hero-play="play"]:not(:disabled)')?.click(),
    find: () => find?.toggle(),
  });

  // Confirm closing the window while setup, packing, downloads/updates, or a hosted world runs
  Promise.resolve(emit('editor-dirty', { dirty: false })).catch(() => {});   // a reloaded page has no unsaved edits; Rust would remember the old ones
  startCloseGuard({ finishing: () => gamePhase(store.state.game) === 'finishing' }).catch((e) => console.error('close-guard', e));

  // Load saved last game and player pictures (non-blocking if backend fails)
  const [saved] = await Promise.all([
    api.getConfig().then((c) => c?.game, () => ''),
    loadPictures(),
  ]);
  if (saved && getGame(saved)) router.setLastGameId(saved);

  const reopen = takeReopenRoute();
  let devRouted = false;

  // Dev URL query routing (?g=recompia&v=overview&m=coop&sub=versions&pad=1)
  if (import.meta.env.DEV) {
    const q = new URLSearchParams(location.search);
    if (q.get('pad') === '1') document.body.classList.add('pad-nav');
    const g = q.get('g') || q.get('game');
    const v = q.get('v') || q.get('page');
    const m = q.get('m');
    const sub = q.get('sub');
    if (m && getGame(g || defaultGame().id)) router.setMode(g || defaultGame().id, m, { persist: false });
    if (v === 'launcher') {
      router.openLauncher(q.get('section') || '');
      devRouted = true;
    } else if (g && getGame(g)) {
      router.openGame(g, { tab: v && v !== 'lib' ? v : 'overview', subpage: sub || null });
      devRouted = true;
    } else if (v && v !== 'lib') {
      router.openGame(defaultGame().id, { tab: v, subpage: sub || null });
      devRouted = true;
    }
  }

  if (!devRouted && reopen?.view === 'launcher') {
    router.openLauncher(reopen.section || '');
  }

  // Start without a visible focus ring until a key or controller is pressed (first card's Play still holds focus).
  if (!document.body.classList.contains('pad-nav')) {
    document.body.classList.add('pointer-nav');
  }

  renderAll({});

  // Start stores (no startup popups!)
  store.start().catch((e) => console.error(e));
  crestStore.start().catch((e) => console.error(e));

  // Dev URL query helpers for screenshots (?find=1, ?find=<query>, ?activity=1)
  if (import.meta.env.DEV) {
    const q = new URLSearchParams(location.search);
    const findQ = q.get('find');
    if (findQ !== null) {
      setTimeout(() => find?.open(findQ === '1' ? '' : findQ), 450);
    } else if (q.get('activity') === '1') {
      setTimeout(() => activity?.open(), 450);
    }
  }
}
