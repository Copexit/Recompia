// Per-game custom pictures page (?x=pictures): background, card, logo, icon and header layout.
// Works identically for every game: knows no game by name. Updates every mounted surface immediately.
import '../style/pictures.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import {
  applyGamePictures,
  gamePicturesOf,
  onArtLoaded,
  renderSlotPreview,
  resolveLayout,
  resolvePicture,
} from '../shell/art.js';
import { button, confirm, errText, esc, icon, metaJoin, patchHtml, row, segmented, stepper, toast } from '../ui/index.js';
import {
  BG_POSITIONS,
  SLOTS,
  artistLine,
  displayPositionId,
  hasCustomPictures,
  slotMeta,
  stepPosition,
} from './game-pictures-model.js';

export function render(host, ctx) {
  const game = ctx.game;
  if (!game) {
    host.innerHTML = `<div class="one"><p class="dim pics-lead">${esc(t('Choose a game first.'))}</p></div>`;
    return () => {};
  }

  let busySlot = null;
  let busyLayout = false;
  let errorMsg = '';

  host.innerHTML = `<div class="one">
    <p class="dim pics-lead">${esc(t('Only you see these. The game itself is not changed.'))}</p>
    <div class="pics-error" id="pics-err" role="alert" hidden></div>
    <div class="rows pics" id="pics-slots"></div>
    <section>
      <h2>${esc(t('Layout'))}</h2>
      <div class="rows" id="pics-layout"></div>
    </section>
  </div>`;

  const errEl = host.querySelector('#pics-err');
  const slotsEl = host.querySelector('#pics-slots');
  const layoutEl = host.querySelector('#pics-layout');

  function setError(msg) {
    errorMsg = msg || '';
    if (!errorMsg) {
      errEl.hidden = true;
      errEl.innerHTML = '';
    } else {
      errEl.hidden = false;
      errEl.innerHTML = `${icon('circle-alert')}<span>${esc(errorMsg)}</span>`;
    }
  }

  function renderSlots() {
    const gp = gamePicturesOf(game.id);
    const html = SLOTS.map((slot) => {
      const custom = gp[slot.id];
      const isCustom = !!custom;
      const busy = busySlot === slot.id || busySlot === 'all';
      const credit = custom?.source === 'griddb' && custom.artist
        ? `<small class="row-detail">${metaJoin([artistLine(custom.artist), 'SteamGridDB'])}</small>`
        : '';
      return `<div class="row" data-slot-row="${esc(slot.id)}">
        ${renderSlotPreview(game, slot.id)}
        <div class="pics-info">
          <div class="pics-title">
            <span>${esc(slot.label())}</span>
            ${isCustom ? `<span class="pics-tag">${esc(t('Your picture'))}</span>` : ''}
          </div>
          <small class="row-detail">${esc(slot.detail())}</small>
          ${credit}
        </div>
        <div class="acts">
          ${button(t('From this PC'), {
            icon: 'folder-open',
            busy,
            disabled: busy,
            reason: busy ? t('One moment') : '',
            attrs: { 'data-pic-file': slot.id, 'data-focus-key': `pic-file:${slot.id}` },
          })}
          ${button('SteamGridDB', {
            icon: 'search',
            disabled: busy,
            reason: busy ? t('One moment') : '',
            attrs: { 'data-pic-browse': slot.id, 'data-focus-key': `pic-browse:${slot.id}` },
          })}
          ${isCustom ? button(t('Reset'), {
            disabled: busy,
            reason: busy ? t('One moment') : '',
            attrs: { 'data-pic-reset': slot.id, 'data-focus-key': `pic-reset:${slot.id}` },
          }) : ''}
        </div>
      </div>`;
    }).join('');
    patchHtml(slotsEl, html);
  }

  function renderLayout() {
    const gp = gamePicturesOf(game.id);
    const layout = resolveLayout(game);
    const hasLogo = !!resolvePicture(game, 'logo').src;
    const hasBg = !!resolvePicture(game, 'bg').src;
    const posId = displayPositionId(layout.bgPosition, game.art?.heroPosition || '50% 50%');
    const customized = hasCustomPictures(gp);

    const headerSeg = segmented(
      'pics-header',
      [
        { value: 'logo', label: t('Logo'), disabled: !hasLogo, reason: !hasLogo ? t('Add a logo first.') : '' },
        { value: 'name', label: t('Name') },
      ],
      hasLogo ? layout.header : 'name',
      { label: t('Show the game title as'), disabled: busyLayout },
    );

    const posStep = stepper(
      'pics-bg-pos',
      BG_POSITIONS.map((p) => ({ value: p.value, label: p.label() })),
      posId,
      {
        label: t('Part of the background to show'),
        disabled: busyLayout || !hasBg,
        reason: !hasBg ? t('Add a background first.') : '',
      },
    );

    const resetAllBtn = button(t('Reset all'), {
      disabled: !customized || busySlot === 'all',
      reason: !customized ? t('Already using the default pictures.') : t('One moment'),
      attrs: { 'data-pic-reset-all': '', 'data-focus-key': 'pic-reset-all' },
    });

    const html = [
      row(t('Show the game title as'), headerSeg),
      row(t('Part of the background to show'), posStep, {
        detail: t('For when the header cuts off a face.'),
      }),
      row(t('Reset all pictures'), resetAllBtn, {
        detail: t('Back to the ones that came with the launcher.'),
      }),
    ].join('');
    patchHtml(layoutEl, html);
  }

  function paint() {
    renderSlots();
    renderLayout();
  }

  paint();
  const offArt = onArtLoaded((id) => {
    if (!id || id === game.id) paint();
  });

  async function pickLocalFile(slotId) {
    setError('');
    busySlot = slotId;
    paint();
    try {
      const picked = await api.picturesPickFile();
      if (!picked) return;
      const updated = await api.picturesSetFile({ game: game.id, slot: slotId, path: picked });
      applyGamePictures(game.id, updated);
      toast(slotMeta(slotId).changed(), 'ok');
    } catch (e) {
      const msg = errText(e);
      setError(msg);
      toast(msg, 'error');
    } finally {
      busySlot = null;
      paint();
    }
  }

  async function resetSlot(slotId) {
    setError('');
    busySlot = slotId;
    paint();
    try {
      const updated = await api.picturesReset({ game: game.id, slot: slotId });
      applyGamePictures(game.id, updated);
      toast(slotMeta(slotId).restored(), 'ok');
    } catch (e) {
      const msg = errText(e);
      setError(msg);
      toast(msg, 'error');
    } finally {
      busySlot = null;
      paint();
    }
  }

  async function resetAll() {
    const ok = await confirm({
      title: t('Reset all pictures?'),
      body: t('Your custom pictures for {game} will be removed and replaced with the launcher defaults.', { game: game.name }),
      ok: t('Reset all'),
      danger: true,
    });
    if (!ok) return;
    setError('');
    busySlot = 'all';
    paint();
    try {
      const updated = await api.picturesReset({ game: game.id, slot: null });
      applyGamePictures(game.id, updated);
      toast(t('Pictures reset to default.'), 'ok');
    } catch (e) {
      const msg = errText(e);
      setError(msg);
      toast(msg, 'error');
    } finally {
      busySlot = null;
      paint();
    }
  }

  async function saveLayout(patch) {
    setError('');
    busyLayout = true;
    paint();
    try {
      const updated = await api.picturesSetLayout({ game: game.id, ...patch });
      applyGamePictures(game.id, updated);
    } catch (e) {
      const msg = errText(e);
      setError(msg);
      toast(msg, 'error');
    } finally {
      busyLayout = false;
      paint();
    }
  }

  const onClick = (e) => {
    const fileBtn = e.target.closest('[data-pic-file]');
    if (fileBtn && !fileBtn.disabled) {
      pickLocalFile(fileBtn.dataset.picFile);
      return;
    }

    const browseBtn = e.target.closest('[data-pic-browse]');
    if (browseBtn && !browseBtn.disabled) {
      const slot = slotMeta(browseBtn.dataset.picBrowse);
      ctx.openSubpage('pictures-browse', {
        slot: slot.id,
        title: slot.browseTitle(),
        backLabel: t('Pictures'),
      });
      return;
    }

    const resetBtn = e.target.closest('[data-pic-reset]');
    if (resetBtn && !resetBtn.disabled) {
      resetSlot(resetBtn.dataset.picReset);
      return;
    }

    if (e.target.closest('[data-pic-reset-all]:not(:disabled)')) {
      resetAll();
      return;
    }

    const segBtn = e.target.closest('[data-seg="pics-header"]');
    if (segBtn && !segBtn.disabled) {
      const next = segBtn.dataset.value;
      if (resolveLayout(game).header !== next) saveLayout({ header: next });
      return;
    }

    const stepBtn = e.target.closest('[data-step="pics-bg-pos"]');
    if (stepBtn && !stepBtn.disabled) {
      const cur = displayPositionId(resolveLayout(game).bgPosition, game.art?.heroPosition || '50% 50%');
      const next = stepPosition(cur, Number(stepBtn.dataset.delta || 0));
      saveLayout({ bg_position: next });
    }
  };

  host.addEventListener('click', onClick);

  return () => {
    offArt();
    host.removeEventListener('click', onClick);
  };
}
