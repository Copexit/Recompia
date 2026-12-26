// Pure state machine for "Play when it's done" and its 10-second start countdown (Node-runnable: no DOM or Tauri imports).
// Armed flags live in memory for the current run only (off by default, never persisted across closes).
import { gamePhase } from './action.js';
import { t } from './i18n.js';

export const COUNTDOWN_SECONDS = 10;

export function createAutoPlayState() {
  return {
    armed: {},
    countdown: null, // { gameId, jobKey, secondsLeft } | null
  };
}

export function isArmed(st, jobKey) {
  return !!st?.armed?.[jobKey];
}

export function setArmed(st, jobKey, on) {
  const armed = { ...(st?.armed ?? {}) };
  if (on) armed[jobKey] = true;
  else delete armed[jobKey];
  return { ...(st ?? createAutoPlayState()), armed };
}

export function clearArmed(st, jobKey) {
  return setArmed(st, jobKey, false);
}

/** True when Recompia, Zonith, or Crest is currently starting, running, or finishing. */
export function anyGameRunning(appState) {
  if (!appState) return false;
  if (['starting', 'running', 'finishing'].includes(gamePhase(appState.game))) return true;
  if (appState.zonith?.running) return true;
  if (appState.crest?.running) return true;
  return false;
}

/**
 * Evaluates all safety guards before starting or finishing an automatic Play countdown.
 * Never starts if the launcher is closing, something failed, a dialog/question is open,
 * another game is running, or the target game is not ready to play.
 */
export function canAutoStart({
  appState = null,
  closing = false,
  dialogOpen = false,
  failed = false,
  playable = true,
} = {}) {
  if (closing) return { ok: false, reason: 'closing' };
  if (failed) return { ok: false, reason: 'failed' };
  if (dialogOpen) return { ok: false, reason: 'dialog' };
  if (anyGameRunning(appState)) return { ok: false, reason: 'other_game' };
  if (!playable) return { ok: false, reason: 'not_ready' };
  return { ok: true, reason: '' };
}

/** Starts the 10-second countdown for `gameId` and disarms `jobKey` so it only triggers once. */
export function beginCountdown(st, { gameId, jobKey = '', seconds = COUNTDOWN_SECONDS, targetName = '' } = {}) {
  const next = jobKey ? clearArmed(st, jobKey) : { ...(st ?? createAutoPlayState()) };
  return {
    ...next,
    countdown: {
      gameId,
      jobKey,
      targetName: targetName || '',
      secondsLeft: Math.max(1, Math.floor(seconds)),
    },
  };
}

/** Advances an active countdown by 1 second. Returns `{ state, launch }`. */
export function tickCountdown(st) {
  const cd = st?.countdown;
  if (!cd) return { state: st ?? createAutoPlayState(), launch: false };
  const nextLeft = cd.secondsLeft - 1;
  if (nextLeft <= 0) {
    return {
      state: { ...st, countdown: null },
      launch: true,
    };
  }
  return {
    state: { ...st, countdown: { ...cd, secondsLeft: nextLeft } },
    launch: false,
  };
}

export function cancelCountdown(st) {
  if (!st?.countdown) return st ?? createAutoPlayState();
  return { ...st, countdown: null };
}

export function countdownText(gameName, secondsLeft) {
  return secondsLeft === 1
    ? t('Starting {game} in 1 second…', { game: gameName })
    : t('Starting {game} in {seconds} seconds…', { game: gameName, seconds: secondsLeft });
}
