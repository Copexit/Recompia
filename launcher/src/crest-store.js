// Crest's part of the app state: store.state.crest (crest_status with the last crest-progress as `job` and crest-prepare as `prepare`,
// crest-model.js) and store.state.crestStarting (a Crest click is on its way to Rust). It listens to Crest's events itself and changes
// the state through store.patch, so pages read and subscribe as they do for the rest (ctx.on). Started once by main.js.
import { listen } from '@tauri-apps/api/event';
import { api } from './api.js';
import { t } from './i18n.js';
import { errText, toast } from './ui.js';
import { store } from './store.js';
import { playable, prepareEnded } from './crest-model.js';
import { clearPlayWhenDone, isPlayWhenDone, onJobDone, setPlayWhenDone } from './play-when-done.js';
import { notePlayExit, notePlayFailure, notePlayStart } from './recover.js';

const set = (patch) => store.patch(patch, 'crest');
const crest = () => store.state.crest ?? {};

async function onProgress(p) {
  set({ crest: { ...crest(), job: p } });
  if (['download', 'unpack'].includes(p.state)) return;
  if (p.state === 'error') toast(p.message || t('The Crest download did not finish'), 'error');
  // a new release may need Set up again: Crest's own launcher says so
  await crestStore.refresh({ check: true });
  const armed = isPlayWhenDone('crest:download');
  if (p.state === 'done' && armed) {
    const c = store.state.crest;
    if (playable(c)) {
      onJobDone({
        gameId: 'crest',
        jobKey: 'crest:download',
        failed: false,
        playableCheck: () => playable(store.state.crest) && !store.state.crestStarting,
        launch: () => crestStore.play(),
      });
    } else if (c?.host?.state === 'setup') {
      clearPlayWhenDone('crest:download');
      setPlayWhenDone('crest:prepare', true);
      crestStore.prepare();
    } else {
      clearPlayWhenDone('crest:download');
    }
  } else if (armed) {
    clearPlayWhenDone('crest:download');
  }
}

async function onPrepare(p) {
  set({ crest: { ...crest(), prepare: p } });
  if (p.state === 'running') return;
  const say = prepareEnded(p);
  if (say) toast(say.text, say.kind);
  await crestStore.refresh({ check: true });
  onJobDone({
    gameId: 'crest',
    jobKey: 'crest:prepare',
    failed: p.state !== 'done',
    playableCheck: () => playable(store.state.crest) && !store.state.crestStarting,
    launch: () => crestStore.play(),
  });
}

function onGame(p) {
  const isRunning = p.state === 'running';
  const isExited = p.state === 'exited';
  const crashed = isExited && (p.code !== 0 || !!p.message || !!p.setup);
  if (isExited) {
    const ver = crest().host?.version || crest().installed?.tag || '';
    notePlayExit('crest', ver, { crashed });
  }
  const extra = {};
  if (isRunning) {
    if (store.state.crestPlayError) extra.crestPlayError = null;
    if (store.state.crestCrash) extra.crestCrash = null;
  } else if (isExited) {
    extra.crestCrash = crashed ? { code: p.code ?? null, message: p.message || '', setup: !!p.setup } : null;
  }
  set({ ...extra, crest: { ...crest(), running: isRunning } });
  if (!isExited) return;
  if (p.setup) {
    const msg = t('Crest needs Set up again for this processor.');
    toast(msg, 'error');
    store.notifyActivity?.({ kind: 'crest-exit', needsSetup: true, title: msg });
  } else if (p.message) {
    toast(p.message, 'error');
    store.notifyActivity?.({ kind: 'crest-exit', detail: p.message });
  }
  if (p.setup) crestStore.refresh({ check: true });
}

/** Runs `fn` as one click: no second one while it is on its way, its error as a toast. */
async function click(fn) {
  if (store.state.crestStarting) return;
  set({ crestStarting: true });
  try {
    await fn();
  } catch (e) {
    toast(errText(e), 'error');
  } finally {
    set({ crestStarting: false });
  }
}

export const crestStore = {
  /** Attaches Crest's listeners, then loads its status (the cached release list first, then GitHub's). */
  async start() {
    store.state.crest = null;
    store.state.crestStarting = false;
    store.state.crestPlayError = null;
    store.state.crestCrash = null;
    const on = (event, fn) => listen(event, (ev) => fn(ev.payload)).catch((e) => console.error(event, e));
    await Promise.all([
      on('crest-progress', onProgress),
      on('crest-prepare', onPrepare),
      on('crest-game', onGame),
      on('crest-update', () => crestStore.refresh({ refresh: false })),
    ]);
    await crestStore.refresh();
    await crestStore.refresh({ refresh: true });
  },

  /** crest_status. refresh: ask GitHub; check: ask Crest's own launcher whether the game is set up. A failure keeps the last status. */
  async refresh({ refresh = false, check = false } = {}) {
    try {
      const c = await api.crestStatus({ refresh, check });
      // an event newer than the answer keeps its progress
      const job = c.job ?? (['download', 'unpack'].includes(crest().job?.state) ? crest().job : null);
      const prepare = c.prepare ?? (crest().prepare?.state === 'running' ? crest().prepare : null);
      set({ crest: { ...c, job, prepare } });
    } catch (e) {
      console.warn('crest_status', e);
    }
  },

  download: ({ playAfter = false } = {}) => click(() => {
    if (playAfter) setPlayWhenDone('crest:download', true);
    return api.crestDownload().catch((e) => {
      clearPlayWhenDone('crest:download');
      throw e;
    });
  }),
  cancel: () => {
    clearPlayWhenDone('crest:download');
    clearPlayWhenDone('crest:prepare');
    return api.crestCancel().catch((e) => toast(errText(e), 'error'));
  },
  prepare: () => click(() => api.crestPrepare()),
  play: () => click(() => {
    const ver = crest().host?.version || crest().installed?.tag || '';
    notePlayStart('crest', ver, 'retry');
    set({ crestPlayError: null, crestCrash: null });
    return api.crestPlay().catch((e) => {
      notePlayFailure('crest', ver, 'retry');
      set({ crestPlayError: errText(e) });
      crestStore.refresh({ check: true });   // the game's files changed since the last look
      throw e;
    });
  }),

  /** Asks for the game files (`kind`: 'folder' or 'package'), records them and asks Crest's launcher about them. */
  chooseDump: (kind) => click(async () => {
    const start = crest().dump || undefined;
    const path = kind === 'folder' ? await api.pickFolder({ title: t('Choose your game dump folder'), start }) : await api.pickPackage({ start });
    if (!path) return;
    await api.crestSetDump({ path });
    await crestStore.refresh({ check: true });
  }),
};
