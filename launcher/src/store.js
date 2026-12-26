// The one source of app state. Owns every Tauri event listener, so a page never calls listen(); a page reads store.state
// and subscribes with ctx.on(fn). Long work is started here, not on a page, so it survives navigation.
import { listen } from '@tauri-apps/api/event';
import { api } from './api.js';
import { num, t } from './i18n.js';
import { notifyTexts } from './notify-texts.js';
import { fromBackend } from './backend-text.js';
import { confirm, errCode, errText, esc, icon, toast } from './ui.js';
import { keptLine, updatedLine } from './mods-model.js';
import { canInstall, canUpdate, gamePhase, needsFinish, taskOf } from './action.js';
import { needsWarningDialog } from './setup-model.js';
import { askOnlineOnce } from './online.js';
import { offer300 } from './update-300.js';
import { feedNativePad } from './gamepad-nav.js';
import { productOf } from './games.js';
import { fromReply, playable, updateAction } from './zonith-model.js';
import {
  bindAutoPlayStore,
  clearPlayWhenDone,
  isPlayWhenDone,
  onJobDone,
  resolveAutoLaunch,
  setPlayWhenDone,
  startPlayCountdown,
} from './play-when-done.js';
import { notePlayExit, notePlayFailure, notePlayStart } from './recover.js';
import { buildVersion, shouldReloadStalePage } from './updates-model.js';

const subs = new Set();
let autoFinishDone = false;   // `updated` is acted on once
let compactOffered = false;   // the "free up space" question is asked once per launcher start
const GB = 2 ** 30;
let questionsWait = Promise.resolve();   // holdQuestions(): the welcome screen keeps the start questions back while it is up

/** Resolves once nothing holds Recompia's start work back (holdQuestions): a hold set while waiting counts too. */
async function questionsFree() {
  for (let wait; wait !== questionsWait;) await (wait = questionsWait);
}

/** A note about Recompia's install or its game, named so, since another game may be shown (store.js knows no shown game). */
const recompiaSays = (text) => t('{game}: {text}', { game: productOf('recompia').name, text });
const UPDATE_CANCELLED = 'update_cancelled';   // error.rs: the player stopped it, not a failure
let zonithAsked = 0;      // zonith_status requests made, numbered; a reply older than the newest is dropped (zonith-model.js fromReply)
let zonithEvent = null;   // the last zonith-progress as { job, at: zonithAsked when it came }
let activitySeq = 0;      // monotonic counter for store.notifyActivity events (read by Activity)

/** Applies a patch, derives `task`, tells subscribers. `why`: 'app' | 'setup' | 'game' | 'news' | 'task' | 'update' | 'drop' | 'storage'. */
function set(patch, why) {
  Object.assign(store.state, patch);
  store.state.task = taskOf(store.state);
  for (const fn of [...subs]) {
    try {
      fn(store.state, why);
    } catch (e) {
      console.error(e);   // one broken subscriber must not stop the others
    }
  }
}

function preflightList(pre) {
  const rows = pre.checks.filter((c) => c.level !== 'ok').map((c) => {
    const bad = c.level === 'fail';
    return `<li class="${bad ? 'bad' : 'warn'}">${icon(bad ? 'circle-x' : 'triangle-alert')}<div><strong>${esc(fromBackend(c.title))}</strong><span>${esc(fromBackend(c.detail))}</span></div></li>`;
  });
  return `<ul class="modal-list">${rows.join('')}</ul>`;
}

/** preflight, shown in one dialog from wherever setup was started. All fine starts at once; warnings can be passed, a failed check cannot.
 *  When the setup page already showed every warning in `seenWarnings`, skip the duplicate warning dialog. */
async function passPreflight({ seenWarnings = [] } = {}) {
  let pre;
  try {
    pre = await api.preflight();
  } catch (e) {
    toast(errText(e), 'error');
    return { go: true };
  }
  if (pre.blocked) {
    await confirm({ title: t("Setup can't start yet"), html: preflightList(pre), ok: t('Close'), alert: true });
    return { go: false };
  }
  if (pre.warnings) {
    if (!needsWarningDialog(pre, seenWarnings)) {
      return { go: true, gentle: pre.suggest_gentle || undefined };
    }
    const go = await confirm({ title: t('Check these before you start'), html: preflightList(pre), ok: t('Set up anyway') });
    return { go, gentle: pre.suggest_gentle || undefined };
  }
  return { go: true };
}

