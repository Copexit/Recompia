// Games library view: tall growing cards up to 5 games, poster grid with filters and search from 6.
// Patches statuses and buttons in place on state updates so focus, hover and typed search text never reset.
import { t } from '../i18n.js';
import { getGames, orderedGames } from '../games/index.js';
import { button, esc, icon, iconButton, patchHtml, textField } from '../ui/index.js';
import { renderCardTitle, renderCover } from './art.js';
import { drawRemoteNotices } from './remote-notices.js';

const FILTERS = [
  { id: 'all', label: () => t('All games'), match: () => true },
  { id: 'installed', label: () => t('Installed'), match: (g, s) => g.installed(s) },
  { id: 'updates', label: () => t('Updates'), match: (g, s) => g.hasUpdate(s) },
  { id: 'new', label: () => t('Not installed'), match: (g, s) => !g.installed(s) },
];

export function mountLibrary(host, router, makeCtx) {
  let activeFilter = 'all';
  let query = '';
  let mode = null;      // 'cards' | 'grid'
  let cardOrderKey = '';
  let gridItemsKey = '';
  let initialFocused = false;

  function cardActionOf(g, state, gameMode) {
    if (g.hasCrash?.(state)) {
      return {
        label: t('Open'),
        icon: 'circle-alert',
        disabled: false,
        busy: false,
        play: false,
        action: (ctx) => ctx.openGame(g.id, { tab: 'overview', remember: true }),
      };
    }
    return g.primary(state, gameMode);
  }

  function cardUpdateOf(g, state, gameMode) {
    if (g.hasCrash?.(state) || g.task(state)) return null;
    const sec = g.secondary?.(state, gameMode);
    if (!sec || sec.kind !== 'update') return null;
    const shortLabel = sec.label.includes(' · ') ? sec.label.split(' · ')[0] : sec.label;
    return { ...sec, shortLabel };
  }

  function cardUpdateBtnHtml(g, upd) {
    if (!upd) return '';
    return button(upd.shortLabel, {
      variant: 'upd card-upd',
      icon: upd.icon,
      disabled: upd.disabled,
      reason: upd.reason || upd.title || upd.shortLabel,
      attrs: {
        'data-card-update': g.id,
        'data-focus-key': `lib-upd:${g.id}`,
        'aria-label': `${upd.shortLabel} ${g.name}`,
      },
    });
  }

  function gridUpdateBtnHtml(g, upd) {
    if (!upd) return '';
    return button(upd.shortLabel, {
      variant: 'upd sm lib-item-upd',
      icon: upd.icon,
      disabled: upd.disabled,
      reason: upd.reason || upd.title || '',
      attrs: {
        'data-card-update': g.id,
        'data-focus-key': `lib-upd:${g.id}`,
        'aria-label': `${upd.shortLabel} ${g.name}`,
      },
    });
  }

  function statusToneClass(tone) {
    if (tone === 'update' || tone === 'busy') return ' up';
    if (tone === 'error') return ' err';
    return '';
  }

  function patchActionButton(btn, p, isSoft, { iconOnly = false, gameName = '', running = false } = {}) {
    const ic = icon(p.icon, p.busy ? 'spin' : '');
    const html = iconOnly
      ? ic
      : p.sublabel
        ? `${ic}<span class="btn-stack"><span class="btn-lbl">${esc(p.label)}</span><span class="btn-sub cut">${esc(p.sublabel)}</span></span>`
        : `${ic}<span>${esc(p.label)}</span>`;
    if (btn.dataset.html !== html) {
      btn.innerHTML = html;
      btn.dataset.html = html;
    }
    if (!iconOnly) {
      btn.classList.toggle('soft', isSoft);
      btn.classList.toggle('has-sub', !!p.sublabel);
    }
    btn.disabled = !!p.disabled;
    if (running) btn.setAttribute('data-running', 'true');
    else btn.removeAttribute('data-running');
    if (p.busy) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
    if (gameName) btn.setAttribute('aria-label', `${p.label} ${gameName}`);
    if (p.disabled && p.reason) {
      btn.title = p.reason;
      btn.setAttribute('aria-description', p.reason);
    } else if (iconOnly) {
      btn.title = p.label;
      btn.removeAttribute('aria-description');
    } else if (p.reason) {
      btn.title = p.reason;
      btn.removeAttribute('aria-description');
    } else {
      btn.removeAttribute('title');
      btn.removeAttribute('aria-description');
    }
  }

  function renderCards(state) {
    const games = orderedGames(state, router.lastGameId);
    const key = games.map((g) => g.id).join(',');
    if (mode !== 'cards' || key !== cardOrderKey) {
      mode = 'cards';
      cardOrderKey = key;
      host.innerHTML = `<main class="lib-main" aria-labelledby="lib-heading">
        <h1 id="lib-heading" class="sr-only">${esc(t('Games'))}</h1>
        <div class="rn-slot"></div>
        <div class="cards" id="lib-cards" style="--cards:${games.length}">${games.map((g, i) => {
        const gMode = router.modeOf(g.id);
        const st = g.status(state, gMode);
        const p = cardActionOf(g, state, gMode);
        const upd = cardUpdateOf(g, state, gMode);
        const soft = i > 0;
        return `<article class="card" data-card="${esc(g.id)}" style="--c:${esc(g.colour)}">
          <button type="button" class="card-open" data-open-game="${esc(g.id)}" data-focus-key="lib-open:${esc(g.id)}" aria-label="${esc(t('Open {name}', { name: g.name }))}">
            <div class="cbox" style="view-transition-name:v-${esc(g.id)}">${renderCover(g, { off: !g.installed(state) && !g.task(state), hideLogo: true })}</div>
          </button>
          <div class="card-ft">
            <h2 class="cd" data-card-title>${renderCardTitle(g)}</h2>
            <span class="card-status num${statusToneClass(st.tone)}" data-card-status>${esc(st.text)}</span>
            <div class="card-acts">
              ${button(p.label, {
                variant: soft ? 'primary soft' : 'primary',
                icon: p.icon,
                sublabel: p.sublabel || '',
                busy: p.busy,
                disabled: p.disabled,
                reason: p.reason,
                attrs: {
                  'data-card-play': g.id,
                  'data-focus-key': `lib-play:${g.id}`,
                  'data-running': g.running?.(state) ? 'true' : false,
                  'aria-label': `${p.label} ${g.name}`,
                },
              })}
              <span class="card-upd-slot" data-card-upd-slot="${esc(g.id)}">${cardUpdateBtnHtml(g, upd)}</span>
            </div>
          </div>
        </article>`;
      }).join('')}</div></main>`;
      return;
    }

    // Patch statuses and buttons in place so hover growth and keyboard focus stay intact.
    for (let i = 0; i < games.length; i++) {
      const g = games[i];
      const card = host.querySelector(`[data-card="${CSS.escape(g.id)}"]`);
      if (!card) continue;
      const gMode = router.modeOf(g.id);
      const st = g.status(state, gMode);
      const stEl = card.querySelector('[data-card-status]');
      if (stEl) {
        stEl.textContent = st.text;
        stEl.classList.toggle('up', st.tone === 'update' || st.tone === 'busy');
        stEl.classList.toggle('err', st.tone === 'error');
      }
      const p = cardActionOf(g, state, gMode);
      const playBtn = card.querySelector('[data-card-play]');
      if (playBtn) patchActionButton(playBtn, p, i > 0, { gameName: g.name, running: !!g.running?.(state) });
      const updSlot = card.querySelector('[data-card-upd-slot]');
      if (updSlot) {
        const nextUpdHtml = cardUpdateBtnHtml(g, cardUpdateOf(g, state, gMode));
        if (!nextUpdHtml) {
          const prevBtn = updSlot.querySelector('button');
          const w = prevBtn?.getBoundingClientRect?.().width || prevBtn?.offsetWidth || 0;
          if (w > 0) {
            updSlot.style.width = `${Math.ceil(w)}px`;
            updSlot.classList.add('slot-hold');
          }
        } else {
          updSlot.classList.remove('slot-hold');
          updSlot.style.width = '';
        }
        patchHtml(updSlot, nextUpdHtml, {
          fallback: () => card.querySelector('[data-card-play]'),
        });
      }
      const cv = card.querySelector('.cv');
      if (cv) cv.classList.toggle('off', !g.installed(state) && !g.task(state));
    }
  }

  function renderGridItems(state) {
    const all = orderedGames(state, router.lastGameId);
    const filter = FILTERS.find((f) => f.id === activeFilter) || FILTERS[0];
    const q = query.trim().toLowerCase();
    const filtered = all.filter((g) => filter.match(g, state) && (!q || g.name.toLowerCase().includes(q)));

    // Update filter counts and pressed states in place
    for (const f of FILTERS) {
      const btn = host.querySelector(`[data-lib-filter="${f.id}"]`);
      if (!btn) continue;
      btn.setAttribute('aria-pressed', activeFilter === f.id ? 'true' : 'false');
      const countEl = btn.querySelector('.n');
      if (countEl) countEl.textContent = String(all.filter((g) => f.match(g, state)).length);
    }

    const wrap = host.querySelector('#lib-wrap');
    if (!wrap) return;
    const key = filtered.map((g) => g.id).join(',');
    if (key !== gridItemsKey) {
      gridItemsKey = key;
      if (!filtered.length) {
        wrap.innerHTML = `<div class="lib-none"><span>${esc(t('No game matches.'))}</span>${button(t('Show all games'), { attrs: { 'data-lib-clear': '' } })}</div>`;
        return;
      }
      wrap.innerHTML = `<div class="lib-grid">${filtered.map((g) => {
        const gMode = router.modeOf(g.id);
        const st = g.status(state, gMode);
        const p = cardActionOf(g, state, gMode);
        const upd = cardUpdateOf(g, state, gMode);
        return `<article class="lib-item" data-item="${esc(g.id)}">
          <button type="button" class="lib-item-open" data-open-game="${esc(g.id)}" data-focus-key="lib-open:${esc(g.id)}" aria-label="${esc(t('Open {name}', { name: g.name }))}">
            <div class="cbox" style="view-transition-name:v-${esc(g.id)}">${renderCover(g, { off: !g.installed(state) && !g.task(state) })}</div>
          </button>
          <h2 class="lib-item-name cut" title="${esc(g.name)}">${esc(g.name)}</h2>
          <small class="lib-item-status num cut${statusToneClass(st.tone)}" data-item-status title="${esc(st.text)}">${esc(st.text)}</small>
          ${iconButton(p.icon, `${p.label} ${g.name}`, {
            round: true,
            busy: p.busy,
            disabled: p.disabled,
            reason: p.reason,
            attrs: { 'data-card-play': g.id, 'data-focus-key': `lib-play:${g.id}` },
          })}
          <span class="lib-item-upd-slot" data-card-upd-slot="${esc(g.id)}">${gridUpdateBtnHtml(g, upd)}</span>
        </article>`;
      }).join('')}</div>`;
      return;
    }

    for (const g of filtered) {
      const item = wrap.querySelector(`[data-item="${CSS.escape(g.id)}"]`);
      if (!item) continue;
      const gMode = router.modeOf(g.id);
      const st = g.status(state, gMode);
      const stEl = item.querySelector('[data-item-status]');
      if (stEl) {
        stEl.textContent = st.text;
        stEl.title = st.text;
        stEl.classList.toggle('up', st.tone === 'update' || st.tone === 'busy');
        stEl.classList.toggle('err', st.tone === 'error');
      }
      const p = cardActionOf(g, state, gMode);
      const playBtn = item.querySelector('[data-card-play]');
      if (playBtn) patchActionButton(playBtn, p, false, { iconOnly: true, gameName: g.name });
      const updSlot = item.querySelector('[data-card-upd-slot]');
      if (updSlot) {
        patchHtml(updSlot, gridUpdateBtnHtml(g, cardUpdateOf(g, state, gMode)), {
          fallback: () => item.querySelector('[data-card-play]'),
        });
      }
      const cv = item.querySelector('.cv');
      if (cv) cv.classList.toggle('off', !g.installed(state) && !g.task(state));
    }
  }

  function renderGrid(state) {
    if (mode !== 'grid') {
      mode = 'grid';
      gridItemsKey = '__init__';
      const filterButtons = FILTERS.map((f) =>
        `<button type="button" data-lib-filter="${f.id}" aria-pressed="${activeFilter === f.id ? 'true' : 'false'}">${esc(f.label())} <span class="num n">0</span></button>`,
      ).join('');
      host.innerHTML = `<main class="lib-main" aria-labelledby="lib-heading">
        <h1 id="lib-heading" class="sr-only">${esc(t('Games'))}</h1>
        <div class="rn-slot"></div>
        <div class="lib-filters" role="toolbar" aria-label="${esc(t('Games'))}">
          ${filterButtons}
          ${textField('lib-search', query, t('Find a game'), { search: true, label: t('Find a game') })}
        </div>
        <div class="lib-wrap scroll" id="lib-wrap"></div>
      </main>`;
    }
    renderGridItems(state);
  }

  function ensureInitialFocus() {
    if (initialFocused || typeof document === 'undefined') return;
    if (document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) {
      initialFocused = true;
      return;
    }
    const first = host.querySelector('.card:first-child [data-card-play]:not(:disabled), .lib-item:first-child [data-card-play]:not(:disabled)');
    if (first) {
      first.focus({ preventScroll: true });
      initialFocused = true;
    }
  }

  function update(state) {
    if (getGames().length <= 5) renderCards(state);
    else renderGrid(state);
    drawRemoteNotices(host.querySelector('.lib-main > .rn-slot'), { view: 'library' });
    ensureInitialFocus();
  }

  function refreshArt(state) {
    const games = getGames();
    for (const g of games) {
      const box = host.querySelector(`[data-open-game="${CSS.escape(g.id)}"] .cbox`);
      if (box) box.innerHTML = renderCover(g, { off: !g.installed(state) && !g.task(state), hideLogo: mode === 'cards' });
      const title = host.querySelector(`[data-card="${CSS.escape(g.id)}"] [data-card-title]`);
      if (title) title.innerHTML = renderCardTitle(g);
    }
  }

  const onClick = (e) => {
    const open = e.target.closest('[data-open-game]');
    if (open) {
      router.openGame(open.dataset.openGame, { tab: 'overview' });
      return;
    }
    const updBtn = e.target.closest('[data-card-update]');
    if (updBtn && !updBtn.disabled) {
      const id = updBtn.dataset.cardUpdate;
      const g = getGames().find((x) => x.id === id);
      if (!g) return;
      const upd = cardUpdateOf(g, makeCtx().state, router.modeOf(id));
      if (upd && !upd.disabled && typeof upd.action === 'function') {
        router.rememberLastGame?.(id);
        upd.action(makeCtx(g));
      }
      return;
    }
    const play = e.target.closest('[data-card-play]');
    if (play && !play.disabled) {
      const id = play.dataset.cardPlay;
      const g = getGames().find((x) => x.id === id);
      if (!g) return;
      const p = cardActionOf(g, makeCtx().state, router.modeOf(id));
      if (!p.disabled && typeof p.action === 'function') {
        if (p.play && typeof router.runBeforePlay === 'function') {
          router.runBeforePlay().then((ok) => {
            if (!ok) return;
            const fresh = cardActionOf(g, makeCtx().state, router.modeOf(id));
            if (!fresh.disabled && typeof fresh.action === 'function') {
              if (fresh.play || fresh.install) router.rememberLastGame?.(id);
              fresh.action(makeCtx(g));
            }
          });
        } else {
          if (p.play || p.install) router.rememberLastGame?.(id);
          p.action(makeCtx(g));
        }
      }
      return;
    }
    const flt = e.target.closest('[data-lib-filter]');
    if (flt) {
      activeFilter = flt.dataset.libFilter;
      renderGridItems(makeCtx().state);
      return;
    }
    if (e.target.closest('[data-lib-clear]')) {
      activeFilter = 'all';
      query = '';
      const input = host.querySelector('#lib-search');
      if (input) input.value = '';
      renderGridItems(makeCtx().state);
      input?.focus();
    }
  };

  const onInput = (e) => {
    if (e.target.id === 'lib-search') {
      query = e.target.value;
      renderGridItems(makeCtx().state);
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);

  return {
    update,
    refreshArt,
    dispose() {
      host.removeEventListener('click', onClick);
      host.removeEventListener('input', onInput);
    },
  };
}
