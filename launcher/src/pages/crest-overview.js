// Crest Overview tab: uses shared gh-game-overview.js with Crest's model and crestStore actions.
// Checks Crest's own --status when opened while installed and idle (matching old src/pages/crest.js).
import { api } from '../api.js';
import { t } from '../i18n.js';
import { busy, downloading, playable, prepareEnded, preparing } from '../crest-model.js';
import { crestStore } from '../crest-store.js';
import { planRecovery } from '../recover-model.js';
import { getRecoveryEntry, reportProblem } from '../recover.js';
import { notesOf, versionOf } from '../release-model.js';
import { store } from '../store.js';
import { errText, toast } from '../ui/index.js';
import { renderGameOverview } from './gh-game-overview.js';

let lastJobError = null;
let lastPrepareError = null;
store.subscribe((s) => {
  const c = s.crest;
  if (!c) return;
  if (c.job?.state === 'error') {
    lastJobError = c.job.message || t('The Crest download did not finish');
  } else if (downloading(c) || c.job?.state === 'done' || c.job?.state === 'cancelled') {
    lastJobError = null;
  }
  if (c.prepare?.state === 'error') {
    lastPrepareError = { ...c.prepare };
  } else if (preparing(c) || c.prepare?.state === 'done' || c.prepare?.state === 'cancelled' || playable(c)) {
    lastPrepareError = null;
  }
});

