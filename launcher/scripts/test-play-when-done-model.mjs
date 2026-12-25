// Pure unit tests for src/play-when-done-model.js (Start when it's ready).
// Run: node scripts/test-play-when-done-model.mjs (from launcher/)
import assert from 'node:assert/strict';
import {
  COUNTDOWN_SECONDS,
  anyGameRunning,
  beginCountdown,
  canAutoStart,
  cancelCountdown,
  clearArmed,
  countdownText,
  createAutoPlayState,
  isArmed,
  setArmed,
  tickCountdown,
} from '../src/play-when-done-model.js';

// 1. Off by default, arming & clearing per job key
let st = createAutoPlayState();
assert.equal(isArmed(st, 'recompia:setup'), false);
st = setArmed(st, 'recompia:setup', true);
assert.equal(isArmed(st, 'recompia:setup'), true);
assert.equal(isArmed(st, 'recompia:repack'), false);
st = clearArmed(st, 'recompia:setup');
assert.equal(isArmed(st, 'recompia:setup'), false);

// 2. 10-second countdown ticks down to launch and clears countdown
st = setArmed(st, 'recompia:setup', true);
st = beginCountdown(st, { gameId: 'recompia', jobKey: 'recompia:setup' });
assert.equal(isArmed(st, 'recompia:setup'), false, 'arming is consumed once countdown begins');
assert.equal(st.countdown.secondsLeft, COUNTDOWN_SECONDS);
assert.ok(countdownText('Recompia', 10).includes('10'));
assert.ok(countdownText('Recompia', 1).includes('1 second'));

for (let i = 1; i < COUNTDOWN_SECONDS; i++) {
  const step = tickCountdown(st);
  st = step.state;
  assert.equal(step.launch, false);
  assert.equal(st.countdown.secondsLeft, COUNTDOWN_SECONDS - i);
}
const finalStep = tickCountdown(st);
assert.equal(finalStep.launch, true);
assert.equal(finalStep.state.countdown, null);

// 3. Cancel stops countdown cleanly
st = beginCountdown(createAutoPlayState(), { gameId: 'recompia', jobKey: 'recompia:repack' });
st = cancelCountdown(st);
assert.equal(st.countdown, null);

// 4. Guards block auto-start when closing, failed, dialog open, another game running, or not playable
const idleState = { game: { state: 'idle' }, zonith: { running: false }, crest: { running: false } };
assert.equal(anyGameRunning(idleState), false);
assert.equal(canAutoStart({ appState: idleState }).ok, true);
assert.equal(canAutoStart({ appState: idleState, closing: true }).reason, 'closing');
assert.equal(canAutoStart({ appState: idleState, failed: true }).reason, 'failed');
assert.equal(canAutoStart({ appState: idleState, dialogOpen: true }).reason, 'dialog');
assert.equal(canAutoStart({ appState: idleState, playable: false }).reason, 'not_ready');
assert.equal(canAutoStart({ appState: { ...idleState, zonith: { running: true } } }).reason, 'other_game');
assert.equal(canAutoStart({ appState: { ...idleState, crest: { running: true } } }).reason, 'other_game');
assert.equal(canAutoStart({ appState: { ...idleState, game: { state: 'running', message: 'pkp.exe started (process 1)' } } }).reason, 'other_game');

console.log('play-when-done model tests passed');
