// Save folder and Import a save sections of the Recompia Saves tab.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { IMPORT_FACTS } from '../settings-schema.js';
import { defaultSaveDir, importResultState, saveSettingsValues } from '../saves-model.js';
import { button, confirm, errText, esc, icon, problem, textField, toast } from '../ui/index.js';

/** Static markup for the Save folder control (mounted once so typing never loses focus). */
export function saveFolderShellHtml(st) {
  const val = saveSettingsValues(st.src).save_dir;
  const holder = defaultSaveDir(st.gameDir);
  return `<div class="saves-path-row">
    ${textField('save_dir', val, holder, {
      mono: true,
      label: t('Save folder'),
      attrs: { title: val || holder },
    })}
    ${button(t('Browse'), { variant: 'sm', attrs: { 'data-act': 'save-dir-browse' } })}
    ${button(t('Open'), { variant: 'sm', icon: 'folder-open', attrs: { 'data-act': 'save-dir-open' } })}
  </div>
  <div id="saves-dir-error"></div>`;
}

/** Patches the Save folder input value/placeholder without disturbing focused editing. */
export function syncSaveFolderInput(host, st) {
  const input = host.querySelector('#save_dir');
  if (input) {
    const val = saveSettingsValues(st.src).save_dir;
    const holder = defaultSaveDir(st.gameDir);
    if (input.placeholder !== holder) input.placeholder = holder;
    if (document.activeElement !== input && input.value !== val) input.value = val;
    input.title = val || holder;
  }
  const errEl = host.querySelector('#saves-dir-error');
  if (errEl) {
    const html = st.folderError
      ? problem({ tone: 'danger', icon: 'circle-x', title: t('Save folder'), body: st.folderError, cls: 'saves-banner' })
      : '';
    if (errEl.dataset.html !== html) {
      errEl.innerHTML = html;
      errEl.dataset.html = html;
    }
  }
}

/** Renders the Import a save list (found sources, From a folder, and last import result). */
export function renderImportHtml(st) {
  const disabled = st.gameBusy || st.importing;
  const reason = st.gameBusy ? t('The game must be closed.') : st.importing ? t('One moment') : '';

  const sourceRows = (st.sources ?? []).map((s, i) => `<div class="row" data-source="${i}">
    <div class="row-text">
      <span class="row-label">${esc(s.label)}</span>
      <span class="saves-source-path selectable" title="${esc(s.path)}">${esc(s.path)}</span>
    </div>
    <div class="row-control">
      ${button(t('Import'), {
        variant: 'sm',
        icon: 'upload',
        busy: st.importing,
        disabled,
        reason,
        attrs: { 'data-act': 'import-source', 'data-arg': s.path, 'data-name': s.label },
      })}
    </div>
  </div>`).join('');

  const folderRow = `<div class="row" data-source="folder">
    <div class="row-text">
      <span class="row-label">${esc(t('From a folder'))}</span>
    </div>
    <div class="row-control">
      ${button(t('Choose a folder'), {
        variant: 'sm',
        icon: 'folder-open',
        disabled,
        reason,
        attrs: { 'data-act': 'import-folder' },
      })}
    </div>
  </div>`;

  let resultHtml = '';
  if (st.importResult) {
    const r = st.importResult;
    const isErr = r.kind === 'danger';
    resultHtml = `<div class="saves-result ${isErr ? 'danger' : 'ok'}" role="${isErr ? 'alert' : 'status'}">
      ${icon(isErr ? 'circle-x' : 'circle-check')}
      <p>${esc(r.text)}${r.path ? ` <span class="mono selectable">${esc(r.path)}</span>` : ''}</p>
    </div>`;
  }

  const busyLine = st.gameBusy
    ? `<p class="disabled-why">${esc(t('Close the game to import a save.'))}</p>`
    : '';

  return `<p class="saves-note">${esc(IMPORT_FACTS)}</p>${busyLine}
    <div class="rows saves-wrap-rows">${sourceRows}${folderRow}</div>${resultHtml}`;
}

/** Creates click handlers for save folder Browse/Open and importing saves. */
export function createFolderImportHandlers(h) {
  const { st } = h;

  async function runImport(what, source, html = '') {
    const yes = await confirm({
      title: t('Import {what}?', { what }),
      html,
      body: html ? '' : IMPORT_FACTS,
      ok: t('Import'),
      focusCancel: true,
    });
    if (!yes) return;
    st.importing = true;
    st.importResult = null;
    h.draw();
    try {
      await h.flush();
      const report = await api.importSave({ source });
      st.importResult = importResultState(report);
      toast(t('Save imported'), 'ok');
      await h.refreshBackups();
      await h.refreshPlayTimes();
    } catch (e) {
      const msg = errText(e);
      st.importResult = { kind: 'danger', text: msg, path: '' };
      toast(msg, 'error');
    } finally {
      st.importing = false;
      h.draw();
    }
  }

  return {
    async 'save-dir-browse'() {
      st.folderError = '';
      try {
        const cur = saveSettingsValues(st.src).save_dir || defaultSaveDir(st.gameDir) || null;
        const picked = await api.pickFolder({ title: t('Choose the save folder'), start: cur });
        if (!picked) return;
        await h.applySaveDir(picked);
      } catch (e) {
        const msg = errText(e);
        st.folderError = msg;
        toast(msg, 'error');
        h.draw();
      }
    },

    async 'save-dir-open'() {
      st.folderError = '';
      try {
        await h.flush();
        await api.openSaveDir();
      } catch (e) {
        const msg = errText(e);
        st.folderError = msg;
        toast(msg, 'error');
        h.draw();
      }
    },

    'import-source'(source, name) {
      return runImport(t('from {name}', { name }), source);
    },

    async 'import-folder'() {
      try {
        const picked = await api.pickFolder({ title: t('Choose a folder with the save'), start: null });
        if (!picked) return;
        await runImport(
          t('this save'),
          picked,
          `<p class="mono selectable">${esc(picked)}</p><p>${esc(IMPORT_FACTS)}</p>`,
        );
      } catch (e) {
        const msg = errText(e);
        st.importResult = { kind: 'danger', text: msg, path: '' };
        toast(msg, 'error');
        h.draw();
      }
    },
  };
}
