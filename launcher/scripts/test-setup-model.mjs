// Unit tests for src/setup-model.js. Run: node scripts/test-setup-model.mjs
import {
  GB,
  blockingReason,
  candidateVerdict,
  coopSetupCopy,
  createEtaTracker,
  estimateText,
  failedPreflightChecks,
  firstSetupInfoText,
  isNotReadyOverview,
  isOverviewSlim,
  nameOf,
  plainSetupError,
  plainSetupProgress,
  playTestNoteText,
  preflightFixFor,
  roughDuration,
  setupActionOf,
  setupHeading,
  setupStepLabels,
  sortPreflightChecks,
  viewOf,
} from '../src/setup-model.js';

let bad = 0;
const check = (ok, msg) => {
  if (!ok) {
    console.error(`FAIL: ${msg}`);
    bad++;
  }
};

const mkState = (kind = 'ready', extra = {}) => ({
  app: kind === null ? null : { readiness: { kind, detail: extra.detail ?? '' }, version: '0.7.0' },
  setup: { progress: { state: 'idle', phase: '', done: 0, total: 0, message: '' }, complete: kind === 'ready', started: false, ...extra.setup },
  game: { state: 'idle', message: '' },
  unpack: extra.unpack ?? null,
  loadError: extra.loadError ?? null,
});

// isNotReadyOverview
check(!isNotReadyOverview(mkState('ready')), 'ready is not a not-ready overview');
check(!isNotReadyOverview(mkState('ready', { setup: { progress: { state: 'error', phase: '', done: 0, total: 0, message: 'Co-op build failed' } } })), 'ready with setup error keeps Solo Overview normal');
check(!isNotReadyOverview(mkState('ready', { setup: { progress: { state: 'cancelled', phase: '', done: 0, total: 0, message: 'Setup paused.' } } })), 'ready with paused setup keeps Solo Overview normal');
check(!isOverviewSlim(mkState('ready', { setup: { progress: { state: 'error', phase: '', done: 0, total: 0, message: 'Co-op build failed' } } })), 'ready with setup error keeps tall Solo header');
check(isNotReadyOverview(mkState('ready', { setup: { progress: { state: 'running', phase: 'lift', done: 1, total: 10, message: '' } } })), 'ready with running setup is handled by setup overview');
check(isNotReadyOverview(mkState('ready', { unpack: { done: 1, total: 5, file: 'a' } })), 'unpack is handled by setup overview');
for (const kind of ['no_files', 'bad_files', 'setup', 'resume', 'rebuild', 'retranslate', 'rebase', 'mods', 'no_exe', 'no_runtime', 'mixed_release']) {
  check(isNotReadyOverview(mkState(kind)), `${kind} is not-ready overview`);
}
check(isNotReadyOverview(mkState(null, { loadError: 'down' })), 'api down is not-ready overview');

// viewOf & isOverviewSlim (SCREENS.md header height rules)
check(viewOf(mkState('no_files')) === 'choose', 'no_files -> choose');
check(!isOverviewSlim(mkState('no_files')), 'first choice of files keeps tall header');
check(!isOverviewSlim(mkState('ready')), 'ready keeps tall header');
check(isOverviewSlim(mkState('bad_files')), 'bad_files uses slim header');
check(isOverviewSlim(mkState('setup')), 'files checked / setup uses slim header');
check(isOverviewSlim(mkState('resume')), 'resume uses slim header');
check(isOverviewSlim(mkState('rebuild')), 'rebuild uses slim header');
check(isOverviewSlim(mkState('retranslate')), 'retranslate uses slim header');
check(isOverviewSlim(mkState('rebase')), 'rebase uses slim header');
check(isOverviewSlim(mkState('mods')), 'mods rebuild uses slim header');
check(isOverviewSlim(mkState('no_exe')), 'no_exe uses slim header');
check(isOverviewSlim(mkState('no_runtime')), 'no_runtime uses slim header');
check(isOverviewSlim(mkState('mixed_release')), 'mixed_release uses slim header');
check(isOverviewSlim(mkState(null, { loadError: 'offline' })), 'api down uses slim header');
check(isOverviewSlim(mkState('resume', { setup: { progress: { state: 'running', phase: 'compile', done: 10, total: 100 } } })), 'running setup uses slim header');
check(isOverviewSlim(mkState('resume', { setup: { progress: { state: 'error', message: 'disk full' } } })), 'error setup uses slim header');
check(isOverviewSlim(mkState('resume', { setup: { progress: { state: 'cancelled', message: 'paused' } } })), 'paused setup uses slim header');
check(isOverviewSlim(mkState('no_files', { unpack: { done: 2, total: 10, file: 'x' } })), 'unpack uses slim header');
check(isOverviewSlim(mkState('no_files'), { error: 'Bad folder' }), 'bad folder error during first run uses slim header');

