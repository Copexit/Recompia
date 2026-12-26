// Pure logic for the Recompia Saves tab and Save Editor sub-page. No DOM, no Tauri: Node tests run this directly.
import { language, t } from './i18n.js';
import { gamePhase } from './action.js';
import { playTimeLine } from './play-time-model.js';
import { FIELDS, readField, writeField } from './settings-schema.js';

export const BACKUP_KINDS = {
  auto: () => t('Automatic'),
  exit: () => t('When the game closed'),
  manual: () => t('Back up now'),
  'before-restore': () => t('Before a restore'),
  'before-edit': () => t('Before a save edit'),
};

export const backupKindLabel = (kind) => BACKUP_KINDS[kind]?.() ?? String(kind ?? '');

export const formatBytes = (b) => {
  const n = Math.max(0, Number(b) || 0);
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
};

export const formatWhen = (iso, lang = language) => {
  const d = new Date(iso ?? '');
  return Number.isNaN(+d) ? String(iso ?? '') : d.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
};

/** Short count text for the Backups summary row. */
export function backupSummaryText(status) {
  if (!status) return t('Checking');
  return status.count
    ? (status.count === 1 ? t('1 backup') : t('{count} backups', { count: status.count }))
    : t('None yet');
}

/** Total size and newest timestamp line, or '' when there are no backups. */
export function backupDetailText(status, lang = language) {
  return status?.count
    ? t('Together {size}. The newest is from {when}.', { size: formatBytes(status.bytes), when: formatWhen(status.last?.created, lang) })
    : '';
}

/** Detail parts for a single backup row: reason, size, and profile name if recorded. */
export function backupEntryParts(entry) {
  if (!entry) return [];
  return [backupKindLabel(entry.kind), formatBytes(entry.bytes), entry.profile || ''].filter(Boolean);
}

/** Detail line for a single backup row: reason, size, and profile name if recorded. */
export function backupEntryMeta(entry) {
  return backupEntryParts(entry).join(' · ');
}

/** Subtitle parts for a profile row: active badge + play time if known. */
export function profileDetailParts(profile, activeId, playTimes) {
  if (!profile) return [];
  const on = profile.id === activeId;
  return [on ? t('Playing') : '', playTimeLine(playTimes, profile.id)].filter(Boolean);
}

/** Subtitle line for a profile row: active badge + play time if known. */
export function profileDetailLine(profile, activeId, playTimes) {
  return profileDetailParts(profile, activeId, playTimes).join(' · ');
}

/** Active profile's display name, or '' when profiles are not loaded yet. */
export function activeProfileName(profilesStore) {
  const list = profilesStore?.profiles ?? [];
  const active = list.find((p) => p.id === profilesStore?.active) ?? list[0];
  return active?.name || '';
}

/** True while Recompia is starting, running, or finishing (so saves/profiles must not be modified). */
export function isGameBusy(state) {
  const phase = gamePhase(state?.game);
  return phase === 'starting' || phase === 'running' || phase === 'finishing';
}

/** True when automatic or on-close save backups are enabled. */
export function backupsEnabled(status) {
  return Boolean(status?.settings?.minutes > 0 || status?.settings?.on_exit);
}

/** Label for Overview's "Last backup" At a glance row. */
export function overviewBackupLabel(status, formatDateFn) {
  if (status?.last?.created) return formatDateFn(status.last.created);
  return backupsEnabled(status) ? t('Copies on close') : t('None, turn on');
}

/** Reads the three save-related pkp.ini settings from a settings-schema source. */
export function saveSettingsValues(src) {
  if (!src) return { save_dir: '', backup_minutes: 'exit', backup_keep: '10' };
  return {
    save_dir: readField(FIELDS.save_dir, src),
    backup_minutes: readField(FIELDS.backup_minutes, src),
    backup_keep: readField(FIELDS.backup_keep, src),
  };
}

/** Produces write_settings edits for one save setting field ('save_dir' | 'backup_minutes' | 'backup_keep'). */
export function saveSettingEdits(fieldId, value, src) {
  const field = FIELDS[fieldId];
  if (!field || !src) return [];
  return writeField(field, value, src);
}

export const defaultSaveDir = (gameDir) => (gameDir ? `${gameDir}/save` : 'save');

export const normalizeSaveDirInput = (value) => String(value ?? '').trim().replaceAll('\\', '/');

/** Returns confirmation details when a chosen save folder does not exist or holds no save yet, else null. */
export function saveDirWarning(check) {
  if (!check || (check.exists && check.has_save)) return null;
  if (!check.exists) {
    return {
      kind: 'missing',
      title: t('This folder does not exist'),
      body: t('The folder {path} does not exist yet. Your current saves are not moved; the game will start fresh there until you copy a save into it.', { path: check.path }),
    };
  }
  return {
    kind: 'no_save',
    title: t('No save in this folder'),
    body: t('The folder {path} holds no game save yet. Your current saves are not moved; the game will start fresh there until you copy a save into it.', { path: check.path }),
  };
}

/** Formats an import_save result into a display note object. */
export function importResultState(report) {
  if (!report) return null;
  return report.backup
    ? { kind: 'ok', text: t('Imported {count} files. Your previous save is kept in', { count: report.files }), path: report.backup }
    : { kind: 'ok', text: t('Imported {count} files. There was no previous save.', { count: report.files }), path: '' };
}

// PokoHex localized status strings (from launcher/pokohex/launcher.patch EditorText)
export const POKOHEX_UNSAVED_TEXTS = new Set([
  'Unsaved changes',
  '未保存の変更',
  'Ungespeicherte Änderungen',
  'Cambios sin guardar',
  'Modifications non enregistrées',
  'Modifiche non salvate',
  '저장하지 않은 변경 사항',
  '未保存的更改',
  '未儲存的變更',
]);

export const POKOHEX_CLEAN_TEXTS = new Set([
  'No pending changes',
  '未保存の変更はありません',
  'Keine ausstehenden Änderungen',
  'No hay cambios pendientes',
  'Aucune modification en attente',
  'Nessuna modifica in sospeso',
  '저장할 변경 사항 없음',
  '没有待处理的更改',
  '沒有待處理的變更',
]);

/** Distinguishes a real PokoHex bundle from Vite dev's SPA index.html fallback. */
export const isPokoHexHtml = (html) => typeof html === 'string' && /pokohex|blazor/i.test(html);

/** Derives save editor toolbar state from PokoHex frame signals. */
export function parseEditorFrameState({ dirtyFlag = null, statusText = '', writeDisabled = true, busy = false } = {}) {
  const trimmed = String(statusText ?? '').trim();
  const statusDirty = POKOHEX_UNSAVED_TEXTS.has(trimmed);
  const statusClean = POKOHEX_CLEAN_TEXTS.has(trimmed);
  const dirty = dirtyFlag !== null ? Boolean(dirtyFlag) : statusDirty;
  const loaded = statusDirty || statusClean || (!writeDisabled && !busy);
  return { loaded, dirty, busy: Boolean(busy) };
}

/** Preparation progress bar percentage (0..100), or null when indeterminate. */
export function preparePercent(progress) {
  if (!progress?.total) return null;
  return Math.max(0, Math.min(100, Math.round((100 * (Number(progress.done) || 0)) / progress.total)));
}
