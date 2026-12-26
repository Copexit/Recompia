// Pure logic for detecting when a setup step seems stuck (Node-runnable: no DOM or Tauri imports).
// Limits are per phase and generous (linking on slow PCs can be silent for a long time).
// Nothing is ever stopped automatically; the wording always says "seems".
import { t } from './i18n.js';

const MIN = 60_000;

/**
 * Generous base silence limits per setup phase (when CPU usage is unknown).
 * Known reports: 10% (verify/lift start), 22% (lift), and 95% ("Linking pkp.exe", link).
 */
export const PHASE_LIMITS_MS = {
  check: 5 * MIN,
  tools: 5 * MIN,
  verify: 5 * MIN,
  finish: 5 * MIN,
  extract: 10 * MIN,
  recheck: 10 * MIN,
  linkdata: 10 * MIN,
  lift: 15 * MIN,
  'coop-lift': 15 * MIN,
  compile: 10 * MIN,
  'coop-compile': 10 * MIN,
  translate: 10 * MIN,
  link: 20 * MIN,
  'coop-link': 20 * MIN,
  warmup: 6 * MIN,
  'crest-prepare': 20 * MIN,
  default: 15 * MIN,
};

/**
 * Computes the silence limit (ms) for `phase`.
 * - If the child process stopped using CPU (`cpuActive === false`), we still wait generously (half the base, at least 3 min).
 * - If the child process is still actively using CPU (`cpuActive === true`), we double the base limit so slow PCs are not flagged early.
 * - Gentle mode (idle priority) multiplies the limit by 1.5.
 */
export function limitMsFor(phase = '', { cpuActive = null, gentle = false } = {}) {
  const base = PHASE_LIMITS_MS[phase] ?? PHASE_LIMITS_MS.default;
  let limit = base;
  if (cpuActive === false) limit = Math.max(3 * MIN, Math.round(base * 0.5));
  else if (cpuActive === true) limit = Math.round(base * 2);
  if (gentle) limit = Math.round(limit * 1.5);
  return limit;
}

/** Human-readable elapsed silence duration ("12 minutes", "1 hour 5 minutes"). */
export function formatSilentDuration(ms) {
  const totalMin = Math.max(1, Math.floor(ms / MIN));
  if (totalMin < 60) {
    return totalMin === 1 ? t('1 minute') : t('{n} minutes', { n: totalMin });
  }
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (!m) return h === 1 ? t('1 hour') : t('{h} hours', { h });
  return t('{h} h {m} min', { h, m });
}

/** Formats a local wall-clock time (e.g. "14:25") from an epoch timestamp in ms. */
export function formatSinceTime(epochMs) {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(epochMs));
  } catch {
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

/**
 * Tracks the last progress change of a running setup and decides whether it seems stuck.
 * Prefers the backend's `lastChangeMs` when supplied so navigating away and returning keeps the real timestamp.
 */
export function createStuckTracker() {
  let key = '';
  let localSinceMs = 0;

  function reset() {
    key = '';
    localSinceMs = 0;
  }

  function evaluate(progress, { now = Date.now(), lastChangeMs = null, cpuActive = null, gentle = false } = {}) {
    if (!progress || progress.state !== 'running') {
      reset();
      return { stuck: false, sinceMs: 0, elapsedMs: 0, limitMs: 0, cpuActive: null };
    }
    const nextKey = `${progress.phase ?? ''}|${progress.done ?? 0}|${progress.total ?? 0}|${progress.message ?? ''}`;
    if (nextKey !== key || !localSinceMs) {
      key = nextKey;
      localSinceMs = now;
    }
    const sinceMs = Number.isFinite(lastChangeMs) && lastChangeMs > 0 ? lastChangeMs : localSinceMs;
    const elapsedMs = Math.max(0, now - sinceMs);
    const limitMs = limitMsFor(progress.phase, { cpuActive, gentle });
    if (elapsedMs < limitMs) {
      return { stuck: false, sinceMs, elapsedMs, limitMs, cpuActive };
    }

    const sinceText = formatSinceTime(sinceMs);
    const durationText = formatSilentDuration(elapsedMs);
    const lines = [
      sinceText
        ? t('No progress since {time} ({duration} ago).', { time: sinceText, duration: durationText })
        : t('No progress for {duration}.', { duration: durationText }),
    ];
    if (cpuActive === false) {
      lines.push(t('The setup process is no longer using the processor.'));
    } else if (cpuActive === true) {
      lines.push(t('The setup process is still using the processor, so it may still finish on a slower PC.'));
    }
    lines.push(t('Nothing is stopped automatically. Finished work is kept.'));

    return {
      stuck: true,
      sinceMs,
      elapsedMs,
      limitMs,
      phase: progress.phase || '',
      cpuActive,
      title: t('This step seems stuck'),
      body: lines.join(' '),
    };
  }

  return { reset, evaluate };
}
