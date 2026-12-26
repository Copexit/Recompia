// Recompia game description for the Marquee shell.
import markUrl from '../art/mark.png';
import logoUrl from '../art/logo.png';
import heroUrl from '../art/recompia-hero.webp';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { canUpdate, gamePhase, primaryAction, setupOverallPct } from '../action.js';
import { parseReleaseName } from '../markdown.js';
import { englishFor, optionKeywords, synonymsFor } from '../find-model.js';
import { builtInExtras, recompiaGroups, savesLinks } from '../settings-places.js';
import { errText, toast } from '../ui/index.js';
import { askCompact, compactNoticeDismissed, compactOffer, rememberCompactDismiss, store } from '../store.js';
import { noticeOwed, remember300Keep, remembered300, select300Files } from '../update-300.js';
import { needsPasskey, welcomeAtStart } from '../cloud-signin-model.js';
import { rememberSkip } from '../cloud-signin.js';
import { playTimeText } from '../play-time-model.js';
import * as overview from '../pages/recompia-overview.js';
import * as setup from '../pages/recompia-setup.js';
import { isSetupFlowSlim } from '../pages/setup-flow.js';
import * as mods from '../pages/recompia-mods.js';
import * as modsBrowse from '../pages/mods-browse.js';
import * as saves from '../pages/recompia-saves.js';
import * as settings from '../pages/recompia-settings.js';
import * as versions from '../pages/recompia-versions.js';
import { checkErrorReason } from '../updates-model.js';
import * as achievements from '../pages/recompia-achievements.js';
import * as saveEditor from '../pages/recompia-save-editor.js';
import * as repair from '../pages/recompia-repair.js';
import * as linkPlay from '../pages/recompia-link-play.js';
import * as world from '../pages/recompia-world.js';
import * as worldFriend from '../pages/world-friend.js';
import * as worldNew from '../pages/world-new.js';
import * as worldJoin from '../pages/world-join.js';
import { coopGameRunning, coopStore, isStopping, lastPlayTarget } from '../pages/world-state.js';
import { allOwnWorlds, coopSetupText, folderName } from '../pages/world-shared.js';
import { validateHostSettings, validateServerEntry, worldFit } from '../world-server-model.js';

function coopTargetName(c) {
  if (!c?.loaded) return '';
  const target = lastPlayTarget(c);
  if (!target) return '';
  if (target.kind === 'running') {
    const match = allOwnWorlds(c).find((w) => w.path === target.path);
    return match?.name || folderName(target.path);
  }
  return target.kind === 'friend' ? target.entry.name : target.world.name;
}

const GB = 2 ** 30;
const formatGb = (bytes) => `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB`;

const NOT_INSTALLED = new Set(['no_files', 'bad_files']);
const FINISH_KINDS = new Set(['rebuild', 'retranslate', 'rebase']);

function disabledReason(s, a) {
  if (!s.app) return s.loadError || t('Loading');
  if (s.starting) return t('One moment');
  const phase = gamePhase(s.game);
  if (phase === 'starting') return fromBackend(s.game?.message) || t('Starting');
  if (phase === 'running') return t('The game is running.');
  if (phase === 'finishing') return fromBackend(s.game?.message) || t('Finishing up');
  if (s.update) return s.task?.label || t('Updating');
  if (s.unpack) return t('Game files are being unpacked.');
  if (s.repack) return s.task?.label || t('Packing shaders');
  if (s.app.readiness?.detail) return fromBackend(s.app.readiness.detail);
  return a.label;
}