check(viewOf(mkState('mixed_release')) === 'mixed', 'mixed_release -> mixed');
check(viewOf(mkState('no_exe')) === 'noexe', 'no_exe -> noexe');
check(viewOf(mkState('no_runtime')) === 'noexe', 'no_runtime -> noexe');
check(viewOf(mkState('ready'), { again: true }) === 'setup', 'ready + again -> setup');
check(viewOf(mkState('ready'), { changing: true }) === 'choose', 'ready + changing -> choose');
check(viewOf(mkState('ready')) === 'done', 'ready -> done');

// nameOf & candidateVerdict
check(nameOf('base', '') === 'Base game', 'nameOf base');
check(nameOf('update', '3.0.0') === 'Update 3.0.0', 'nameOf update');
check(nameOf('nup', '') === '.nup package', 'nameOf nup');
check(nameOf('folder', '') === 'Game files', 'nameOf folder');

const chosen = { path: 'D:/Dumps/updates/3.0.0', ok: true, checks: [] };
check(candidateVerdict(chosen, chosen).state === 'used', 'chosen candidate -> used');
check(candidateVerdict({ path: 'D:/Dumps/base', ok: true, checks: [] }, chosen).state === 'older', 'other ok -> older');
check(candidateVerdict({ path: 'D:/Dumps/base', ok: false, checks: [{ label: 'romfs', ok: false }] }, chosen).state === 'unneeded', 'incomplete next to valid -> unneeded');
const badCand = candidateVerdict({ path: 'D:/Dumps/old', ok: false, checks: [{ label: 'exefs/main', ok: true }, { label: 'older version', ok: false }] }, null);
check(badCand.state === 'bad' && badCand.failedChecks.length === 1, 'bad candidate lists failed checks');

// roughDuration & ETA tracker
check(roughDuration(20_000) === 'Less than a minute', 'roughDuration < 1m');
check(roughDuration(5 * 60_000) === 'About 5 min', 'roughDuration 5m');
check(roughDuration(22 * 60_000) === 'About 20 min', 'roughDuration 22m rounds to 5m');
check(roughDuration(90 * 60_000) === 'About 1 h 30 min', 'roughDuration 90m');
check(roughDuration(120 * 60_000) === 'About 2 h', 'roughDuration 120m');

const eta = createEtaTracker();
check(eta.update({ phase: 'verify', done: 2, total: 5 }, 1000) === '', 'non-ETA phase returns empty');
check(eta.update({ phase: 'compile', done: 10, total: 100 }, 0) === '', 'sample 1 too early');
check(eta.update({ phase: 'compile', done: 20, total: 100 }, 30_000) === '', 'sample 2 too short');
const t3 = eta.update({ phase: 'compile', done: 40, total: 100 }, 65_000);
check(t3.includes('left in this step'), `sample 3 yields ETA: got "${t3}"`);
eta.reset();
check(eta.update({ phase: 'compile', done: 40, total: 100 }, 66_000) === '', 'reset clears ETA');

// estimateText & firstSetupInfoText (U11/E10)
check(estimateText(mkState('setup'), 'setup', { gentle: false, needBytes: 14 * GB }) === 'About 2 hours. Needs 14 GB free.', 'normal first setup estimate');
check(estimateText(mkState('setup'), 'setup', { gentle: true, needBytes: 31 * GB }) === 'Several hours. Needs 31 GB free.', 'gentle first setup estimate');
check(estimateText(mkState('rebuild'), 'setup', { gentle: false, needBytes: 6 * GB }) === 'Needs 6 GB free.', 'rebuild omits 2h first-setup time');
check(estimateText(mkState('rebuild'), 'setup', { gentle: false, needBytes: 0 }) === '', 'zero bytes returns empty');
check(firstSetupInfoText(14 * GB).includes('2 hours') && firstSetupInfoText(14 * GB).includes('14 GB'), 'firstSetupInfoText includes time and real preflight space');
check(firstSetupInfoText(null).includes('2 hours') && !firstSetupInfoText(null).includes('GB'), 'firstSetupInfoText omits space when preflight bytes unknown');

