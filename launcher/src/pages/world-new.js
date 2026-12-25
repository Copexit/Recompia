// New world sub-page: create a fresh world, copy the solo save, copy another save folder, import an old online co-op
// (v2) save, or pick an existing world folder on disk. Opens the new world's page when finished.
import '../style/worlds.css';
import { api } from '../api.js';
import { date, t } from '../i18n.js';
import { button, confirm, esc, icon, metaJoin, patchHtml, select, textField, toast } from '../ui/index.js';
import { normalizeWorldName } from '../world-server-model.js';
import {
  handleCommonWorldClick, saveFailsBannerHtml,
} from './world-shared.js';
import { coopStore } from './world-state.js';

export function render(host, ctx) {
  const stopPoll = coopStore.acquirePoll();
  let alive = true;
  let createdWorld = false;
  let createMode = 'fresh';   // 'fresh' | 'solo' | 'pick' | 'v2'
  let createSource = '';
  let extraV2 = [];

  host.innerHTML = `<div class="one">
    <div id="wn-banners"></div>
    <section>
      <div class="world-form">
        <div class="world-fld">
          <label for="wn-name">${esc(t('World name'))}</label>
          ${textField('wn-name', '', t('My Island'))}
        </div>
      </div>
    </section>
    <section>
      <h2>${esc(t('How to start your world'))}</h2>
      <div class="world-radios" id="wn-radios" role="radiogroup" aria-label="${esc(t('How to start your world'))}"></div>
      <div id="wn-v2"></div>
      <div id="wn-profile"></div>
      <div class="acts" id="wn-acts"></div>
    </section>
  </div>`;

  const bannersEl = host.querySelector('#wn-banners');
  const nameInputEl = host.querySelector('#wn-name');
  const radiosEl = host.querySelector('#wn-radios');
  const v2El = host.querySelector('#wn-v2');
  const profileEl = host.querySelector('#wn-profile');
  const actsEl = host.querySelector('#wn-acts');

  function allV2Saves(coop) {
    const base = coop.v2Saves ?? [];
    const seen = new Set();
    const out = [];
    for (const s of [...extraV2, ...base]) {
      if (!seen.has(s.path)) { seen.add(s.path); out.push(s); }
    }
    return out;
  }

  function draw() {
    const coop = coopStore.state;
    const running = Boolean(coop.status?.running);
    const v2List = allV2Saves(coop);
    const busy = coop.busy;

    const banners = [
      saveFailsBannerHtml(coop.status, coop.stopPending),
      running
        ? `<div class="prob prob-info" role="status">${icon('info')}<h2>${esc(t('Stop the world server first.'))}</h2></div>`
        : '',
    ].filter(Boolean).join('');
    patchHtml(bannersEl, banners);

    const freshDesc = coop.hasStarter
      ? t('Creates a brand-new island ready to host right away. No single-player save needed — your solo save is never touched.')
      : t('Creates a brand-new island with no single-player save needed. After creating, click Set up fresh world once to generate the island (your solo save is never touched).');

    const choices = [
      { id: 'fresh', title: t('Fresh new world'), detail: freshDesc },
      { id: 'solo', title: t('Copy my single-player save'), detail: t('Duplicates your single-player save into a separate co-op world. Your original solo save is never modified.') },
      { id: 'pick', title: t('Choose another save folder…'), detail: t('Your original single-player save is copied into a new world folder and never touched.') },
    ];
    if (v2List.length) {
      choices.push({
        id: 'v2',
        title: t('Saves from the first online co-op'),
        detail: `${v2List.length}`,
      });
    }

    patchHtml(radiosEl, choices.map((c) => {
      const checked = createMode === c.id;
      return `<button type="button" class="world-radio" role="radio" aria-checked="${checked ? 'true' : 'false'}" data-wn-mode="${esc(c.id)}" ${busy ? 'disabled' : ''}>
        <div>
          <strong>${esc(c.title)}</strong>
          <small>${esc(c.detail)}</small>
        </div>
        ${checked ? icon('check') : ''}
      </button>`;
    }).join(''));

    // V2 saves list when 'v2' selected (or after picking a folder that holds v2 saves)
    if (createMode === 'v2' && v2List.length) {
      patchHtml(v2El, `<div class="world-v2-list">
        <h3>${esc(t('Saves from the first online co-op'))}</h3>
        <div class="rows">${v2List.map((s, i) => `<div class="row">
          <div class="row-text">
            <span class="row-label">${esc(s.name)}</span>
            <small class="row-detail">${metaJoin([s.players.join(', '), s.saved_at ? date(s.saved_at * 1000) : ''])}</small>
            ${s.newer ? `<small class="row-detail">${esc(t('{player} hosted last and has a newer copy.', { player: s.newer }))}</small>` : ''}
          </div>
          <div class="row-control">
            ${button(t('Make a world from it…'), { variant: 'sm', icon: 'upload', disabled: busy, attrs: { 'data-wn-v2': String(i) } })}
          </div>
        </div>`).join('')}</div>
      </div>`);
    } else {
      patchHtml(v2El, '');
    }

    // Join as profile (used when copying a save if multiple profiles exist)
    const profiles = coop.profiles ?? [];
    if (profiles.length > 1 && createMode !== 'fresh') {
      if (document.activeElement?.id !== 'wn-join-profile') {
        patchHtml(profileEl, `<div class="world-form" style="margin-top:14px">
          <div class="world-fld">
            <label for="wn-join-profile">${esc(t('Join as'))}</label>
            ${select('wn-join-profile', profiles.map((p) => [p.id, p.name]), coop.joinProfileId, { label: t('Join as'), disabled: busy })}
          </div>
        </div>`);
      }
    } else {
      patchHtml(profileEl, '');
    }

    const createLabel = createMode === 'fresh' ? t('Create fresh world')
      : createMode === 'solo' ? t('Copy my single-player save')
      : createMode === 'pick' ? t('Choose another save folder…')
      : t('Create world');

    patchHtml(actsEl, [
      createMode !== 'v2'
        ? button(createLabel, {
            variant: 'primary sm',
            icon: createMode === 'pick' ? 'folder-open' : 'plus',
            busy,
            disabled: busy,
            attrs: { 'data-wn-act': 'create' },
          })
        : '',
      button(t('Choose a world folder'), {
        variant: 'sm',
        icon: 'folder-open',
        disabled: busy || running,
        reason: running ? t('Stop the world server first.') : t('Already have a world folder on disk?'),
        attrs: { 'data-wn-act': 'pick-existing' },
      }),
      button(t('Join a world'), {
        variant: 'quiet sm',
        icon: 'users',
        attrs: { 'data-wn-act': 'open-join' },
      }),
    ].join(''));
  }

  async function runCreate() {
    const name = normalizeWorldName(nameInputEl.value);
    if (createMode === 'fresh') {
      const created = await coopStore.createNewWorld(name);
      if (created && alive) {
        createdWorld = true;
        ctx?.openSubpage?.('world', { path: created.path, name: created.name });
      }
      return;
    }
    if (createMode === 'solo') {
      const created = await coopStore.createWorldFromSave({ name, sourceDir: null });
      if (created && alive) {
        createdWorld = true;
        ctx?.openSubpage?.('world', { path: created.path, name: created.name });
      }
      return;
    }
    if (createMode === 'pick') {
      const picked = await api.pickFolder({ title: t('Choose a save folder to copy'), start: createSource || null });
      if (!picked || !alive) return;
      createSource = picked;
      const found = await api.worldServerV2Saves({ dir: picked }).catch(() => []);
      if (found.length === 1 && found[0].path === picked) {
        const created = await coopStore.createFromV2Save(found[0], name);
        if (created && alive) {
          createdWorld = true;
          ctx?.openSubpage?.('world', { path: created.path, name: created.name });
        }
        return;
      }
      if (found.length) {
        extraV2 = [...found, ...extraV2.filter((s) => !found.some((f) => f.path === s.path))];
        createMode = 'v2';
        draw();
        toast(t('That folder holds saves from the first online co-op. Choose one in the list.'), 'ok');
        return;
      }
      const created = await coopStore.createWorldFromSave({ name, sourceDir: picked });
      if (created && alive) {
        createdWorld = true;
        ctx?.openSubpage?.('world', { path: created.path, name: created.name });
      }
    }
  }

  const onClick = async (e) => {
    if (handleCommonWorldClick(e.target, ctx, coopStore)) return;

    const modeBtn = e.target.closest('[data-wn-mode]');
    if (modeBtn && !modeBtn.disabled) {
      createMode = modeBtn.dataset.wnMode;
      draw();
      return;
    }

    const v2Btn = e.target.closest('[data-wn-v2]');
    if (v2Btn && !v2Btn.disabled) {
      const list = allV2Saves(coopStore.state);
      const save = list[Number(v2Btn.dataset.wnV2)];
      if (!save) return;
      const name = normalizeWorldName(nameInputEl.value) || normalizeWorldName(save.name);
      const created = await coopStore.createFromV2Save(save, name);
      if (created && alive) {
        createdWorld = true;
        ctx?.openSubpage?.('world', { path: created.path, name: created.name });
      }
      return;
    }

    const actBtn = e.target.closest('[data-wn-act]');
    if (!actBtn || actBtn.disabled) return;
    switch (actBtn.dataset.wnAct) {
      case 'create':
        await runCreate();
        return;
      case 'pick-existing': {
        const picked = await coopStore.pickWorldFolder();
        if (picked && alive) {
          createdWorld = true;
          ctx?.openSubpage?.('world', { path: picked });
        }
        return;
      }
      case 'open-join':
        ctx?.openSubpage?.('world-join');
        return;
    }
  };

  const onChange = (e) => {
    if (e.target.id === 'wn-join-profile') coopStore.setJoinProfile(e.target.value);
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  ctx?.beforeLeave?.(async () => {
    if (createdWorld || !nameInputEl.value.trim()) return true;
    return confirm({
      title: t('Unsaved changes'),
      body: t('Leave without creating this world?'),
      ok: t('Leave'),
      cancel: t('Stay'),
      danger: true,
      focusCancel: true,
    });
  });

  const offStore = ctx?.on?.(() => draw());
  coopStore.ensureLoaded().then(() => { if (alive) draw(); });
  draw();

  return () => {
    alive = false;
    stopPoll();
    offStore?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
  };
}
