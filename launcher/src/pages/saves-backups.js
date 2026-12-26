// Backups section of the Recompia Saves tab: automatic schedule, keep count, back up now, list, restore, open folder.
import { api } from '../api.js';
import { fromBackend } from '../backend-text.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import { FIELDS } from '../settings-schema.js';
import {
  backupDetailText, backupEntryParts, backupSummaryText, formatWhen, saveSettingsValues,
} from '../saves-model.js';
import { button, confirm, errText, esc, metaJoin, problem, row, select, toast } from '../ui/index.js';

function errorHtml(msg) {
  if (!msg) return '';
  return problem({ tone: 'danger', icon: 'circle-x', title: t('Backups'), body: msg, cls: 'saves-banner' });
}

/** Renders backup settings controls (interval and keep count). */
export function renderBackupSettingsHtml(st) {
  const vals = saveSettingsValues(st.src);
  const minutesOpts = FIELDS.backup_minutes.options;
  const keepOpts = FIELDS.backup_keep.options;
  const rows = [
    row(t('Back up automatically'), select('backup_minutes', minutesOpts, vals.backup_minutes, { label: t('Back up automatically') }), {
      id: 'row-backup-minutes',
    }),
  ];
  if (vals.backup_minutes !== '0') {
    rows.push(
      row(t('Backups to keep'), select('backup_keep', keepOpts, vals.backup_keep, { label: t('Backups to keep') }), {
        id: 'row-backup-keep',
      }),
    );
  }
  return `<div class="rows saves-wrap-rows">${rows.join('')}</div>`;
}

/** Renders backup summary, Back up now / Open folder actions, and the full list of backups with Restore. */
export function renderBackupListHtml(st) {
  const summary = backupSummaryText(st.backups);
  const detail = backupDetailText(st.backups);
  const list = st.backupList ?? [];
  const restoreDisabled = st.gameBusy || st.restoring;
  const restoreReason = st.gameBusy ? t('The game must be closed.') : st.restoring ? t('One moment') : '';

  const summaryRow = `<div class="row">
    <div class="row-text">
      <span class="row-label num">${esc(summary)}</span>
      ${detail ? `<small class="row-detail num">${esc(detail)}</small>` : ''}
    </div>
    <div class="row-control saves-row-actions">
      ${button(t('Back up now'), {
        variant: 'sm',
        icon: 'save',
        busy: st.backingUp,
        disabled: st.backingUp || st.restoring,
        reason: st.backingUp || st.restoring ? t('One moment') : '',
        attrs: { 'data-act': 'backup-now' },
      })}
      ${button(t('Open folder'), {
        variant: 'sm',
        icon: 'folder-open',
        attrs: { 'data-act': 'backup-open' },
      })}
    </div>
  </div>`;

  const entriesHtml = list.length
    ? list.map((e) => `<div class="row" data-backup="${esc(e.name)}">
        <div class="row-text">
          <span class="row-label num">${esc(formatWhen(e.created))}</span>
          <small class="row-detail num">${metaJoin(backupEntryParts(e))}</small>
        </div>
        <div class="row-control">
          ${button(t('Restore'), {
            variant: 'sm',
            icon: 'rotate-ccw',
            disabled: restoreDisabled,
            reason: restoreReason,
            attrs: { 'data-act': 'backup-restore', 'data-arg': e.name },
          })}
        </div>
      </div>`).join('')
    : `<p class="saves-empty">${esc(t('There are no backups yet'))}</p>`;

  const busyLine = st.gameBusy && list.length
    ? `<p class="disabled-why">${esc(t('Close the game to restore a backup.'))}</p>`
    : '';

  const errMsg = st.backupError || fromBackend(st.backups?.last_error || '');
  return `${errorHtml(errMsg)}${busyLine}<div class="rows saves-wrap-rows">${summaryRow}${entriesHtml}</div>`;
}

/** Creates click handlers for backup-now, backup-restore, and backup-open. */
export function createBackupHandlers(h) {
  const { st } = h;

  return {
    async 'backup-now'() {
      st.backingUp = true;
      st.backupError = '';
      h.draw();
      try {
        await h.flush();
        const r = await api.backupNow();
        if (r.result === 'made') {
          toast(t('Backup made'), 'ok');
          store.notifyActivity?.({ kind: 'backup', gameId: 'recompia', tone: 'ok', title: t('Backup made') });
        } else if (r.result === 'unchanged') toast(t('Nothing has changed since the last backup'), 'ok');
        else toast(t('There is no save to back up yet'), 'ok');
        await h.refreshBackups();
      } catch (e) {
        const msg = errText(e);
        st.backupError = msg;
        toast(msg, 'error');
      } finally {
        st.backingUp = false;
        h.draw();
      }
    },

    async 'backup-restore'(name) {
      const entry = (st.backupList ?? []).find((x) => x.name === name);
      if (!entry) return;
      const yes = await confirm({
        title: t('Restore this backup?'),
        html: `<p>${esc(t('Your save goes back to {when}. Anything you did in the game after that moment is gone from the save, but it is copied first as "Before a restore", so you can come back to it.', { when: '\u0001' })).replace('\u0001', `<strong>${esc(formatWhen(entry.created))}</strong>`)}</p><p>${esc(t('The game must be closed.'))}</p>`,
        ok: t('Restore'),
        danger: true,
        focusCancel: true,
      });
      if (!yes) return;
      st.restoring = true;
      st.backupError = '';
      h.draw();
      try {
        await h.flush();
        await api.backupRestore({ name });
        toast(t('Save restored'), 'ok');
        await h.refreshBackups();
        await h.refreshPlayTimes();
      } catch (e) {
        const msg = errText(e);
        st.backupError = msg;
        toast(msg, 'error');
      } finally {
        st.restoring = false;
        h.draw();
      }
    },

    async 'backup-open'() {
      st.backupError = '';
      try {
        await api.openBackupDir();
      } catch (e) {
        const msg = errText(e);
        st.backupError = msg;
        toast(msg, 'error');
        h.draw();
      }
    },
  };
}