async function finishRecompiaAutoPlay({ jobKey, failed = false, immediate = false }) {
  if (!immediate) {
    if (!isPlayWhenDone(jobKey)) return false;
    if (failed) {
      clearPlayWhenDone(jobKey);
      return false;
    }
  }
  const resolved = await resolveAutoLaunch('recompia');
  if (resolved) {
    if (!resolved.canStart) {
      clearPlayWhenDone(jobKey);
      if (resolved.reason) toast(resolved.reason, 'error');
      return false;
    }
    const opts = {
      gameId: 'recompia',
      jobKey,
      targetName: resolved.targetName || productOf('recompia').name,
      playableCheck: resolved.playableCheck,
      launch: resolved.launch,
    };
    return immediate ? startPlayCountdown(opts) : onJobDone({ ...opts, failed: false });
  }
  const fallback = {
    gameId: 'recompia',
    jobKey,
    targetName: productOf('recompia').name,
    playableCheck: () => store.state.app?.readiness?.kind === 'ready' && !store.state.starting,
    launch: () => store.play({ automatic: true }),
  };
  return immediate ? startPlayCountdown(fallback) : onJobDone({ ...fallback, failed: false });
}

async function onSetupEvent(p) {
  const was = store.state.setup?.progress?.state;
  set({ setup: { ...store.state.setup, progress: p } }, 'setup');
  if (p.state === 'running') return;
  await store.refresh();
  if (was === 'running' && p.state === 'done') toast(recompiaSays(t('Setup finished')), 'ok');
  if (was === 'running' && p.state === 'error') toast(recompiaSays(t('Setup stopped with an error')), 'error');
  await finishRecompiaAutoPlay({ jobKey: 'recompia:setup', failed: p.state !== 'done' });
}

async function onZonithProgress(p) {
  zonithEvent = { job: p, at: zonithAsked };
  // before the first status the job waits in zonithEvent for its reply: a status of a job alone would read as "Not available"
  if (store.state.zonith) set({ zonith: { ...store.state.zonith, job: p } }, 'zonith');
  if (['download', 'unpack'].includes(p.state)) return;
  if (p.state === 'error') toast(p.message || t('The Zonith download did not finish'), 'error');
  await store.refreshZonith(false);
  // a first download leaves the game to set up, and an update leaves the setup to run on it (Finish update beside Play): the buttons say so
  if (p.state === 'done' && playable(store.state.zonith) && !updateAction(store.state.zonith)) toast(t('Zonith is ready to play'), 'ok');
  onJobDone({
    gameId: 'zonith',
    jobKey: 'zonith:download',
    failed: p.state !== 'done',
    playableCheck: () => playable(store.state.zonith) && !updateAction(store.state.zonith) && !store.state.zonithStarting,
    launch: () => store.zonithPlay(),
  });
}

