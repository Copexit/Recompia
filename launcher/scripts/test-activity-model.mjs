// Unit tests for src/activity-model.js (running tasks derivation across all games,
// transition recording for every ended event category, unseen badge state, and non-mutation of Overview).
// Run: node scripts/test-activity-model.mjs   (from launcher/)
import assert from 'node:assert/strict';
import { createActivityTracker, deriveRunningTasks, formatActivityTime } from '../src/activity-model.js';

const GAMES = [
  { id: 'recompia', name: 'Recompia' },
  { id: 'zonith', name: 'Zonith' },
  { id: 'crest', name: 'Crest' },
];

// 1. Running tasks across all games simultaneously (derived from store.state, no second source of truth)
const busyState = {
  app: { readiness: { kind: 'resume' } },
  setup: { progress: { state: 'running', phase: 'translate', done: 50, total: 100, message: 'Translating shaders' } },
  update: { phase: 'download', done: 30, total: 100 },
  task: { kind: 'update', label: 'Downloading update', pct: 30 },
  repack: { kind: 'compact', done: 10, total: 40 },
  zonith: { job: { state: 'download', pct: 64 } },
  crest: { prepare: { state: 'running', pct: 25, message: 'Building' } },
};
const running = deriveRunningTasks(busyState, GAMES);
assert.equal(running.length, 5, 'should surface all 5 running tasks across all 3 games');
assert.equal(running.find((x) => x.id === 'recompia:setup')?.cancel?.id, 'pause-setup');
assert.equal(running.find((x) => x.id === 'recompia:update')?.cancel?.id, 'cancel-update');
assert.equal(running.find((x) => x.id === 'recompia:repack')?.cancel?.id, 'cancel-repack');
assert.equal(running.find((x) => x.id === 'zonith:download')?.cancel?.id, 'cancel-zonith');
assert.equal(running.find((x) => x.id === 'crest:prepare')?.cancel?.id, 'cancel-crest');

// Non-cancellable update apply phase has no cancel button
const applyTasks = deriveRunningTasks({ update: { phase: 'apply', done: 1, total: 1 }, dlss: { done: 5, total: 10 } }, GAMES);
assert.equal(applyTasks.find((x) => x.id === 'recompia:update')?.cancel, null);
assert.equal(applyTasks.find((x) => x.id === 'recompia:dlss')?.cancel, null);

// 2. Tracker observes all ended event types since launcher start
let fakeClock = 1766680000000;
const tracker = createActivityTracker({ now: () => (fakeClock += 60000), games: () => GAMES });

// Initial clean state -> no ended items, no badge
const s0 = {
  app: { version: '0.7.0', readiness: { kind: 'ready' }, updated: false },
  setup: { progress: { state: 'idle' } },
  game: { state: 'idle', crashed: false, files: [] },
  crashDismissed: false,
  news: { update: { tag: 'v0.7.1' }, releases: [] },
  update: null,
  updateError: null,
  repack: null,
  zonith: { installed: null, game: null, job: null },
  crest: { installed: null, host: null, job: null, prepare: null },
  coop: { status: { running: false }, worlds: [{ name: 'Meadow', path: 'D:/Worlds/Meadow' }] },
};
tracker.observe(s0);
assert.equal(tracker.items.length, 0);
assert.equal(tracker.badge(s0).active, false);

// Setup running -> done
const sSetupRun = { ...s0, setup: { progress: { state: 'running', phase: 'compile', done: 10, total: 20 } } };
tracker.observe(sSetupRun);
assert.equal(tracker.badge(sSetupRun).tone, 'running');
const sSetupDone = { ...s0, setup: { progress: { state: 'done' } } };
tracker.observe(sSetupDone);
assert.equal(tracker.items[0].kind, 'setup');
assert.equal(tracker.items[0].tone, 'ok');
assert.equal(tracker.items[0].action?.id, 'play-recompia');
assert.equal(tracker.badge(sSetupDone).tone, 'unseen');

// Mark seen clears unseen dot
tracker.markSeen();
assert.equal(tracker.badge(sSetupDone).active, false);

