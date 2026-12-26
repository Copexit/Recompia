// Pure unit tests for src/recover-model.js (Get going again).
// Run: node scripts/test-recover-model.mjs (from launcher/)
import assert from 'node:assert/strict';
import {
  ISSUE_URLS,
  STABLE_SESSION_MS,
  clearEntry,
  getEntry,
  issueUrlFor,
  planRecovery,
  previousBuildOf,
  recordPlayExit,
  recordPlayFailure,
  recordPlayStart,
} from '../src/recover-model.js';

const PREV_BUILD = { tag: 'v0.6.2', name: 'Recompia 0.6.2', relation: 'older', installable: true, risk: 'low', reasons: [] };

// 1. Issue URLs are clean per-game repo URLs without personal data or paths
assert.equal(issueUrlFor('recompia'), ISSUE_URLS.recompia);
assert.equal(issueUrlFor('zonith'), ISSUE_URLS.zonith);
assert.equal(issueUrlFor('crest'), ISSUE_URLS.crest);
for (const url of Object.values(ISSUE_URLS)) {
  assert.ok(url.startsWith('https://github.com/Dittobyte/'));
  assert.ok(!url.includes('C:') && !url.includes('Users') && !url.includes('body='));
}

// 2. Step ordering on Recompia with mods on: retry -> without-mods -> safe-graphics -> previous-version
{
  let data = {};
  const t0 = 1_000_000;

  // Crash #1 after short session: Start again is main, others under Other ways
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'retry', now: t0 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: true, now: t0 + 15_000 });
  let entry = getEntry(data, 'recompia', '0.7.0');
  assert.equal(entry.crashes, 1);
  assert.deepEqual(entry.tried, []);

  let plan = planRecovery({ gameId: 'recompia', entry, hasMods: true, canSafeGraphics: true, prevBuild: PREV_BUILD });
  assert.equal(plan.main.id, 'retry');
  assert.deepEqual(plan.others.map((s) => s.id), ['without-mods', 'safe-graphics', 'previous-version']);
  assert.equal(plan.streakNote, '');

  // Crash #2 in a row -> Start without mods becomes main
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'retry', now: t0 + 30_000 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: true, now: t0 + 40_000 });
  entry = getEntry(data, 'recompia', '0.7.0');
  assert.equal(entry.crashes, 2);
  assert.ok(entry.tried.includes('retry'));
  plan = planRecovery({ gameId: 'recompia', entry, hasMods: true, canSafeGraphics: true, prevBuild: PREV_BUILD });
  assert.equal(plan.main.id, 'without-mods');
  assert.deepEqual(plan.others.map((s) => s.id), ['retry', 'safe-graphics', 'previous-version']);
  assert.ok(plan.streakNote.includes('2'));

  // Crash #3 after without-mods -> Start with safe graphics becomes main
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'without-mods', now: t0 + 50_000 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: true, now: t0 + 60_000 });
  entry = getEntry(data, 'recompia', '0.7.0');
  assert.equal(entry.crashes, 3);
  plan = planRecovery({ gameId: 'recompia', entry, hasMods: true, canSafeGraphics: true, prevBuild: PREV_BUILD });
  assert.equal(plan.main.id, 'safe-graphics');

  // Crash #4 after safe-graphics -> Go back to previous version becomes main
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'safe-graphics', now: t0 + 70_000 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: true, now: t0 + 80_000 });
  entry = getEntry(data, 'recompia', '0.7.0');
  plan = planRecovery({ gameId: 'recompia', entry, hasMods: true, canSafeGraphics: true, prevBuild: PREV_BUILD });
  assert.equal(plan.main.id, 'previous-version');
  assert.ok(plan.main.label.includes('0.6.2'));
}

// 3. Skip "Start without mods" when no mod is enabled
{
  let data = {};
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  const entry = getEntry(data, 'recompia', '0.7.0');
  const plan = planRecovery({ gameId: 'recompia', entry, hasMods: false, canSafeGraphics: true, prevBuild: PREV_BUILD });
  assert.equal(plan.main.id, 'safe-graphics');
  assert.ok(!plan.steps.some((s) => s.id === 'without-mods'));
}

// 4. Streak is per game and per version
{
  let data = {};
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  assert.equal(getEntry(data, 'recompia', '0.7.0').crashes, 2);
  assert.equal(getEntry(data, 'recompia', '0.7.1').crashes, 0);
  assert.equal(getEntry(data, 'zonith', '0.5.1').crashes, 0);
}

// 5. Normal exit resets the streak completely
{
  let data = {};
  const t0 = 5_000_000;
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'without-mods', now: t0 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: false, now: t0 + 30_000 });
  const entry = getEntry(data, 'recompia', '0.7.0');
  assert.equal(entry.crashes, 0);
  assert.deepEqual(entry.tried, []);
}

// 6. Session lasting >= 10 minutes resets an old streak even if it eventually crashes
{
  let data = {};
  const t0 = 10_000_000;
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayFailure(data, 'recompia', '0.7.0', { step: 'retry' });
  data = recordPlayStart(data, 'recompia', '0.7.0', { step: 'safe-graphics', now: t0 });
  data = recordPlayExit(data, 'recompia', '0.7.0', { crashed: true, now: t0 + STABLE_SESSION_MS });
  const entry = getEntry(data, 'recompia', '0.7.0');
  assert.equal(entry.crashes, 1);
  assert.deepEqual(entry.tried, []);
}

// 7. Crest CPU mismatch prioritizes Set up again; Zonith/Crest without mods/safe graphics offer Start again
{
  const crestCpu = planRecovery({ gameId: 'crest', needsCpuSetup: true });
  assert.equal(crestCpu.main.id, 'setup-again');
  assert.equal(crestCpu.others.length, 0);

  const zonithPlan = planRecovery({ gameId: 'zonith', hasMods: false, canSafeGraphics: false, prevBuild: null });
  assert.equal(zonithPlan.main.id, 'retry');
  assert.equal(zonithPlan.others.length, 0);
}

// 8. previousBuildOf picks newest installable older build & clearEntry clears state
{
  const builds = [
    { tag: 'v0.7.1', relation: 'newer', installable: true },
    { tag: 'v0.7.0', relation: 'installed', installable: true },
    { tag: 'v0.6.3', relation: 'older', installable: false },
    { tag: 'v0.6.2', relation: 'older', installable: true },
    { tag: 'v0.6.1', relation: 'older', installable: true },
  ];
  assert.equal(previousBuildOf(builds)?.tag, 'v0.6.2');
  let data = recordPlayFailure({}, 'recompia', '0.7.0');
  data = clearEntry(data, 'recompia', '0.7.0');
  assert.equal(getEntry(data, 'recompia', '0.7.0').crashes, 0);
}

console.log('recover model tests passed');