export const store = {
  state: {
    app: null,            // launcher_state, null until it loads
    setup: null,          // setup_status
    game: null,           // game_status
    news: { releases: [], update: null },
    updateCheck: null,    // update_check_status / "update-check" event from Rust scheduler
    updateCheckErrorDismissedAt: 0,
    task: null,           // derived: { kind: 'setup'|'update'|'unpack'|'dlss', label, pct (null: unknown) } | null
    update: null,         // last update-progress while an update runs
    updateError: null,
    unpack: null,         // last unpack-progress while a game package (.nup or .nx) unpacks
    dlss: null,           // last dlss-progress while DLSS downloads
    saveEditData: null,   // last save-edit-data-progress while the save editor's names and pictures are made from the game files
    storage: null,        // shader_storage: how the translated shaders are kept (loose files or the shader archive), null until asked
    repack: null,         // { kind: 'compact'|'expand', done, total } while the shader files are being repacked
    starting: false,      // a start click is on its way to Rust
    playError: null,      // last Play failure for Recompia (kept on Overview until next Play or dismissed)
    crashDismissed: false, // whether the current crash alert on Overview was dismissed
    backupErrorDismissed: false, // whether the current backup failure alert on Overview was dismissed
    dragging: false,      // files are being dragged over the window
    dropped: null,        // the paths of the drop that fired why 'drop'
    loadError: null,
    savedBuild: '',       // saved_game_build: '300', '201' or '' (for Overview's non-blocking 3.0.0 notice)
    account: null,        // cloud_signin_state (for Overview's non-blocking account notice)
    zonith: null,         // zonith_status with the last zonith-progress as `job` (zonith-model.js), null until it loads
    zonithStarting: false,   // a Zonith Play or Install click is on its way to Rust
    zonithPlayError: null,   // last Play failure for Zonith (kept on Overview until next Play or dismissed)
    activityEvent: null,     // last discrete store event (backup made, mod update, shader repack outcome) for Activity
    zonithCrash: null,       // { code } when Zonith exited abnormally (cleared on next Play or dismiss)
    autoPlay: null,          // play-when-done state (in-memory only, never persisted)
  },

  /** ctx.on(fn) wraps this for pages. fn(state, why). */
  subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  },

  /** For a game's own store module (crest-store.js): applies `patch` to the state and tells subscribers, as the store's own changes do. */
  patch(patch, why) {
    set(patch, why);
  },

  /** Emits a discrete outcome through the store so Activity observes backups, mod updates and repack results without a second bus. */
  notifyActivity(event) {
    if (!event) return;
    set({ activityEvent: { ...event, seq: ++activitySeq, at: event.at ?? Date.now() } }, 'activity');
  },

  /** Attaches the listeners, then loads everything. Call once, before the first page. */
  async start() {
    const on = (event, fn) => listen(event, (ev) => fn(ev.payload)).catch((e) => console.error(event, e));
    await Promise.all([
      on('game-status', (p) => {
        const patch = { game: p };
        if (p?.state === 'running') patch.playError = null;
        if (p?.state !== 'exited' || p?.crashed) patch.crashDismissed = false;
        if (p?.state === 'exited' && p?.backup_error) {
          patch.backupErrorDismissed = false;
          toast(recompiaSays(fromBackend(p.backup_error)), 'error');
        }
        if (p?.state === 'exited') {
          notePlayExit('recompia', store.state.app?.version, { crashed: !!p.crashed });
        }
        set(patch, 'game');
      }),
      on('setup-status', onSetupEvent),
      on('launcher-notice', (p) => toast(recompiaSays(errText(p.message)))),   // launch.rs: something the launcher fixed or found on the way to Recompia's Play
      on('update-progress', (p) => set({ update: p }, 'update')),
      on('update-check', (chk) => applyUpdateCheck(chk)),
      on('zonith-update', () => store.refreshZonith(false)),
      on('dlss-progress', (p) => store.state.dlss && set({ dlss: p }, 'task')),
      on('save-edit-data-progress', (p) => set({ saveEditData: p }, 'saveedit')),
      on('unpack-progress', (p) => store.state.unpack && set({ unpack: p }, 'task')),
      on('zonith-progress', onZonithProgress),
      // before the first status: a fresh one carries `running` (the flag is set before the event)
      on('zonith-game', (p) => {
        const isRunning = p?.state === 'running';
        const isExited = p?.state === 'exited';
        const crashed = isExited && p.code !== 0;
        if (isExited) {
          const ver = store.state.zonith?.game?.release || store.state.zonith?.installed?.tag || '';
          notePlayExit('zonith', ver, { crashed });
        }
        const extra = {};
        if (isRunning) {
          if (store.state.zonithPlayError) extra.zonithPlayError = null;
          if (store.state.zonithCrash) extra.zonithCrash = null;
        } else if (isExited) {
          extra.zonithCrash = crashed ? { code: p.code ?? null, crashed: true } : null;
        }
        if (store.state.zonith) {
          set({ ...extra, zonith: { ...store.state.zonith, running: isRunning } }, 'zonith');
          return;
        }
        if (Object.keys(extra).length) set(extra, 'zonith');
        return store.refreshZonith(false);
      }),
      on('zonith-setup', () => store.refreshZonith(false)),   // the setup window closed (Linux): the game may be built now
      on('pad-state', feedNativePad),   // the launcher's own pad reader, for a webview with no Gamepad API (gamepad-nav.js)
      on('shader-storage-progress', (p) => store.state.repack && set({ repack: p }, 'task')),
      on('tauri://drag-enter', () => set({ dragging: true, dropped: null }, 'drop')),
      on('tauri://drag-leave', () => set({ dragging: false, dropped: null }, 'drop')),
      on('tauri://drag-drop', (p) => set({ dragging: false, dropped: p.paths ?? [] }, 'drop')),
    ]);
    await store.refresh();
    if (await reloadIfStalePage(store.state.app?.version)) return;
    api.setNotifyTexts({ texts: notifyTexts() }).catch((e) => console.warn('set_notify_texts', e));
    api.updateCheckStatus().then(applyUpdateCheck, () => {});
    store.refreshNews(false).then(() => store.refreshNews(true));
    store.refreshZonith(false).then(() => store.refreshZonith(true));
    globalThis.window?.addEventListener?.('online', () => {
      store.checkUpdates({ manual: false, reason: 'online' });
    });
    api.padPoll().then(feedNativePad, () => {});   // a pad already connected before the first pad-state
    afterUpdate().catch((e) => console.error(e));
    afterProfileStart();
    // Start questions never pop up at start: load their state so Overview shows them as dismissible notices.
    store.refreshStorage().catch((e) => console.warn(e));
    store.refreshNotices().catch((e) => console.warn(e));
    // Recompia's mods and their notes wait like its questions while another product's game is shown (main.js holdQuestions)
    questionsFree().then(() => store.keepLockedMods()).then(() => store.updateMods());
  },

  /** Refreshes the non-blocking Overview notices' backing state (saved 2.0.1a/3.0.0 build and online account). */
  async refreshNotices() {
    const [savedBuild, account] = await Promise.all([
      api.savedGameBuild().catch(() => ''),
      api.cloudSigninState().catch(() => null),
    ]);
    set({ savedBuild: savedBuild || '', account }, 'notices');
  },

  /** Keeps what the launcher does by itself at start for Recompia (freeing shader space, its mods' notes, finishing its update) back
   *  until `until` resolves: the welcome screen (pages/welcome.js, main.js) comes first, and a start on another product's game waits
   *  until a Recompia game is shown (main.js). */
  holdQuestions(until) {
    questionsWait = until;
  },

  /** The mod the launcher keeps on (Community Achievements and its sharing, mods_lock.rs): installed or switched back on at start unless
   *  the player unlocked it, then one line says what changed. Offline or busy: nothing, the next start tries again. Never in Play's way. */
  async keepLockedMods() {
    try {
      const line = keptLine(await api.modsKeepLocked());
      if (!line) return;
      toast(line, 'ok');
      await store.refresh();   // a new mod may need hook points: readiness says Set up again
    } catch (e) {
      console.warn('mods_keep_locked', e);
    }
  },

  /** Mods by themselves (built-ins always, others by preference, once per session in Rust): says once which were updated. Silent otherwise. */
  async updateMods() {
    try {
      const done = await api.modsAutoUpdate();
      if (!done.length) return;
      const line = updatedLine(done);
      toast(line, 'ok');
      store.notifyActivity({ kind: 'mod-update', tone: 'ok', title: line });
      await store.refresh();   // a new version may need other hook points: readiness says Set up again
    } catch (e) {
      console.warn('mods_auto_update', e);
    }
  },

  /** Reloads shader_storage (it lists the cache folder: a second or two on a hard drive, so it is not part of refresh()). */
  async refreshStorage() {
    try {
      set({ storage: await api.shaderStorage() }, 'storage');
    } catch (e) {
      console.warn('shader_storage', e);
    }
  },

  /** Moves the loose shader files into the shader archive through the sidebar task. Nothing is translated again. */
  async compactShaders() {
    if (store.state.repack) return;
    const before = store.state.storage;
    let finished = false;
    set({ repack: { kind: 'compact', done: 0, total: before?.loose_files ?? 0 } }, 'task');
    try {
      const r = await api.compactShaders();
      finished = !!r.finished;
      await store.refreshStorage();
      const freed = Math.max(0, (before?.loose_bytes ?? 0) + (before?.archive_bytes ?? 0) - (store.state.storage?.loose_bytes ?? 0) - (store.state.storage?.archive_bytes ?? 0));
      if (r.finished) {
        const msg = t('Shader files packed: {size} freed', { size: gb(freed) });
        toast(msg, 'ok');
        store.notifyActivity({ kind: 'repack', tone: 'ok', title: msg });
      } else {
        const msg = t('Stopped. {size} freed so far, the rest is packed next time.', { size: gb(freed) });
        toast(msg);
        store.notifyActivity({ kind: 'repack', tone: 'warn', title: t('Shader packing stopped'), detail: msg });
      }
    } catch (e) {
      const msg = errText(e);
      toast(msg, 'error');
      store.notifyActivity({ kind: 'repack', tone: 'error', title: t('Shader packing failed'), detail: msg });
    } finally {
      set({ repack: null }, 'task');
      store.refreshStorage();
      await finishRecompiaAutoPlay({ jobKey: 'recompia:repack', failed: !finished });
    }
  },

  /** The undo: writes the shader archive back out as loose files. */
  async expandShaders() {
    if (store.state.repack) return;
    let finished = false;
    set({ repack: { kind: 'expand', done: 0, total: store.state.storage?.archive_shaders ?? 0 } }, 'task');
    try {
      finished = !!(await api.expandShaders());
      if (finished) {
        const msg = t('Shader files unpacked');
        toast(msg, 'ok');
        store.notifyActivity({ kind: 'repack', expand: true, tone: 'ok', title: msg });
      } else {
        const msg = t('Stopped. Unpacking continues where it stopped.');
        toast(msg);
        store.notifyActivity({ kind: 'repack', expand: true, tone: 'warn', title: t('Shader unpacking stopped'), detail: msg });
      }
    } catch (e) {
      const msg = errText(e);
      toast(msg, 'error');
      store.notifyActivity({ kind: 'repack', expand: true, tone: 'error', title: t('Shader unpacking failed'), detail: msg });
    } finally {
      set({ repack: null }, 'task');
      store.refreshStorage();
      await finishRecompiaAutoPlay({ jobKey: 'recompia:repack', failed: !finished });
    }
  },

  cancelRepack: () => api.cancelShaderStorage().catch((e) => toast(errText(e), 'error')),

  /** Reloads launcher_state, setup_status and game_status. A failed part keeps its last value. */
  async refresh() {
    const [app, setup, game] = await Promise.allSettled([api.launcherState(), api.setupStatus(), api.gameStatus()]);
    const patch = { loadError: app.status === 'rejected' ? errText(app.reason) : null };
    if (app.status === 'fulfilled') patch.app = app.value;
    if (setup.status === 'fulfilled') patch.setup = setup.value;
    if (game.status === 'fulfilled') patch.game = game.value;
    set(patch, 'app');
  },

  /** get_releases. refresh=false serves the cache, true asks GitHub. Silent on failure: patch notes are optional. */
  async refreshNews(refresh = false) {
    try {
      const news = await api.getReleases({ refresh });
      // the check's own find comes first and stays while a new check runs or fails: the news list may be an old copy without it
      const checkUpdate = store.state.updateCheck?.update ?? null;
      set({ news: { releases: news?.releases ?? [], update: checkUpdate ?? news?.update ?? null } }, 'news');
    } catch (e) {
      console.warn('get_releases', e);
    }
  },

  /** Triggers Rust's single-flight update check (manual: true bypasses the 10-minute cooldown and surfaces failure immediately). */
  async checkUpdates({ manual = false, reason = '' } = {}) {
    try {
      const chk = await api.checkUpdates({ manual, reason: reason || undefined });
      applyUpdateCheck(chk);
      return chk;
    } catch (e) {
      console.warn('check_updates', e);
      return store.state.updateCheck;
    }
  },

  /** Restarts into a newer launcher binary already installed on disk. */
  async restartLauncher() {
    try {
      await api.restartLauncher();
    } catch (e) {
      toast(errText(e), 'error');
    }
  },

  /** Dismisses the current failed-check notice on Overview until a newer failure arrives. */
  dismissCheckError() {
    const at = store.state.updateCheck?.last_checked_at || Date.now();
    set({ updateCheckErrorDismissedAt: at }, 'news');
  },

  /** zonith_status. refresh=false serves the cache, true asks GitHub. A failure, or a reply a newer request overtook, keeps the last status. */
  async refreshZonith(refresh = false) {
    const sent = ++zonithAsked;
    try {
      const z = fromReply(await api.zonithStatus({ refresh }), { sent, newest: zonithAsked, event: zonithEvent });
      if (z) set({ zonith: z }, 'zonith');
      // a GitHub check (up to 15 s) overtaken by a quick look: its list is in the launcher's session copy now, so one more quick look
      // shows it (only from a refresh, so two looks never re-ask each other)
      else if (refresh) await store.refreshZonith(false);
    } catch (e) {
      console.warn('zonith_status', e);
    }
  },

  /** Fetches Zonith's newest release (its first install, or an update). Progress comes as zonith-progress. */
  async zonithDownload({ playAfter = false } = {}) {
    if (store.state.zonithStarting) return;
    if (playAfter) setPlayWhenDone('zonith:download', true);
    set({ zonithStarting: true }, 'zonith');
    try {
      await api.zonithDownload();
    } catch (e) {
      clearPlayWhenDone('zonith:download');
      toast(errText(e), 'error');
    } finally {
      set({ zonithStarting: false }, 'zonith');
    }
  },

  async zonithCancel() {
    clearPlayWhenDone('zonith:download');
    try {
      await api.zonithCancel();
    } catch (e) {
      toast(errText(e), 'error');
    }
  },

  /** Starts the game Zonith's setup built. Running and exited come as zonith-game. */
  async zonithPlay() {
    if (store.state.zonithStarting) return;
    const ver = store.state.zonith?.game?.release || store.state.zonith?.installed?.tag || '';
    notePlayStart('zonith', ver, 'retry');
    set({ zonithStarting: true, zonithPlayError: null, zonithCrash: null }, 'zonith');
    try {
      await api.zonithPlay();
    } catch (e) {
      notePlayFailure('zonith', ver, 'retry');
      const msg = errText(e);
      set({ zonithPlayError: msg }, 'zonith');
      toast(msg, 'error');
      store.refreshZonith(false);   // the game moved or went since the last look
    } finally {
      set({ zonithStarting: false }, 'zonith');
    }
  },

  /** Opens Zonith's own setup window, which builds the game from the player's files. The window is another program: the page looks
   *  for the built game again while it is shown (pages/zonith.js). */
  async zonithSetup() {
    if (store.state.zonithStarting) return;
    set({ zonithStarting: true }, 'zonith');
    try {
      await api.zonithSetup();
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      set({ zonithStarting: false }, 'zonith');
    }
  },

  /** Runs setup through preflight. gentle: undefined keeps the saved choice. Resolves true when setup started.
   *  coop: the player asks for the co-op programs too (the Co-op page). */
  async startSetup({ gentle, coop, seenWarnings = [] } = {}) {
    const s = store.state;
    if (s.starting || s.setup?.progress?.state === 'running') return false;
    set({ starting: true }, 'task');
    try {
      const pass = await passPreflight({ seenWarnings });
      if (!pass.go) return false;
      await api.startSetup({ gentle: gentle ?? pass.gentle, coop });
      const setup = await api.setupStatus().catch(() => null);
      if (setup) set({ setup }, 'setup');
      return true;
    } catch (e) {
      toast(errText(e), 'error');
      store.refresh();
      return false;
    } finally {
      set({ starting: false }, 'task');
    }
  },

  /** Pause: finished work is kept, startSetup continues it. */
  async pauseSetup() {
    try {
      await api.cancelSetup();
    } catch (e) {
      toast(errText(e), 'error');
    }
  },

  /** `withoutMods`: this one start runs without mods. `safeGraphics`: this one start runs with conservative graphics env overrides.
   *  `automatic`: started by countdown / play when ready / update and play — skips interactive questions like "Share that you are online?". */
  async play({ withoutMods = false, safeGraphics = false, automatic = false } = {}) {
    if (store.state.starting) return;
    if (!automatic) await askOnlineOnce();   // once per install, before the first Play by hand: online presence is off unless the player says yes
    const step = safeGraphics ? 'safe-graphics' : withoutMods ? 'without-mods' : 'retry';
    notePlayStart('recompia', store.state.app?.version, step);
    set({ starting: true, playError: null }, 'task');
    try {
      const args = {};
      if (withoutMods) args.withoutMods = true;
      if (safeGraphics) args.safeGraphics = true;
      await api.play(Object.keys(args).length ? args : undefined);
    } catch (e) {
      notePlayFailure('recompia', store.state.app?.version, step);
      const msg = errText(e);
      set({ playError: msg }, 'game');
      toast(msg, 'error');
      store.refresh();
    } finally {
      set({ starting: false }, 'task');
    }
  },

  /** Downloads and applies the update; on success Rust restarts the launcher, so this only returns on failure. */
  async installUpdate({ playAfter = false } = {}) {
    if (!canUpdate(store.state)) return;
    if (playAfter) setPlayWhenDone('recompia:update', true);
    set({ update: { phase: 'download', done: 0, total: 0 }, updateError: null }, 'update');
    try {
      await api.installUpdate(playAfter ? { playAfter: true } : undefined);
    } catch (e) {
      clearPlayWhenDone('recompia:update');
      const updateError = errCode(e) === UPDATE_CANCELLED ? null : errText(e);
      set({ update: null, updateError }, 'update');
      if (updateError) toast(updateError, 'error');
    }
  },

  /** Installs the build the player picked (an older one only after the warning was accepted). Like installUpdate: on success Rust restarts. */
  async installVersion(tag, channel, accepted) {
    if (!canInstall(store.state)) return;
    set({ update: { phase: 'download', done: 0, total: 0 }, updateError: null }, 'update');
    try {
      await api.installVersion({ tag, channel, accepted });
    } catch (e) {
      const updateError = errCode(e) === UPDATE_CANCELLED ? null : errText(e);
      set({ update: null, updateError }, 'update');
      if (updateError) toast(updateError, 'error');
    }
  },

  async cancelUpdate() {
    try {
      await api.cancelUpdate();
    } catch (e) {
      toast(errText(e), 'error');
    }
  },

  /** Unpacks a .nup or .nx through the sidebar task. Resolves to the unpacked folder; rejects like the command. */
  async importPackage(path) {
    set({ unpack: { done: 0, total: 0, file: '' } }, 'task');
    try {
      return await api.importPackage({ path });
    } finally {
      set({ unpack: null }, 'task');
    }
  },

  cancelUnpack: () => api.cancelUnpack(),

  /** Downloads NVIDIA's DLSS file through the sidebar task; rejects like the command. */
  async fetchDlss() {
    set({ dlss: { done: 0, total: 0, message: '' } }, 'task');
    try {
      await api.fetchDlss();
    } finally {
      set({ dlss: null }, 'task');
    }
  },

  /** Carries out primaryAction(state).run. `go` is the page's ctx.go. */
  perform(run, go) {
    switch (run) {
      case 'choose': return go('setup');
      case 'game-folder': return go('settings', { section: 'game' });
      case 'setup': return store.startSetup();
      case 'play': return store.play();
      case 'refresh': return store.refresh();
    }
  },
};

