// SteamGridDB browser sub-page (?x=pictures-browse): browse heroes, 600x900 grids, logos or icons for any game.
// Works identically for every game: knows no game by name. Never displays, logs or sends the player's key anywhere else.
import '../style/pictures.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import {
  applyGamePictures,
  gamePicturesOf,
  griddbSrc,
  onArtLoaded,
} from '../shell/art.js';
import { button, errText, esc, icon, patchHtml, textField, toast } from '../ui/index.js';
import {
  STEAMGRIDDB_KEY_URL,
  artistLine,
  curatedForSlot,
  mergeBrowseItems,
  slotMeta,
} from './game-pictures-model.js';

export function render(host, ctx) {
  const game = ctx.game;
  const slot = slotMeta(ctx.params?.slot || 'bg');

  if (!game) {
    host.innerHTML = `<div class="one"><p class="dim pics-lead">${esc(t('Choose a game first.'))}</p></div>`;
    return () => {};
  }

  let disposed = false;
  let hasKey = false;
  let editingKey = false;
  let savingKey = false;
  let keyError = '';

  let griddbGameId = game.art?.griddbGame ?? null;
  let showSearch = !griddbGameId;
  let searchQuery = '';
  let searching = false;
  let matches = [];

  let items = curatedForSlot(game, slot.id);
  const thumbUrls = new Map(); // thumb CDN url -> resolved img src
  const loadingThumbs = new Set();
  let page = 0;
  let more = false;
  let loading = false;
  let pickingUrl = '';
  let loadError = '';

  host.innerHTML = `<div class="pics-browse">
    <p class="dim pics-lead">${esc(slot.browseHint())}</p>
    <div id="pb-key-slot"></div>
    <div id="pb-search-slot"></div>
    <div class="pics-error" id="pb-err" role="alert" hidden></div>
    <div id="pb-grid-slot"></div>
    <div id="pb-status-slot"></div>
    <div class="acts" id="pb-more-slot"></div>
    <div id="pb-key-footer"></div>
  </div>`;

  const keySlot = host.querySelector('#pb-key-slot');
  const searchSlot = host.querySelector('#pb-search-slot');
  const errEl = host.querySelector('#pb-err');
  const gridSlot = host.querySelector('#pb-grid-slot');
  const statusSlot = host.querySelector('#pb-status-slot');
  const moreSlot = host.querySelector('#pb-more-slot');
  const footerSlot = host.querySelector('#pb-key-footer');

  function renderError() {
    if (!loadError) {
      errEl.hidden = true;
      errEl.innerHTML = '';
    } else {
      errEl.hidden = false;
      errEl.innerHTML = `${icon('circle-alert')}<span>${esc(loadError)}</span>`;
    }
  }

  function renderKeyPanel() {
    if (hasKey && !editingKey) {
      patchHtml(keySlot, '');
      return;
    }
    const existingInput = keySlot.querySelector('#pb-api-key');
    const keepVal = existingInput ? existingInput.value : '';
    const focused = existingInput && document.activeElement === existingInput;

    const html = `<div class="pics-key-panel">
      <p>${esc(t('Browsing SteamGridDB needs your own free API key. Your key stays on this PC and is sent only to SteamGridDB.'))}</p>
      <div class="pics-key-form">
        ${textField('pb-api-key', '', t('SteamGridDB API key'), {
          type: 'password',
          label: t('SteamGridDB API key'),
          disabled: savingKey,
          attrs: { maxlength: '64', 'data-focus-key': 'pb-api-key' },
        })}
        ${button(t('Save'), {
          icon: 'key-round',
          busy: savingKey,
          disabled: savingKey,
          attrs: { 'data-pb-save-key': '', 'data-focus-key': 'pb-save-key' },
        })}
        ${button(t('Get a key'), {
          icon: 'external-link',
          attrs: { 'data-pb-open-key': '', 'data-focus-key': 'pb-open-key' },
        })}
        ${hasKey ? button(t('Cancel'), { attrs: { 'data-pb-cancel-key': '' } }) : ''}
      </div>
      ${keyError ? `<p class="form-error" role="alert">${esc(keyError)}</p>` : ''}
    </div>`;

    if (keySlot.dataset.html !== html) {
      keySlot.innerHTML = html;
      keySlot.dataset.html = html;
      const inp = keySlot.querySelector('#pb-api-key');
      if (inp && keepVal) inp.value = keepVal;
      if (inp && focused) inp.focus({ preventScroll: true });
    }
  }

  function renderSearchPanel() {
    if (!hasKey || !showSearch) {
      patchHtml(searchSlot, '');
      return;
    }
    const existingInput = searchSlot.querySelector('#pb-search');
    const focused = existingInput && document.activeElement === existingInput;

    const matchButtons = matches.length
      ? `<div class="pics-matches" role="group" aria-label="${esc(t('Matching games'))}">${matches.map((m) =>
        button(m.name, {
          variant: 'sm',
          attrs: {
            'data-pb-game': String(m.id),
            'aria-pressed': String(m.id === griddbGameId),
          },
        }),
      ).join('')}</div>`
      : '';

    const html = `<div class="pics-search-bar">
      ${textField('pb-search', searchQuery, t('Search SteamGridDB for a game'), {
        search: true,
        label: t('Search SteamGridDB for a game'),
        disabled: searching,
      })}
      ${button(t('Search'), {
        icon: 'search',
        busy: searching,
        disabled: searching,
        attrs: { 'data-pb-search-go': '' },
      })}
    </div>${matchButtons}`;

    if (searchSlot.dataset.html !== html) {
      searchSlot.innerHTML = html;
      searchSlot.dataset.html = html;
      const inp = searchSlot.querySelector('#pb-search');
      if (inp) inp.value = searchQuery;
      if (inp && focused) {
        inp.focus({ preventScroll: true });
        inp.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    }
  }

  function renderGrid() {
    if (!items.length) {
      patchHtml(gridSlot, '');
      return;
    }
    const currentUrl = gamePicturesOf(game.id)?.[slot.id]?.url || '';
    const modCls = slot.id === 'bg' ? '' : ` gr--${slot.id}`;
    const tiles = items.map((item, i) => {
      const checked = !!currentUrl && currentUrl === item.url;
      const src = thumbUrls.get(item.thumb) || '';
      const busy = pickingUrl === item.url;
      const preview = src
        ? `<img src="${esc(src)}" alt="" onerror="this.remove();" />`
        : `<span class="dim">${busy ? icon('loader-circle', 'spin') : ''}</span>`;
      return `<button type="button" role="radio" aria-checked="${checked ? 'true' : 'false'}" data-pb-pick="${i}" data-focus-key="pb-pick:${i}"${busy ? ' aria-busy="true"' : ''}>
        <span class="pv">${preview}</span>
        <span class="pics-artist cut" title="${esc(artistLine(item.artist))}">${esc(artistLine(item.artist))}</span>
      </button>`;
    }).join('');
    patchHtml(gridSlot, `<div class="gr${modCls}" role="radiogroup" aria-label="${esc(slot.browseTitle())}">${tiles}</div>`);
  }

  function renderStatusAndMore() {
    if (loading) {
      patchHtml(statusSlot, `<p class="pics-status">${icon('loader-circle', 'spin')}<span>${esc(t('Loading from SteamGridDB...'))}</span></p>`);
    } else if (hasKey && griddbGameId && !items.length && !loadError) {
      patchHtml(statusSlot, `<p class="pics-status">${esc(t('No matching pictures were found on SteamGridDB.'))}</p>`);
    } else {
      patchHtml(statusSlot, '');
    }

    const moreHtml = more
      ? button(t('Show more'), {
        busy: loading,
        disabled: loading,
        reason: loading ? t('Loading') : '',
        attrs: { 'data-pb-more': '', 'data-focus-key': 'pb-more' },
      })
      : '';
    patchHtml(moreSlot, moreHtml);

    if (hasKey) {
      const footerHtml = `<div class="pics-key-footer">
        <span>${esc(t('SteamGridDB API key: Added'))}</span>
        ${!showSearch ? button(t('Search another game'), { variant: 'sm', icon: 'search', attrs: { 'data-pb-show-search': '' } }) : ''}
        ${button(t('Change key'), { variant: 'sm', icon: 'key-round', attrs: { 'data-pb-edit-key': '' } })}
        ${button(t('Remove key'), { variant: 'sm', icon: 'trash-2', attrs: { 'data-pb-remove-key': '' } })}
      </div>`;
      patchHtml(footerSlot, footerHtml);
    } else {
      patchHtml(footerSlot, '');
    }
  }

  function paint() {
    if (disposed) return;
    renderKeyPanel();
    renderSearchPanel();
    renderError();
    renderGrid();
    renderStatusAndMore();
  }

  function ensureThumbs(list) {
    for (const item of list) {
      if (!item?.thumb || thumbUrls.has(item.thumb) || loadingThumbs.has(item.thumb)) continue;
      loadingThumbs.add(item.thumb);
      api.griddbThumb({ url: item.thumb })
        .then((path) => {
          const src = path ? griddbSrc(path) : '';
          thumbUrls.set(item.thumb, src);
          if (!disposed) renderGrid();
        })
        .catch(() => {
          thumbUrls.set(item.thumb, '');
        })
        .finally(() => loadingThumbs.delete(item.thumb));
    }
  }

  async function loadPage(nextPage, { reset = false } = {}) {
    if (!hasKey || !griddbGameId || loading) return;
    loading = true;
    loadError = '';
    if (reset) {
      items = griddbGameId === game.art?.griddbGame ? curatedForSlot(game, slot.id) : [];
      more = false;
    }
    paint();
    try {
      const res = await api.griddbAssets({ game: griddbGameId, kind: slot.griddbKind, page: nextPage });
      if (disposed) return;
      const incoming = res?.items || [];
      items = mergeBrowseItems(items, incoming);
      page = nextPage;
      more = !!res?.more;
      ensureThumbs(items);
    } catch (e) {
      if (disposed) return;
      loadError = errText(e);
    } finally {
      loading = false;
      paint();
    }
  }

  async function runSearch() {
    const q = searchQuery.trim();
    if (!q || searching) return;
    searching = true;
    loadError = '';
    paint();
    try {
      const res = await api.griddbSearch({ query: q });
      if (disposed) return;
      matches = Array.isArray(res) ? res : [];
      if (!matches.length) {
        loadError = t('No games matched on SteamGridDB.');
      } else if (matches.length === 1) {
        griddbGameId = matches[0].id;
        await loadPage(0, { reset: true });
      }
    } catch (e) {
      if (disposed) return;
      loadError = errText(e);
    } finally {
      searching = false;
      paint();
    }
  }

  async function saveKey() {
    const inp = keySlot.querySelector('#pb-api-key');
    const raw = (inp?.value || '').trim();
    if (!raw) {
      keyError = t('Enter your SteamGridDB API key.');
      renderKeyPanel();
      inp?.focus();
      return;
    }
    savingKey = true;
    keyError = '';
    paint();
    try {
      await api.griddbSetKey({ key: raw });
      if (inp) inp.value = '';
      if (disposed) return;
      hasKey = true;
      editingKey = false;
      toast(t('SteamGridDB API key saved.'), 'ok');
      if (griddbGameId) {
        await loadPage(0, { reset: true });
      } else {
        showSearch = true;
        paint();
      }
    } catch (e) {
      if (disposed) return;
      keyError = errText(e);
    } finally {
      savingKey = false;
      paint();
    }
  }

  async function removeKey() {
    try {
      await api.griddbSetKey({ key: '' });
      if (disposed) return;
      hasKey = false;
      editingKey = false;
      more = false;
      loadError = '';
      items = curatedForSlot(game, slot.id);
      toast(t('SteamGridDB API key removed.'), 'ok');
      paint();
    } catch (e) {
      toast(errText(e), 'error');
    }
  }

  async function pickItem(index) {
    const item = items[index];
    if (!item || pickingUrl) return;
    pickingUrl = item.url;
    loadError = '';
    renderGrid();
    try {
      const updated = await api.picturesSetGriddb({
        game: game.id,
        slot: slot.id,
        url: item.url,
        artist: item.artist || '',
      });
      if (disposed) return;
      applyGamePictures(game.id, updated);
      toast(slot.changed(), 'ok');
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      loadError = msg;
      toast(msg, 'error');
    } finally {
      pickingUrl = '';
      paint();
    }
  }

  // Initial load: check key state (never returns the key itself) and load curated + page 0 if key is present.
  ensureThumbs(items);
  paint();
  api.griddbHasKey()
    .then(async (ok) => {
      if (disposed) return;
      hasKey = !!ok;
      paint();
      if (hasKey && griddbGameId) {
        await loadPage(0, { reset: false });
      }
    })
    .catch(() => {});

  const offArt = onArtLoaded((id) => {
    if (!id || id === game.id) renderGrid();
  });

  const onClick = (e) => {
    const pickBtn = e.target.closest('[data-pb-pick]');
    if (pickBtn) {
      pickItem(Number(pickBtn.dataset.pbPick));
      return;
    }
    if (e.target.closest('[data-pb-more]:not(:disabled)')) {
      loadPage(page + 1);
      return;
    }
    if (e.target.closest('[data-pb-save-key]:not(:disabled)')) {
      saveKey();
      return;
    }
    if (e.target.closest('[data-pb-open-key]')) {
      api.openLink({ url: STEAMGRIDDB_KEY_URL }).catch((err) => toast(errText(err), 'error'));
      return;
    }
    if (e.target.closest('[data-pb-cancel-key]')) {
      editingKey = false;
      keyError = '';
      paint();
      return;
    }
    if (e.target.closest('[data-pb-edit-key]')) {
      editingKey = true;
      keyError = '';
      paint();
      keySlot.querySelector('#pb-api-key')?.focus();
      return;
    }
    if (e.target.closest('[data-pb-remove-key]')) {
      removeKey();
      return;
    }
    if (e.target.closest('[data-pb-show-search]')) {
      showSearch = true;
      paint();
      searchSlot.querySelector('#pb-search')?.focus();
      return;
    }
    if (e.target.closest('[data-pb-search-go]:not(:disabled)')) {
      runSearch();
      return;
    }
    const gameBtn = e.target.closest('[data-pb-game]');
    if (gameBtn) {
      griddbGameId = Number(gameBtn.dataset.pbGame);
      loadPage(0, { reset: true });
    }
  };

  const onInput = (e) => {
    if (e.target.id === 'pb-search') {
      searchQuery = e.target.value;
    }
  };

  const onKeyDown = (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'pb-api-key') {
      e.preventDefault();
      saveKey();
    } else if (e.target.id === 'pb-search') {
      e.preventDefault();
      runSearch();
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('keydown', onKeyDown);

  return () => {
    disposed = true;
    offArt();
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onInput);
    host.removeEventListener('keydown', onKeyDown);
  };
}