export const recompia = {
  id: 'recompia',
  name: 'Recompia',
  product: 'recompia',
  icon: markUrl,
  logo: logoUrl,
  colour: '#2f78c4',
  colourSoft: '#d9f0ff',
  art: {
    hero: heroUrl,
    heroPosition: '50% 58%',
    slimPosition: '50% 67%',
    cardPosition: '81% 50%',
    motif: 0,
  },
  kind: t('Life sim and sandbox builder'),
  modes: [
    { id: 'solo', label: t('Solo') },
    { id: 'coop', label: t('Co-op') },
  ],

  installed(s) {
    const kind = s.app?.readiness?.kind;
    return !!kind && !NOT_INSTALLED.has(kind);
  },

  hasUpdate(s) {
    return !!s.news?.update && !s.update;
  },

  running(s) {
    return ['starting', 'running', 'finishing'].includes(gamePhase(s.game));
  },

  hasCrash(s) {
    return !!(s.game?.state === 'exited' && s.game.crashed && !s.crashDismissed);
  },

  slimHeader(s) {
    return isSetupFlowSlim(s);
  },

  task(s) {
    if (!s.task) return null;
    return {
      kind: s.task.kind,
      label: s.task.label,
      pct: s.task.pct,
      step: s.task.step,
      steps: s.task.steps,
      short: s.task.short,
      tab: s.task.kind === 'dlss' ? 'settings' : 'overview',
    };
  },

  meta(s) {
    const parts = [];
    if (s.app?.version) parts.push(s.app.version);
    if (this.installed(s) && typeof s.recompiaPlayTime === 'number' && s.recompiaPlayTime >= 0) {
      parts.push(playTimeText(s.recompiaPlayTime));
    }
    const kind = s.app?.readiness?.kind;
    if (!s.app) {
      parts.push(s.loadError ? t('Not ready') : t('Loading'));
    } else if (kind && kind !== 'ready') {
      parts.push(this.status(s).text);
    }
    return parts;
  },

  tabs(s) {
    const kind = s.app?.readiness?.kind;
    if (kind && NOT_INSTALLED.has(kind)) {
      return [
        { id: 'overview', label: t('Overview') },
        { id: 'settings', label: t('Settings') },
      ];
    }
    return [
      { id: 'overview', label: t('Overview') },
      { id: 'mods', label: t('Mods') },
      { id: 'saves', label: t('Saves') },
      { id: 'settings', label: t('Settings') },
    ];
  },

  status(s, mode) {
    if (s.task) {
      // the button beside it shows the overall percentage: only the step here, so there are never two numbers
      if (s.task.steps) return { text: `${s.task.label} · ${t('Step {n} of {total}', { n: s.task.step, total: s.task.steps })}`, tone: 'busy' };
      if (s.task.short) return { text: `${s.task.label} · ${s.task.short}`, tone: 'busy' };
      const pct = s.task.pct == null ? '' : ` ${s.task.pct}%`;
      return { text: `${s.task.label}${pct}`, tone: 'busy' };
    }
    const phase = gamePhase(s.game);
    if (phase === 'running') return { text: t('Running'), tone: 'running' };
    if (phase === 'starting') return { text: t('Starting'), tone: 'busy' };
    if (phase === 'finishing') return { text: t('Finishing up'), tone: 'busy' };
    if (!s.app) return { text: s.loadError ? t('Not ready') : t('Loading'), tone: s.loadError ? 'error' : 'normal' };
    if (this.hasCrash(s)) return { text: t('Stopped unexpectedly'), tone: 'error' };
    if (s.updateError) return { text: t('Update failed. Try again'), tone: 'error' };
    if (s.playError) return { text: t('Could not start the game'), tone: 'error' };
    if (s.news?.update) {
      const ver = parseReleaseName(s.news.update.name, s.news.update.tag).version;
      return { text: `${t('Update')} ${ver}`, tone: 'update' };
    }
    const kind = s.app.readiness?.kind;
    const pState = s.setup?.progress?.state;
    if (kind === 'ready') {
      if (mode === 'coop') {
        if (!s.coop?.loaded) coopStore.ensureLoaded();
        if (coopGameRunning(s.coop)) return { text: t('Running'), tone: 'running' };
        const world = coopTargetName(s.coop);
        return { text: world ? t('Co-op: {world}', { world }) : t('Co-op'), tone: 'normal' };
      }
      return { text: t('Ready to play'), tone: 'normal' };
    }
    if (kind === 'no_files') return { text: t('Not set up yet'), tone: 'new' };
    if (kind === 'bad_files') return { text: t('These game files will not work'), tone: 'error' };
    if (kind === 'setup') return { text: t('Set up'), tone: 'normal' };
    if (kind === 'resume') {
      if (pState === 'error') return { text: t('Setup stopped'), tone: 'error' };
      if (pState === 'cancelled') return { text: t('Setup paused'), tone: 'normal' };
      return { text: t('Continue setup'), tone: 'normal' };
    }
    if (FINISH_KINDS.has(kind)) return { text: t('Finish update'), tone: 'update' };
    if (kind === 'mods') return { text: t('Set up again'), tone: 'normal' };
    return { text: t('Not ready'), tone: 'error' };
  },

  primary(s, mode) {
    if (s.setup?.progress?.state === 'running') {
      const pct = setupOverallPct(s.setup.progress);
      return {
        label: pct == null ? t('Setting up') : t('Setting up {pct}%', { pct }),
        icon: 'loader-circle',
        disabled: false,
        busy: true,
        hideOnOverview: true,
        hideOnSubpage: 'setup',
        play: false,
        action: (ctx) => ctx?.openGame?.('recompia', { tab: 'overview' }),
      };
    }
    const a = primaryAction(s);
    const notReady = a.run !== 'play' && s.app?.readiness?.kind !== 'ready';
    if (a.disabled) {
      return {
        label: a.label,
        icon: a.icon,
        disabled: true,
        busy: a.busy,
        hideOnOverview: notReady || !!s.unpack,
        hideOnSubpage: notReady || !!s.unpack ? 'setup' : '',
        reason: disabledReason(s, a),
        play: false,
        action: () => {},
      };
    }
    if (a.run === 'play' && mode === 'coop') {
      const c = s.coop;
      if (!c?.loaded) {
        coopStore.ensureLoaded();
        return {
          label: t('Play'),
          icon: 'play',
          disabled: false,
          busy: false,
          play: true,
          action: (ctx) => coopStore.playPrimary(ctx),
        };
      }
      if (c.setup && c.setup.state !== 'ready') {
        if (c.setup.state === 'none') {
          return {
            label: t('Co-op is not in this download'),
            icon: 'circle-x',
            disabled: true,
            busy: false,
            reason: t('This version of Recompia comes without the co-op programs, so you cannot host or join a world with it.'),
            play: false,
            action: () => {},
          };
        }
        return {
          label: c.setup.state === 'old' ? t('Update co-op') : t('Set up co-op'),
          icon: 'wrench',
          disabled: false,
          busy: false,
          play: false,
          action: (ctx) => coopStore.startCoopSetup(ctx),
        };
      }
      if (isStopping(c)) {
        return {
          label: t('Stopping...'),
          icon: 'loader-circle',
          disabled: true,
          busy: true,
          reason: t('Stopping...'),
          play: false,
          action: () => {},
        };
      }
      if (c.joiningWhenReady) {
        return {
          label: t('Joining...'),
          icon: 'loader-circle',
          disabled: true,
          busy: true,
          reason: t('Waiting for the world server to finish starting before joining...'),
          play: false,
          action: () => {},
        };
      }
      if (c.busy || c.joiningId) {
        return {
          label: c.joiningId ? t('Launching...') : t('Starting…'),
          icon: 'loader-circle',
          disabled: true,
          busy: true,
          reason: t('One moment'),
          play: false,
          action: () => {},
        };
      }
      if (coopGameRunning(c)) {
        return {
          label: t('Running'),
          icon: 'gamepad-2',
          disabled: true,
          busy: false,
          reason: t('The game is running.'),
          play: false,
          action: () => {},
        };
      }
      if (c.status?.running) {
        if (!c.status.ready) {
          return {
            label: t('Server starting'),
            icon: 'loader-circle',
            disabled: true,
            busy: true,
            reason: t('Waiting for the world server to finish starting before joining...'),
            play: false,
            action: () => {},
          };
        }
        const runningName = coopTargetName(c);
        return {
          label: t('Join world'),
          icon: 'play',
          sublabel: runningName,
          disabled: false,
          busy: false,
          play: true,
          action: () => coopStore.joinLocal(),
        };
      }
      const tip = coopTargetName(c) || t('New world');
      return {
        label: t('Play'),
        icon: 'play',
        sublabel: tip,
        disabled: false,
        busy: false,
        reason: tip,
        play: true,
        action: (ctx) => coopStore.playPrimary(ctx),
      };
    }
    switch (a.run) {
      case 'play':
        return {
          label: a.label,
          icon: 'play',
          disabled: false,
          busy: false,
          play: true,
          action: () => store.play(),
        };
      case 'choose':
        return {
          label: a.label,
          icon: 'folder-open',
          disabled: false,
          busy: false,
          hideOnOverview: true,
          hideOnSubpage: 'setup',
          play: false,
          action: (ctx) => ctx.openGame('recompia', { tab: 'overview' }),
        };
      case 'game-folder':
        return {
          label: a.label,
          icon: 'folder-open',
          disabled: false,
          busy: false,
          hideOnOverview: true,
          hideOnSubpage: 'setup',
          play: false,
          action: (ctx) => ctx.openGame('recompia', { tab: 'settings', params: { row: 'game_dir' } }),
        };
      case 'setup': {
        const isContinue = s.app?.readiness?.kind === 'resume'
          || (s.app?.readiness?.kind === 'setup' && ['cancelled', 'error'].includes(s.setup?.progress?.state));
        return {
          label: a.label,
          icon: a.icon,
          disabled: false,
          busy: false,
          hideOnOverview: true,
          hideOnSubpage: 'setup',
          play: false,
          install: true,
          action: (ctx) => (isContinue
            ? store.startSetup()
            : (ctx?.openGame ? ctx.openGame('recompia', { tab: 'overview' }) : store.startSetup())),
        };
      }
      case 'refresh':
        return {
          label: a.label,
          icon: a.icon,
          disabled: false,
          busy: false,
          hideOnOverview: true,
          hideOnSubpage: 'setup',
          play: false,
          action: () => store.refresh(),
        };
      default:
        return {
          label: a.label,
          icon: a.icon,
          disabled: true,
          busy: a.busy,
          hideOnOverview: notReady,
          hideOnSubpage: notReady ? 'setup' : '',
          reason: disabledReason(s, a),
          play: false,
          action: () => {},
        };
    }
  },

  secondary(s) {
    if (!canUpdate(s)) return null;
    const ver = parseReleaseName(s.news.update.name, s.news.update.tag).version;
    return {
      label: ver ? `${t('Update')} · ${ver}` : t('Update'),
      icon: 'download',
      kind: 'update',
      disabled: false,
      title: `${ver ? t('Update to {version}', { version: ver }) : t('Update')}. ${t('The launcher then restarts by itself.')}`,
      action: () => store.installUpdate(),
    };
  },

  async autoLaunch(s, mode, { modeOf = null } = {}) {
    const stillInMode = () => !modeOf || modeOf('recompia') === mode;
    const baseReady = () => store.state.app?.readiness?.kind === 'ready' && !store.state.starting;
    if (mode !== 'coop') {
      return {
        canStart: baseReady(),
        reason: '',
        targetName: this.name,
        playableCheck: () => baseReady() && stillInMode(),
        launch: () => store.play({ automatic: true }),
      };
    }

    if (!baseReady()) return { canStart: false, reason: '' };
    const c = await coopStore.ensureLoaded();
    if (!stillInMode() || !baseReady()) return { canStart: false, reason: '' };

    if (c.setup && c.setup.state !== 'ready') {
      return { canStart: false, reason: coopSetupText(c.setup)[0] };
    }
    if (isStopping(c)) {
      return { canStart: false, reason: t('Could not start automatically while the world server is stopping.') };
    }
    if (c.joiningWhenReady || c.busy || c.joiningId) {
      return { canStart: false, reason: '' };
    }
    if (c.status?.running) {
      if (!c.status.ready) {
        return { canStart: false, reason: t('Waiting for the world server to finish starting before joining...') };
      }
      const runningName = coopTargetName(c) || this.name;
      return {
        canStart: true,
        targetName: runningName,
        playableCheck: () => baseReady()
          && stillInMode()
          && !!coopStore.state.status?.running
          && !!coopStore.state.status?.ready
          && !isStopping(coopStore.state)
          && !coopStore.state.busy,
        launch: () => coopStore.joinLocal(),
      };
    }

    const target = lastPlayTarget(c);
    if (!target) {
      return { canStart: false, reason: t('Could not start automatically. Choose or create a co-op world first.') };
    }
    if (target.kind === 'friend') {
      const entry = target.entry;
      if (validateServerEntry(entry)) {
        return {
          canStart: false,
          reason: t('Could not start {name} automatically. Open it to check its connection details.', { name: entry?.name || t('this world') }),
        };
      }
      return {
        canStart: true,
        targetName: entry.name || this.name,
        playableCheck: () => baseReady() && stillInMode() && !coopStore.state.busy && !coopStore.state.joiningId,
        launch: () => coopStore.joinFriend(entry),
      };
    }

    const w = target.world;
    if (!w.has_save) {
      return {
        canStart: false,
        reason: t('Could not start {name} automatically. This fresh world needs one-time setup first.', { name: w.name }),
      };
    }
    const fit = worldFit(w.game, c.game);
    if (fit === 'copy') {
      return {
        canStart: false,
        reason: t('Could not start {name} automatically. Open it to copy it for this game version first.', { name: w.name }),
      };
    }
    if (fit === 'newer') {
      return {
        canStart: false,
        reason: t('Could not start {name} automatically. This world belongs to a newer game version.', { name: w.name }),
      };
    }
    if (validateHostSettings({ ...c.host, world_dir: w.path })) {
      return {
        canStart: false,
        reason: t('Could not start {name} automatically. Open it to check its server settings.', { name: w.name }),
      };
    }
    return {
      canStart: true,
      targetName: w.name || this.name,
      playableCheck: () => baseReady() && stillInMode() && !coopStore.state.busy && !coopStore.state.status?.running,
      launch: () => coopStore.startServer({ worldDir: w.path, andJoin: true }),
    };
  },

  notices(s, ctx) {
    const out = [];
    const version = s.app?.version ?? '';
    const compact = compactOffer(s);
    if (compact && !compactNoticeDismissed(version)) {
      out.push({
        id: 'shader-compact',
        icon: 'hard-drive',
        text: t('Free up {size}. The game runs the same.', { size: formatGb(compact.free) }),
        actionLabel: t('Free up space'),
        action: () => askCompact(),
        onDismiss: () => rememberCompactDismiss(version),
      });
    }
    if (noticeOwed(s.savedBuild, remembered300(), version)) {
      out.push({
        id: 'update-300',
        icon: 'download',
        text: t('The 3.0.0 update is supported'),
        actionLabel: t('Select the 3.0.0 file'),
        action: () => select300Files(store).then(() => store.refreshNotices()),
        onDismiss: () => remember300Keep(version),
      });
    }
    const acc = s.account;
    if (acc && welcomeAtStart(acc, false)) {
      const passkey = needsPasskey(acc);
      const expired = acc.state === 'expired';
      out.push({
        id: 'cloud-account',
        icon: passkey ? 'key-round' : 'log-in',
        text: passkey
          ? t('The server moved to a new address, and your old passkey does not work there. Set up a new passkey to keep your account.')
          : expired
            ? t("This device's sign-in has expired. Sign in again to keep joining islands with your account.")
            : t('One account for your islands and everything online.'),
        actionLabel: passkey ? t('Set up a new passkey') : expired ? t('Sign in again') : t('Sign in'),
        action: () => ctx.openLauncher('account'),
        onDismiss: () => rememberSkip(true),
      });
    }
    return out;
  },

  async checkUpdates() {
    const check = await store.checkUpdates({ manual: true });
    await store.refreshNews(true);
    if (check?.state === 'error') throw new Error(checkErrorReason(check));
  },

  async loadFindData(s) {
    if (!this.installed(s)) return { mods: [] };
    try {
      const view = await api.modsList({});
      return { mods: Array.isArray(view?.mods) ? view.mods : [] };
    } catch {
      return { mods: [] };
    }
  },

  findEntries(s, data = {}) {
    const installed = this.installed(s);
    const out = [];
    const name = this.name;
    const addPage = (id, title, enTitle, icon, keywords, run) => out.push({
      id: `recompia:page:${id}`,
      kind: 'page',
      gameId: 'recompia',
      title,
      enTitle,
      subtitle: name,
      enSubtitle: name,
      keywords,
      icon,
      harmless: false,
      run,
    });
    const addAction = (id, title, enTitle, icon, keywords, run) => out.push({
      id: `recompia:action:${id}`,
      kind: 'action',
      gameId: 'recompia',
      title,
      enTitle,
      subtitle: `${name} · ${t('Action')}`,
      enSubtitle: `${name} Action`,
      keywords,
      icon,
      badge: t('Action'),
      harmless: true,
      run,
    });

    // Pages & sub-pages
    if (installed) {
      addPage('mods', t('Mods'), 'Mods', 'puzzle', 'modtopia installed extras', (ctx) => ctx.openGame('recompia', { tab: 'mods' }));
      addPage('mods-browse', t('Browse mods'), 'Browse mods', 'puzzle', 'modtopia hub catalog download', (ctx) => ctx.openGame('recompia', { subpage: 'mods-browse' }));
      addPage('saves', t('Saves'), 'Saves', 'save', 'profiles backups import', (ctx) => ctx.openGame('recompia', { tab: 'saves', mode: 'solo' }));
      addPage('save-editor', t('Save Editor'), 'Save Editor', 'pencil', 'edit save inventory items', (ctx) => ctx.openGame('recompia', { subpage: 'save-editor', mode: 'solo' }));
      addPage('achievements', t('Achievements'), 'Achievements', 'trophy', 'trophies community', (ctx) => ctx.openGame('recompia', { subpage: 'achievements' }));
      addPage('repair', t('Repair and reset'), 'Repair and reset', 'wrench', `fix troubleshoot cache reset ${synonymsFor('repair')}`, (ctx) => ctx.openGame('recompia', { subpage: 'repair' }));
      addPage('pictures', t('Pictures'), 'Pictures', 'image', 'art background hero logo icon steamgriddb', (ctx) => ctx.openGame('recompia', { subpage: 'pictures' }));
      addPage('worlds', t('Worlds'), 'Worlds', 'globe', 'co-op coop multiplayer host server', (ctx) => ctx.openGame('recompia', { tab: 'overview', mode: 'coop' }));
      addPage('link-play', t('Link Play'), 'Link Play', 'link', 'co-op coop lan relay multiplayer', (ctx) => ctx.openGame('recompia', { subpage: 'link-play', mode: 'coop' }));
      addPage('world-new', t('New world'), 'New world', 'plus', 'co-op coop create server', (ctx) => ctx.openGame('recompia', { subpage: 'world-new', mode: 'coop' }));
      addPage('world-join', t('Join a world'), 'Join a world', 'users', 'co-op coop friend invite server id', (ctx) => ctx.openGame('recompia', { subpage: 'world-join', mode: 'coop' }));
    }
    addPage('settings', t('Settings'), 'Settings', 'sliders-horizontal', 'display graphics audio controls files', (ctx) => ctx.openGame('recompia', { tab: 'settings' }));
    addPage('versions', t('Versions'), 'Versions', 'clock', 'builds releases rollback channel changelog', (ctx) => ctx.openGame('recompia', { subpage: 'versions' }));
    addPage('setup', t('Choose your game files'), 'Choose your game files', 'folder-open', `dump nsp nup setup files ${synonymsFor('setup')}`, (ctx) => ctx.openGame('recompia', { subpage: 'setup' }));

    // Every Recompia Settings row across all 5 groups (settings-places.js)
    const settingsWord = t('Settings');
    for (const g of recompiaGroups()) {
      const enGrp = englishFor(g.label) || g.label;
      for (const sg of g.subgroups) {
        const enSub = sg.title ? (englishFor(sg.title) || sg.title) : '';
        for (let i = 0; i < sg.rows.length; i++) {
          const r = sg.rows[i];
          if (r.type === 'note' || !r.label) continue;
          const notes = [];
          for (let j = i + 1; j < sg.rows.length && sg.rows[j].type === 'note'; j++) {
            try {
              const txt = sg.rows[j].note?.({})?.text;
              if (txt) notes.push(txt, englishFor(txt));
            } catch { /* ignore env-dependent note */ }
          }
          const subLabel = r.id === 'shader_storage' && sg.title
            ? `${name} · ${settingsWord} · ${g.label} · ${sg.title}`
            : `${name} · ${settingsWord} · ${g.label}`;
          const enSubLabel = r.id === 'shader_storage'
            ? `${name} Settings ${enGrp} ${enSub} Shaders`.trim()
            : `${name} Settings ${enGrp} ${enSub}`.trim();
          out.push({
            id: `recompia:setting:${r.id}`,
            kind: 'setting',
            gameId: 'recompia',
            title: r.label,
            enTitle: englishFor(r.label) || r.label,
            subtitle: subLabel,
            enSubtitle: enSubLabel,
            keywords: [sg.title, r.id.replace(/_/g, ' '), optionKeywords(r.options), synonymsFor(r.id), ...notes].filter(Boolean).join(' '),
            icon: 'sliders-horizontal',
            harmless: false,
            run: (ctx) => ctx.openGame('recompia', { tab: 'settings', params: { row: r.id } }),
          });
        }
      }
    }

    // Built-in extras (Mods > Built in)
    if (installed) {
      for (const { row: r, notes } of builtInExtras()) {
        if (!r.label) continue;
        const noteText = notes.map((n) => {
          try { const tx = n.note?.({})?.text || ''; return `${tx} ${englishFor(tx)}`.trim(); } catch { return ''; }
        }).filter(Boolean).join(' ');
        out.push({
          id: `recompia:extra:${r.id}`,
          kind: 'setting',
          gameId: 'recompia',
          title: r.label,
          enTitle: englishFor(r.label) || r.label,
          subtitle: `${name} · ${t('Mods')} · ${t('Built in')}`,
          enSubtitle: `${name} Mods Built in Gameplay`,
          keywords: `${r.id.replace(/_/g, ' ')} ${noteText}`.trim(),
          icon: 'puzzle',
          harmless: false,
          run: (ctx) => ctx.openGame('recompia', { tab: 'mods', params: { row: r.id } }),
        });
      }

      // Saves rows (open Saves tab and focus the section/row; never run destructive actions directly)
      for (const item of savesLinks()) {
        out.push({
          id: `recompia:saves:${item.id}`,
          kind: 'setting',
          gameId: 'recompia',
          title: item.label,
          enTitle: englishFor(item.label) || item.label,
          subtitle: `${name} · ${t('Saves')}`,
          enSubtitle: `${name} Saves`,
          keywords: `${item.keywords({})} ${item.detail({})}`,
          icon: 'save',
          harmless: false,
          run: (ctx) => ctx.openGame('recompia', { tab: 'saves', params: { section: item.section, row: item.id }, mode: 'solo' }),
        });
      }
      out.push({
        id: 'recompia:saves:restore',
        kind: 'page',
        gameId: 'recompia',
        title: t('Restore a backup'),
        enTitle: 'Restore a backup',
        subtitle: `${name} · ${t('Saves')}`,
        enSubtitle: `${name} Saves Backups`,
        keywords: 'backup restore rollback save',
        icon: 'rotate-ccw',
        harmless: false,
        run: (ctx) => ctx.openGame('recompia', { tab: 'saves', params: { section: 'backups' }, mode: 'solo' }),
      });

      // Harmless Saves & Recompia actions (safe to run directly)
      addAction('backup-now', t('Back up now'), 'Back up now', 'save', 'backup save copy snapshot', async () => {
        try {
          const r = await api.backupNow();
          if (r.result === 'made') {
            toast(t('Backup made'), 'ok');
            store.notifyActivity({ kind: 'backup', gameId: 'recompia', tone: 'ok', title: t('Backup made') });
          } else if (r.result === 'unchanged') {
            toast(t('Nothing has changed since the last backup'), 'ok');
          } else {
            toast(t('There is no save to back up yet'), 'ok');
          }
        } catch (e) {
          toast(errText(e), 'error');
        }
      });
      addAction('open-mods-dir', t('Open mods folder'), 'Open mods folder', 'folder-open', 'mods directory explorer', () => {
        api.openModsDir().catch((e) => toast(errText(e), 'error'));
      });
      addAction('open-save-dir', t('Open save folder'), 'Open save folder', 'folder-open', 'saves directory explorer', () => {
        api.openSaveDir().catch((e) => toast(errText(e), 'error'));
      });
      addAction('open-backup-dir', t('Open backups folder'), 'Open backups folder', 'folder-open', 'backups directory explorer', () => {
        api.openBackupDir().catch((e) => toast(errText(e), 'error'));
      });
      addAction('open-game-dir', t('Open game folder'), 'Open game folder', 'folder-open', 'install directory pkp.exe', () => {
        api.openGameDir().catch((e) => toast(errText(e), 'error'));
      });

      // Installed mods
      for (const m of data.mods ?? []) {
        const modName = m.name || m.id;
        out.push({
          id: `recompia:mod:${m.id}`,
          kind: 'mod',
          gameId: 'recompia',
          title: modName,
          enTitle: modName,
          subtitle: `${name} · ${t('Mods')}`,
          enSubtitle: `${name} Mods`,
          keywords: [m.id, m.author || '', m.description || '', m.version || ''].filter(Boolean).join(' '),
          icon: 'puzzle',
          badge: m.enabled ? t('On') : t('Off'),
          harmless: false,
          run: (ctx) => ctx.openGame('recompia', { tab: 'mods', params: { mod: m.id } }),
        });
      }
    }

    addAction('open-setup-log', t('Open setup log'), 'Open setup log', 'file-text', 'setup.log diagnostics log', () => {
      api.openSetupLog().catch((e) => toast(errText(e), 'error'));
    });

    return out;
  },

  overview,
  pages: {
    mods: { title: t('Mods'), mod: mods },
    'mods-browse': { title: t('Browse mods'), parentTab: 'mods', mod: modsBrowse },
    saves: { title: t('Saves'), mod: saves },
    settings: { title: t('Settings'), mod: settings },
    setup: { title: t('Choose your game files'), parentTab: 'overview', mod: setup },
    versions: { title: t('Versions'), parentTab: 'overview', mod: versions },
    achievements: { title: t('Achievements'), parentTab: 'overview', mod: achievements },
    'save-editor': { title: t('Save Editor'), parentTab: 'saves', mode: 'solo', mod: saveEditor },
    repair: { title: t('Repair and reset'), parentTab: 'settings', mod: repair },
    'link-play': { title: t('Link Play'), parentTab: 'overview', mode: 'coop', mod: linkPlay },
    world: { title: t('Worlds'), parentTab: 'overview', mode: 'coop', mod: world },
    'world-friend': { title: t('Worlds'), parentTab: 'overview', mode: 'coop', mod: worldFriend },
    'world-new': { title: t('New world'), parentTab: 'overview', mode: 'coop', mod: worldNew },
    'world-join': { title: t('Join a world'), parentTab: 'overview', mode: 'coop', mod: worldJoin },
  },
};