// Setup running -> error -> Show log button
tracker.observe(sSetupRun);
const sSetupErr = { ...s0, setup: { progress: { state: 'error', message: 'Disk full' } } };
tracker.observe(sSetupErr);
assert.equal(tracker.items[0].tone, 'error');
assert.equal(tracker.items[0].action?.id, 'show-setup-log');
assert.equal(tracker.badge(sSetupErr).tone, 'error');

// Update running -> error -> Try again button
tracker.observe({ ...s0, update: { phase: 'download', done: 5, total: 10 }, updateError: null });
tracker.observe({ ...s0, update: null, updateError: 'Network reset' });
assert.equal(tracker.items[0].kind, 'update');
assert.equal(tracker.items[0].tone, 'error');
assert.equal(tracker.items[0].action?.id, 'retry-update');

// Zonith download -> done
tracker.observe({ ...s0, zonith: { installed: { tag: 'v0.5.1' }, game: { ready: true, release: '0.5.1', stale: false }, job: { state: 'download', pct: 50 } } });
tracker.observe({ ...s0, zonith: { installed: { tag: 'v0.5.1' }, game: { ready: true, release: '0.5.1', stale: false }, job: { state: 'done', pct: 100 } } });
assert.equal(tracker.items[0].gameId, 'zonith');
assert.equal(tracker.items[0].action?.id, 'play-zonith');

// Crest download -> error
tracker.observe({ ...s0, crest: { job: { state: 'download', pct: 20 } } });
tracker.observe({ ...s0, crest: { job: { state: 'error', message: 'Timeout' } } });
assert.equal(tracker.items[0].gameId, 'crest');
assert.equal(tracker.items[0].action?.id, 'retry-crest-download');

// Shader packing via activityEvent
tracker.observe({ ...s0, activityEvent: { seq: 1, kind: 'repack', tone: 'ok', title: 'Shader files packed: 20 GB freed' } });
assert.equal(tracker.items[0].kind, 'repack');
assert.equal(tracker.items[0].action?.id, 'play-recompia');

// Backup made via activityEvent
tracker.observe({ ...s0, activityEvent: { seq: 2, kind: 'backup', tone: 'ok', title: 'Backup made' } });
assert.equal(tracker.items[0].kind, 'backup');
assert.equal(tracker.items[0].action?.id, 'open-saves');

// Mod update via activityEvent
tracker.observe({ ...s0, activityEvent: { seq: 3, kind: 'mod-update', tone: 'ok', title: 'Updated Community Achievements' } });
assert.equal(tracker.items[0].kind, 'mod-update');
assert.equal(tracker.items[0].action?.id, 'open-mods');

// Crash -> recorded with Show log; marking seen does NOT touch crashDismissed
const sCrash = {
  ...s0,
  crashDismissed: false,
  game: {
    state: 'exited',
    code: -1073741819,
    crashed: true,
    message: 'pkp.exe exited with code -1073741819',
    files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }],
  },
};
tracker.observe(sCrash);
assert.equal(tracker.items[0].kind, 'crash');
assert.equal(tracker.items[0].action?.id, 'show-game-log');
assert.equal(tracker.items[0].action?.payload?.file, 'pkp_crash.txt');
tracker.markSeen();
assert.equal(sCrash.crashDismissed, false, 'reading a failure in Activity must never remove it from Overview');

// World server stopped with non-zero exit code -> Show log
tracker.observe({
  ...s0,
  coop: { status: { running: true, worldDir: 'D:/Worlds/Meadow', exitCode: null }, worlds: [{ name: 'Meadow', path: 'D:/Worlds/Meadow' }] },
});
tracker.observe({
  ...s0,
  coop: { status: { running: false, worldDir: 'D:/Worlds/Meadow', exitCode: 1 }, worlds: [{ name: 'Meadow', path: 'D:/Worlds/Meadow' }] },
});
assert.equal(tracker.items[0].kind, 'server');
assert.equal(tracker.items[0].tone, 'error');
assert.equal(tracker.items[0].action?.id, 'open-world');
assert.equal(tracker.items[0].action?.label, 'Show log');

// Time formatting produces non-empty string
assert.ok(formatActivityTime(fakeClock, 'en').length > 0);

console.log('activity model tests passed');
