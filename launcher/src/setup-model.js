// Pure setup and not-ready Overview logic (Node-runnable: no DOM or Tauri imports).
import { num, t } from './i18n.js';
import { fromBackend } from './backend-text.js';
import { needsFinish, primaryAction } from './action.js';

export const GB = 2 ** 30;
export const SETUP_KINDS = new Set(['setup', 'resume', 'rebuild', 'retranslate', 'rebase', 'mods']);
export const COOP_PHASES = new Set(['coop-lift', 'coop-compile', 'coop-link']);

const ETA_PHASES = new Set(['lift', 'compile', 'translate', 'coop-lift', 'coop-compile']);
const ETA_WINDOW_MS = 180_000;
const ETA_MIN_SPAN_MS = 60_000;
const ETA_MIN_SAMPLES = 3;
const ETA_REDRAW_MS = 15_000;

export const isSetupRunning = (s) => s?.setup?.progress?.state === 'running';

/** True when Overview should show the setup / not-ready flow instead of the ready release/co-op view. */
export function isNotReadyOverview(s) {
  if (!s?.app) return true;
  if (isSetupRunning(s) || s.unpack) return true;
  return s.app.readiness?.kind !== 'ready';
}

/** Which view of the setup / not-ready flow is active for the current store and local flow state. */
export function viewOf(s, flow = {}) {
  if (!s?.app) return s?.loadError ? 'down' : 'loading';
  const p = s.setup?.progress;
  if (p?.state === 'running') return 'running';
  if (s.unpack) return 'unpack';
  if (flow.checking) return 'checking';
  if (flow.changing) return 'choose';
  if (flow.error || (flow.report && !flow.report.chosen)) return 'bad';
  const kind = s.app.readiness?.kind;
  if (kind === 'no_files') return 'choose';
  if (kind === 'bad_files') return flow.loaded || !flow.saved ? 'bad' : 'checking';
  if (kind === 'no_exe' || kind === 'no_runtime') return 'noexe';
  if (kind === 'mixed_release') return 'mixed';
  if (p?.state === 'error') return 'error';
  if (kind === 'ready') return flow.again ? 'setup' : 'done';
  return p?.state === 'cancelled' ? 'paused' : 'setup';
}

/**
 * Header rule (SCREENS.md): tall on Overview only when there is room for it (ready, first choice of files, worlds, crash).
 * Slim on Overview whenever something must be read or decided (files checked, bad files, setting up, setup stopped/paused,
 * preflight blocked/warning, rebuild/retranslate/rebase/mods, missing exe, mixed release, unpacking, API down).
 */
export function isOverviewSlim(s, flow = {}) {
  if (!isNotReadyOverview(s)) return false;
  const view = viewOf(s, flow);
  if (view === 'loading') return false;
  if (view === 'choose' && !flow.changing && s?.app?.readiness?.kind === 'no_files') return false;
  return true;
}

/** Human name for a game dump candidate kind/version. */
export function nameOf(kind, version) {
  if (kind === 'base') return t('Base game');
  if (kind === 'update') return t('Update {version}', { version });
  if (kind === 'nup') return t('.nup package');
  return t('Game files');
}

/** Verdict summary for one dump candidate row. */
export function candidateVerdict(c, chosen) {
  const used = !!chosen && chosen.path === c.path;
  // An incomplete folder that another valid one makes unnecessary (e.g. empty base/ next to a full update) is not an error.
  const unneeded = !!chosen && !used && !c.ok;
  if (used) return { state: 'used', label: t('Will be used'), icon: 'check', ok: true, failedChecks: [] };
  if (c.ok) return { state: 'older', label: t('Valid, older'), icon: '', ok: true, failedChecks: [] };
  if (unneeded) return { state: 'unneeded', label: t('Not needed'), icon: '', ok: true, failedChecks: [] };
  const failedChecks = (c.checks ?? []).filter((k) => !k.ok);
  return { state: 'bad', label: t('Incomplete'), icon: 'x', ok: false, failedChecks };
}

/** Formats a rough remaining duration for the running setup screen. */
export function roughDuration(ms) {
  const min = ms / 60_000;
  if (min < 1) return t('Less than a minute');
  if (min < 10) return t('About {n} min', { n: Math.ceil(min) });
  if (min < 55) return t('About {n} min', { n: Math.round(min / 5) * 5 });
  const total = Math.round(min / 10) * 10;
  const m = total % 60;
  return m ? t('About {h} h {m} min', { h: Math.floor(total / 60), m }) : t('About {h} h', { h: Math.floor(total / 60) });
}

