// Recompia Repair sub-page (from Settings > Files): 3-step inline flow (Choose -> Review every file -> Result) + Undo.
// Preserves all guarantees and group selection logic from repair-model.js and repair.rs.
import '../style/settings.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { gamePhase } from '../action.js';
import { ALL_GROUP_IDS, GAME_GROUPS, canReview, groupLabels, groupsPayload } from '../repair-model.js';
import { store } from '../store.js';
import { button, confirm, errText, esc, icon, metaJoin, problem, toast } from '../ui/index.js';

const CHOICES = [
  {
    id: 'game_settings',
    label: t('Reset game settings'),
    note: t('Graphics, performance, network and timing choices (pkp.ini) go back to the defaults. Your game files, profile and shader folders are kept.'),
  },
  {
    id: 'controls',
    label: t('Reset controls'),
    note: t('The game makes its default key and pad bindings again the next time it starts.'),
  },
  {
    id: 'launcher_prefs',
    label: t('Reset launcher settings'),
    note: t('Launcher options go back to the defaults. The game folder, the game files folder and the update channel are kept.'),
  },
  {
    id: 'caches',
    label: t('Clear caches'),
    note: t('Cache files the game builds again. The first start afterwards may stutter once. Your shaders are not touched.'),
  },
  {
    id: 'leftovers',
    label: t('Remove old copies'),
    note: t('Old versions of the game runtime and the launcher that updates set aside. The current ones stay.'),
  },
];

const formatSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);

const cssEsc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

function isBusy(s) {
  const phase = gamePhase(s?.game);
  const gameBusy = phase === 'starting' || phase === 'running' || phase === 'finishing';
  return {
    busy: gameBusy || !!s?.update || !!s?.task || !!s?.starting,
    reason: gameBusy ? t('The game is running.') : s?.update ? t('Updating') : s?.task?.label || (s?.starting ? t('One moment') : ''),
  };
}

function clearLauncherLocalPrefs() {
  try {
    localStorage.removeItem('theme');
    localStorage.removeItem('userTheme');
    localStorage.removeItem('pkp.linkplay');
    localStorage.removeItem('language');
  } catch { /* storage unavailable */ }
}

