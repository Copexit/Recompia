// Game view shell: header (tall on Overview, slim elsewhere), consistent game bar, sub-page chrome and page host.
// Patches header meta, tabs and action buttons in place so mounted pages never lose focus, scroll or typed text.
import { t } from '../i18n.js';
import { getGame } from '../games/index.js';
import * as launcherSettings from '../pages/launcher-settings.js';
import { button, errText, esc, icon, metaJoin, patchHtml, problem, segmented } from '../ui/index.js';
import { heroObjectPosition, renderStageArt, renderStageTitle } from './art.js';
import { dismissNotice, raiseNotice } from './notices.js';
import { drawRemoteNotices } from './remote-notices.js';
import { store } from '../store.js';

export function mountGameView(host, router) {
  let mountedGameId = null;
  let mountedKey = null;    // Identifies the currently mounted page module
  let mountedView = null;   // 'game' | 'launcher'
  let leaving = [];
  let navToken = 0;
  let playGuarding = false;

  function teardownPage() {
    for (const fn of leaving) {
      try { fn(); } catch (e) { console.error(e); }
    }
    leaving = [];
    mountedKey = null;
  }

  function makePageCtx(game, route, token) {
    const mode = game ? router.modeOf(game.id) : null;
    return {
      game,
      tab: route.tab,
      subpage: route.subpage?.id ?? null,
      params: route.subpage ? (route.subpage.params ?? {}) : (route.params ?? {}),
      section: route.launcherSection || '',
      mode,
      get state() { return store.state; },
      on(fn) {
        if (token !== navToken) return () => {};
        const off = store.subscribe(fn);
        leaving.push(off);
        return off;
      },
      beforeLeave(fn) {
        if (token !== navToken) return () => {};
        const off = router.setLeaveGuard(fn);
        leaving.push(off);
        return off;
      },
      beforePlay(fn) {
        if (token !== navToken) return () => {};
        const off = router.addBeforePlay(fn);
        leaving.push(off);
        return off;
      },
      runBeforePlay: () => router.runBeforePlay(),
      openTab: (tabId, params = {}) => router.openTab(tabId, params),
      openSubpage: (subId, params = {}) => router.openSubpage(subId, params),
      openLauncher: (section = '', params = {}) => router.openLauncher(section, params),
      openGame: (gameId, opts = {}) => router.openGame(gameId, opts),
      openLibrary: () => router.openLibrary({ restore: true }),
      back: () => router.back(),
      notice: (item) => game && raiseNotice(game.id, item),
      dismissNotice: (id, onDismiss) => dismissNotice(id, onDismiss),
      // Compatibility alias for helpers that call ctx.go(...)
      go(target, opts = {}) {
        if (target === 'launcher') return router.openLauncher(opts.section || '');
        if (!game) return;
        if (target === 'home' || target === 'overview') return router.openTab('overview');
        if (game.tabs(store.state, mode).some((tb) => tb.id === target)) return router.openTab(target, opts);
        if (game.pages?.[target]) return router.openSubpage(target, opts);
      },
    };
  }

  function ensureGameChrome(game, state) {
    if (mountedView === 'game' && mountedGameId === game.id) return;
    mountedView = 'game';
    mountedGameId = game.id;
    host.innerHTML = `
      <header class="stage" id="stage" style="--c:${esc(game.colour)};view-transition-name:v-${esc(game.id)}">
        <div id="stage-art-slot">${renderStageArt(game, { off: !game.installed(state) && !game.task(state) })}</div>
        <button type="button" class="btn stage-pics-btn" id="stage-pics-btn" data-open-pictures data-focus-key="stage-pictures" aria-label="${esc(t('Change pictures'))}" title="${esc(t('Change pictures'))}">${icon('image')}</button>
        <div class="stage-tx">
          <div class="stage-tx-inner">
            <div id="stage-title-slot">${renderStageTitle(game)}</div>
            <span class="stage-meta num" id="stage-meta"></span>
          </div>
        </div>
      </header>
      <div class="ctl" id="ctl">
        <nav class="nav" id="game-nav" aria-label="${esc(t('{game} pages', { game: game.name }))}"></nav>
        <span class="sp"></span>
        <div class="ctl-actions" id="ctl-actions">
          <div id="ctl-modes"></div>
          <div id="ctl-secondary"></div>
          <div id="ctl-primary"></div>
        </div>
      </div>
      <main class="bd scroll" id="view" tabindex="-1"></main>`;
  }

  function ensureLauncherChrome() {
    if (mountedView === 'launcher') return;
    mountedView = 'launcher';
    mountedGameId = null;
    host.innerHTML = `<main class="bd scroll" id="view" tabindex="-1"></main>`;
  }

  function barFocusFallback(preferPrimary = false) {
    if (preferPrimary) {
      const priBtn = host.querySelector('#ctl-primary button:not(:disabled)');
      if (priBtn) return priBtn;
    }
    return host.querySelector('#game-nav [aria-current="page"]')
      || host.querySelector('#ctl-modes button[aria-pressed="true"]')
      || host.querySelector('#view');
  }

  function patchGameBar(game, state, route) {
    const mode = router.modeOf(game.id);
    // Slim 76 px header on every tab except Overview (and on sub-pages or not-ready setup views).
    const slim = route.tab !== 'overview' || !!route.subpage || !!game.slimHeader?.(state, mode);
    const stage = host.querySelector('#stage');
    if (stage) stage.classList.toggle('slim', slim);

    const artEl = host.querySelector('#stage-art-slot .stage-art');
    if (artEl) artEl.classList.toggle('off', !game.installed(state) && !game.task(state));
    const heroImg = host.querySelector('#stage-art-slot .stage-hero');
    if (heroImg) {
      heroImg.style.setProperty('--hero-pos', heroObjectPosition(game, { slim: false }));
      heroImg.style.setProperty('--slim-pos', heroObjectPosition(game, { slim: true }));
    }

    const picsBtn = host.querySelector('#stage-pics-btn');
    if (picsBtn) picsBtn.hidden = slim || !game.installed(state) || !game.pages?.pictures;

    patchHtml(host.querySelector('#stage-title-slot'), renderStageTitle(game));

    const metaEl = host.querySelector('#stage-meta');
    if (metaEl) {
      const parts = game.meta(state, mode).filter(Boolean);
      patchHtml(metaEl, metaJoin(parts));
      metaEl.hidden = !parts.length;
    }

    // Tabs: rebuild only when the tab list itself changes; update aria-current in place so keyboard focus stays intact.
    const tabs = game.tabs(state, mode);
    const navEl = host.querySelector('#game-nav');
    const tabSig = tabs.map((tb) => `${tb.id}:${tb.label}`).join('|');
    if (navEl && navEl.dataset.sig !== tabSig) {
      navEl.dataset.sig = tabSig;
      navEl.innerHTML = tabs.map((tb) =>
        `<button type="button" data-tab="${esc(tb.id)}" data-focus-key="tab:${esc(tb.id)}"${tb.id === 'overview' ? ' data-home' : ''}>${esc(tb.label)}</button>`,
      ).join('');
    }
    if (navEl) {
      const activeTab = (route.subpage && router.backTarget?.()?.tab) || route.tab;
      for (const b of navEl.querySelectorAll('[data-tab]')) {
        if (b.dataset.tab === activeTab) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
      }
    }

    // Optional mode segmented switch (e.g. Solo / Co-op): shown when installed, patched in place to preserve focus.
    const modesEl = host.querySelector('#ctl-modes');
    const showModes = !!(game.modes?.length && game.installed(state));
    const modeSig = showModes ? game.modes.map((m) => `${m.id}:${m.label}`).join('|') : '';
    if (modesEl && modesEl.dataset.sig !== modeSig) {
      modesEl.dataset.sig = modeSig;
      modesEl.innerHTML = showModes
        ? segmented('game-mode', game.modes.map((m) => ({ value: m.id, label: m.label })), mode, { label: t('Mode') })
        : '';
    }
    if (modesEl && showModes) {
      for (const b of modesEl.querySelectorAll('[data-seg="game-mode"]')) {
        b.setAttribute('aria-pressed', b.dataset.value === mode ? 'true' : 'false');
      }
    }

    // Optional secondary button (e.g. Update · 0.7.1); hold its width when it disappears so Co-op never slides under the pointer.
    const sec = game.secondary?.(state, mode) ?? null;
    const secEl = host.querySelector('#ctl-secondary');
    if (sec) {
      secEl.classList.remove('slot-hold');
      secEl.style.width = '';
      const secHtml = button(sec.label, {
        variant: sec.kind === 'update' ? 'upd' : '',
        icon: sec.icon,
        labelHtml: sec.label.includes(' · ') ? metaJoin(sec.label.split(' · ')) : '',
        disabled: sec.disabled,
        reason: sec.reason || sec.title || '',
        attrs: { 'data-ctl-secondary': '', 'data-focus-key': 'ctl-secondary' },
      });
      patchHtml(secEl, secHtml, { fallback: () => barFocusFallback(true) });
    } else {
      const prevBtn = secEl.querySelector('button');
      if (prevBtn) {
        const w = prevBtn.getBoundingClientRect?.().width || prevBtn.offsetWidth || 0;
        if (w > 0) {
          secEl.style.width = `${Math.ceil(w)}px`;
          secEl.classList.add('slot-hold');
        }
      }
      patchHtml(secEl, '', { fallback: () => barFocusFallback(true) });
    }

    // Primary button
    const pri = game.primary(state, mode);
    const priEl = host.querySelector('#ctl-primary');
    const hidePrimary = !!pri.hideOnOverview
      && route.tab === 'overview'
      && (!route.subpage || route.subpage.id === pri.hideOnSubpage);
    if (hidePrimary) {
      patchHtml(priEl, '', { fallback: () => barFocusFallback(false) });
    } else {
      const priHtml = button(pri.label, {
        variant: 'primary',
        icon: pri.icon,
        sublabel: pri.sublabel || '',
        busy: pri.busy,
        disabled: pri.disabled,
        reason: pri.reason,
        attrs: {
          'data-ctl-primary': '',
          'data-focus-key': 'ctl-primary',
          'data-hero-play': pri.play ? 'play' : '',
          'data-running': game.running?.(state) ? 'true' : false,
        },
      });
      patchHtml(priEl, priHtml, { fallback: () => barFocusFallback(false) });
    }
  }

  async function mountPage(game, route, opts = {}) {
    const token = ++navToken;
    teardownPage();

    const view = host.querySelector('#view');
    if (!view) return;

    let mod = null;
    let subTitle = '';
    let parentTabLabel = '';

    if (route.view === 'launcher') {
      mod = launcherSettings;
      const lp = Object.keys(route.params || {}).length ? `:${JSON.stringify(route.params)}` : '';
      mountedKey = `launcher:${route.launcherSection}${lp}`;
    } else {
      const mode = router.modeOf(game.id);
      if (route.subpage) {
        const entry = game.pages?.[route.subpage.id];
        mod = entry?.mod ?? null;
        subTitle = route.subpage.params?.title || route.subpage.params?.name || entry?.title || route.subpage.id;
        const target = router.backTarget?.();
        if (target?.subpage) {
          const targetEntry = game.pages?.[target.subpage.id];
          parentTabLabel = target.subpage.params?.title || target.subpage.params?.name || targetEntry?.title || route.subpage.params?.backLabel || t('Back');
        } else {
          const backTabId = target?.tab || route.tab;
          const parentTab = game.tabs(store.state, mode).find((tb) => tb.id === backTabId);
          parentTabLabel = route.subpage.params?.backLabel || parentTab?.label || t('Back');
        }
        mountedKey = `game:${game.id}:${route.tab}:${route.subpage.id}:${mode ?? ''}:${JSON.stringify(route.subpage.params || {})}`;
      } else if (route.tab === 'overview') {
        mod = game.overview;
        const tabP = Object.keys(route.params || {}).length ? `:${JSON.stringify(route.params)}` : '';
        mountedKey = `game:${game.id}:overview:${mode ?? ''}${tabP}`;
      } else {
        mod = game.pages?.[route.tab]?.mod ?? null;
        const tabP = Object.keys(route.params || {}).length ? `:${JSON.stringify(route.params)}` : '';
        mountedKey = `game:${game.id}:${route.tab}:${mode ?? ''}${tabP}`;
      }
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'page-host';
    if (route.view === 'game' && route.subpage) {
      wrapper.innerHTML = `<div class="subpage-head">
        ${button(parentTabLabel, { variant: 'quiet sm', icon: 'arrow-left', attrs: { 'data-subpage-back': '', 'data-pad-back': '', 'data-focus-key': 'subpage-back' } })}
        <h2>${esc(subTitle)}</h2>
      </div><div class="subpage-body"></div>`;
    } else if (route.view === 'launcher') {
      wrapper.innerHTML = `<div class="subpage-head">
        ${button(t('Back'), { variant: 'quiet sm', icon: 'arrow-left', attrs: { 'data-subpage-back': '', 'data-pad-back': '', 'data-focus-key': 'launcher-back' } })}
        <h2>${esc(t('Launcher settings'))}</h2>
      </div><div class="subpage-body"></div>`;
    }

    const pageRoot = wrapper.querySelector('.subpage-body') || wrapper;
    const ctx = makePageCtx(game, route, token);

    const slot = document.createElement('div');
    slot.className = 'rn-slot';
    drawRemoteNotices(slot, route, ctx.mode);
    view.replaceChildren(slot, wrapper);
    view.scrollTop = 0;

    if (mod?.render) {
      try {
        const dispose = await mod.render(pageRoot, ctx);
        if (typeof dispose === 'function') {
          if (token === navToken) leaving.push(dispose);
          else dispose();
        }
      } catch (e) {
        console.error(e);
        pageRoot.innerHTML = `<div class="one">${problem({ tone: 'danger', icon: 'circle-x', title: t('Not ready'), body: errText(e) })}</div>`;
      }
    }

    if (token !== navToken) return;

    if (opts.restore) {
      router.restoreViewState(opts.focusFallback);
    } else if (route.subpage) {
      wrapper.querySelector('[data-subpage-back]')?.focus({ preventScroll: true });
    } else if (route.view === 'launcher' && !route.params?.focus) {
      wrapper.querySelector('[data-subpage-back]')?.focus({ preventScroll: true });
    } else if (opts.focusGame || !document.activeElement || document.activeElement === document.body) {
      const target = host.querySelector('#ctl-primary button:not(:disabled)')
        || view.querySelector('.btn.primary:not(:disabled)')
        || host.querySelector('#game-nav [aria-current="page"]')
        || view;
      target?.focus({ preventScroll: true });
    }
  }

  function update(state, route, meta = {}) {
    if (route.view === 'launcher') {
      ensureLauncherChrome();
      const lp = Object.keys(route.params || {}).length ? `:${JSON.stringify(route.params)}` : '';
      const key = `launcher:${route.launcherSection}${lp}`;
      if (mountedKey !== key) mountPage(null, route, meta);
      return;
    }

    const game = getGame(route.gameId);
    if (!game) return;
    ensureGameChrome(game, state);
    patchGameBar(game, state, route);

    const mode = router.modeOf(game.id);
    const tabP = Object.keys(route.params || {}).length ? `:${JSON.stringify(route.params)}` : '';
    const key = route.subpage
      ? `game:${game.id}:${route.tab}:${route.subpage.id}:${mode ?? ''}:${JSON.stringify(route.subpage.params || {})}`
      : `game:${game.id}:${route.tab}:${mode ?? ''}${tabP}`;

    if (mountedKey !== key) {
      mountPage(game, route, meta);
    } else {
      drawRemoteNotices(host.querySelector('#view > .rn-slot'), route, mode);
    }
  }

  function refreshArt(state) {
    if (mountedView !== 'game' || !mountedGameId) return;
    const game = getGame(mountedGameId);
    const stage = host.querySelector('#stage');
    const slim = !!stage?.classList.contains('slim');
    const slot = host.querySelector('#stage-art-slot');
    if (game && slot) {
      slot.innerHTML = renderStageArt(game, { off: !game.installed(state) && !game.task(state), slim });
    }
    if (game) {
      patchHtml(host.querySelector('#stage-title-slot'), renderStageTitle(game));
    }
  }

  // Click delegation for game bar and sub-page back button
  const onClick = (e) => {
    if (e.target.closest('[data-open-pictures]')) {
      router.openSubpage('pictures');
      return;
    }
    const backBtn = e.target.closest('[data-subpage-back]');
    if (backBtn) {
      router.back();
      return;
    }
    const tabBtn = e.target.closest('#game-nav [data-tab]');
    if (tabBtn) {
      router.openTab(tabBtn.dataset.tab);
      return;
    }
    const segBtn = e.target.closest('#ctl-modes [data-seg="game-mode"]');
    if (segBtn && mountedGameId) {
      router.setMode(mountedGameId, segBtn.dataset.value);
      return;
    }
    const secBtn = e.target.closest('[data-ctl-secondary]');
    if (secBtn && !secBtn.disabled && mountedGameId) {
      const game = getGame(mountedGameId);
      const sec = game?.secondary?.(store.state, router.modeOf(mountedGameId));
      if (sec && !sec.disabled) sec.action(makePageCtx(game, router.route, navToken));
      return;
    }
    const priBtn = e.target.closest('[data-ctl-primary]');
    if (priBtn && !priBtn.disabled && mountedGameId) {
      const gameId = mountedGameId;
      const game = getGame(gameId);
      const mode = router.modeOf(gameId);
      const pri = game?.primary?.(store.state, mode);
      if (!pri || pri.disabled) return;
      if (!pri.play) {
        if (pri.install) router.rememberLastGame?.(gameId);
        pri.action(makePageCtx(game, router.route, navToken));
        return;
      }
      if (playGuarding) return;
      const token = navToken;
      playGuarding = true;
      router.runBeforePlay()
        .then((ok) => {
          if (!ok || token !== navToken || mountedGameId !== gameId) return;
          const fresh = game.primary?.(store.state, router.modeOf(gameId));
          if (fresh && !fresh.disabled && fresh.play) {
            router.rememberLastGame?.(gameId);
            fresh.action(makePageCtx(game, router.route, navToken));
          }
        })
        .finally(() => { playGuarding = false; });
    }
  };

  host.addEventListener('click', onClick);

  return {
    update,
    refreshArt,
    dispose() {
      teardownPage();
      host.removeEventListener('click', onClick);
      mountedGameId = null;
      mountedView = null;
    },
  };
}