// plainSetupProgress & plainSetupError (U9)
const liftProg = plainSetupProgress({ phase: 'lift', message: 'Translating the game code: main (1 of 4), working out the flags' });
check(!liftProg.text.includes('working out the flags') && liftProg.text.includes('1 of 4') && liftProg.raw.includes('working out the flags'), 'plainSetupProgress hides technical lift jargon behind raw');
const linkProg = plainSetupProgress({ phase: 'link', message: 'Linking pkp.exe' });
check(!linkProg.text.includes('pkp.exe') && linkProg.raw === 'Linking pkp.exe', 'plainSetupProgress hides pkp.exe behind raw');
const diskErr = plainSetupError('unique.tsv could not be read: The disk is full. (os error 112)');
check(!diskErr.summary.includes('os error 112') && diskErr.summary.toLowerCase().includes('free space') && diskErr.raw.includes('os error 112'), 'plainSetupError translates disk full and preserves raw');

// failedPreflightChecks (V2)
check(failedPreflightChecks({ checks: [{ id: 'a', level: 'fail' }, { id: 'b', level: 'warn' }] }).length === 1, 'failedPreflightChecks filters to fail level only');

// preflight sorting, fixes and blocking action
const sorted = sortPreflightChecks([
  { id: 'ram', level: 'ok', title: 'RAM', detail: '16 GB' },
  { id: 'cpu', level: 'warn', title: 'CPU', detail: 'Hot' },
  { id: 'disk', level: 'fail', title: 'Disk', detail: 'Full' },
]);
check(sorted.map((c) => c.id).join(',') === 'disk,cpu,ram', 'fail -> warn -> ok ordering');
check(preflightFixFor({ id: 'disk', level: 'fail' }, { canOpenSettings: true })?.action === 'open-settings', 'disk fail opens settings');
check(preflightFixFor({ id: 'disk', level: 'fail' }, { canOpenSettings: true })?.label === 'Install on another drive', 'U12: disk fail says Install on another drive');
check(preflightFixFor({ id: 'disk', level: 'fail' }, { canOpenSettings: false })?.action === 'open-game-dir', 'disk fail falls back to open-game-dir');
check(preflightFixFor({ id: 'write', level: 'fail' }, { canOpenSettings: true })?.action === 'open-settings', 'write fail opens settings');
check(preflightFixFor({ id: 'cpu', level: 'warn' }, { gentle: false })?.action === 'enable-gentle', 'cpu warn offers gentle toggle');
check(preflightFixFor({ id: 'cpu', level: 'warn' }, { gentle: true }) === null, 'cpu warn hides fix once gentle is on');
check(preflightFixFor({ id: 'av', level: 'warn' })?.action === 'open-game-dir', 'av warn offers open folder');
check(preflightFixFor({ id: 'disk', level: 'ok' }) === null, 'ok check has no fix');

const blockedPre = { blocked: true, checks: [{ id: 'disk', level: 'fail', title: 'Not enough disk space', detail: '11 GB free' }] };
check(blockingReason(blockedPre) === 'Not enough disk space', 'blockingReason returns first fail title');
const act = setupActionOf(mkState('setup'), 'setup', blockedPre);
check(act.disabled && act.reason === 'Not enough disk space', 'blocked preflight disables setup action with reason');

// headings, steps, notes, coop copy
check(setupHeading(mkState('rebuild')) === 'Finish the update', 'rebuild heading');
check(setupHeading(mkState('mods')) === 'Set up again', 'mods heading');
check(setupHeading(mkState('ready'), { again: true }) === 'Set up again', 'again heading');
check(setupStepLabels('compile')[2] === 'First run', 'normal step 3 is First run');
check(setupStepLabels('coop-compile')[2] === 'Co-op', 'coop phase step 3 is Co-op');
check(playTestNoteText('first_house').includes('first house'), 'first_house note');
check(playTestNoteText('play_test').includes('play-test'), 'play_test note');
check(playTestNoteText('') === '', 'empty note');
check(coopSetupCopy({ state: 'missing' }).actionLabel === 'Set up co-op', 'coop missing action');
check(coopSetupCopy({ state: 'old' }).actionLabel === 'Update co-op', 'coop old action');
check(coopSetupCopy({ state: 'none' }).actionLabel === '', 'coop none has no action');

console.log(bad ? `SETUP MODEL TESTS FAILED (${bad})` : 'setup model tests passed');
process.exit(bad ? 1 : 0);
