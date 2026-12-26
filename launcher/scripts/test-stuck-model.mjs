// Pure unit tests for src/stuck-model.js (Stuck setup detection).
// Run: node scripts/test-stuck-model.mjs (from launcher/)
import assert from 'node:assert/strict';
import {
  PHASE_LIMITS_MS,
  createStuckTracker,
  formatSilentDuration,
  limitMsFor,
} from '../src/stuck-model.js';

const MIN = 60_000;

// 1. Per-phase limits are generous and linking gets more room than compile/check
assert.ok(PHASE_LIMITS_MS.link > PHASE_LIMITS_MS.compile);
assert.ok(PHASE_LIMITS_MS.lift > PHASE_LIMITS_MS.verify);
assert.ok(limitMsFor('link', { cpuActive: true }) >= 40 * MIN);
assert.ok(limitMsFor('link', { cpuActive: false }) >= 10 * MIN);
assert.ok(limitMsFor('link', { cpuActive: false }) < limitMsFor('link', { cpuActive: null }));
assert.ok(limitMsFor('link', { gentle: true }) > limitMsFor('link', { gentle: false }));

// 2. Known report: 95% on "Linking pkp.exe"
{
  const tracker = createStuckTracker();
  const t0 = Date.UTC(2026, 11, 25, 14, 0, 0);
  const linking = { state: 'running', phase: 'link', done: 0, total: 1, message: 'Linking pkp.exe' };

  // After 8 minutes silent with CPU idle: still not flagged (limit is 10 min)
  let r = tracker.evaluate(linking, { now: t0 + 8 * MIN, lastChangeMs: t0, cpuActive: false });
  assert.equal(r.stuck, false);

  // After 11 minutes silent with CPU idle: flagged with "seems" and CPU note
  r = tracker.evaluate(linking, { now: t0 + 11 * MIN, lastChangeMs: t0, cpuActive: false });
  assert.equal(r.stuck, true);
  assert.ok(/seems/i.test(r.title));
  assert.ok(r.body.includes('11 minutes'));
  assert.ok(/no longer using the processor/i.test(r.body));
  assert.ok(/Nothing is stopped automatically/i.test(r.body));

  // If CPU is still active at 25 minutes on link, NOT flagged yet (slow PC linking takes long!)
  r = tracker.evaluate(linking, { now: t0 + 25 * MIN, lastChangeMs: t0, cpuActive: true });
  assert.equal(r.stuck, false);

  // At 45 minutes silent even with CPU active, gently mentions it may still finish on a slower PC
  r = tracker.evaluate(linking, { now: t0 + 45 * MIN, lastChangeMs: t0, cpuActive: true });
  assert.equal(r.stuck, true);
  assert.ok(/still using the processor/i.test(r.body));
}

// 3. Known report: 10% / 22% during lift, fallback to local timer when lastChangeMs is absent
{
  const tracker = createStuckTracker();
  const t0 = Date.UTC(2026, 11, 25, 15, 0, 0);
  const lift22 = { state: 'running', phase: 'lift', done: 120, total: 250, message: 'Translating the game code: main (1 of 4)' };

  let r = tracker.evaluate(lift22, { now: t0, cpuActive: null });
  assert.equal(r.stuck, false);

  // 16 minutes later with identical progress -> stuck
  r = tracker.evaluate(lift22, { now: t0 + 16 * MIN, cpuActive: null });
  assert.equal(r.stuck, true);

  // Progress advances -> immediately resets stuck state
  const lift23 = { ...lift22, done: 121 };
  r = tracker.evaluate(lift23, { now: t0 + 16 * MIN + 1000, cpuActive: null });
  assert.equal(r.stuck, false);
}

// 4. Non-running state resets tracker
{
  const tracker = createStuckTracker();
  const r = tracker.evaluate({ state: 'cancelled', phase: 'link', done: 0, total: 1, message: 'Paused' }, { now: Date.now() });
  assert.equal(r.stuck, false);
}

// 5. Duration formatting
assert.equal(formatSilentDuration(60_000), '1 minute');
assert.equal(formatSilentDuration(12 * MIN), '12 minutes');
assert.equal(formatSilentDuration(60 * MIN), '1 hour');
assert.equal(formatSilentDuration(75 * MIN), '1 h 15 min');

console.log('stuck model tests passed');