/** Smoothed per-step ETA tracker for long setup phases (lift, compile, translate). */
export function createEtaTracker() {
  const eta = { phase: '', samples: [], text: '', shown: 0 };

  function reset(phase = '') {
    Object.assign(eta, { phase, samples: [], text: '', shown: 0 });
  }

  function update(p, now = Date.now()) {
    if (!p || !ETA_PHASES.has(p.phase) || !p.total) {
      reset();
      return '';
    }
    const last = eta.samples.at(-1);
    if (p.phase !== eta.phase || (last && p.done < last.done)) reset(p.phase);
    if (eta.samples.at(-1)?.done !== p.done) eta.samples.push({ t: now, done: p.done });
    while (eta.samples.length > ETA_MIN_SAMPLES && now - eta.samples[0].t > ETA_WINDOW_MS) eta.samples.shift();
    if (eta.text && now - eta.shown < ETA_REDRAW_MS) return eta.text;
    const first = eta.samples[0];
    const span = now - first.t;
    const moved = p.done - first.done;
    if (span < ETA_MIN_SPAN_MS || eta.samples.length < ETA_MIN_SAMPLES || moved <= 0) return eta.text;
    eta.text = t('{time} left in this step', { time: roughDuration(((p.total - p.done) * span) / moved) });
    eta.shown = now;
    return eta.text;
  }

  return { reset, update };
}

/** Time and free-space estimate line; only includes values backed by real preflight/readiness data. */
export function estimateText(s, view, { gentle = false, needBytes = null } = {}) {
  const parts = [];
  if (view === 'setup' && s?.app?.readiness?.kind === 'setup') {
    parts.push(gentle ? t('Several hours.') : t('About 2 hours.'));
  }
  if (needBytes > 0) {
    parts.push(t('Needs {size} GB free.', { size: Math.ceil(needBytes / GB) }));
  }
  return parts.join(' ');
}

/** First-setup summary line (time from old setup page + real space from preflight). */
export function firstSetupInfoText(needBytes = null) {
  if (needBytes > 0) {
    return t('First setup takes about 2 hours and needs about {size} GB free.', { size: Math.ceil(needBytes / GB) });
  }
  return t('First setup takes about 2 hours.');
}

/** Blocking preflight checks (level === 'fail') to surface directly inside the preflight-block problem banner. */
export function failedPreflightChecks(preflight) {
  return (preflight?.checks ?? []).filter((c) => c.level === 'fail');
}

/** Warning preflight checks (level === 'warn') to surface above the Set up button. */
export function warnPreflightChecks(preflight) {
  return (preflight?.checks ?? []).filter((c) => c.level === 'warn');
}

const MUST_ASK_RE = /cannot start|can't start|won't start|will not start|needs vulkan/i;

/** True for warnings where setup can finish but the game cannot start (must always confirm in a dialog). */
export function isMustAskWarning(check) {
  if (!check || check.level !== 'warn') return false;
  if (check.id === 'vulkan') return true;
  return MUST_ASK_RE.test(`${check.title || ''} ${check.detail || ''}`);
}

/** Whether preflight warnings still require the confirmation dialog before setup starts. */
export function needsWarningDialog(preflight, seenWarnings = []) {
  const warns = warnPreflightChecks(preflight);
  if (!warns.length) return false;
  if (warns.some((c) => isMustAskWarning(c))) return true;
  const seen = seenWarnings instanceof Set ? seenWarnings : new Set(seenWarnings);
  return !warns.every((c) => seen.has(c.id));
}

/** Plain-language summary for a running setup progress tick, keeping raw technical details for Show details. */
export function plainSetupProgress(p) {
  const raw = fromBackend(p?.message) || '';
  const phase = p?.phase || '';
  if (phase === 'lift') {
    const countMatch = /\((\d+)\s+of\s+(\d+)\)/i.exec(raw);
    const text = countMatch
      ? t('Preparing the game code ({count})…', {
          count: t('{n} of {total}', { n: num(Number(countMatch[1])), total: num(Number(countMatch[2])) }),
        })
      : t('Preparing the game code…');
    return { text, raw: raw && raw !== text ? raw : '' };
  }
  if (phase === 'link') {
    const text = t('Finishing the game build…');
    return { text, raw: raw && raw !== text ? raw : '' };
  }
  if (phase === 'finish') {
    const text = t('Cleaning up temporary build files…');
    return { text, raw: raw && raw !== text ? raw : '' };
  }
  return { text: raw, raw: '' };
}

/** Plain-language explanation for a setup failure, tucking OS/path error text under Show details. */
export function plainSetupError(message) {
  const raw = fromBackend(message) || '';
  const low = raw.toLowerCase();
  let summary = '';
  let kind = 'other';
  if (/disk is full|no space left|os error 112|enospc/.test(low)) {
    kind = 'disk';
    summary = t('Setup stopped because the drive ran out of free space. Free some space or move the game folder, then try again.');
  } else if (/access is denied|permission denied|os error 5|os error 13|read-only/.test(low)) {
    kind = 'write';
    summary = t('Setup could not write to the game folder. Check antivirus or folder permissions, then try again.');
  } else if (/not found|cannot find|no such file|missing:/.test(low)) {
    kind = 'missing';
    summary = t('A required setup file was missing or could not be read. Check the game folder and try again.');
  } else {
    summary = t('Setup stopped before it could finish. Try again, or open the setup log to see what happened.');
  }
  return { summary, raw, kind };
}

