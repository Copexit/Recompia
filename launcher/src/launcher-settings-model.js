// Pure logic for Launcher settings (General, Account, Steam, About): no DOM and no Tauri, so Node tests run it directly.
import { num, t } from './i18n.js';
import { needsPasskey, shown } from './cloud-signin-model.js';
import { updateSummaryParts, updateSummaryText } from './updates-model.js';

export const LAUNCHER_SECTIONS = [
  { id: 'general', label: () => t('General') },
  { id: 'account', label: () => t('Account') },
  { id: 'steam', label: () => t('Steam') },
  { id: 'about', label: () => t('About') },
];

export const SOURCE_URL = 'https://github.com/Dittobyte/Recompia';
export const REPORT_URL = `${SOURCE_URL}/issues/new?template=bug_report.yml`;
export const BUG_CHOOSE_URL = `${SOURCE_URL}/issues/new/choose`;
export const DISCORD_URL = 'https://discord.gg/VyRcUUQNKH';
export const PRIVACY_URL = `${SOURCE_URL}/blob/main/PRIVACY.md`;

/** Resolves a requested launcher section id (from ctx.openLauncher(section)) to a valid section id. */
export function resolveSection(section) {
  const key = String(section ?? '').trim().toLowerCase();
  return LAUNCHER_SECTIONS.some((s) => s.id === key) ? key : 'general';
}

/** Detail line for the Launcher updates row in General. */
export function updateStatusText(opts = {}) {
  return updateSummaryText(opts);
}

/** Detail parts for the Launcher updates row in General (for `.meta-dot` joining). */
export function updateStatusParts(opts = {}) {
  return updateSummaryParts(opts);
}

/**
 * Pure Steam view model from `steam_status` (`src-tauri/src/steam.rs`).
 * Buttons stay enabled while Steam is running so a player who closes Steam afterwards can press them immediately;
 * `steam.rs` re-checks on every press and returns a clear error if Steam is still open.
 */
export function steamModel(st, { busy = false, error = '' } = {}) {
  if (error) {
    return { state: 'error', error, running: false, accounts: 0, launcher: null, oldGame: null };
  }
  if (!st) {
    return { state: 'loading', error: '', running: false, accounts: 0, launcher: null, oldGame: null };
  }
  if (!st.found) {
    return {
      state: 'missing',
      error: '',
      running: !!st.running,
      accounts: 0,
      note: t('Steam was not found on this PC, or nobody has signed in to it yet. Start Steam once, sign in, close it, and come back.'),
      launcher: null,
      oldGame: null,
    };
  }

  const accounts = Number(st.accounts ?? 0);
  const running = !!st.running;
  const launcherAdded = Number(st.launcher_added ?? 0);
  const launcherOther = Number(st.launcher_other_name ?? 0);
  const outOfStep = Number(st.profiles_out_of_step ?? 0);
  const gameAdded = Number(st.game_added ?? 0);
  const gameOther = Number(st.game_other_name ?? 0);

  let launcherDetail;
  if (launcherAdded > 0) {
    launcherDetail = t('In Steam as {name}', { name: st.launcher_name });
    if (accounts > 1) {
      launcherDetail += ` · ${t('{on} of {total}', { on: num(launcherAdded), total: num(accounts) })}`;
    }
    if (outOfStep > 0) {
      launcherDetail += ` · ${t('Profiles changed since last update')}`;
    }
  } else if (launcherOther > 0) {
    launcherDetail = t("In Steam as {name}, starting the launcher's old file name", { name: st.launcher_name });
  } else {
    launcherDetail = t('Not in Steam. Opens this window.');
  }

  let launcherActions;
  if (launcherAdded > 0) {
    const remove = { act: 'steam-remove-launcher', label: t('Remove'), icon: 'trash-2', disabled: busy };
    const update = { act: 'steam-add-launcher', label: t('Update'), icon: 'refresh-cw', disabled: busy };
    launcherActions = outOfStep > 0 ? [update, remove] : [remove];
  } else if (launcherOther > 0) {
    launcherActions = [{ act: 'steam-add-launcher', label: t('Update'), icon: 'refresh-cw', disabled: busy }];
  } else {
    launcherActions = [{ act: 'steam-add-launcher', label: t('Add to Steam'), icon: 'plus', disabled: busy }];
  }

  const oldGame = (gameAdded > 0 || gameOther > 0)
    ? {
        label: t('Old game shortcut'),
        detail: t('Still in Steam as {name}. This is an old shortcut: the launcher shortcut replaces it.', { name: st.game_name }),
        actions: [{ act: 'steam-remove-game', label: t('Remove'), icon: 'trash-2', disabled: busy }],
      }
    : null;

  return {
    state: 'ready',
    error: '',
    running,
    accounts,
    multiAccountNote: accounts > 1
      ? t('Found {count} Steam accounts on this PC. Add, update and remove apply to all of them.', { count: num(accounts) })
      : '',
    runningNote: running ? t('Steam is running. Close it (Steam, Exit) to add or remove a shortcut.') : '',
    introNote: t('Adds a shortcut with the Recompia artwork to your Steam library, so it shows in Game Mode and Big Picture. Close Steam first, then start it again afterwards. The shortcut opens this window, which checks for updates, and then you press Play.'),
    launcher: {
      label: t('Launcher in Steam'),
      detail: launcherDetail,
      actions: launcherActions,
    },
    oldGame,
  };
}