const gb = (bytes) => `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB`;

/** Loose shader files take ~26 GB that the shader archive keeps in a fraction of that: a finished setup that still has them is asked
 *  once per launcher start. Not now only lasts until the next start: loose storage is on its way out. */
export function compactOffer(s) {
  const st = s.storage;
  if (!st?.complete || st.running || s.repack || s.task || s.starting) return null;
  if (!['loose', 'mixed'].includes(st.mode) || st.free_estimate < GB) return null;
  if (s.app?.readiness?.kind !== 'ready' || s.setup?.progress?.state === 'running') return null;
  if (['starting', 'running', 'finishing'].includes(gamePhase(s.game))) return null;
  return { free: st.free_estimate, loose: st.loose_bytes, files: st.loose_files };
}

const COMPACT_DISMISS_KEY = 'shaderCompactNoticeDismissed';

/** Whether the player dismissed the loose-shader packing notice on this launcher version. */
export function compactNoticeDismissed(version) {
  if (!version) return false;
  try {
    return globalThis.localStorage?.getItem(COMPACT_DISMISS_KEY) === String(version);
  } catch {
    return false;
  }
}

/** Remembers dismissal of the loose-shader packing notice for `version` (comes back on the next launcher version). */
export function rememberCompactDismiss(version) {
  if (!version) return;
  try {
    globalThis.localStorage?.setItem(COMPACT_DISMISS_KEY, String(version));
  } catch { /* ignore */ }
}

