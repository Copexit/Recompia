// Runtime coordinator for "Play when it's done" (per-run, off by default) and its 10-second start countdown.
// Never persists across launcher closes; never starts if closing, failed, a dialog is open, or another game runs.
import { api } from './api.js';
import { t } from './i18n.js';
import {
  COUNTDOWN_SECONDS,
  beginCountdown,
  canAutoStart,
  cancelCountdown,
  clearArmed,
  createAutoPlayState,
  isArmed,
  setArmed,
  tickCountdown,
} from './play-when-done-model.js';
import { esc, toast, toggleSwitch } from './ui/index.js';

let state = createAutoPlayState();
let timer = null;
let closing = false;
let tickMs = 1000;
let activeRunner = null; // { playableCheck, launch }
let storeRef = null;
let beforePlayCheck = null;
let autoLaunchResolver = null;

function hasOpenDialog() {
  if (typeof document === 'undefined') return false;
  return !!document.querySelector('dialog[open]');
}

function syncStore() {
  if (storeRef) {
    storeRef.patch({ autoPlay: state }, 'autoplay');
  }
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  activeRunner = null;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', () => {
    closing = true;
    stopTimer();
    state = createAutoPlayState();
  });
}

/** Connects the store and optional router beforePlay guard once at startup. */
export function bindAutoPlayStore(store, { beforePlay = null } = {}) {
  storeRef = store;
  if (beforePlay) beforePlayCheck = beforePlay;
  storeRef.state.autoPlay = state;
}

export function setBeforePlayCheck(fn) {
  beforePlayCheck = typeof fn === 'function' ? fn : null;
}

export function setAutoLaunchResolver(fn) {
  autoLaunchResolver = typeof fn === 'function' ? fn : null;
}

export async function resolveAutoLaunch(gameId) {
  if (!autoLaunchResolver) return null;
  try {
    return (await autoLaunchResolver(gameId)) ?? null;
  } catch (e) {
    console.error('auto-launch-resolve', e);
    return null;
  }
}

/** Test helper: controls countdown tick interval and resets in-memory state. */
export function resetAutoPlayForTest({ intervalMs = 1000, isClosing = false } = {}) {
  stopTimer();
  tickMs = intervalMs;
  closing = isClosing;
  state = createAutoPlayState();
  syncStore();
}

export function setClosingForTest(isClosing) {
  closing = !!isClosing;
  if (closing) {
    stopTimer();
    state = cancelCountdown(state);
    syncStore();
  }
}

export function getAutoPlayState() {
  return state;
}

export function isPlayWhenDone(jobKey) {
  return isArmed(state, jobKey);
}

export function setPlayWhenDone(jobKey, on) {
  const next = !!on;
  state = setArmed(state, jobKey, next);
  syncStore();
  if (jobKey === 'recompia:update') {
    api.setUpdatePlayAfter({ playAfter: next }).catch(() => {});
  }
}

export function clearPlayWhenDone(jobKey) {
  if (!isArmed(state, jobKey)) return;
  state = clearArmed(state, jobKey);
  syncStore();
}

export function cancelPlayCountdown() {
  stopTimer();
  if (!state.countdown) return;
  state = cancelCountdown(state);
  syncStore();
}

export function startPlayCountdown({
  gameId,
  jobKey = '',
  seconds = COUNTDOWN_SECONDS,
  targetName = '',
  playableCheck = () => true,
  launch = () => {},
} = {}) {
  const guard = canAutoStart({
    appState: storeRef?.state ?? null,
    closing,
    dialogOpen: hasOpenDialog(),
    failed: false,
    playable: !!playableCheck(),
  });
  if (!guard.ok) {
    if (jobKey) {
      state = clearArmed(state, jobKey);
      syncStore();
    }
    return false;
  }

  stopTimer();
  state = beginCountdown(state, { gameId, jobKey, seconds, targetName });
  activeRunner = { playableCheck, launch };
  syncStore();

  timer = setInterval(() => {
    const g = canAutoStart({
      appState: storeRef?.state ?? null,
      closing,
      dialogOpen: hasOpenDialog(),
      failed: false,
      playable: !!activeRunner?.playableCheck?.(),
    });
    if (!g.ok) {
      cancelPlayCountdown();
      if (g.reason === 'dialog' || g.reason === 'not_ready') toast(t('Automatic start cancelled'));
      return;
    }
    const step = tickCountdown(state);
    state = step.state;
    if (step.launch) {
      const run = activeRunner?.launch;
      stopTimer();
      syncStore();
      if (run) {
        Promise.resolve(beforePlayCheck ? beforePlayCheck({ automatic: true }) : true)
          .then((ok) => {
            if (ok === false) {
              toast(t('Automatic start cancelled'));
              return;
            }
            const finalGuard = canAutoStart({
              appState: storeRef?.state ?? null,
              closing,
              dialogOpen: hasOpenDialog(),
              failed: false,
              playable: true,
            });
            if (finalGuard.ok) run();
          })
          .catch((e) => console.error('auto-play', e));
      }
      return;
    }
    syncStore();
  }, tickMs);

  return true;
}

/**
 * Called when a background job ends. Always clears that run's arming; starts the 10-second countdown
 * only if the switch was ON and all guards pass.
 */
export function onJobDone({
  gameId,
  jobKey,
  failed = false,
  targetName = '',
  playableCheck = () => true,
  launch = () => {},
} = {}) {
  const armed = isArmed(state, jobKey);
  state = clearArmed(state, jobKey);
  syncStore();
  if (!armed || failed) return false;
  return startPlayCountdown({ gameId, jobKey, targetName, playableCheck, launch });
}

/** Inline switch placed beside running progress (setup, update, shader packing). */
export function playWhenDoneSwitchHtml(jobKey, id) {
  const on = isPlayWhenDone(jobKey);
  return `<label class="pwd-inline" for="${esc(id)}">
    <span class="pwd-label">${esc(t("Play when it's done"))}</span>
    ${toggleSwitch(id, on, {
      label: t("Play when it's done"),
      attrs: { 'data-pwd-job': jobKey },
    })}
  </label>`;
}