/**
 * Picture credits for every game registered in `src/games/*.js`.
 * Resolves the artist from `game.art.heroArtist` or by matching `game.art.hero` against `LOOKS`.
 */
export function pictureCredits(games, looks = {}) {
  const byUrl = new Map();
  for (const look of Object.values(looks ?? {})) {
    for (const a of look?.arts ?? []) {
      if (a?.url && a?.artist) byUrl.set(a.url, a.artist);
    }
  }
  const credits = [];
  for (const g of games ?? []) {
    if (!g || String(g.id ?? '').startsWith('demo-')) continue;
    const url = g.art?.hero ?? null;
    const artist = [...new Set([g.art?.heroArtist || byUrl.get(url), g.art?.cardArtist].filter(Boolean))].join(', ');
    if (artist || /^https?:/.test(url ?? '')) {
      credits.push({
        id: g.id,
        name: g.name,
        artist: artist || '?',
        source: 'SteamGridDB',
        line: t('Hero art: {artist} on SteamGridDB', { artist: artist || '?' }),
      });
    } else if (url || g.logo || g.icon) {
      credits.push({
        id: g.id,
        name: g.name,
        artist: '',
        source: '',
        line: t('Original artwork made for the project'),
      });
    }
  }
  return credits;
}

/**
 * Pure state summary for the Account tab and Sign in sub-view from `cloud_signin_state`.
 */
export function accountView(st, { note = '' } = {}) {
  const device = st?.device_name || t('this device');
  if (!shown(st)) {
    return { step: 'off', device, accountName: '', error: '', phoneFirst: false, phase: null, note };
  }
  if (st.state === 'signed_in') {
    if (needsPasskey(st)) {
      return {
        step: 'passkey',
        device,
        accountName: st.account_name || '',
        error: st.error || '',
        phoneFirst: st.default_method === 'phone',
        phase: null,
        note,
      };
    }
    return {
      step: 'signed_in',
      device,
      accountName: st.account_name || '',
      error: '',
      phoneFirst: st.default_method === 'phone',
      phase: null,
      note,
    };
  }
  if (st.state === 'waiting') {
    const phase = st.phase ?? {};
    const step = phase.phase === 'phone' ? 'phone' : phase.phase === 'browser' ? 'browser' : 'busy';
    return {
      step,
      device,
      accountName: '',
      error: '',
      phoneFirst: st.default_method === 'phone',
      phase,
      note,
    };
  }
  return {
    step: st.state === 'expired' ? 'expired' : 'signed_out',
    device,
    accountName: st.account_name || '',
    error: st.error || '',
    phoneFirst: st.default_method === 'phone',
    phase: null,
    note,
  };
}
