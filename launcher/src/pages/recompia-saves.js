// Recompia Saves tab: profiles, play time, backups, save folder, save import (Solo), and co-op saves overview (Co-op).
import '../style/saves.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import { joinProfile, pickJoinProfile } from '../join-profile.js';
import { applyEdits, makeSource, splitEdits } from '../settings-schema.js';
import { isGameBusy, normalizeSaveDirInput, saveDirWarning, saveSettingEdits, saveSettingsValues } from '../saves-model.js';
import { createProfileHandlers, renderProfilesHtml } from './saves-profiles.js';
import { createBackupHandlers, renderBackupListHtml, renderBackupSettingsHtml } from './saves-backups.js';
import {
  createFolderImportHandlers, renderImportHtml, saveFolderShellHtml, syncSaveFolderInput,
} from './saves-folder-import.js';
import { button, confirm, errText, esc, icon, patchHtml, problem, row, select, toast } from '../ui/index.js';

const SAVED_SHOW_MS = 1400;

function renderCoopSaves(host, ctx) {
  let alive = true;
  let profiles = [];
  let worlds = [];
  let loadError = '';

  host.innerHTML = `<div class="one">
    <section>
      <h2 class="page-title">${esc(t('Saves'))}</h2>
      <p class="saves-note">${esc(t('Your single-player saves are not changed: co-op worlds are kept apart, and a world made from a save uses a copy.'))}</p>
      <p class="saves-note">${esc(t('Each co-op world keeps its own save and backups on its page under Worlds. Switch to Solo for your single-player saves, backups, import and Save Editor.'))}</p>
      <div class="acts">
        ${button(t('Worlds'), { variant: 'sm', icon: 'globe', attrs: { 'data-open-tab': 'overview' } })}
      </div>
    </section>
    <section>
      <h2>${esc(t('Profile'))}</h2>
      <div id="coop-join-body"></div>
    </section>
    <section>
      <h2>${esc(t('Worlds'))}</h2>
      <div id="coop-worlds-body"></div>
    </section>
  </div>`;

  const joinEl = host.querySelector('#coop-join-body');
  const worldsEl = host.querySelector('#coop-worlds-body');

  function drawCoop() {
    const activeJoin = joinProfile(profiles);
    const opts = profiles.length
      ? profiles.map((p) => [p.id, p.name])
      : [['default', t('Profile')]];
    const joinHtml = `<div class="rows saves-wrap-rows">${row(
      t('Join as'),
      select('coop-join-profile', opts, activeJoin, { label: t('Join as'), disabled: !profiles.length }),
      {
        id: 'row-coop-join',
        detail: t('Default keeps your current co-op identity, bag, and name. Pick another profile to join as a separate player.'),
      },
    )}</div>`;
    patchHtml(joinEl, joinHtml);

    const errHtml = loadError
      ? problem({ tone: 'danger', icon: 'circle-x', title: t('Worlds'), body: loadError, cls: 'saves-banner' })
      : '';
    const worldsHtml = worlds.length
      ? `<div class="rows saves-wrap-rows">${worlds.map((w) => {
          const detail = w.has_save ? t('Ready to play') : t('Needs one-time setup');
          return `<div class="row" data-world="${esc(w.path)}">
            <div class="row-text">
              <span class="row-label">${esc(w.name)}</span>
              <small class="row-detail">${esc(detail)}</small>
              <span class="saves-source-path selectable" title="${esc(w.path)}">${esc(w.path)}</span>
            </div>
            <div class="row-control saves-row-actions">
              ${button(t('Open'), { variant: 'sm', icon: 'chevron-right', attrs: { 'data-world-open': w.path, 'data-world-name': w.name } })}
              ${button(t('Open folder'), { variant: 'sm', icon: 'folder-open', attrs: { 'data-world-folder': w.path } })}
            </div>
          </div>`;
        }).join('')}</div>`
      : `<p class="saves-empty">${esc(t('No worlds yet.'))}</p>`;
    patchHtml(worldsEl, errHtml + worldsHtml);
  }

  const onClick = (e) => {
    const openTab = e.target.closest('[data-open-tab]');
    if (openTab) {
      ctx?.openTab?.(openTab.dataset.openTab);
      return;
    }
    const worldBtn = e.target.closest('[data-world-open]');
    if (worldBtn) {
      ctx?.openSubpage?.('world', { path: worldBtn.dataset.worldOpen, name: worldBtn.dataset.worldName });
      return;
    }
    const folderBtn = e.target.closest('[data-world-folder]');
    if (folderBtn) {
      api.worldServerOpenDir({ path: folderBtn.dataset.worldFolder }).catch((err) => toast(errText(err), 'error'));
    }
  };

  const onChange = (e) => {
    if (e.target.id !== 'coop-join-profile') return;
    const id = e.target.value;
    pickJoinProfile(id);
    const chosen = profiles.find((p) => p.id === id);
    if (chosen) toast(t('Playing as {name}', { name: chosen.name }), 'ok');
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);

  drawCoop();
  Promise.all([
    api.profilesList().catch(() => null),
    api.worldServerWorlds().catch((e) => { loadError = errText(e); return []; }),
  ]).then(([pStore, wList]) => {
    if (!alive) return;
    profiles = Array.isArray(pStore?.profiles) ? pStore.profiles : [];
    worlds = Array.isArray(wList) ? wList : [];
    drawCoop();
  });

  return () => {
    alive = false;
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
  };
}

