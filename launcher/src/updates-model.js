// Pure logic for update checking, relative "Last checked" formatting, failure/disk-newer notices and stale-page checks.
// No DOM and no Tauri imports, so Node tests run it directly.
import { num, t } from './i18n.js';

export const RELEASES_PAGE_URL = 'https://github.com/Dittobyte/Recompia/releases';

/** Build version stamped into the frontend bundle by Vite (empty outside Vite builds, e.g. Node tests). */
export function buildVersion() {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__.trim() : '';
}

/** True when the loaded page belongs to a different launcher version than Rust and has not reloaded yet. */
export function shouldReloadStalePage({ pageVersion = '', rustVersion = '', freshParam = false, isDevMock = false } = {}) {
  if (isDevMock || freshParam) return false;
  const page = String(pageVersion ?? '').trim();
  const rust = String(rustVersion ?? '').trim();
  return !!page && !!rust && page !== rust;
}

/** Relative "Last checked: ..." text from a Unix epoch timestamp (seconds). Empty if never checked. */
export function lastCheckedText(unixSecs, nowMs = Date.now()) {
  const ts = Number(unixSecs ?? 0);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = Math.max(0, Math.floor(nowMs / 1000 - ts));
  if (diff < 60) return t('Last checked: just now');
  if (diff < 3600) {
    const mins = Math.floor(diff / 60);
    return mins === 1
      ? t('Last checked: 1 minute ago')
      : t('Last checked: {count} minutes ago', { count: num(mins) });
  }
  if (diff < 86400) {
    const hours = Math.floor(diff / 3600);
    return hours === 1
      ? t('Last checked: 1 hour ago')
      : t('Last checked: {count} hours ago', { count: num(hours) });
  }
  const days = Math.floor(diff / 86400);
  return days === 1
    ? t('Last checked: 1 day ago')
    : t('Last checked: {count} days ago', { count: num(days) });
}

/** Plain-language reason for a failed update check. */
export function checkErrorReason(check) {
  switch (check?.error_kind) {
    case 'rate_limited':
      return t('GitHub temporarily limited update checks from this connection.');
    case 'timeout':
      return t('The update check timed out.');
    case 'offline':
      return t('Could not reach GitHub. Check your internet connection.');
    case 'bad_redirect':
      return t('The update check was redirected to an unexpected address.');
    case 'bad_response':
      return t('GitHub returned an incomplete answer.');
    default:
      return check?.error_message || t('Could not check for updates.');
  }
}

/**
 * Detail parts for the Launcher updates row in Launcher settings > General.
 * Never claims "up to date" when the check failed.
 */
export function updateSummaryParts({
  checking = false,
  checked = false,
  update = null,
  releases = [],
  version = '',
  check = null,
  nowMs = Date.now(),
} = {}) {
  const isChecking = checking || check?.state === 'checking';
  if (isChecking) return [t('Checking')];

  const upd = update ?? check?.update ?? null;
  let status = '';
  if (upd?.tag) {
    status = t('Version {version} is available', { version: String(upd.tag).replace(/^v/i, '') });
  } else if (check?.state === 'error') {
    status = checkErrorReason(check);
  } else if (check?.state === 'pending' && check.pending_tag) {
    status = t('Version {version} is on the way. Waiting for this system.', { version: String(check.pending_tag).replace(/^v/i, '') });
  } else if (check?.state === 'not_following') {
    status = t('You picked this version or channel yourself, so updates are not offered. Pick Latest under Versions to get them.');
  } else if (check?.state === 'up_to_date') {
    status = t('You have the latest version');
  } else if (checked) {
    status = releases?.length ? t('You have the latest version') : t('Could not reach GitHub');
  } else {
    status = version ? t('Version {version}', { version }) : '';
  }

  const ago = check?.last_checked_at ? lastCheckedText(check.last_checked_at, nowMs) : '';
  return [status, ago].filter(Boolean);
}

/**
 * Detail line for the Launcher updates row in Launcher settings > General.
 * Never claims "up to date" when the check failed.
 */
export function updateSummaryText(opts = {}) {
  return updateSummaryParts(opts).join(' · ');
}

/** Notice shown when a manual check failed or background checks have failed for more than a day. */
export function checkErrorNotice(check, { dismissedAt = 0 } = {}) {
  if (!check || check.state !== 'error' || !check.show_error) return null;
  if (dismissedAt && check.last_checked_at && dismissedAt === check.last_checked_at) return null;
  return {
    title: t('Could not check for updates'),
    reason: checkErrorReason(check),
    url: check.releases_url || RELEASES_PAGE_URL,
  };
}

/** Notice shown when the launcher binary on disk is newer than the running process. */
export function diskNewerNotice(check) {
  if (!check?.disk_newer) return null;
  return {
    title: t('A newer version is installed. Restart the launcher'),
    body: t('Your saves and settings stay as they are.'),
    actionLabel: t('Restart launcher'),
  };
}

/** What a failed update says: the reason itself, in the open, then what matters most. `error` is already in the player's language. */
export function updateErrorText(error) {
  const calm = t('Your saves were not changed. You can try again.');
  return error ? `${error} ${calm}` : calm;
}