export async function render(host, ctx) {
  let repairBackup = await api.repairLast().catch(() => null);
  let step = 'choose';   // 'choose' | 'review' | 'result'
  const selectedActions = new Set();
  const selectedGroups = new Set(ALL_GROUP_IDS);
  let plan = null;
  let report = null;
  let launcherReset = false;
  let undoLines = null;
  let errorMsg = '';
  let infoMsg = '';
  let working = false;
  let showGroupWarn = false;

  host.innerHTML = '<div class="one repair-page"><div id="repair-body"></div></div>';
  const body = host.querySelector('#repair-body');

  function choiceListHtml(busy) {
    const gameOn = selectedActions.has('game_settings');
    return `<div class="rows repair-list">
      ${CHOICES.map((c) => {
        const on = selectedActions.has(c.id);
        const groupsBlock = c.id === 'game_settings' && gameOn
          ? `<div class="repair-groups" id="repair-groups">
              <p class="row-detail">${esc(t('Choose which settings go back to the defaults. Everything is ticked; untick what you want to keep.'))}</p>
              <div class="rows">
                ${GAME_GROUPS.map((g) => {
                  const gon = selectedGroups.has(g.id);
                  return `<label class="row repair-choice">
                    <input type="checkbox" class="sr-only" name="group" value="${esc(g.id)}"${gon ? ' checked' : ''}${busy ? ' disabled' : ''} />
                    <span class="chk" aria-hidden="true">${gon ? icon('check') : ''}</span>
                    <div class="row-text">
                      <span class="row-label">${esc(g.label)}</span>
                      <small class="row-detail">${esc(g.note)}</small>
                    </div>
                  </label>`;
                }).join('')}
              </div>
              ${showGroupWarn ? `<p class="repair-warn" role="alert">${esc(t('Tick at least one group, or untick Reset game settings.'))}</p>` : ''}
            </div>`
          : '';
        return `<div class="repair-item">
          <label class="row repair-choice">
            <input type="checkbox" class="sr-only" name="repair" value="${esc(c.id)}"${on ? ' checked' : ''}${busy ? ' disabled' : ''}${c.id === 'game_settings' ? ` aria-controls="repair-groups" aria-expanded="${gameOn}"` : ''} />
            <span class="chk" aria-hidden="true">${on ? icon('check') : ''}</span>
            <div class="row-text">
              <span class="row-label">${esc(c.label)}</span>
              <small class="row-detail">${esc(c.note)}</small>
            </div>
          </label>
          ${groupsBlock}
        </div>`;
      }).join('')}
    </div>`;
  }

  function undoButtonHtml(busy, reason) {
    const canUndo = !!repairBackup && !busy && !working;
    const why = busy ? reason : !repairBackup ? t('No repair backup available yet.') : '';
    return button(t('Undo last repair'), {
      icon: 'rotate-ccw',
      disabled: !canUndo,
      reason: why,
      attrs: { 'data-repair': 'undo' },
    });
  }

  function renderChoose(busy, reason) {
    const actions = CHOICES.map((c) => c.id).filter((id) => selectedActions.has(id));
    const groups = ALL_GROUP_IDS.filter((id) => selectedGroups.has(id));
    const reviewReady = canReview(actions, groups);
    const reviewWhy = busy
      ? reason
      : !actions.length
        ? t('Pick at least one thing to fix')
        : !reviewReady
          ? t('Tick at least one group, or untick Reset game settings.')
          : '';

    return `<section>
      <p class="repair-lead">${esc(t('Pick what to fix. Nothing changes until you have seen the list of files on the next step. Your saves, profiles, shaders and game files are never touched.'))}</p>
      ${busy ? problem({ tone: 'warn', body: reason }) : ''}
      ${errorMsg ? problem({ tone: 'danger', icon: 'circle-x', body: errorMsg }) : ''}
      ${infoMsg ? problem({ tone: 'info', body: infoMsg }) : ''}
      ${undoLines ? problem({ tone: 'ok', title: t('Undo last repair'), bodyHtml: `<p class="problem-body">${metaJoin(undoLines)}</p>` }) : ''}
      ${choiceListHtml(busy || working)}
      <div class="acts">
        ${button(t('Review'), {
          variant: 'primary',
          icon: 'chevron-right',
          busy: working,
          disabled: busy || working || !actions.length,
          reason: reviewWhy,
          attrs: { 'data-repair': 'review' },
        })}
        ${undoButtonHtml(busy, reason)}
      </div>
      ${reviewWhy && !busy ? `<p class="disabled-why">${esc(reviewWhy)}</p>` : ''}
      ${repairBackup ? `<p class="row-detail repair-backup-note">${esc(t('Puts back {files}', { files: repairBackup.files.join(', ') }))}</p>` : ''}
    </section>`;
  }

  function renderReview(busy, reason) {
    const changes = plan?.changes ?? [];
    const keeps = changes.some((c) => c.backup);
    return `<section>
      <h3>${esc(t('Check before changing'))}</h3>
      <p class="repair-lead">${esc(t('These files will change:'))}</p>
      ${busy ? problem({ tone: 'warn', body: reason }) : ''}
      ${errorMsg ? problem({ tone: 'danger', icon: 'circle-x', body: errorMsg }) : ''}
      <ul class="rows repair-review">
        ${changes.map((c) => {
          const detail = c.what === 'remove'
            ? t('removed')
            : c.groups?.length
              ? t('{groups} back to defaults, the other settings stay', { groups: groupLabels(c.groups) })
              : t('back to defaults');
          return `<li class="row repair-file">
            <span class="repair-file-ic">${icon(c.what === 'remove' ? 'trash-2' : 'rotate-ccw')}</span>
            <div class="row-text">
              <span class="row-label mono selectable">${esc(c.file)}</span>
              <small class="row-detail">${esc(detail)}, ${esc(formatSize(c.bytes))}${c.backup ? esc(t(', a copy is kept')) : ''}</small>
            </div>
          </li>`;
        }).join('')}
      </ul>
      <p class="row-detail repair-backup-note">
        ${keeps ? `${esc(t('A copy of the settings files is kept, so Undo last repair puts them back.'))} ` : ''}${esc(t('Caches and old copies are not copied: the game builds the caches again, and old copies are not needed.'))}
      </p>
      <div class="acts">
        ${button(t('Repair now'), {
          variant: 'primary',
          icon: 'wrench',
          busy: working,
          disabled: busy || working,
          reason,
          attrs: { 'data-repair': 'apply' },
        })}
        ${button(t('Back'), { disabled: working, attrs: { 'data-repair': 'edit' } })}
      </div>
    </section>`;
  }

  function renderResult(busy, reason) {
    const done = report?.done ?? [];
    const heading = done.length > 1
      ? t('Repaired: {count} changes', { count: done.length })
      : t('Repaired');
    return `<section>
      ${problem({
        tone: 'ok',
        title: heading,
        headingTag: 'h3',
        bodyHtml: done.length ? `<ul class="repair-done">${done.map((line) => `<li>${esc(fromBackend(line))}</li>`).join('')}</ul>` : '',
      })}
      ${launcherReset ? problem({ tone: 'info', body: t('Reload the launcher (close and open it) to use the restored launcher settings') }) : ''}
      ${errorMsg ? problem({ tone: 'danger', icon: 'circle-x', body: errorMsg }) : ''}
      ${repairBackup ? `<p class="row-detail repair-backup-note">${esc(t('Puts back {files}', { files: repairBackup.files.join(', ') }))}</p>` : ''}
      <div class="acts">
        ${launcherReset ? button(t('Reload'), { variant: 'primary', icon: 'refresh-cw', attrs: { 'data-repair': 'reload' } }) : ''}
        ${button(t('Back'), { variant: launcherReset ? '' : 'primary', attrs: { 'data-repair': 'done' } })}
        ${repairBackup ? undoButtonHtml(busy, reason) : ''}
        ${button(t('Repair and reset'), { attrs: { 'data-repair': 'again' } })}
      </div>
    </section>`;
  }

  function draw() {
    const { busy, reason } = isBusy(ctx.state ?? store.state);
    const active = document.activeElement;
    let focusSel = null;
    if (active && body.contains(active)) {
      if (active.name && active.value) focusSel = `input[name="${cssEsc(active.name)}"][value="${cssEsc(active.value)}"]`;
      else if (active.dataset?.repair) focusSel = `[data-repair="${cssEsc(active.dataset.repair)}"]`;
    }

    const html = step === 'review'
      ? renderReview(busy, reason)
      : step === 'result'
        ? renderResult(busy, reason)
        : renderChoose(busy, reason);

    if (body.dataset.html !== html) {
      body.innerHTML = html;
      body.dataset.html = html;
      if (focusSel) body.querySelector(focusSel)?.focus({ preventScroll: true });
    }
  }

  function currentPayload() {
    const actions = CHOICES.map((c) => c.id).filter((id) => selectedActions.has(id));
    const checkedGroups = ALL_GROUP_IDS.filter((id) => selectedGroups.has(id));
    return {
      actions,
      checkedGroups,
      groups: actions.includes('game_settings') ? groupsPayload(checkedGroups) : null,
    };
  }

  async function doReview() {
    errorMsg = '';
    infoMsg = '';
    undoLines = null;
    const { actions, checkedGroups, groups } = currentPayload();
    if (!actions.length) {
      errorMsg = t('Pick at least one thing to fix');
      draw();
      return;
    }
    if (!canReview(actions, checkedGroups)) {
      showGroupWarn = true;
      draw();
      return;
    }
    working = true;
    draw();
    try {
      const nextPlan = await api.repairPlan({ actions, groups });
      if (!nextPlan?.changes?.length) {
        infoMsg = t('Nothing needed changing');
        toast(infoMsg, 'ok');
      } else {
        plan = nextPlan;
        step = 'review';
      }
    } catch (e) {
      errorMsg = errText(e);
      toast(errorMsg, 'error');
    } finally {
      working = false;
      draw();
    }
  }

  async function doApply() {
    errorMsg = '';
    const { actions, groups } = currentPayload();
    working = true;
    draw();
    try {
      report = await api.repairApply({ actions, groups });
      launcherReset = actions.includes('launcher_prefs');
      if (launcherReset) clearLauncherLocalPrefs();
      repairBackup = await api.repairLast().catch(() => null);
      await store.refresh().catch(() => {});
      const msg = (report?.done?.length ?? 0) > 1
        ? t('Repaired: {count} changes', { count: report.done.length })
        : fromBackend(report?.done?.[0]) || t('Repaired');
      toast(msg, 'ok');
      step = 'result';
    } catch (e) {
      errorMsg = errText(e);
      toast(errorMsg, 'error');
    } finally {
      working = false;
      draw();
    }
  }

  async function doUndo() {
    if (!repairBackup) return;
    const files = (repairBackup.files ?? []).join(', ');
    const yes = await confirm({
      title: t('Undo last repair'),
      body: (repairBackup.files ?? []).length > 1
        ? t('This puts back {files} as they were before the repair.', { files })
        : t('This puts back {files} as it was before the repair.', { files: files || t('the files') }),
      ok: t('Undo'),
    });
    if (!yes) return;
    errorMsg = '';
    infoMsg = '';
    working = true;
    draw();
    try {
      const res = await api.repairUndo();
      repairBackup = await api.repairLast().catch(() => null);
      await store.refresh().catch(() => {});
      undoLines = (res?.done ?? []).map(fromBackend);
      toast(
        res.done.length === 1 ? t('Put back: 1 file') : t('Put back: {count} files', { count: res.done.length }),
        'ok',
      );
      toast(t('Reload the launcher (close and open it) to use the restored launcher settings'), 'ok');
      step = 'choose';
      plan = null;
      report = null;
    } catch (e) {
      errorMsg = errText(e);
      toast(errorMsg, 'error');
    } finally {
      working = false;
      draw();
    }
  }

  const onChange = (e) => {
    const el = e.target;
    if (el.name === 'repair') {
      if (el.checked) selectedActions.add(el.value);
      else selectedActions.delete(el.value);
      showGroupWarn = false;
      errorMsg = '';
      infoMsg = '';
      draw();
    } else if (el.name === 'group') {
      if (el.checked) selectedGroups.add(el.value);
      else selectedGroups.delete(el.value);
      showGroupWarn = false;
      draw();
    }
  };

  const onClick = (e) => {
    const btn = e.target.closest('[data-repair]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.repair) {
      case 'review': doReview(); break;
      case 'edit': step = 'choose'; errorMsg = ''; draw(); break;
      case 'apply': doApply(); break;
      case 'undo': doUndo(); break;
      case 'done': ctx.back(); break;
      case 'again':
        step = 'choose';
        plan = null;
        report = null;
        errorMsg = '';
        infoMsg = '';
        draw();
        break;
      case 'reload':
        location.reload?.();
        break;
    }
  };

  body.addEventListener('change', onChange);
  body.addEventListener('click', onClick);
  ctx.on(() => draw());
  draw();

  return () => {
    body.removeEventListener('change', onChange);
    body.removeEventListener('click', onClick);
  };
}