/** The question itself; Settings > Files offers the same button. */
export async function askCompact() {
  const o = compactOffer(store.state) ?? { free: store.state.storage?.free_estimate ?? 0, loose: store.state.storage?.loose_bytes ?? 0, files: store.state.storage?.loose_files ?? 0 };
  const li = (cls, ic, title, text) => `<li class="${cls}">${icon(ic)}<div><strong>${esc(title)}</strong><span>${esc(text)}</span></div></li>`;
  const go = await confirm({
    title: t('Free up about {size}?', { size: gb(o.free) }),
    html: `<p>${esc(t('Your translated shaders take {size} as {files} separate files. Packed into a few compressed files, they take a fraction of that.', { size: gb(o.loose), files: num(o.files) }))}</p>
      <ul class="modal-list">
        ${li('ok', 'circle-check', t('Nothing is translated again'), `${t('The shaders are packed as they are. It takes a few minutes, and you can stop at any time.')} ${t("You can't play meanwhile.")}`)}
        ${li('ok', 'circle-check', t('The game runs the same'), t('It reads packed shaders as quickly as loose ones.'))}
        ${li('warn', 'triangle-alert', t('Loose shader files are going away'), t('A later update stops reading them, so this will be needed anyway.'))}
      </ul>`,
    ok: t('Free up space'),
    cancel: t('Not now'),
  });
  if (go) await store.compactShaders();
}

