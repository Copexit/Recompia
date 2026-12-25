// Pure recovery logic for "Get going again" after a crash or failed start (Node-runnable: no DOM or Tauri imports).
// Tracks consecutive crashes per game and version, orders untried recovery steps, and builds clean issue form URLs.
import { t } from './i18n.js';

/** A session that lasts at least this long resets the consecutive crash streak. */
export const STABLE_SESSION_MS = 10 * 60 * 1000;

export const RECOVERY_STORAGE_KEY = 'dittobyte.recovery.v1';

/** Clean issue form URLs per game repository (never includes paths, usernames, or personal data). */
export const ISSUE_URLS = {
  recompia: 'https://github.com/Dittobyte/Recompia/issues/new?template=bug_report.yml',
  zonith: 'https://github.com/Dittobyte/Zonith/issues/new',
  crest: 'https://github.com/Dittobyte/Crest/issues/new',
};

export function issueUrlFor(gameId) {
  return ISSUE_URLS[gameId] || ISSUE_URLS.recompia;
}

export function recoveryKey(gameId, version) {
  const g = String(gameId || 'recompia').trim().toLowerCase();
  const v = String(version || 'unknown').trim().replace(/^v/i, '');
  return `${g}@${v || 'unknown'}`;
}

const emptyEntry = () => ({ crashes: 0, tried: [], lastRun: null });

export function getEntry(data, gameId, version) {
  const raw = data?.[recoveryKey(gameId, version)];
  if (!raw || typeof raw !== 'object') return emptyEntry();
  return {
    crashes: Number.isFinite(raw.crashes) && raw.crashes > 0 ? Math.floor(raw.crashes) : 0,
    tried: Array.isArray(raw.tried) ? raw.tried.filter((x) => typeof x === 'string') : [],
    lastRun: raw.lastRun && typeof raw.lastRun === 'object'
      ? { startedAt: Number(raw.lastRun.startedAt) || 0, step: String(raw.lastRun.step || 'retry') }
      : null,
  };
}

function withEntry(data, gameId, version, entry) {
  const next = { ...(data && typeof data === 'object' ? data : {}) };
  const key = recoveryKey(gameId, version);
  if (entry.crashes === 0 && entry.tried.length === 0 && !entry.lastRun) {
    delete next[key];
  } else {
    next[key] = entry;
  }
  return next;
}

/** Records that a launch attempt started with `step` ('retry' | 'without-mods' | 'safe-graphics'). */
export function recordPlayStart(data, gameId, version, { step = 'retry', now = Date.now() } = {}) {
  const cur = getEntry(data, gameId, version);
  return withEntry(data, gameId, version, {
    ...cur,
    lastRun: { startedAt: now, step },
  });
}

/** Records an immediate failure to start (before the game process ran). */
export function recordPlayFailure(data, gameId, version, { step = 'retry' } = {}) {
  const cur = getEntry(data, gameId, version);
  const crashes = cur.crashes + 1;
  const tried = [...cur.tried];
  const used = step || cur.lastRun?.step || 'retry';
  if ((crashes >= 2 || used !== 'retry') && !tried.includes(used)) {
    tried.push(used);
  }
  if (crashes >= 2 && !tried.includes('retry')) {
    tried.unshift('retry');
  }
  return withEntry(data, gameId, version, { crashes, tried, lastRun: null });
}

/**
 * Records a game exit.
 * - Normal exit (`!crashed`): resets the streak completely.
 * - Crash after a stable session (`>= STABLE_SESSION_MS`): resets the old streak, counting this as crash #1.
 * - Crash after a short session: increments the streak and marks the step just used as tried once 2+ crashes occur
 *   (or if a specific non-default recovery step like without-mods / safe-graphics was tried).
 */
