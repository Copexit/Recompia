// Shell router: library, game tabs, sub-pages, launcher settings, back stack, focus and scroll memory.
import { api } from '../api.js';
import { defaultGame, getGame, getGames } from '../games/index.js';
import { store } from '../store.js';

const scrollMemory = new Map();   // routeKey -> scrollTop
const focusMemory = new Map();    // routeKey -> CSS selector to restore focus
const MODE_STORAGE_KEY = 'dittobyte.gameModes';
const REOPEN_STORAGE_KEY = 'dittobyte.reopenRoute';

function readSavedModes() {
  try {
    const raw = globalThis.localStorage?.getItem(MODE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* ignore storage errors */ }
  return {};
}

function writeSavedMode(gameId, modeId) {
  try {
    const all = readSavedModes();
    all[gameId] = modeId;
    globalThis.localStorage?.setItem(MODE_STORAGE_KEY, JSON.stringify(all));
  } catch { /* ignore storage errors */ }
}

function reopenStorage() {
  try {
    return globalThis.sessionStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Remembers a one-shot route to reopen after a page reload (e.g. changing language in Launcher settings). */
export function setReopenRoute(spec) {
  try {
    const st = reopenStorage();
    if (!st) return;
    if (!spec) st.removeItem(REOPEN_STORAGE_KEY);
    else st.setItem(REOPEN_STORAGE_KEY, JSON.stringify(spec));
  } catch { /* ignore */ }
}

/** Reads and clears the one-shot reopen route, if any. */
export function takeReopenRoute() {
  try {
    const st = reopenStorage();
    const raw = st?.getItem(REOPEN_STORAGE_KEY);
    if (!raw) return null;
    st.removeItem(REOPEN_STORAGE_KEY);
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function routeKey(r) {
  if (r.view === 'library') return 'library';
  if (r.view === 'launcher') return 'launcher';
  const sub = r.subpage ? `:${r.subpage.id}` : '';
  return `game:${r.gameId}:${r.tab}${sub}`;
}

function focusSelectorOf(el) {
  if (!el || el === document.body || el === document.documentElement) return null;
  if (el.dataset?.focusKey) return `[data-focus-key="${CSS.escape(el.dataset.focusKey)}"]`;
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.dataset?.subpage) return `[data-subpage="${CSS.escape(el.dataset.subpage)}"]`;
  if (el.dataset?.tab) return `[data-tab="${CSS.escape(el.dataset.tab)}"]`;
  if (el.dataset?.openGame) return `[data-open-game="${CSS.escape(el.dataset.openGame)}"]`;
  if (el.dataset?.game) return `[data-game="${CSS.escape(el.dataset.game)}"]`;
  return null;
}

function currentScroller() {
  return document.querySelector('#view.scroll, #screen .scroll');
}

const sameParams = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

export function createRouter() {
  const listeners = new Set();
  const modes = new Map();        // gameId -> player's saved/chosen mode id
  const visitModes = new Map();   // gameId -> temporary mode override for a Find/Activity visit (never persisted)
  const history = [];
  const playHooks = new Set();
  let leaveGuard = null;     // optional () => boolean | Promise<boolean> registered by active page
  let guarding = false;

  let route = {
    view: 'library',
    gameId: defaultGame().id,
    tab: 'overview',
    params: {},
    subpage: null,
    launcherSection: '',
  };
  let lastGameId = defaultGame().id;

  const notify = (meta = {}) => {
    for (const fn of [...listeners]) fn(route, meta);
  };

  function runGuarded(action) {
    if (!leaveGuard) return action();
    if (guarding) return true;
    const guard = leaveGuard;
    guarding = true;
    Promise.resolve()
      .then(() => guard())
      .then((allow) => {
        guarding = false;
        if (allow !== false) {
          if (leaveGuard === guard) leaveGuard = null;
          action();
        }
      })
      .catch((e) => {
        guarding = false;
        console.error(e);
      });
    return true;
  }

  function captureCurrent() {
    const key = routeKey(route);
    const sc = currentScroller();
    if (sc) scrollMemory.set(key, sc.scrollTop);
    const sel = focusSelectorOf(document.activeElement);
    if (sel) focusMemory.set(key, sel);
  }

  function transition(fn, animate = false) {
    const canAnimate = animate
      && typeof document !== 'undefined'
      && typeof document.startViewTransition === 'function'
      && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!canAnimate) {
      fn();
      return;
    }
    try {
      const vt = document.startViewTransition(() => fn());
      vt.ready.catch(() => {});
      vt.finished.catch(() => {});
    } catch {
      fn();
    }
  }

  function commit(next, { push = false, restore = false, animate = false, focusFallback = null, focusGame = false } = {}) {
    captureCurrent();
    if (push) {
      history.push({
        ...route,
        params: { ...(route.params || {}) },
        subpage: route.subpage ? { ...route.subpage } : null,
        _visitMode: visitModes.has(route.gameId) ? visitModes.get(route.gameId) : null,
      });
    }
    route = next;
    transition(() => {
      notify({ restore, focusFallback, focusGame });
    }, animate);
  }

  function ensureMode(game) {
    if (!game?.modes?.length) return null;
    if (!modes.has(game.id)) {
      const saved = readSavedModes()[game.id];
      const match = game.modes.some((m) => m.id === saved) ? saved : game.modes[0].id;
      modes.set(game.id, match);
    }
    return modes.get(game.id);
  }

  function rememberLastGame(gameId) {
    lastGameId = gameId;
    api.getConfig()
      .then((c) => api.saveConfig({ config: { ...c, game: gameId } }))
      .catch(() => {});
  }

  const router = {
    get route() { return route; },
    get lastGameId() { return lastGameId; },

    setLastGameId(id) {
      if (getGame(id)) lastGameId = id;
    },

    rememberLastGame(id) {
      if (getGame(id)) rememberLastGame(id);
    },

    modeOf(gameId) {
      const g = getGame(gameId);
      if (!g?.modes?.length) return null;
      if (visitModes.has(g.id)) return visitModes.get(g.id);
      return ensureMode(g);
    },

    setLeaveGuard(fn) {
      leaveGuard = typeof fn === 'function' ? fn : null;
      return () => {
        if (leaveGuard === fn) leaveGuard = null;
      };
    },

    addBeforePlay(fn) {
      if (typeof fn !== 'function') return () => {};
      playHooks.add(fn);
      return () => {
        playHooks.delete(fn);
      };
    },

    async runBeforePlay(opts = {}) {
      for (const fn of [...playHooks]) {
        try {
          const ok = await fn(opts);
          if (ok === false) return false;
        } catch (e) {
          console.error(e);
          return false;
        }
      }
      return true;
    },

    setMode(gameId, modeId, { persist = true } = {}) {
      const g = getGame(gameId);
      if (!g?.modes?.some((m) => m.id === modeId)) return;
      ensureMode(g);
      const effective = visitModes.has(gameId) ? visitModes.get(gameId) : modes.get(gameId);
      if (persist && modes.get(gameId) === modeId && !visitModes.has(gameId)) return;
      if (!persist && effective === modeId) return;
      runGuarded(() => {
        if (persist) {
          modes.set(gameId, modeId);
          visitModes.delete(gameId);
          writeSavedMode(gameId, modeId);
        } else {
          visitModes.set(gameId, modeId);
        }
        if (route.view === 'game' && route.gameId === gameId && route.subpage) {
          const entry = g.pages?.[route.subpage.id];
          if (entry?.mode && entry.mode !== modeId) {
            history.length = 0;
            route = { ...route, tab: 'overview', params: {}, subpage: null };
          }
        }
        notify({ modeChanged: true });
      });
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    restoreViewState(fallbackSelector = null) {
      const key = routeKey(route);
      const sc = currentScroller();
      if (sc && scrollMemory.has(key)) sc.scrollTop = scrollMemory.get(key);
      const sel = focusMemory.get(key) || fallbackSelector;
      const target = (sel && document.querySelector(sel)) || (fallbackSelector && document.querySelector(fallbackSelector));
      if (target && !target.disabled) {
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    },

    openLibrary({ restore = true } = {}) {
      if (route.view === 'library') return;
      runGuarded(() => {
        history.length = 0;
        visitModes.clear();
        const fallback = `[data-focus-key="lib-open:${CSS.escape(route.gameId)}"]`;
        commit(
          { view: 'library', gameId: route.gameId, tab: 'overview', params: {}, subpage: null, launcherSection: '' },
          { restore, animate: true, focusFallback: fallback },
        );
      });
    },

    openGame(gameId, { tab = 'overview', subpage = null, params = {}, remember = false, mode = null } = {}) {
      const g = getGame(gameId) || defaultGame();
      ensureMode(g);
      const validMode = mode && g.modes?.some((m) => m.id === mode) ? mode : null;
      const targetMode = validMode || (visitModes.has(g.id) ? visitModes.get(g.id) : modes.get(g.id));
      const validTabs = g.tabs(store.state, targetMode).map((tb) => tb.id);
      let nextTab = tab;
      let nextSub = null;
      let tabParams = params || {};
      if (subpage && g.pages?.[subpage]) {
        nextSub = { id: subpage, params: params || {} };
        nextTab = g.pages[subpage].parentTab || nextTab;
        tabParams = {};
      }
      if (!validTabs.includes(nextTab)) nextTab = validTabs[0] || 'overview';
      const currentMode = visitModes.has(g.id) ? visitModes.get(g.id) : modes.get(g.id);
      if (route.view === 'game' && route.gameId === g.id && route.tab === nextTab && !route.subpage && !nextSub && sameParams(route.params, tabParams) && (!validMode || currentMode === validMode)) return;
      runGuarded(() => {
        if (remember) rememberLastGame(g.id);
        const animate = route.view !== 'game' || route.gameId !== g.id;
        const push = !!nextSub;
        const prevVisit = visitModes.has(route.gameId) ? visitModes.get(route.gameId) : null;
        if (route.view === 'game' && route.gameId !== g.id) visitModes.delete(route.gameId);
        if (push) {
          captureCurrent();
          history.push({
            ...route,
            params: { ...(route.params || {}) },
            subpage: route.subpage ? { ...route.subpage } : null,
            _visitMode: prevVisit,
          });
        }
        if (validMode) visitModes.set(g.id, validMode);
        route = { view: 'game', gameId: g.id, tab: nextTab, params: tabParams, subpage: nextSub, launcherSection: '' };
        transition(() => {
          notify({ restore: false, focusFallback: null, focusGame: animate && !nextSub });
        }, animate);
      });
    },

    openTab(tabId, params = {}) {
      if (route.view !== 'game') return;
      const g = getGame(route.gameId);
      if (!g) return;
      const validTabs = g.tabs(store.state, modes.get(g.id)).map((tb) => tb.id);
      if (!validTabs.includes(tabId)) return;
      const nextParams = params || {};
      if (route.tab === tabId && !route.subpage && sameParams(route.params, nextParams)) return;
      runGuarded(() => {
        commit({ ...route, tab: tabId, params: nextParams, subpage: null }, { restore: false });
      });
    },

    openSubpage(subpageId, params = {}) {
      if (route.view !== 'game') return;
      const g = getGame(route.gameId);
      const entry = g?.pages?.[subpageId];
      if (!entry) return;
      const validTabs = g.tabs(store.state, modes.get(g.id)).map((tb) => tb.id);
      const tab = validTabs.includes(route.tab) ? route.tab : (entry.parentTab || validTabs[0] || 'overview');
      runGuarded(() => {
        commit(
          { ...route, tab, subpage: { id: subpageId, params } },
          { push: true },
        );
      });
    },

    backTarget() {
      if (route.view === 'game' && route.subpage) {
        const prev = history[history.length - 1];
        return prev && prev.view === 'game' && prev.gameId === route.gameId
          ? prev
          : { ...route, subpage: null };
      }
      if (route.view === 'launcher') {
        return history[history.length - 1] || { view: 'library' };
      }
      return null;
    },

    openLauncher(section = '', params = {}) {
      const nextParams = params || {};
      if (route.view === 'launcher' && route.launcherSection === section && sameParams(route.params, nextParams)) return;
      runGuarded(() => {
        commit(
          { ...route, view: 'launcher', params: nextParams, subpage: null, launcherSection: section },
          { push: route.view !== 'launcher', animate: true },
        );
      });
    },

    back() {
      if (route.view === 'game' && route.subpage) {
        return runGuarded(() => {
          const prev = history.pop();
          if (prev && prev.view === 'game' && prev.gameId === route.gameId) {
            if (prev._visitMode) visitModes.set(prev.gameId, prev._visitMode);
            else visitModes.delete(prev.gameId);
            const { _visitMode, ...clean } = prev;
            commit(clean, { restore: true });
          } else {
            visitModes.delete(route.gameId);
            commit({ ...route, subpage: null }, { restore: true });
          }
          return true;
        });
      }
      if (route.view === 'launcher') {
        return runGuarded(() => {
          const prev = history.pop();
          if (prev) {
            if (prev.view === 'game') {
              if (prev._visitMode) visitModes.set(prev.gameId, prev._visitMode);
              else visitModes.delete(prev.gameId);
            }
            const { _visitMode, ...clean } = prev;
            commit(clean, { restore: true, animate: true });
          } else router.openLibrary({ restore: true });
          return true;
        });
      }
      if (route.view === 'game' && route.tab !== 'overview') {
        return runGuarded(() => {
          commit({ ...route, tab: 'overview', params: {}, subpage: null }, { restore: true });
          return true;
        });
      }
      if (route.view === 'game') {
        router.openLibrary({ restore: true });
        return true;
      }
      return false;
    },

    stepGame(delta) {
      const list = getGames();
      if (!list.length) return;
      const i = list.findIndex((g) => g.id === route.gameId);
      const next = list[((i < 0 ? 0 : i) + delta + list.length) % list.length];
      router.openGame(next.id, { tab: 'overview' });
    },

    stepTab(delta) {
      if (route.view !== 'game') return;
      const g = getGame(route.gameId);
      if (!g) return;
      const tabs = g.tabs(store.state, modes.get(g.id));
      if (tabs.length < 2) return;
      const i = tabs.findIndex((tb) => tb.id === route.tab);
      const next = tabs[((i < 0 ? 0 : i) + delta + tabs.length) % tabs.length];
      router.openTab(next.id);
    },
  };

  return router;
}
