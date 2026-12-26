// Unit tests for src/updates-model.js (no DOM, no Tauri).
// Run: node scripts/test-updates-model.mjs   (from launcher/)
import {
  RELEASES_PAGE_URL,
  checkErrorNotice,
  checkErrorReason,
  diskNewerNotice,
  lastCheckedText,
  shouldReloadStalePage,
  updateSummaryText,
} from '../src/updates-model.js';

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    bad++;
  }
};

const NOW = 1_700_000_000_000;
const nowSec = Math.floor(NOW / 1000);

// 1. Relative "Last checked" formatting
check(lastCheckedText(0, NOW) === '', 'lastCheckedText: 0 is empty');
check(lastCheckedText(nowSec - 10, NOW) === 'Last checked: just now', 'lastCheckedText: < 60s');
check(lastCheckedText(nowSec - 60, NOW) === 'Last checked: 1 minute ago', 'lastCheckedText: 1 minute');
check(lastCheckedText(nowSec - 5 * 60, NOW) === 'Last checked: 5 minutes ago', 'lastCheckedText: 5 minutes');
check(lastCheckedText(nowSec - 3600, NOW) === 'Last checked: 1 hour ago', 'lastCheckedText: 1 hour');
check(lastCheckedText(nowSec - 3 * 3600, NOW) === 'Last checked: 3 hours ago', 'lastCheckedText: 3 hours');
check(lastCheckedText(nowSec - 86400, NOW) === 'Last checked: 1 day ago', 'lastCheckedText: 1 day');
check(lastCheckedText(nowSec - 2 * 86400, NOW) === 'Last checked: 2 days ago', 'lastCheckedText: 2 days');
check(lastCheckedText(nowSec + 600, NOW) === 'Last checked: just now', 'lastCheckedText: clock ahead clamps to just now');

// 2. Error reasons
check(checkErrorReason({ error_kind: 'rate_limited' }).includes('limited'), 'reason: rate_limited');
check(checkErrorReason({ error_kind: 'timeout' }).includes('timed out'), 'reason: timeout');
check(checkErrorReason({ error_kind: 'offline' }).includes('GitHub'), 'reason: offline');
check(checkErrorReason({ error_kind: 'bad_redirect' }).includes('redirected'), 'reason: bad_redirect');
check(checkErrorReason({ error_kind: 'bad_response' }).includes('incomplete'), 'reason: bad_response');
check(checkErrorReason({ error_message: 'Custom error' }) === 'Custom error', 'reason: fallback message');

// 3. Summary text: NEVER says "up to date" when the check failed
{
  const failed = updateSummaryText({
    checked: true,
    releases: [{ tag: 'v0.7.0' }],
    check: { state: 'error', error_kind: 'rate_limited', last_checked_at: nowSec - 300 },
    nowMs: NOW,
  });
  check(!failed.toLowerCase().includes('latest'), `failed check must never say latest/up-to-date: ${failed}`);
  check(failed.includes('limited') && failed.includes('Last checked: 5 minutes ago'), `failed check shows reason + age: ${failed}`);

  const upToDate = updateSummaryText({
    check: { state: 'up_to_date', last_checked_at: nowSec - 300 },
    nowMs: NOW,
  });
  check(upToDate.includes('You have the latest version') && upToDate.includes('Last checked: 5 minutes ago'), `up_to_date: ${upToDate}`);

  const avail = updateSummaryText({
    check: { state: 'available', update: { tag: 'v0.27.0' }, last_checked_at: nowSec - 120 },
    nowMs: NOW,
  });
  check(avail.includes('0.27.0') && avail.includes('Last checked: 2 minutes ago'), `available: ${avail}`);

  const pending = updateSummaryText({
    check: { state: 'pending', pending_tag: 'v0.27.0', last_checked_at: nowSec - 60 },
    nowMs: NOW,
  });
  check(pending.includes('0.27.0') && pending.includes('on the way'), `pending: ${pending}`);

  const busy = updateSummaryText({ check: { state: 'checking' } });
  check(busy === 'Checking', `checking: ${busy}`);
}

// 4. Notices
{
  check(checkErrorNotice(null) === null, 'checkErrorNotice: null when absent');
  check(checkErrorNotice({ state: 'error', show_error: false }) === null, 'checkErrorNotice: hidden while show_error=false');
  const n = checkErrorNotice({ state: 'error', show_error: true, error_kind: 'offline', last_checked_at: 100 });
  check(!!n && n.title === 'Could not check for updates' && n.url === RELEASES_PAGE_URL, 'checkErrorNotice: shown when show_error=true');
  check(checkErrorNotice({ state: 'error', show_error: true, last_checked_at: 100 }, { dismissedAt: 100 }) === null, 'checkErrorNotice: dismissed for same timestamp');
  check(checkErrorNotice({ state: 'error', show_error: true, last_checked_at: 200 }, { dismissedAt: 100 }) !== null, 'checkErrorNotice: reappears on newer failure');

  check(diskNewerNotice({ disk_newer: false }) === null, 'diskNewerNotice: null when false');
  const d = diskNewerNotice({ disk_newer: true });
  check(!!d && d.title.includes('A newer version is installed. Restart the launcher') && d.actionLabel === 'Restart launcher', 'diskNewerNotice: shown when true');
}

// 5. Stale page mismatch guard (never loops, skips dev mock)
check(shouldReloadStalePage({ pageVersion: '0.25.11', rustVersion: '0.26.5' }) === true, 'stale page detected');
check(shouldReloadStalePage({ pageVersion: '0.26.5', rustVersion: '0.26.5' }) === false, 'matching versions do not reload');
check(shouldReloadStalePage({ pageVersion: '0.25.11', rustVersion: '0.26.5', freshParam: true }) === false, 'fresh=1 prevents reload loop');
check(shouldReloadStalePage({ pageVersion: '0.25.11', rustVersion: '0.26.5', isDevMock: true }) === false, 'dev mock does not reload');
check(shouldReloadStalePage({ pageVersion: '', rustVersion: '0.26.5' }) === false, 'empty buildVersion does not reload');

console.log(bad ? `UPDATES MODEL TESTS FAILED (${bad})` : 'updates model tests passed');
process.exit(bad ? 1 : 0);