function formatMb(bytes) {
  if (!bytes) return '';
  const gb = bytes / 2 ** 30;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 2 ** 20))} MB`;
}

function hostSteps(c) {
  const list = c?.host?.steps;
  if (!list?.length) return null;
  const idx = list.findIndex((st) => st.state !== 'done');
  return { items: list.map((st) => st.title), current: idx < 0 ? list.length : idx };
}

function taskInfo(c) {
  if (downloading(c)) {
    const pct = c.job.pct == null ? null : Math.max(0, Math.min(100, Math.round(c.job.pct)));
    const unpacking = c.job.state === 'unpack';
    const heading = unpacking ? t('Unpacking') : c.installed ? t('Updating') : t('Downloading');
    const message = unpacking
      ? t('Unpacking Crest')
      : c.job.total
        ? `${formatMb(c.job.done ?? 0)} / ${formatMb(c.job.total)}`
        : t('Downloading Crest');
    return {
      kind: c.job.state,
      heading,
      pct,
      message,
      pwdJobKey: c.installed ? 'crest:download' : '',
      steps: c.installed
        ? { items: [t('Download'), t('Unpack')], current: unpacking ? 1 : 0 }
        : { items: [t('Install'), t('Choose game files'), t('Set up')], current: 0 },
    };
  }
  if (preparing(c)) {
    const pct = c.prepare.pct == null ? null : Math.max(0, Math.min(100, Math.round(c.prepare.pct)));
    return {
      kind: 'prepare',
      heading: t('Setting up'),
      pct,
      message: c.prepare.message || t('Setting up Crest'),
      pwdJobKey: 'crest:prepare',
      cancelAct: 'cancel',
      steps: hostSteps(c) || { items: [t('Install'), t('Choose game files'), t('Set up')], current: 2 },
    };
  }
  return null;
}

function alertOf(c, starting, s) {
  if (!c) return null;
  if (!c.supported) {
    return {
      tone: 'info',
      icon: 'circle-x',
      title: t('Not available'),
      detail: t('Crest runs on Windows and Linux.'),
    };
  }

  if (s?.crestCrash) {
    const ver = c.host?.version || c.installed?.tag || '';
    const plan = planRecovery({
      gameId: 'crest',
      entry: getRecoveryEntry('crest', ver),
      needsCpuSetup: !!s.crestCrash.setup,
    });
    const detail = [
      s.crestCrash.setup
        ? t('Crest needs Set up again for this processor.')
        : t('The game closed on its own. Your saves stay as they were.'),
      plan.streakNote,
    ].filter(Boolean).join(' ');
    const rawDetails = [
      s.crestCrash.message,
      s.crestCrash.code != null ? `Exit code: ${s.crestCrash.code}` : '',
    ].filter(Boolean).join('\n');
    const mainAct = plan.main?.id === 'setup-again'
      ? { label: plan.main.label, variant: 'sm', icon: 'wrench', act: 'prepare', disabled: starting || !c.dump, focusKey: 'recover-main' }
      : { label: plan.main?.label || t('Start again'), variant: 'sm', icon: 'play', act: 'play', disabled: starting || !playable(c), focusKey: 'recover-main' };
    return {
      tone: 'danger',
      title: t('The game stopped unexpectedly'),
      detail,
      hint: plan.main?.detail || '',
      details: rawDetails,
      dismissible: true,
      actions: [
        mainAct,
        { label: t('Report this problem'), variant: 'sm', icon: 'external-link', act: 'report-problem', focusKey: 'recover-report' },
      ],
      otherWays: [
        { label: t('Open folder'), variant: 'sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  if (s?.crestPlayError) {
    const ver = c.host?.version || c.installed?.tag || '';
    const plan = planRecovery({ gameId: 'crest', entry: getRecoveryEntry('crest', ver) });
    return {
      tone: 'danger',
      title: t('Could not start the game'),
      detail: [s.crestPlayError, plan.streakNote].filter(Boolean).join(' '),
      dismissible: true,
      actions: [
        { label: plan.main?.label || t('Start again'), variant: 'sm', icon: 'play', act: 'play', disabled: starting || !playable(c), focusKey: 'recover-main' },
        { label: t('Report this problem'), variant: 'sm', icon: 'external-link', act: 'report-problem', focusKey: 'recover-report' },
      ],
      otherWays: [
        { label: t('Open folder'), variant: 'sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  const jobErr = c.job?.state === 'error' ? (c.job.message || t('The Crest download did not finish')) : lastJobError;
  if (jobErr) {
    return {
      tone: 'danger',
      title: t('The Crest download did not finish'),
      detail: jobErr,
      dismissible: true,
      actions: [
        { label: t('Try again'), variant: 'sm', icon: 'refresh-cw', act: 'download', disabled: starting },
      ],
    };
  }

  const prepErr = c.prepare?.state === 'error' ? c.prepare : lastPrepareError;
  if (prepErr) {
    const say = prepareEnded(prepErr);
    const title = prepErr.kind === 'input'
      ? t('Crest could not use your game files.')
      : prepErr.kind === 'cpu'
        ? t("This processor can't run Crest.")
        : t("Crest's Set up stopped. setup.log in its folder has the details.");
    const detail = [prepErr.message, t('Your saves and game files were not changed.')].filter(Boolean).join('\n');
    const actions = prepErr.kind === 'input'
      ? [
          { label: t('Choose game files'), variant: 'sm', icon: 'folder', act: 'choose-folder', disabled: starting },
          { label: t('Choose .nup file'), variant: 'sm', icon: 'file-archive', act: 'choose-package', disabled: starting },
          { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
        ]
      : [
          { label: t('Try again'), variant: 'sm', icon: 'rotate-ccw', act: 'prepare', disabled: starting || !c.dump },
          { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
        ];
    return {
      tone: 'danger',
      title: say ? title : t('Setup stopped'),
      detail,
      path: c.dump || '',
      dismissible: true,
      actions,
    };
  }

  if (c.installed && c.dump && c.host_error) {
    return {
      tone: 'danger',
      title: t('Not ready'),
      detail: c.host_error,
      path: c.dump,
      actions: [
        { label: t('Try again'), variant: 'sm', icon: 'refresh-cw', act: 'check', disabled: starting },
        { label: t('Choose game files'), variant: 'quiet sm', icon: 'folder', act: 'choose-folder', disabled: starting },
        { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  if (c.installed && c.dump && c.host?.state === 'no_game') {
    return {
      tone: 'danger',
      title: t('These game files will not work'),
      detail: c.host.message || t('Crest could not use your game files.'),
      path: c.dump,
      actions: [
        { label: t('Choose game files'), variant: 'primary', icon: 'folder', act: 'choose-folder', disabled: starting, focusKey: 'crest-folder' },
        { label: t('Choose .nup file'), icon: 'file-archive', act: 'choose-package', disabled: starting, focusKey: 'crest-package' },
        { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  if (!c.installed && !c.latest && c.release_error && c.release_error !== 'not_public') {
    return {
      tone: 'danger',
      title: t('Could not reach GitHub to find Crest.'),
      detail: t('Check the internet connection, then try again.'),
      actions: [
        { label: t('Try again'), variant: 'sm', icon: 'refresh-cw', act: 'retry', disabled: starting },
      ],
    };
  }

  return null;
}

function setupCard(c, starting) {
  if (!c || !c.supported || playable(c)) return null;

  if (!c.installed) {
    if (c.latest) {
      const sz = formatMb(c.latest.size);
      return {
        title: t('Not installed'),
        lines: [
          t('Crest is set up from your own game files: a .nup or a dump folder.'),
          sz
            ? t('First install Crest ({size}), then choose your game files and run Set up.', { size: sz })
            : t('First install Crest, then choose your game files and run Set up.'),
          t('Building the game and preparing shaders needs about 30 GB free and can take an hour or more.'),
        ],
        steps: { items: [t('Install'), t('Choose game files'), t('Set up')], current: 0 },
      };
    }
    if (c.release_error === 'not_public') {
      return {
        title: t('Coming soon'),
        lines: [t('Crest is not out yet. It shows up here the day it is.')],
      };
    }
    if (!c.release_error) {
      return {
        title: t('Not available yet'),
        lines: [t('No Crest release this launcher can install is out yet.')],
      };
    }
    return null;
  }

  if (!c.dump) {
    return {
      title: t('Choose your game files'),
      lines: [
        t('You need your own copy of the game. None is included.'),
        t('Crest is set up from your own game files: a .nup or a dump folder.'),
      ],
      steps: { items: [t('Install'), t('Choose game files'), t('Set up')], current: 1 },
      actions: [
        { label: t('Choose game files'), variant: 'primary', icon: 'folder', act: 'choose-folder', disabled: starting, focusKey: 'crest-folder' },
        { label: t('Choose .nup file'), icon: 'file-archive', act: 'choose-package', disabled: starting, focusKey: 'crest-package' },
        { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  if (!c.host && !c.host_error) {
    return {
      title: t('Checking'),
      lines: [t('Checking your game files')],
      path: c.dump,
    };
  }

  if (c.host?.state === 'setup') {
    const from = versionOf(c.installed.tag);
    if (c.update && c.latest) {
      return {
        title: t('Update'),
        lines: [
          `${from} → ${versionOf(c.latest.tag)}`,
          c.host.message || t('Update first, then run Set up.'),
        ],
        path: c.dump,
        actions: [
          { label: t('Choose game files'), variant: 'sm', icon: 'folder', act: 'choose-folder', disabled: starting },
          { label: t('Choose .nup file'), variant: 'sm', icon: 'file-archive', act: 'choose-package', disabled: starting },
          { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
        ],
      };
    }
    return {
      title: t('Set up'),
      lines: [c.host.message || t('Press Set up to build the game from your files.')],
      path: c.dump,
      steps: hostSteps(c) || { items: [t('Install'), t('Choose game files'), t('Set up')], current: 2 },
      actions: [
        { label: t('Choose game files'), variant: 'sm', icon: 'folder', act: 'choose-folder', disabled: starting },
        { label: t('Choose .nup file'), variant: 'sm', icon: 'file-archive', act: 'choose-package', disabled: starting },
        { label: t('Open folder'), variant: 'quiet sm', icon: 'folder-open', act: 'open-dir' },
      ],
    };
  }

  return null;
}

function factsOf(c, s, ctx) {
  if (!c) return [];
  const rows = [];
  const hasNotes = notesOf(c).length > 0;

  if (!c.installed) {
    if (ctx?.game?.kind) rows.push({ label: t('Kind'), value: ctx.game.kind });
    if (c.latest?.size) rows.push({ label: t('Download'), value: formatMb(c.latest.size) });
    if (c.latest?.tag) rows.push({ label: t('Version'), value: versionOf(c.latest.tag), subpage: hasNotes ? 'notes' : '' });
    if ((!c.supported || c.release_error || !c.latest) && ctx?.game) {
      rows.push({ label: t('Status'), value: ctx.game.status(s).text });
    }
    return rows;
  }

  const ver = c.host?.version || versionOf(c.installed.tag);
  if (ver) rows.push({ label: t('Version'), value: ver, subpage: hasNotes ? 'notes' : '' });
  if (c.update && c.latest?.tag) rows.push({ label: t('Latest'), value: versionOf(c.latest.tag) });
  if ((!playable(c) || c.running || busy(c)) && ctx?.game) {
    rows.push({ label: t('Status'), value: ctx.game.status(s).text });
  }
  if (c.dump) {
    rows.push({ label: t('Game files'), value: c.dump, mono: true, title: c.dump });
  }
  return rows;
}

export function render(host, ctx) {
  return renderGameOverview(host, ctx, {
    gameId: 'crest',
    gameName: 'Crest',
    status: (s) => s.crest,
    starting: (s) => s.crestStarting,
    busy,
    playable,
    canUpdateAndPlay: (c) => !!(c?.installed && c.update && c.latest && !busy(c) && !c.running),
    taskInfo,
    alert: alertOf,
    setupCard,
    facts: factsOf,
    notesSubpage: 'notes',
    onAction(act, _ctx, redraw) {
      switch (act) {
        case 'dismiss-error':
          lastJobError = null;
          lastPrepareError = null;
          if (store.state.crestPlayError || store.state.crestCrash) {
            store.patch({ crestPlayError: null, crestCrash: null }, 'crest');
          }
          if (store.state.crest?.job?.state === 'error' || store.state.crest?.prepare?.state === 'error') {
            store.patch({
              crest: {
                ...store.state.crest,
                job: store.state.crest.job?.state === 'error' ? null : store.state.crest.job,
                prepare: store.state.crest.prepare?.state === 'error' ? null : store.state.crest.prepare,
              },
            }, 'crest');
          }
          redraw();
          return;
        case 'report-problem':
          reportProblem('crest');
          return;
        case 'play':
          crestStore.play();
          return;
        case 'update-and-play':
          lastJobError = null;
          crestStore.download({ playAfter: true });
          return;
        case 'download':
          lastJobError = null;
          crestStore.download();
          return;
        case 'cancel':
          crestStore.cancel();
          return;
        case 'prepare':
          lastPrepareError = null;
          crestStore.prepare();
          return;
        case 'choose-folder':
          lastPrepareError = null;
          crestStore.chooseDump('folder');
          return;
        case 'choose-package':
          lastPrepareError = null;
          crestStore.chooseDump('package');
          return;
        case 'check':
          crestStore.refresh({ check: true });
          return;
        case 'retry':
        case 'refresh-notes':
          crestStore.refresh({ refresh: true });
          return;
        case 'open-dir':
          api.crestOpenDir().catch((err) => toast(errText(err), 'error'));
          return;
      }
    },
    onMount() {
      if (store.state.crest?.installed && !busy(store.state.crest)) {
        crestStore.refresh({ check: true });
      }
    },
  });
}
