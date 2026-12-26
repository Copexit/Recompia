// State and environment model for Recompia's Settings page, plus cached prompt icon pack loader.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { gamePhase, updatePlayable } from '../action.js';
import { parsePack } from '../prompt-pack-model.js';
import { makeSource } from '../settings-schema.js';
import { SETTINGS_GROUPS, groupOfRow } from '../settings-places.js';
import { store } from '../store.js';

let lastGroup = 'display';
let iconPackPromise = null;

export const rememberSettingsGroup = (id) => {
  if (SETTINGS_GROUPS.some((g) => g.id === id)) lastGroup = id;
};

function urlsOf(pack) {
  const urls = new Map();
  const canvas = document.createElement('canvas');
  canvas.width = pack.width;
  canvas.height = pack.height;
  const g = canvas.getContext?.('2d');
  if (!g) return () => '';
  return (name) => {
    if (!urls.has(name)) {
      const px = pack.pixels(name);
      let url = '';
      if (px) {
        g.putImageData(new ImageData(new Uint8ClampedArray(px), pack.width, pack.height), 0, 0);
        url = canvas.toDataURL('image/png');
      }
      urls.set(name, url);
    }
    return urls.get(name);
  };
}

/** Loads assets/prompts/prompt_icons.pak once per session; returns a name -> dataURL mapper or null if missing. */
export function loadPromptIcons() {
  iconPackPromise ??= api.promptIconPack()
    .then((buf) => urlsOf(parsePack(buf)))
    .catch(() => {
      iconPackPromise = null;   // retry later if the game folder changes
      return null;
    });
  return iconPackPromise;
}

function openingGroup(params) {
  const valid = (id) => SETTINGS_GROUPS.some((g) => g.id === id);
  if (params?.row) {
    const g = groupOfRow(params.row);
    if (g) return g;
  }
  if (params?.group && valid(params.group)) return params.group;
  if (params?.section === 'game') return 'files';
  if (store.state.dlss) return 'graphics';
  return valid(lastGroup) ? lastGroup : 'display';
}

export function createSettingsState({ dump, cfg, dlss, overview, promptIcons, repairBackup }, params = {}) {
  return {
    src: makeSource(dump, cfg),
    dlss,
    overview,
    promptIcons,
    gameDir: dump.game_dir ?? '',
    repairBackup: repairBackup ?? null,
    group: openingGroup(params),
    query: '',
    customOpen: new Set(),
    unsaved: [],
    writeError: '',
    presetNote: null,   // what the preset picked last changed on other pages, with its undo (presetSideEffects)
  };
}

export function settingsEnv(st) {
  const s = store.state;
  const phase = gamePhase(s.game);
  const gameBusy = phase === 'starting' || phase === 'running' || phase === 'finishing';
  const taskBusy = !!s.task || s.starting;
  return {
    gameDir: st.gameDir,
    defaultGameDir: st.overview?.default_game_dir ?? '',
    managed: !!st.overview?.managed,
    gameFiles: st.src.config.dump_dir || s.app?.dump?.path || '',
    version: s.app?.version ?? '',
    gameBusy,
    canSetUp: !!s.app?.dump && !gameBusy && !s.task && !s.starting,
    canPlay: s.app?.readiness?.kind === 'ready' && !gameBusy && (!s.task || updatePlayable(s)) && !s.starting,
    storage: s.storage,
    repack: s.repack,
    taskBusy,
    updating: !!s.update,
    repairBackup: st.repairBackup,
    promptIcons: st.promptIcons,
    dlssCanFetch: !!st.dlss?.available,
    dlssPresent: !!st.dlss?.present,
    dlssBusy: !!s.dlss,
    dlssProgress: s.dlss,
  };
}

/** Human-readable reason for a disabled game action button. */
export function busyReason(e, fallback = '') {
  if (e.gameBusy) return t('The game is running.');
  if (e.updating) return t('Updating');
  if (e.taskBusy) return store.state.task?.label || t('One moment');
  return fallback;
}