export function recordPlayExit(data, gameId, version, { crashed = false, now = Date.now() } = {}) {
  const cur = getEntry(data, gameId, version);
  if (!crashed) {
    return withEntry(data, gameId, version, emptyEntry());
  }
  const durationMs = cur.lastRun?.startedAt ? Math.max(0, now - cur.lastRun.startedAt) : 0;
  if (durationMs >= STABLE_SESSION_MS) {
    return withEntry(data, gameId, version, { crashes: 1, tried: [], lastRun: null });
  }
  const crashes = cur.crashes + 1;
  const tried = [...cur.tried];
  const used = cur.lastRun?.step || 'retry';
  if ((crashes >= 2 || used !== 'retry') && !tried.includes(used)) {
    tried.push(used);
  }
  if (crashes >= 2 && !tried.includes('retry')) {
    tried.unshift('retry');
  }
  return withEntry(data, gameId, version, { crashes, tried, lastRun: null });
}

/** Resets the streak for one game and version (e.g. after switching version). */
export function clearEntry(data, gameId, version) {
  return withEntry(data, gameId, version, emptyEntry());
}

/** Finds the newest installable build older than the current version from `listBuilds`. */
export function previousBuildOf(builds = []) {
  return (builds ?? []).find((b) => b && b.relation === 'older' && b.installable) ?? null;
}

function buildVersionText(b) {
  return String(b?.tag || b?.name || '').replace(/^v/i, '');
}

/**
 * Computes the ordered recovery steps, the main recommended button (first untried step),
 * and the remaining steps under "Other ways".
 */
export function planRecovery({
  gameId = 'recompia',
  entry = null,
  hasMods = false,
  canSafeGraphics = false,
  prevBuild = null,
  needsCpuSetup = false,
  cause = '',
} = {}) {
  const cur = entry && typeof entry === 'object'
    ? { crashes: Math.max(0, Number(entry.crashes) || 0), tried: Array.isArray(entry.tried) ? entry.tried : [] }
    : { crashes: 0, tried: [] };
  const crashes = Math.max(1, cur.crashes);
  const triedSet = new Set(cur.tried);
  const steps = [];

  if (needsCpuSetup) {
    steps.push({
      id: 'setup-again',
      label: t('Set up again'),
      icon: 'wrench',
      detail: t('This build does not fit this processor. Set up again builds it for this PC.'),
    });
  } else {
    steps.push({
      id: 'retry',
      label: t('Start again'),
      icon: 'play',
      detail: '',
    });
    if (gameId === 'recompia' && hasMods) {
      steps.push({
        id: 'without-mods',
        label: t('Start without mods'),
        icon: 'play',
        detail: t('Starts the game once without mods. Your mods and their settings stay as they are.'),
      });
    }
    if (canSafeGraphics) {
      steps.push({
        id: 'safe-graphics',
        label: t('Start with safe graphics'),
        icon: 'play',
        detail: t('Starts once with basic graphics settings. Your own settings stay untouched.'),
      });
    }
    if (prevBuild) {
      const ver = buildVersionText(prevBuild);
      steps.push({
        id: 'previous-version',
        label: ver ? t('Go back to {version}', { version: ver }) : t('Previous version'),
        icon: 'rotate-ccw',
        detail: t('Installs the previous version. Your saves and settings are backed up first.'),
        build: prevBuild,
      });
    }
  }

  // out of memory: neither the mods nor the graphics settings are at fault, so starting again stays the first choice
  const main = cause === 'memory'
    ? steps[0]
    : steps.find((st) => !triedSet.has(st.id)) ?? null;
  const others = main ? steps.filter((st) => st.id !== main.id) : steps;
  const streakNote = crashes >= 2
    ? t('Stopped {count} times in a row.', { count: crashes })
    : '';

  return {
    main,
    others,
    steps,
    crashes,
    streakNote,
    reportUrl: issueUrlFor(gameId),
  };
}

export function loadRecoveryStore(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(RECOVERY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveRecoveryStore(data, storage = globalThis.localStorage) {
  try {
    storage?.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(data || {}));
  } catch { /* storage unavailable */ }
}
