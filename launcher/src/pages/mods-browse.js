// Browse mods sub-page (Recompia > Mods > Browse mods): community mod hub catalog with
// category filter, search, sorting, real ratings, details dialog, install/update progress,
// offline cached state, and game-version compatibility info.
import '../style/mods.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { gamePhase } from '../action.js';
import {
  authorLine, availableTags, cardAction, cardSummary, detailsView, filterBrowseCards, installQuestion,
  nextVote, ratingState, reviewNotice, runsCode, scopeBadge, tagLabel,
} from '../mods-model.js';
import { store } from '../store.js';
import {
  button, confirm, errText, esc, icon, iconButton, problem, progress, select, textField, toast,
} from '../ui/index.js';

const REPORT_URL = 'https://github.com/Dittobyte/modtopia/issues/new';
const gameActive = (s) => ['starting', 'running', 'finishing'].includes(gamePhase(s.game));
const questionHtml = (q) => q.lines.map((l) => `<p>${esc(l)}</p>`).join('');

function chipHtml(b) {
  const cls = b.kind ? `mod-tag ${b.kind}` : 'mod-tag';
  const ic = b.icon ? icon(b.icon) : '';
  return `<span class="${cls}">${ic}<span>${esc(b.text)}</span></span>`;
}

function linkBtn(url, label, ic = 'external-link') {
  if (!url) return '';
  return button(label, { variant: 'quiet sm', icon: ic, attrs: { 'data-act': 'link', 'data-url': url } });
}