/** Sorts preflight checks so blocking failures come first, then warnings, then passing checks. */
export function sortPreflightChecks(checks = []) {
  const rank = { fail: 0, warn: 1, ok: 2 };
  return [...checks].sort((a, b) => (rank[a.level] ?? 3) - (rank[b.level] ?? 3));
}

/** Actionable fix button for a preflight check, using only real backend/router commands. */
export function preflightFixFor(check, { gentle = false, canOpenSettings = true } = {}) {
  if (!check || check.level === 'ok') return null;
  if (check.id === 'disk' || check.id === 'write') {
    return canOpenSettings
      ? {
          action: 'open-settings',
          label: check.id === 'disk' ? t('Install on another drive') : t('Choose game folder'),
          icon: 'folder-open',
        }
      : { action: 'open-game-dir', label: t('Open folder'), icon: 'folder-open' };
  }
  if (check.id === 'cpu') {
    return gentle ? null : { action: 'enable-gentle', label: t('Slower, keeps the PC usable'), icon: 'sliders-horizontal' };
  }
  if (check.id === 'av') {
    return { action: 'open-game-dir', label: t('Open folder'), icon: 'folder-open' };
  }
  return null;
}

/** First failing check's title/detail, used as the disabled reason when preflight blocks setup. */
export function blockingReason(preflight) {
  if (!preflight?.blocked) return '';
  const first = (preflight.checks ?? []).find((c) => c.level === 'fail');
  if (!first) return t("Setup can't start yet");
  return fromBackend(first.title) || fromBackend(first.detail) || t("Setup can't start yet");
}

/** Heading for the `setup` view according to readiness kind and whether the player clicked Set up again. */
export function setupHeading(s, flow = {}) {
  const kind = s?.app?.readiness?.kind;
  if (flow.again || kind === 'mods') return t('Set up again');
  if (needsFinish(kind)) return t('Finish the update');
  if (kind === 'resume') return t('Continue setup');
  return t('Set up the game');
}

/** Primary action descriptor for the setup view itself. */
export function setupActionOf(s, view, preflight = null) {
  const a = primaryAction(s);
  let out = a;
  if (view === 'error' && !a.disabled) {
    out = { ...a, label: t('Try again'), icon: 'rotate-ccw', run: 'setup' };
  } else if (a.run === 'play') {
    out = { ...a, label: t('Set up again'), icon: 'wrench', run: 'setup' };
  }
  if (out.run === 'setup' && preflight?.blocked) {
    return { ...out, disabled: true, reason: blockingReason(preflight) };
  }
  return { ...out, reason: out.disabled ? (fromBackend(s?.app?.readiness?.detail) || out.label) : '' };
}

/** Step names for the progress checklist (switches the last step when building co-op programs). */
export function setupStepLabels(phase = '') {
  return [
    t('Build game'),
    t('Translate shaders'),
    COOP_PHASES.has(phase) ? t('Co-op') : t('First run'),
  ];
}

/** Explains why the last optimized build play-test did not pass (`first_house` or `play_test`). */
export function playTestNoteText(note) {
  if (note === 'first_house') {
    return t('Optimized build: play until you have your first house, then press Set up again. The normal game is built for now.');
  }
  if (note === 'play_test') {
    return t('Optimized build: the play-test could not finish; the normal game is built. Save outdoors and try Set up again.');
  }
  return '';
}

/** Title and body copy for co-op setup status (`ready` | `old` | `missing` | `none`). */
export function coopSetupCopy(coop) {
  if (!coop) return null;
  if (coop.state === 'none') {
    return {
      title: t('Co-op is not in this download'),
      detail: t('This version of Recompia comes without the co-op programs, so you cannot host or join a world with it.'),
      actionLabel: '',
    };
  }
  if (coop.state === 'old') {
    return {
      title: t('Co-op needs an update'),
      detail: t('Update co-op before you host or join a world. It can take a while. Single-player stays as it is.'),
      actionLabel: t('Update co-op'),
    };
  }
  if (coop.state === 'missing') {
    return {
      title: t('Co-op is not set up yet'),
      detail: t('Recompia builds the co-op programs from your game files. This can take up to an hour and needs about 500 MB. Single-player stays as it is.'),
      actionLabel: t('Set up co-op'),
    };
  }
  return {
    title: t('Co-op'),
    detail: t('Ready to play'),
    actionLabel: '',
  };
}