export async function render(host, ctx) {
  if (ctx?.mode === 'coop') return renderCoopSaves(host, ctx);

  let alive = true;
  let queue = Promise.resolve();
  const inFlight = new Set();
  let savedTimer = null;
  let checkingSaveDir = false;
  const pending = new Map();

  const st = {
    src: null,
    gameDir: '',
    unsaved: [],
    profiles: { active: 'default', profiles: [] },
    playTimes: {},
    backups: null,
    backupList: [],
    sources: [],
    gameBusy: isGameBusy(ctx?.state ?? store.state),
    profileBusy: false,
    profileError: '',
    backingUp: false,
    restoring: false,
    backupError: '',
    folderError: '',
    importing: false,
    importResult: null,
  };

  host.innerHTML = `<div class="one">
    <div id="saves-busy-banner"></div>
    <section id="saves-sec-profiles">
      <div class="saves-sec-head">
        <h2 class="page-title">${esc(t('Saves'))}</h2>
        <span class="saves-saved" id="saves-saved" role="status"></span>
      </div>
      <div id="saves-profiles"></div>
    </section>
    <section id="saves-sec-backups">
      <h2>${esc(t('Backups'))}</h2>
      <p class="saves-note">${esc(t('A copy of your save is made when the game closes, so you can go back if a bug stops your progress. You can also copy every few minutes while you play, or turn backups off. Manual and safety copies are never removed automatically. Restoring needs the game closed, and your current save is copied first.'))}</p>
      <div id="saves-backup-settings"></div>
      <div id="saves-backup-list"></div>
    </section>
    <section id="saves-sec-folder">
      <h2>${esc(t('Save folder'))}</h2>
      <div id="saves-folder-host"></div>
      <p class="saves-note">${esc(t('Changes apply next time the game starts'))}</p>
    </section>
    <section id="saves-sec-import">
      <h2>${esc(t('Import a save'))}</h2>
      <div id="saves-import"></div>
    </section>
  </div>`;

  const busyEl = host.querySelector('#saves-busy-banner');
  const savedEl = host.querySelector('#saves-saved');
  const profilesEl = host.querySelector('#saves-profiles');
  const backupSetEl = host.querySelector('#saves-backup-settings');
  const backupListEl = host.querySelector('#saves-backup-list');
  const folderHost = host.querySelector('#saves-folder-host');
  const importEl = host.querySelector('#saves-import');

  folderHost.innerHTML = saveFolderShellHtml(st);

  function showSaved() {
    if (!alive || !savedEl) return;
    savedEl.innerHTML = `${icon('check')}${esc(t('Saved'))}`;
    savedEl.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => savedEl.classList.remove('show'), SAVED_SHOW_MS);
  }

  function draw() {
    if (!alive) return;
    const busyHtml = st.gameBusy
      ? problem({
          tone: 'info',
          title: t('Close the game to change saves.'),
          body: t('Switch profiles, restore backups, and import saves after closing the game. Save folder changes apply next time the game starts.'),
          cls: 'saves-banner',
        })
      : '';
    patchHtml(busyEl, busyHtml);
    patchHtml(profilesEl, renderProfilesHtml(st));
    patchHtml(backupSetEl, renderBackupSettingsHtml(st));
    patchHtml(backupListEl, renderBackupListHtml(st));
    syncSaveFolderInput(host, st);
    patchHtml(importEl, renderImportHtml(st));
  }

  async function readSettingsBack() {
    const [dump, cfg] = await Promise.all([api.readSettings(), api.getConfig()]);
    if (!alive) return;
    st.src = st.unsaved.reduce(applyEdits, makeSource(dump, cfg));
    st.gameDir = dump.game_dir || '';
    draw();
  }

  async function refreshBackups() {
    const [status, list] = await Promise.all([
      api.backupStatus().catch((e) => { console.warn('backup_status', e); return st.backups; }),
      api.backupList().catch((e) => { console.warn('backup_list', e); return st.backupList; }),
    ]);
    if (!alive) return;
    st.backups = status;
    st.backupList = Array.isArray(list) ? list : [];
    draw();
  }

  async function refreshPlayTimes() {
    try {
      const times = await api.profilesPlayTime();
      if (!alive) return;
      st.playTimes = times || {};
      const active = st.profiles?.active;
      if (active && times?.[active] != null && store.state.recompiaPlayTime !== times[active]) {
        store.patch({ recompiaPlayTime: times[active] }, 'playtime');
      }
      draw();
    } catch (e) {
      console.warn('profiles_play_time', e);
    }
  }

  async function refreshProfiles() {
    try {
      const list = await api.profilesList();
      if (!alive) return;
      st.profiles = list || { active: 'default', profiles: [] };
      draw();
    } catch (e) {
      console.warn('profiles_list', e);
    }
  }

  async function reloadAfterProfileChange() {
    await Promise.all([readSettingsBack(), refreshBackups(), refreshPlayTimes()]);
    store.refreshNotices().catch(() => {});
  }

  function dropLater(id) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }

  function later(id, ms, run) {
    dropLater(id);
    pending.set(id, {
      run,
      timer: setTimeout(() => {
        pending.delete(id);
        run();
      }, ms),
    });
  }

  async function flush() {
    for (const [id, item] of [...pending]) {
      dropLater(id);
      item.run();
    }
    if (!inFlight.size) {
      await queue;
      return true;
    }
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  function commitSetting(fieldId, value, { reloadSaves = false } = {}) {
    if (!st.src) return queue;
    const edits = saveSettingEdits(fieldId, value, st.src);
    if (!edits.length) return queue;
    st.src = applyEdits(st.src, edits);
    st.unsaved.push(edits);
    const done = () => { st.unsaved = st.unsaved.filter((x) => x !== edits); };
    const task = queue.then(async () => {
      try {
        const { ini, config } = splitEdits(edits);
        if (ini.length) await api.writeSettings({ edits: ini });
        if (config) await api.saveConfig({ config: { ...(await api.getConfig()), ...config } });
        done();
        showSaved();
        if (reloadSaves) {
          await Promise.all([refreshProfiles(), refreshBackups(), refreshPlayTimes()]);
        }
        return true;
      } catch (e) {
        done();
        const msg = errText(e);
        if (fieldId === 'save_dir') st.folderError = msg;
        else st.backupError = msg;
        toast(msg, 'error');
        await readSettingsBack().catch((err) => console.error(err));
        return false;
      }
    });
    queue = task.then(() => {});
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    draw();
    return queue;
  }

  async function applySaveDir(rawValue) {
    if (!st.src || checkingSaveDir) return false;
    const next = normalizeSaveDirInput(rawValue);
    const cur = normalizeSaveDirInput(saveSettingsValues(st.src).save_dir);
    if (next === cur) return true;
    st.folderError = '';
    if (!next) {
      await commitSetting('save_dir', '', { reloadSaves: true });
      return true;
    }
    checkingSaveDir = true;
    try {
      const check = await api.checkSaveDir({ path: next });
      if (!alive) return false;
      const warn = saveDirWarning(check);
      if (warn) {
        const yes = await confirm({
          title: warn.title,
          body: warn.body,
          ok: t('Use this folder'),
          cancel: t('Keep current'),
          focusCancel: true,
        });
        if (!alive) return false;
        if (!yes) {
          const input = host.querySelector('#save_dir');
          if (input) input.value = saveSettingsValues(st.src).save_dir;
          draw();
          return false;
        }
      }
      const input = host.querySelector('#save_dir');
      if (input) input.value = next;
      await commitSetting('save_dir', next, { reloadSaves: true });
      return true;
    } catch (e) {
      const msg = errText(e);
      st.folderError = msg;
      toast(msg, 'error');
      draw();
      return false;
    } finally {
      checkingSaveDir = false;
    }
  }

  const h = {
    host,
    st,
    draw,
    flush,
    later,
    dropLater,
    commitSetting,
    applySaveDir,
    refreshBackups,
    refreshPlayTimes,
    reloadAfterProfileChange,
  };

  const actions = {
    ...createProfileHandlers(h),
    ...createBackupHandlers(h),
    ...createFolderImportHandlers(h),
  };

  const onClick = async (e) => {
    const sub = e.target.closest('[data-subpage]');
    if (sub) {
      await flush();
      ctx?.openSubpage?.(sub.dataset.subpage);
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const fn = actions[btn.dataset.act];
    if (!fn) return;
    try {
      await fn(btn.dataset.arg, btn.dataset.name);
    } catch (err) {
      toast(errText(err), 'error');
    }
  };

  const onChange = (e) => {
    const el = e.target;
    if (el.id === 'backup_minutes' || el.id === 'backup_keep') {
      st.backupError = '';
      commitSetting(el.id, el.value);
    } else if (el.id === 'save_dir') {
      applySaveDir(el.value);
    }
  };

  const onInput = (e) => {
    if (e.target.id === 'save_dir') st.folderError = '';
  };

  const onKeydown = (e) => {
    if (e.target.id === 'save_dir' && e.key === 'Enter') {
      e.preventDefault();
      applySaveDir(e.target.value);
    }
  };

  const onFocusOut = (e) => {
    if (e.target.id === 'save_dir') {
      applySaveDir(e.target.value);
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  host.addEventListener('keydown', onKeydown);
  host.addEventListener('focusout', onFocusOut);
  ctx?.beforePlay?.(flush);

  let wasBusy = st.gameBusy;
  ctx?.on?.((s) => {
    const busy = isGameBusy(s);
    const gameJustClosed = wasBusy && !busy;
    wasBusy = busy;
    if (busy !== st.gameBusy) {
      st.gameBusy = busy;
      draw();
    }
    if (gameJustClosed) {
      Promise.all([readSettingsBack(), refreshBackups(), refreshPlayTimes()]).catch((e) => console.error(e));
    }
  });

  draw();

  // Initial parallel load from backend
  await Promise.allSettled([
    readSettingsBack(),
    refreshProfiles(),
    refreshPlayTimes(),
    refreshBackups(),
    api.saveSources().then((list) => {
      if (!alive) return;
      st.sources = Array.isArray(list) ? list : [];
      draw();
    }).catch((e) => console.warn('save_sources', e)),
  ]);

  if (alive && (ctx?.params?.section || ctx?.params?.row)) {
    const secId = ctx.params.section ? `saves-sec-${ctx.params.section}` : '';
    const secEl = secId ? host.querySelector(`#${secId}`) : null;
    const rowCtl = ctx.params.row ? host.querySelector(`#${ctx.params.row}`) : null;
    const target = (rowCtl && !rowCtl.disabled ? rowCtl : null)
      || secEl?.querySelector('select:not(:disabled), input:not(:disabled), button:not(:disabled)')
      || secEl;
    if (secEl) secEl.scrollIntoView({ block: 'nearest' });
    if (target) {
      if (target === secEl) secEl.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
  }

  return () => {
    alive = false;
    clearTimeout(savedTimer);
    flush();
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
    host.removeEventListener('input', onInput);
    host.removeEventListener('keydown', onKeydown);
    host.removeEventListener('focusout', onFocusOut);
  };
}