async function offerCompact() {
  await questionsFree();
  if (compactOffered || !compactOffer(store.state)) return;
  compactOffered = true;
  await askCompact();
}

/** A window start whose --profile could not be selected (cli.rs select_window_profile): say why, once. */
function afterProfileStart() {
  const why = store.state.app?.profile_refusal;
  if (why) toast(fromBackend(why), 'error');
}

/** After a self-update restart: say so, and finish Recompia's update without being asked, once a Recompia game is shown. */
async function afterUpdate() {
  const app = store.state.app;
  if (!app?.updated || autoFinishDone) return;
  autoFinishDone = true;
  toast(t('Updated to {version}', { version: app.version }), 'ok');
  await questionsFree();
  if (needsFinish(store.state.app?.readiness?.kind)) {
    if (app.play_after_update) setPlayWhenDone('recompia:setup', true);
    store.startSetup();
  } else if (app.play_after_update && store.state.app?.readiness?.kind === 'ready') {
    await finishRecompiaAutoPlay({ jobKey: 'recompia:update', immediate: true });
  }
}

bindAutoPlayStore(store);

/** Merges Rust's `UpdateCheckState` into store.state and keeps `news.update` in sync when a new release arrives in the background. */
function applyUpdateCheck(chk) {
  if (!chk) return;
  const prevNews = store.state.news ?? { releases: [], update: null };
  let nextUpdate = prevNews.update;
  let fetchNotes = false;
  if (chk.state === 'available' && chk.update) {
    nextUpdate = chk.update;
    fetchNotes = !prevNews.releases.some((r) => r.tag === chk.update.tag);
  } else if (chk.state === 'up_to_date' || chk.state === 'not_following') {
    nextUpdate = null;
  }
  const resetDismiss = chk.state === 'error' && chk.last_checked_at !== store.state.updateCheckErrorDismissedAt
    ? { updateCheckErrorDismissedAt: 0 }
    : {};
  set({
    updateCheck: chk,
    news: { ...prevNews, update: nextUpdate },
    ...resetDismiss,
  }, 'news');
  if (fetchNotes) store.refreshNews(true);
}

/** If the loaded frontend bundle was built for a different version than Rust, ask Rust to clear cache and reload once. */
async function reloadIfStalePage(rustVersion) {
  const pageVersion = buildVersion();
  const isDevMock = typeof globalThis.window === 'undefined' || !globalThis.window.__TAURI_INTERNALS__;
  const freshParam = typeof globalThis.location !== 'undefined'
    && new URLSearchParams(globalThis.location.search || '').get('fresh') === '1';
  if (!shouldReloadStalePage({ pageVersion, rustVersion, freshParam, isDevMock })) return false;
  const storage = {};
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k !== null) storage[k] = ls.getItem(k) ?? '';
      }
    }
  } catch { /* ignore */ }
  try {
    return !!(await api.reloadFreshPage({ buildVersion: pageVersion, storage }));
  } catch (e) {
    console.warn('reload_fresh_page', e);
    return false;
  }
}
