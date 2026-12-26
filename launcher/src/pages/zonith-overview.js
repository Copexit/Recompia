// Zonith Overview tab: uses shared gh-game-overview.js with Zonith's model and store actions.
// While waiting for Zonith's separate setup window to finish building the game, polls zonith_status
// and checks again when the launcher window regains focus (matching old src/pages/zonith.js).
import { api } from '../api.js';
import { t } from '../i18n.js';
import { planRecovery } from '../recover-model.js';
import { getRecoveryEntry, reportProblem } from '../recover.js';
import { store } from '../store.js';
import { errText, toast } from '../ui/index.js';
import { busy, heroAction, notesOf, playable, versionOf } from '../zonith-model.js';
import { renderGameOverview } from './gh-game-overview.js';

const LOOK_MS = 4000;

let lastJobError = null;
store.subscribe((s) => {
  const z = s.zonith;
  if (!z) return;
  if (z.job?.state === 'error') {
    lastJobError = z.job.message || t('The Zonith download did not finish');
  } else if (busy(z) || z.job?.state === 'done' || z.job?.state === 'cancelled') {
    lastJobError = null;
  }
});

function formatMb(bytes) {
  if (!bytes) return '';
  const gb = bytes / 2 ** 30;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 2 ** 20))} MB`;
}

function taskInfo(z) {
  if (!busy(z)) return null;
  const pct = z.job.pct == null ? null : Math.max(0, Math.min(100, Math.round(z.job.pct)));
  const unpacking = z.job.state === 'unpack';
  const heading = unpacking ? t('Unpacking') : z.installed ? t('Updating') : t('Downloading');
  const message = unpacking
    ? t('Unpacking Zonith')
    : z.job.total
      ? `${formatMb(z.job.done ?? 0)} / ${formatMb(z.job.total)}`
      : t('Downloading Zonith');
  return {
    kind: z.job.state,
    heading,
    pct,
    message,
    pwdJobKey: playable(z) ? 'zonith:download' : '',
    steps: {
      items: [t('Download'), t('Unpack'), playable(z) ? t('Finish update') : t('Set up')],
      current: unpacking ? 1 : 0,
    },
  };
}

function alertOf(z, starting, s) {
  if (!z) return null;
  if (!z.supported) {
    return {
      tone: 'info',
      icon: 'circle-x',
      title: t('Not available'),
      detail: t('Zonith runs on Windows and Linux.'),
    };
  }
  if (s?.zonithCrash) {
    const ver = z.game?.release || z.installed?.tag || '';
    const plan = planRecovery({ gameId: 'zonith', entry: getRecoveryEntry('zonith', ver) });
    const codeText = s.zonithCrash.code != null ? `Exit code: ${s.zonithCrash.code}` : '';
    const detail = [
      t('The game closed on its own. Your saves stay as they were.'),
      plan.streakNote,
    ].filter(Boolean).join(' ');
    return {
      tone: 'danger',
      title: t('The game stopped unexpectedly'),
      detail,
      details: codeText,
      dismissible: true,
      actions: [
        { label: plan.main?.label || t('Start again'), variant: 'sm', icon: 'play', act: 'play', disabled: starting || !playable(z), focusKey: 'recover-main' },
        { label: t('Report this problem'), variant: 'sm', icon: 'external-link', act: 'report-problem', focusKey: 'recover-report' },
      ],
      otherWays: [
        { label: t('Open folder'), variant: 'sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }
  if (s?.zonithPlayError) {
    const ver = z.game?.release || z.installed?.tag || '';
    const plan = planRecovery({ gameId: 'zonith', entry: getRecoveryEntry('zonith', ver) });
    return {
      tone: 'danger',
      title: t('Could not start the game'),
      detail: [s.zonithPlayError, plan.streakNote].filter(Boolean).join(' '),
      dismissible: true,
      actions: [
        { label: plan.main?.label || t('Start again'), variant: 'sm', icon: 'play', act: 'play', disabled: starting || !playable(z), focusKey: 'recover-main' },
        { label: t('Report this problem'), variant: 'sm', icon: 'external-link', act: 'report-problem', focusKey: 'recover-report' },
      ],
      otherWays: [
        { label: t('Open folder'), variant: 'sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }
  const jobErr = z.job?.state === 'error' ? (z.job.message || t('The Zonith download did not finish')) : lastJobError;
  if (jobErr) {
    return {
      tone: 'danger',
      title: t('The Zonith download did not finish'),
      detail: jobErr,
      dismissible: true,
      actions: [
        { label: t('Try again'), variant: 'sm', icon: 'refresh-cw', act: 'download', disabled: starting },
      ],
    };
  }
  if (!z.installed && !playable(z) && !z.latest && z.release_error && z.release_error !== 'not_public') {
    return {
      tone: 'danger',
      title: t('Could not reach GitHub to find Zonith.'),
      detail: t('Check the internet connection, then try again.'),
      actions: [
        { label: t('Try again'), variant: 'sm', icon: 'refresh-cw', act: 'retry', disabled: starting },
      ],
    };
  }
  return null;
}

function setupCard(z, starting) {
  if (!z || !z.supported) return null;
  if (playable(z)) {
    if (z.installed && z.game?.stale && !z.update) {
      return {
        title: t('Finish update'),
        lines: [
          t('Zonith {version} is downloaded. Open its setup window to update your installed game. Your saves are kept.', { version: versionOf(z.installed.tag) }),
        ],
        path: z.game.path || '',
        actions: [
          { label: t('Finish update'), variant: 'sm', icon: 'wrench', act: 'setup', disabled: starting || z.running, reason: z.running ? t('The game is running.') : '' },
          { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
        ],
      };
    }
    return null;
  }

  if (z.installed) {
    const from = versionOf(z.installed.tag);
    if (z.update && z.latest) {
      return {
        title: t('Update'),
        lines: [
          `${from} → ${versionOf(z.latest.tag)}`,
          t("Update downloads Zonith's newest setup app. Open it afterwards to choose your game files and build the game."),
        ],
        actions: [
          { label: t('Set up'), variant: 'sm', icon: 'wrench', act: 'setup', disabled: starting },
          { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
        ],
      };
    }
    return {
      title: t('Set up'),
      lines: [
        t('You need your own copy of the game. None is included.'),
        t("Set up opens Zonith's setup window, where you choose your game files and build the game."),
      ],
      steps: { items: [t('Install'), t('Set up'), t('Play')], current: 1 },
      actions: [
        { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  if (z.latest) {
    const sz = formatMb(z.latest.size);
    return {
      title: t('Not installed'),
      lines: [
        t('You need your own copy of the game. None is included.'),
        sz
          ? t("Install downloads Zonith's setup app ({size}). Next, its setup window unpacks your game files, builds the game, and prepares shaders.", { size: sz })
          : t("Install downloads Zonith's setup app. Next, its setup window unpacks your game files, builds the game, and prepares shaders."),
        t('Setup needs about 36 GB free (about 20 GB once finished).'),
      ],
      steps: { items: [t('Install'), t('Set up'), t('Play')], current: 0 },
    };
  }

  if (z.release_error === 'not_public') {
    return {
      title: t('Coming soon'),
      lines: [t('Zonith is not out yet. It shows up here the day it is.')],
    };
  }
  return null;
}

function factsOf(z, s, ctx) {
  if (!z) return [];
  const rows = [];
  const hasNotes = notesOf(z).length > 0;
  const inst = !!(z.installed || playable(z));

  if (!inst) {
    if (ctx?.game?.kind) rows.push({ label: t('Kind'), value: ctx.game.kind });
    if (z.latest?.size) rows.push({ label: t('Download'), value: formatMb(z.latest.size) });
    if (z.latest?.tag) rows.push({ label: t('Version'), value: versionOf(z.latest.tag), subpage: hasNotes ? 'notes' : '' });
    if ((!z.supported || z.release_error) && ctx?.game) {
      rows.push({ label: t('Status'), value: ctx.game.status(s).text });
    }
    return rows;
  }

  const ver = z.game?.ready && z.game.release
    ? versionOf(z.game.release)
    : z.installed?.tag
      ? versionOf(z.installed.tag)
      : '';
  if (ver) rows.push({ label: t('Version'), value: ver, subpage: hasNotes ? 'notes' : '' });
  if (z.update && z.latest?.tag) rows.push({ label: t('Latest'), value: versionOf(z.latest.tag) });
  else if (z.game?.ready && z.game.stale && z.installed?.tag) rows.push({ label: t('Setup'), value: versionOf(z.installed.tag) });

  if ((!playable(z) || z.running || busy(z)) && ctx?.game) {
    rows.push({ label: t('Status'), value: ctx.game.status(s).text });
  }
  if (z.game?.path) {
    rows.push({ label: t('Install folder'), value: z.game.path, mono: true, title: z.game.path });
  }
  return rows;
}

export function render(host, ctx) {
  return renderGameOverview(host, ctx, {
    gameId: 'zonith',
    gameName: 'Zonith',
    status: (s) => s.zonith,
    starting: (s) => s.zonithStarting,
    busy,
    playable,
    canUpdateAndPlay: (z) => !!(z?.installed && z.update && z.latest && !busy(z) && !z.running),
    taskInfo,
    alert: alertOf,
    setupCard,
    facts: factsOf,
    notesSubpage: 'notes',
    onAction(act, _ctx, redraw) {
      switch (act) {
        case 'dismiss-error':
          lastJobError = null;
          if (store.state.zonithPlayError || store.state.zonithCrash) {
            store.patch({ zonithPlayError: null, zonithCrash: null }, 'zonith');
          }
          if (store.state.zonith?.job?.state === 'error') {
            store.patch({ zonith: { ...store.state.zonith, job: null } }, 'zonith');
          }
          redraw();
          return;
        case 'report-problem':
          reportProblem('zonith');
          return;
        case 'play':
          store.zonithPlay();
          return;
        case 'update-and-play':
          lastJobError = null;
          store.zonithDownload({ playAfter: true });
          return;
        case 'download':
          lastJobError = null;
          store.zonithDownload();
          return;
        case 'cancel':
          store.zonithCancel();
          return;
        case 'setup':
          store.zonithSetup();
          return;
        case 'retry':
        case 'refresh-notes':
          store.refreshZonith(true);
          return;
        case 'open-dir':
          api.zonithOpenDir().catch((err) => toast(errText(err), 'error'));
          return;
      }
    },
    onMount() {
      const look = () => store.refreshZonith(false);
      const timer = setInterval(() => {
        if (!document.hidden && heroAction(store.state.zonith).run === 'setup') look();
      }, LOOK_MS);
      window.addEventListener('focus', look);
      return () => {
        clearInterval(timer);
        window.removeEventListener('focus', look);
      };
    },
  });
}
