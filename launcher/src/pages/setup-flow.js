// Persistent setup flow state and backend actions shared by Overview (when not ready) and the Setup sub-page.
// Unpacking, validation, preflight and option saves outlive a single page mount so leaving and returning preserves state.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import { errCode, errText, toast } from '../ui/index.js';
import { SETUP_KINDS, isOverviewSlim, isSetupRunning } from '../setup-model.js';

const SLOW_CHECK_MS = 200;
const UNPACK_CANCELLED = 'unpack_cancelled';
const SETUP_BUSY = () => t('Setup is running. Pause it first.');

const flow = {
  report: null,            // validate_dump of the last folder looked at
  error: null,             // error outside report.errors
  checking: null,          // path of a slow check, or true while unpacking transitions into check
  checkId: 0,              // newest check token; older answers are ignored
  loaded: false,           // saved dump_dir and config have been loaded at least once
  saved: '',               // config.dump_dir
  gentle: false,           // config.gentle_build
  optimize: false,         // config.optimized_build
  tune: false,             // config.tune_cpu
  canOptimize: false,      // get_overview().can_optimize
  playTestNote: '',        // get_overview().optimize_note ('first_house' | 'play_test' | '')
  small: true,             // !config.loose_shaders (packed shaders by default)
  touched: false,          // gentle toggle was explicitly changed by player
  changing: false,         // "Change files": choose view over existing valid files
  again: false,            // "Set up again": setup options over a ready install
  typing: false,           // inline path input form is open
  pausing: false,          // pause click in flight
  restartingStep: false,   // "Start this step again": pause then continue
  picking: false,          // OS file dialog open
  preflight: null,         // last api.preflight() report
  preflightKey: '',        // readiness kind + loose_shaders key for cached preflight
  checkingPreflight: false,
  seenWarnings: new Set(), // warning IDs actually shown on screen for the current preflight
  warnsExpanded: false,    // expanded extra warnings on short viewports (900x440)
  coop: null,              // api.coopSetup() result
};

const listeners = new Set();
let savingConfig = Promise.resolve();
let lastSlim = null;

function notify() {
  for (const fn of [...listeners]) {
    try {
      fn(flow);
    } catch (e) {
      console.error(e);
    }
  }
  const slimNow = isOverviewSlim(store.state, flow);
  if (slimNow !== lastSlim) {
    lastSlim = slimNow;
    store.patch({}, 'setup-ui');
  }
}

export function getFlow() {
  return flow;
}

export function isSetupFlowSlim(s) {
  return isOverviewSlim(s, flow);
}