export function render(host, ctx) {
  let disposed = false;
  let catalog = null;
  let catalogError = '';
  let ratings = null;
  let activeTag = '';
  let query = '';
  let sort = 'popular';
  let ratingBusy = false;
  let installingId = '';
  let loading = true;

  host.innerHTML = `<div class="mods-browse">
    <div id="browse-banners"></div>
    <div id="browse-notice"></div>
    <div class="mods-tools" id="browse-toolbar">
      <div class="cats" id="browse-cats" role="group" aria-label="${esc(t('Categories'))}"></div>
      <div class="mods-tools-right">
        ${select('browse-sort', [
          ['popular', t('Popular')],
          ['updates', t('Updates')],
          ['name', t('Name')],
        ], sort, { label: t('Sort by') })}
        ${textField('browse-search', '', t('Search mods'), { search: true, label: t('Search mods') })}
        ${button(t('Refresh'), { variant: 'quiet sm', icon: 'refresh-cw', id: 'browse-refresh', attrs: { 'data-act': 'refresh' } })}
      </div>
    </div>
    <div id="browse-grid"></div>
    <div id="browse-footer"></div>
  </div>`;

  const bannersEl = host.querySelector('#browse-banners');
  const noticeEl = host.querySelector('#browse-notice');
  const catsEl = host.querySelector('#browse-cats');
  const searchEl = host.querySelector('#browse-search');
  const sortEl = host.querySelector('#browse-sort');
  const refreshEl = host.querySelector('#browse-refresh');
  const gridEl = host.querySelector('#browse-grid');
  const footerEl = host.querySelector('#browse-footer');

  const coop = ctx?.mode === 'coop';
  const isBusy = () => !!installingId || loading;
  const installBlocked = (s = store.state) => coop || !!installingId || gameActive(s) || s.starting || !!s.task || !!catalog?.offline;
  const installBlockedReason = (s = store.state) => (
    coop ? t('Install and remove mods under Solo.')
      : catalog?.offline ? t('Installing needs the mod hub, which cannot be reached now.')
        : gameActive(s) ? t('Close the game to change your mods.')
          : s.task ? (s.task.label || t('One moment'))
            : installingId || s.starting ? t('One moment') : ''
  );

  function focusKey() {
    const a = document.activeElement;
    if (!a || !host.contains(a)) return null;
    if (a.id) return `#${CSS.escape(a.id)}`;
    if (a.dataset?.act) {
      const idx = a.dataset.index !== undefined ? `[data-index="${CSS.escape(a.dataset.index)}"]` : '';
      const vote = a.dataset.vote !== undefined ? `[data-vote="${CSS.escape(a.dataset.vote)}"]` : '';
      const tag = a.dataset.tag !== undefined ? `[data-tag="${CSS.escape(a.dataset.tag)}"]` : '';
      return `[data-act="${CSS.escape(a.dataset.act)}"]${idx}${vote}${tag}`;
    }
    return null;
  }

  function restoreFocus(key) {
    if (!key || host.contains(document.activeElement)) return;
    host.querySelector(key)?.focus({ preventScroll: true });
  }

  function patchNode(node, html) {
    if (!node || node.dataset.html === html) return;
    const key = focusKey();
    node.innerHTML = html;
    node.dataset.html = html;
    restoreFocus(key);
  }

  function drawBanners() {
    const s = store.state;
    const parts = [];
    if (s.app?.readiness?.kind === 'mods') {
      const dis = !!s.task || s.starting;
      parts.push(problem({
        tone: 'warn',
        title: t('Set up again'),
        body: fromBackend(s.app.readiness.detail),
        actions: button(t('Set up again'), {
          variant: 'sm',
          icon: 'wrench',
          disabled: dis,
          reason: dis ? (s.task?.label || t('One moment')) : '',
          attrs: { 'data-act': 'setup' },
        }),
      }));
    }
    if (coop) {
      parts.push(problem({ tone: 'info', body: t('Install and remove mods under Solo.') }));
    }
    if (gameActive(s)) {
      parts.push(problem({ tone: 'info', body: t('Close the game to change your mods.') }));
    } else if (!coop && !catalog?.offline && s.task) {
      parts.push(problem({ tone: 'info', body: s.task.label || t('One moment') }));
    }
    if (catalog?.offline) {
      parts.push(problem({
        tone: 'warn',
        title: t('Offline'),
        body: t('The mod hub cannot be reached: this is the last list the launcher saw. Installing needs the hub.'),
      }));
    }
    patchNode(bannersEl, parts.join(''));
  }

  function drawNotice() {
    const gameChip = catalog?.game
      ? `<span class="mod-tag ok">${icon('check')}<span>${esc(t('Works with your game version ({version})', { version: catalog.game }))}</span></span>`
      : '';
    const html = `<div class="mods-hub-info">
      <p class="dim">${esc(reviewNotice())}</p>
      ${gameChip}
    </div>`;
    patchNode(noticeEl, html);
  }

  function drawCats() {
    if (!catalog) {
      patchNode(catsEl, '');
      return;
    }
    const tags = availableTags(catalog.mods, catalog.tags);
    if (activeTag && !tags.includes(activeTag)) activeTag = '';
    if (!tags.length) {
      patchNode(catsEl, '');
      return;
    }
    const allBtn = `<button type="button" data-act="tag" data-tag="" aria-pressed="${activeTag === '' ? 'true' : 'false'}">${esc(t('All'))}</button>`;
    const tagBtns = tags.map((tag) => `<button type="button" data-act="tag" data-tag="${esc(tag)}" aria-pressed="${activeTag === tag ? 'true' : 'false'}">${esc(tagLabel(tag))}</button>`).join('');
    patchNode(catsEl, allBtn + tagBtns);
  }

  function cardHtml(c, i) {
    const act = cardAction(c);
    const isInstalling = !!installingId && installingId === c.id;
    const dis = installBlocked();
    const reason = installBlockedReason();

    let actionEl = '';
    if (isInstalling) {
      actionEl = button(t('Installing'), {
        variant: 'sm',
        icon: 'loader-circle',
        busy: true,
        disabled: true,
        reason: t('Installing {name}', { name: c.name }),
      });
    } else if (act === 'installed') {
      actionEl = `<span class="mod-tag ok">${icon('check')}<span>${esc(t('Installed'))}</span></span>`;
    } else if (act === 'soon') {
      actionEl = `<span class="mod-tag">${esc(t('Coming soon'))}</span>`;
    } else if (act === 'update') {
      actionEl = button(t('Update'), {
        variant: 'sm',
        icon: 'download',
        disabled: dis,
        reason: reason || t('Update to {version}', { version: c.version }),
        attrs: { 'data-act': 'install', 'data-index': i },
      });
    } else {
      actionEl = button(t('Install'), {
        variant: 'sm',
        icon: 'download',
        disabled: dis,
        reason,
        attrs: { 'data-act': 'install', 'data-index': i },
      });
    }

    const chips = c.soon ? [] : [scopeBadge(c)];
    if (runsCode(c)) chips.push({ text: t('Runs code on your PC'), kind: '' });
    if (c.network?.length || c.warnings?.includes('network')) chips.push({ text: t('Goes online'), kind: '' });
    if (c.installed && c.newer) chips.push({ text: t('{version} installed', { version: c.installed }), kind: 'upd' });

    const tagChips = c.soon ? [] : (c.tags || []).map((tag) => ({ text: tagLabel(tag), kind: '' }));

    const summary = cardSummary(c, 160);
    const subLine = c.soon ? c.repo : authorLine(c);

    const r = ratingState(c, ratings);
    const voteBtn = (vote, ic, n, label) => {
      const pressed = r.mine === vote;
      const vDis = ratingBusy || !!ratings?.offline;
      const vReason = ratings?.offline ? t('Ratings are offline.') : ratingBusy ? t('One moment') : '';
      return `<button type="button" class="btn quiet sm mod-vote${pressed ? ' on' : ''}" data-act="rate" data-index="${i}" data-vote="${vote}" aria-pressed="${pressed ? 'true' : 'false'}" aria-label="${esc(label)}" title="${esc(vDis && vReason ? vReason : label)}"${vDis ? ' disabled' : ''}>${icon(ic)}<span class="num">${n}</span></button>`;
    };
    const votesHtml = r
      ? `<div class="mg-votes">${voteBtn(1, 'thumbs-up', r.up, t('Thumbs up'))}${voteBtn(-1, 'thumbs-down', r.down, t('Thumbs down'))}</div>`
      : '';

    const allChips = [...chips, ...tagChips];

    return `<article class="mg-card" data-card-index="${i}">
      <div class="mg-head">
        <div class="mg-title">
          <h3><span class="mg-name">${esc(c.name)}</span>${c.version ? ` <span class="dim num">${esc(c.version)}</span>` : ''}</h3>
          <small class="dim mg-by cut" title="${esc(subLine)}">${esc(subLine)}</small>
        </div>
        <div class="mg-cta">${actionEl}</div>
      </div>
      ${isInstalling ? `<div class="mod-updating">${progress(null, { label: t('Installing {name}', { name: c.name }) })}</div>` : ''}
      ${summary ? `<p class="mg-desc">${esc(summary)}</p>` : ''}
      ${allChips.length ? `<div class="mod-chips">${allChips.map(chipHtml).join('')}</div>` : ''}
      <div class="mg-foot">
        ${votesHtml}
        <span class="sp"></span>
        ${button(t('Details'), { variant: 'quiet sm', icon: 'info', attrs: { 'data-act': 'details', 'data-index': i } })}
        ${c.page || c.source ? iconButton('external-link', t('Mod page'), { variant: 'quiet', attrs: { 'data-act': 'link', 'data-url': c.page || c.source } }) : ''}
      </div>
    </article>`;
  }

  function drawGrid() {
    if (refreshEl) {
      refreshEl.disabled = isBusy();
      refreshEl.title = isBusy() ? t('One moment') : t('Refresh');
    }

    if (catalogError) {
      patchNode(gridEl, problem({
        tone: 'danger',
        icon: 'circle-x',
        title: t('Could not load mod list'),
        body: catalogError,
        actions: button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-act': 'refresh' } }),
      }));
      return;
    }

    if (loading || !catalog) {
      patchNode(gridEl, `<div class="mods-loading">${icon('loader-circle', 'spin')}<span>${esc(t('Loading'))}</span></div>`);
      return;
    }

    if (!catalog.mods.length) {
      patchNode(gridEl, `<div class="mods-empty">
        ${icon('puzzle')}
        <div><strong>${esc(t('No mods for this game version yet'))}</strong></div>
      </div>`);
      return;
    }

    const shown = filterBrowseCards(catalog.mods, { tag: activeTag, query, sort, ratings });
    if (!shown.length) {
      const msg = activeTag && !query.trim()
        ? t('No mods match this tag')
        : t('No mods match your search');
      patchNode(gridEl, `<div class="mods-empty">
        ${icon('search')}
        <div>
          <strong>${esc(msg)}</strong>
          <div class="acts">${button(t('Show all'), { variant: 'sm', attrs: { 'data-act': 'clear-filters' } })}</div>
        </div>
      </div>`);
      return;
    }

    patchNode(gridEl, `<div class="mg">${shown.map(({ card, index }) => cardHtml(card, index)).join('')}</div>`);
  }

  function drawFooter() {
    if (!catalog) {
      patchNode(footerEl, '');
      return;
    }
    const ratedNote = !ratings ? ''
      : ratings.offline
        ? t('Ratings are offline.')
        : ratings.available
          ? t('Rate a mod with thumbs up or down; you do not need to install it. Counts update within a few minutes.')
          : t('Ratings are not available in this build.');
    const links = [
      linkBtn(catalog.hub, t('Mod hub')),
      linkBtn(catalog.hub, t('Submit a mod')),
      linkBtn(REPORT_URL, t('Report a problem')),
    ].filter(Boolean).join('');

    patchNode(footerEl, `<div class="mods-hub-foot">
      ${ratedNote ? `<p class="dim">${esc(ratedNote)}</p>` : ''}
      <div class="acts">${links}</div>
    </div>`);
  }

  function drawAll() {
    if (disposed) return;
    drawBanners();
    drawNotice();
    drawCats();
    drawGrid();
    drawFooter();
  }

  async function loadRatings(refresh = false) {
    try {
      const r = await api.modsRatings({ refresh });
      if (disposed) return;
      ratings = r;
      drawGrid();
      drawFooter();
    } catch (e) {
      console.warn('mods_ratings', e);
    }
  }

  async function loadCatalog(refresh = false) {
    loading = true;
    if (refresh) {
      catalog = null;
      catalogError = '';
    }
    drawAll();
    try {
      const next = await api.modsCatalog({ refresh });
      if (disposed) return;
      catalog = next;
      catalogError = '';
    } catch (e) {
      if (disposed) return;
      catalogError = errText(e);
    } finally {
      loading = false;
      drawAll();
    }
    if (!disposed && !catalogError) loadRatings(refresh);
  }

  async function installCard(index) {
    const c = catalog?.mods[Number(index)];
    if (!c || cardAction(c) === 'soon' || installingId) return;
    const q = installQuestion(c);
    if (!await confirm({ title: q.title, html: questionHtml(q), ok: q.ok })) return;
    installingId = c.id;
    drawAll();
    try {
      await api.modsInstall({ id: c.id });
      if (disposed) return;
      toast(t('{name} is installed', { name: c.name }), 'ok');
      installingId = '';
      store.refresh();
      await loadCatalog(false);
    } catch (e) {
      installingId = '';
      if (!disposed) {
        toast(errText(e), 'error');
        drawAll();
      }
    }
  }

  async function showDetails(index) {
    const c = catalog?.mods[Number(index)];
    if (!c) return;
    const d = detailsView(c);
    const html = `<p class="dim">${esc(d.by)}</p>
      ${d.description ? `<p class="mod-long selectable">${esc(d.description)}</p>` : ''}
      <h3 class="mod-dlg-sub">${esc(t('Good to know'))}</h3>
      <ul class="mod-dlg-list">${d.warnings.map((w) => `<li class="selectable">${esc(w)}</li>`).join('')}</ul>
      ${d.facts.map((f) => `<p class="dim">${esc(f)}</p>`).join('')}
      ${d.links.length ? `<div class="acts">${d.links.map((l) => linkBtn(l.url, l.label)).join('')}</div>` : ''}`;
    await confirm({
      title: d.title,
      html,
      ok: t('Close'),
      alert: true,
      onAct: (btn) => {
        if (btn.dataset.act === 'link' && btn.dataset.url) {
          api.openLink({ url: btn.dataset.url }).catch((err) => toast(errText(err), 'error'));
        }
      },
    });
  }

  async function rateCard(index, vote) {
    const c = catalog?.mods[Number(index)];
    const r = c && ratingState(c, ratings);
    if (!r || ratingBusy) return;
    const key = focusKey();
    ratingBusy = true;
    drawGrid();
    try {
      const next = await api.modsRate(c.key, nextVote(r.mine, vote));
      if (disposed) return;
      ratings = next;
      toast(t('Thanks. Counts update within a few minutes.'), 'ok');
    } catch (e) {
      if (!disposed) toast(errText(e), 'error');
    } finally {
      ratingBusy = false;
      if (!disposed) {
        drawGrid();
        restoreFocus(key);
      }
    }
  }

  const onClick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'tag':
        activeTag = activeTag === b.dataset.tag ? '' : (b.dataset.tag || '');
        drawCats();
        drawGrid();
        return;
      case 'clear-filters':
        activeTag = '';
        query = '';
        if (searchEl) searchEl.value = '';
        drawCats();
        drawGrid();
        searchEl?.focus({ preventScroll: true });
        return;
      case 'install':
        installCard(b.dataset.index);
        return;
      case 'details':
        showDetails(b.dataset.index);
        return;
      case 'rate':
        rateCard(b.dataset.index, Number(b.dataset.vote));
        return;
      case 'refresh':
        loadCatalog(true);
        return;
      case 'link':
        api.openLink({ url: b.dataset.url }).catch((err) => toast(errText(err), 'error'));
        return;
      case 'setup':
        store.startSetup();
        return;
    }
  };

  const onInput = (e) => {
    if (e.target === searchEl) {
      query = searchEl.value;
      drawGrid();
    }
  };

  const onChange = (e) => {
    if (e.target === sortEl) {
      sort = sortEl.value;
      drawGrid();
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('change', onChange);

  const offStore = ctx?.on?.((_s, why) => {
    if (['app', 'game', 'task', 'setup', 'update', 'storage'].includes(why)) drawAll();
  });

  loadCatalog(false);

  return () => {
    disposed = true;
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onInput);
    host.removeEventListener('change', onChange);
    offStore?.();
  };
}
