// Recompia Achievements sub-page: Community Achievements tracker, mod status & locks,
// own and community counts, rarest achievements, pictures and MIT licence, stale and offline handling.
import '../style/achievements.css';
import { api } from '../api.js';
import { language, num, t } from '../i18n.js';
import { store } from '../store.js';
import { allowQuestion, installQuestion, unlockQuestion } from '../mods-model.js';
import {
  PICTURES_LICENCE,
  dateText,
  earnedCount,
  groupList,
  lockLines,
  modActions,
  modLine,
  modState,
  percentText,
  rarest,
  sharingText,
  totals,
} from '../achievements-model.js';
import { button, confirm, errText, esc, icon, metaJoin, problem, progress, toast } from '../ui/index.js';

const pictureHtml = (item) =>
  `<span class="ach-pic">${item.picture ? `<img src="${esc(item.picture)}" alt="" draggable="false">` : icon('trophy')}</span>`;

export async function render(host, _ctx) {
  let alive = true;
  let view = null;
  let error = '';
  let modsView = null;
  let busy = false;
  let sharingOpen = false;

  host.innerHTML = `<div class="ach-page" id="ach-root"></div>`;
  const root = host.querySelector('#ach-root');

  function modCardHtml(state) {
    const btnMap = {
      install: () => button(t('Install the mod'), { variant: 'primary sm', icon: 'download', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'install' } }),
      folder: () => button(t('Open mods folder'), { variant: 'sm', icon: 'folder-open', attrs: { 'data-act': 'folder' } }),
      enable: () => button(t('Switch the mod on'), { variant: 'primary sm', icon: 'check', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'enable' } }),
      share: () => button(t('Turn sharing on'), { variant: 'sm', icon: 'users', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'share' } }),
      unlock: () => button(t('Unlock the mod'), { variant: 'quiet sm', icon: 'lock-open', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'unlock' } }),
      lock: () => button(t('Lock the mod'), { variant: 'quiet sm', icon: 'lock', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'lock' } }),
      'unlock-sharing': () => button(t('Unlock sharing'), { variant: 'quiet sm', icon: 'lock-open', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'unlock-sharing' } }),
      'lock-sharing': () => button(t('Lock sharing'), { variant: 'quiet sm', icon: 'lock', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-act': 'lock-sharing' } }),
    };
    const actions = modActions(state).map((a) => btnMap[a]?.() ?? '').join('');
    const message = state.mod?.message ? `<p class="dim selectable">${esc(state.mod.message)}</p>` : '';
    const locks = lockLines(state).map((l) => `<p class="dim">${esc(l)}</p>`).join('');
    return `<section class="ach-mod">
      <p>${esc(modLine(state))}</p>
      ${message}
      ${locks}
      <p class="dim">${esc(sharingText())}</p>
      ${actions ? `<div class="acts">${actions}</div>` : ''}
    </section>`;
  }

  function summaryHtml() {
    const earned = earnedCount(view.list, view.earned);
    const total = view.list.length;
    const pct = total > 0 ? Math.round((earned / total) * 100) : 0;
    const all = totals(view);
    const ratioText = t('{n} of {total}', { n: num(earned), total: num(total) });
    const countLabel = `${ratioText} ${t('Earned')}`;
    return `<div class="ach-top">
      <div class="ach-summary">
        <p class="ach-count num">${esc(ratioText)} <span class="dim">${esc(t('Earned'))}</span></p>
        ${progress(pct, { label: countLabel })}
        ${all ? `<div class="ach-totals num">
          <span><strong>${esc(num(all.players))}</strong> ${esc(t('Players sharing'))}</span>
          <span><strong>${esc(num(all.earned))}</strong> ${esc(t('Achievements earned in total'))}</span>
        </div>` : ''}
      </div>
      <div>
        ${button(t('Refresh'), {
          variant: 'quiet sm',
          icon: 'refresh-cw',
          busy,
          disabled: busy,
          reason: busy ? t('Loading') : '',
          attrs: { 'data-act': 'refresh' },
        })}
      </div>
    </div>`;
  }

  function pctDetail(item) {
    const pct = percentText(item.players, view.stats?.players);
    return pct ? `${t('{percent} of players', { percent: pct })} (${num(item.players)})` : '';
  }

  function rarestHtml() {
    const rare = rarest(view.list);
    if (!rare.length) return '';
    return `<section class="ach-section ach-rare">
      <h2>${esc(t('Rarest right now'))}</h2>
      <ul class="ach-grid">
        ${rare.map((a) => {
          const have = Object.hasOwn(view.earned, a.id);
          const pct = pctDetail(a);
          return `<li class="ach-item${have ? ' got' : ''}">
            ${pictureHtml(a)}
            <span class="ach-name">${esc(a.name)}</span>
            ${pct ? `<span class="ach-desc num">${esc(pct)}</span>` : ''}
          </li>`;
        }).join('')}
      </ul>
    </section>`;
  }

  function itemHtml(a) {
    const have = Object.hasOwn(view.earned, a.id);
    const at = view.earned[a.id];
    const pct = pctDetail(a);
    const status = have
      ? `<span class="ach-status num">${icon('check')}${esc(at > 0 ? dateText(at, language) : t('Earned'))}</span>`
      : `<span class="ach-status">${esc(t('Not yet'))}</span>`;
    const subParts = [a.desc, pct].filter(Boolean);
    return `<li class="ach-item${have ? ' got' : ''}">
      ${pictureHtml(a)}
      <span class="ach-name">${esc(a.name)}</span>
      ${status}
      <span class="ach-desc">${metaJoin(subParts)}</span>
    </li>`;
  }

  function draw() {
    if (error) {
      root.innerHTML = `<div class="one">${problem({
        tone: 'danger',
        icon: 'circle-x',
        title: t('Achievements'),
        body: error,
        actions: button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', disabled: busy, attrs: { 'data-act': 'refresh' } }),
      })}</div>`;
      return;
    }

    if (!view) {
      root.innerHTML = `<div class="ach-loading">${icon('loader-circle', 'spin')}<span>${esc(t('Loading'))}</span></div>`;
      return;
    }

    let statsBanner = '';
    if (!view.stats) {
      statsBanner = problem({ tone: 'info', body: t("Everyone's counts are not available right now.") });
    } else if (view.stats.kept) {
      statsBanner = problem({ tone: 'warn', body: t('The counts cannot be reached: these are the last ones the launcher saw.') });
    }

    const state = modState(modsView, view.mod_id);
    const topModCard = state.kind !== 'sharing' ? modCardHtml(state) : '';
    const groups = groupList(view.list)
      .map((g) => `<section class="ach-section"><h2>${esc(g.title)}</h2><ul class="ach-grid">${g.items.map(itemHtml).join('')}</ul></section>`)
      .join('');

    const sharingBtn = state.kind === 'sharing'
      ? button(t('Sharing'), {
        variant: 'sm',
        attrs: { 'data-act': 'toggle-sharing', 'aria-expanded': sharingOpen ? 'true' : 'false' },
      })
      : '';

    const footerHtml = `<div class="ach-foot">
      <div class="ach-foot-row">
        <span class="ach-foot-note">${esc(t('Counts come from players who share theirs.'))}</span>
        ${sharingBtn}
        ${button(t("Pictures' licence"), { variant: 'quiet sm', icon: 'file-text', attrs: { 'data-act': 'licence' } })}
      </div>
      ${state.kind === 'sharing' && sharingOpen ? modCardHtml(state) : ''}
      <p class="ach-foot-note">${esc(t("Counts from the Modtopia community service: players of the parent project and Recompia together. Names and descriptions are the mod's own, in English. Pictures: the Modtopia contributors (MIT)."))}</p>
    </div>`;

    root.innerHTML = `${summaryHtml()}${statsBanner}${topModCard}${rarestHtml()}${groups}${footerHtml}`;
  }

  function redraw() {
    if (!alive) return;
    const act = host.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    draw();
    if (act) host.querySelector(`[data-act="${CSS.escape(act)}"]:not([disabled])`)?.focus({ preventScroll: true });
  }

  async function loadMods() {
    try {
      modsView = await api.modsList({ active: true });
    } catch (e) {
      console.warn('mods_list', e);
      modsView = null;
    }
  }

  async function load(refresh = false) {
    if (busy) return;
    busy = true;
    if (refresh) {
      view = null;
      error = '';
      draw();
    }
    try {
      [view] = await Promise.all([api.achievementsView({ refresh }), loadMods()]);
      error = '';
    } catch (e) {
      error = errText(e);
    }
    busy = false;
    redraw();
  }

  async function change(call) {
    if (busy) return;
    busy = true;
    redraw();
    try {
      modsView = await call();
      await loadMods();
    } catch (e) {
      toast(errText(e), 'error');
    }
    busy = false;
    redraw();
    store.refresh();
  }

  async function enable() {
    const { mod } = modState(modsView, view.mod_id);
    if (!mod) return;
    let allow = false;
    if (mod.needs_yes) {
      const q = allowQuestion(mod);
      allow = await confirm({ title: q.title, html: q.lines.map((l) => `<p>${esc(l)}</p>`).join(''), ok: q.ok });
      if (!alive || !allow) return;
    }
    await change(() => api.modsSetEnabled({ id: mod.id, on: true, allow, profile: mod.locked ? null : modsView?.profile }));
  }

  async function install() {
    let card = null;
    try {
      card = (await api.modsCatalog({})).mods.find((c) => c.id === view.mod_id && c.available);
    } catch (e) {
      toast(errText(e), 'error');
      return;
    }
    if (!alive) return;
    if (!card) {
      toast(t('The mod hub cannot be reached: this is the last list the launcher saw.'), 'error');
      return;
    }
    const q = installQuestion(card);
    const ok = await confirm({ title: q.title, html: q.lines.map((l) => `<p>${esc(l)}</p>`).join(''), ok: q.ok });
    if (!alive || !ok) return;
    await change(() => api.modsInstall({ id: card.id }));
  }

  function licence() {
    return confirm({
      title: t("Pictures' licence"),
      html: `<pre class="ach-licence selectable">${esc(PICTURES_LICENCE)}</pre>`,
      ok: t('Close'),
      alert: true,
    });
  }

  async function shareOn() {
    const { mod } = modState(modsView, view.mod_id);
    if (mod) {
      await change(() => api.modsSetSetting({
        id: mod.id,
        key: 'share',
        number: 1,
        profile: modsView?.locks?.sharing ? null : modsView?.profile,
      }));
    }
  }

  async function setLock(what, locked) {
    if (!locked) {
      const q = unlockQuestion(what);
      const ok = await confirm({
        title: q.title,
        html: q.lines.map((l) => `<p>${esc(l)}</p>`).join(''),
        ok: q.ok,
        danger: true,
      });
      if (!alive || !ok) return;
    }
    await change(() => api.modsSetLock({ what, locked }));
  }

  const onClick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'refresh': return load(true);
      case 'enable': return enable();
      case 'share': return shareOn();
      case 'install': return install();
      case 'unlock': return setLock('mod', false);
      case 'lock': return setLock('mod', true);
      case 'unlock-sharing': return setLock('sharing', false);
      case 'lock-sharing': return setLock('sharing', true);
      case 'licence': return licence();
      case 'toggle-sharing':
        sharingOpen = !sharingOpen;
        redraw();
        return;
      case 'folder':
        return api.openModsDir().catch((err) => toast(errText(err), 'error'));
    }
  };

  host.addEventListener('click', onClick);

  draw();
  await load();

  return () => {
    alive = false;
    host.removeEventListener('click', onClick);
  };
}