export function subscribeFlow(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setFlowFlags(patch) {
  Object.assign(flow, patch);
  notify();
}

export function markWarningsSeen(ids) {
  if (!ids) return;
  for (const id of ids) {
    if (id) flow.seenWarnings.add(id);
  }
}

export function resetFlowForMount({ change = false, again = false } = {}) {
  Object.assign(flow, {
    changing: !!change,
    again: !!again,
    typing: false,
    pausing: false,
    seenWarnings: new Set(),
    warnsExpanded: false,
  });
  if (!flow.checking && !store.state.unpack) {
    flow.error = null;
  }
  notify();
}

export async function refreshOverviewMeta() {
  const o = await api.getOverview().catch(() => null);
  flow.canOptimize = !!o?.can_optimize;
  flow.playTestNote = o?.optimize_note || '';
  notify();
}

export async function refreshCoopMeta() {
  flow.coop = await api.coopSetup().catch(() => null);
  notify();
}

export async function refreshPreflight(force = false) {
  const kind = store.state.app?.readiness?.kind || '';
  const relevant = SETUP_KINDS.has(kind) || kind === 'no_files' || flow.again;
  if (!relevant) {
    if (flow.preflight !== null || flow.preflightKey) {
      flow.preflight = null;
      flow.preflightKey = '';
      flow.checkingPreflight = false;
      flow.seenWarnings = new Set();
      flow.warnsExpanded = false;
      notify();
    }
    return null;
  }
  const key = `${kind}:${flow.small ? 'packed' : 'loose'}:${flow.again ? 'again' : ''}`;
  if (!force && flow.preflightKey === key && (flow.preflight || flow.checkingPreflight)) {
    return flow.preflight;
  }
  flow.preflightKey = key;
  flow.checkingPreflight = true;
  flow.seenWarnings = new Set();
  flow.warnsExpanded = false;
  notify();
  try {
    const pre = await api.preflight();
    if (flow.preflightKey === key) {
      flow.preflight = pre;
      flow.seenWarnings = new Set();
    }
    return pre;
  } catch (e) {
    console.warn('preflight', e);
    return null;
  } finally {
    if (flow.preflightKey === key) {
      flow.checkingPreflight = false;
      notify();
    }
  }
}

export async function loadSaved() {
  flow.loaded = false;
  try {
    const cfg = await api.getConfig();
    flow.saved = cfg.dump_dir || '';
    flow.gentle = !!cfg.gentle_build;
    flow.optimize = !!cfg.optimized_build;
    flow.tune = !!cfg.tune_cpu;
    flow.small = !cfg.loose_shaders;
    refreshPreflight(false);
    await Promise.all([refreshOverviewMeta(), refreshCoopMeta()]);
    notify();
    if (flow.saved && !/\.nup$/i.test(flow.saved) && !flow.checking && !store.state.unpack) {
      const id = flow.checkId;
      const report = await api.validateDump({ path: flow.saved });
      if (id === flow.checkId) flow.report = report;
    }
  } catch (e) {
    console.warn('loadSaved', e);
  }
  flow.loaded = true;
  notify();
  refreshPreflight(false);
}

/** Validates a folder path, and saves it at once when usable. */
async function checkPath(path) {
  const id = ++flow.checkId;
  flow.error = null;
  flow.preflight = null;
  flow.preflightKey = '';
  const slow = setTimeout(() => {
    if (id !== flow.checkId) return;
    flow.checking = path;
    notify();
  }, SLOW_CHECK_MS);
  try {
    const report = await api.validateDump({ path });
    if (id !== flow.checkId) return;
    // a folder with .nup/.nx files and no unpacked game: the newest game in them is unpacked
    if (!report.chosen && report.packages?.length) {
      clearTimeout(slow);
      flow.checking = null;
      return await takePackages(report.packages);
    }
    flow.report = report;
    if (report.chosen) {
      if (isSetupRunning(store.state)) throw SETUP_BUSY();
      await api.saveDump({ path: report.path });
      flow.saved = report.path;
      await store.refresh();
      store.refreshNotices().catch(() => {});
    }
  } catch (e) {
    if (id === flow.checkId) flow.error = errText(e);
  } finally {
    clearTimeout(slow);
    if (id === flow.checkId) {
      Object.assign(flow, { checking: null, changing: false, typing: false, loaded: true });
      notify();
      refreshPreflight(true);
    }
  }
}

async function unpackPackage(path) {
  flow.error = null;
  flow.checking = true;
  notify();
  let dir = null;
  try {
    dir = await store.importPackage(path);
  } catch (e) {
    flow.checking = null;
    if (errCode(e) !== UNPACK_CANCELLED) {
      flow.error = errText(e);
      flow.report = null;
      flow.changing = false;
    }
    notify();
    return;
  }
  if (dir) await checkPath(dir);
}

const nameOf = (path) => String(path).replace(/\\/g, '/').split('/').pop();

/** Unpacks the package with the newest supported game version, and says which one when there were several. */
async function takePackages(paths) {
  if (paths.length < 2) return unpackPackage(paths[0]);
  flow.error = null;
  flow.checking = true;
  notify();
  let best;
  try {
    best = await api.bestPackage({ paths });
  } catch (e) {
    Object.assign(flow, { checking: null, error: errText(e), report: null, changing: false });
    notify();
    return;
  }
  toast(t('Using {name}: it has the newest game version of the {count} files.', { name: nameOf(best), count: paths.length }));
  return unpackPackage(best);
}

/** Unpacks DLC from a decrypted .nsp next to the game and re-validates the current dump if any. */
async function addDlc(path) {
  try {
    const ids = await api.importDlc({ path });
    toast(t('DLC added ({ids}). It shows in the game at its next start.', { ids: ids.join(', ') }), 'ok');
    if (flow.saved && !/\.nup$/i.test(flow.saved)) {
      const id = flow.checkId;
      const report = await api.validateDump({ path: flow.saved }).catch(() => null);
      if (report && id === flow.checkId) {
        flow.report = report;
        notify();
      }
    }
  } catch (e) {
    toast(errText(e), 'error');
  }
}

/** Handles a folder, .nup/.nx package, or .nsp DLC from a dialog, the path form, or drag-and-drop. */
export function takePath(path) {
  const s = store.state;
  const p = String(path ?? '').trim();
  if (!p) return;
  if (isSetupRunning(s)) return toast(SETUP_BUSY(), 'error');
  if (s.update) return toast(t('The launcher is updating.'), 'error');
  if (s.unpack) return toast(t('Game files are being unpacked.'), 'error');
  if (/\.nsp$/i.test(p)) return addDlc(p);
  return /\.(nup|nx)$/i.test(p) ? unpackPackage(p) : checkPath(p);
}

/** Several dropped files at once: the newest game among the packages, and every DLC file after it. */
export async function takePaths(paths) {
  const all = (paths ?? []).map((p) => String(p ?? '').trim()).filter(Boolean);
  if (all.length < 2) return takePath(all[0]);
  const s = store.state;
  if (isSetupRunning(s)) return toast(SETUP_BUSY(), 'error');
  if (s.update) return toast(t('The launcher is updating.'), 'error');
  if (s.unpack) return toast(t('Game files are being unpacked.'), 'error');
  const dlc = all.filter((p) => /\.nsp$/i.test(p));
  const packages = all.filter((p) => /\.(nup|nx)$/i.test(p));
  const folder = all.find((p) => !dlc.includes(p) && !packages.includes(p));
  if (packages.length) await takePackages(packages);
  else if (folder) await checkPath(folder);
  for (const p of dlc) await addDlc(p);
}

async function pickWith(command, args) {
  if (flow.picking) return;
  flow.picking = true;
  try {
    const path = await command(args);
    if (path) await takePath(path);
  } catch (e) {
    toast(errText(e), 'error');
  } finally {
    flow.picking = false;
  }
}

export const pickFolder = () => pickWith(api.pickFolder, { title: t('Choose your game files folder'), start: flow.saved || null });
export const pickPackage = () => pickWith(api.pickPackage, { start: null });
export const pickDlc = () => pickWith(api.pickNsp);

export function saveOption(key, on) {
  if (key === 'optimized_build') flow.optimize = !!on;
  if (key === 'tune_cpu') flow.tune = !!on;
  notify();
  savingConfig = savingConfig
    .then(async () => api.saveConfig({ config: { ...(await api.getConfig()), [key]: !!on } }))
    .catch((e) => toast(errText(e), 'error'));
}

export function saveGentle(on) {
  flow.gentle = !!on;
  flow.touched = true;
  notify();
  savingConfig = savingConfig
    .then(async () => api.saveConfig({ config: { ...(await api.getConfig()), gentle_build: !!on } }))
    .catch((e) => toast(errText(e), 'error'));
}

export function saveSmall(on) {
  flow.small = !!on;
  notify();
  savingConfig = savingConfig
    .then(async () => api.saveConfig({ config: { ...(await api.getConfig()), loose_shaders: !on } }))
    .then(() => refreshPreflight(true))
    .catch((e) => toast(errText(e), 'error'));
}

export function cancelChange() {
  Object.assign(flow, { changing: false, typing: false, report: null, error: null });
  notify();
  loadSaved();
}

export async function runStartSetup({ coop = false } = {}) {
  const seenWarnings = !coop && flow.preflight && !flow.preflight.blocked
    ? [...flow.seenWarnings]
    : [];
  return store.startSetup({
    gentle: flow.touched ? flow.gentle : undefined,
    coop,
    seenWarnings,
  });
}

export function runPauseSetup() {
  flow.pausing = true;
  notify();
  return store.pauseSetup();
}

/**
 * "Start this step again" for a setup step that seems stuck: uses the existing pause and continue.
 * Waits until the running step pauses (keeping all finished work), then starts setup again.
 */
export async function runRestartSetupStep() {
  if (flow.restartingStep) return false;
  flow.restartingStep = true;
  flow.pausing = true;
  notify();
  try {
    const waitPaused = new Promise((resolve) => {
      if (store.state.setup?.progress?.state !== 'running') {
        resolve(store.state.setup?.progress?.state || 'cancelled');
        return;
      }
      let done = false;
      let timer = null;
      const off = store.subscribe((s) => {
        const st = s.setup?.progress?.state;
        if (!done && st && st !== 'running') {
          done = true;
          clearTimeout(timer);
          off();
          resolve(st);
        }
      });
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        off();
        resolve('timeout');
      }, 60_000);
    });
    await store.pauseSetup();
    const endState = await waitPaused;
    if (endState === 'cancelled') {
      return await runStartSetup();
    }
    return false;
  } finally {
    flow.restartingStep = false;
    flow.pausing = false;
    notify();
  }
}

/** Polls setup_status while running so backend last_change_ms and cpu_active stay fresh during silent steps. */
export async function pollSetupActivity() {
  if (!isSetupRunning(store.state)) return;
  try {
    const status = await api.setupStatus();
    if (status?.progress?.state === 'running') {
      store.patch({ setup: status }, 'setup');
    }
  } catch { /* ignore transient poll failure */ }
}

export function runCancelUnpack() {
  return store.cancelUnpack().catch((err) => toast(errText(err), 'error'));
}

export function runOpenSetupLog() {
  return api.openSetupLog().catch((err) => toast(errText(err), 'error'));
}

export function runOpenGameDir() {
  return api.openGameDir().catch((err) => toast(errText(err), 'error'));
}
