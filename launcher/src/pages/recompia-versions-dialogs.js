// Confirmation dialogs for Recompia Versions: Experimental opt-in, installing a newer build,
// and going back to an older build (low-risk and high-risk with mandatory acknowledgement checkbox).
// Keeps every rollback warning's meaning word-for-word from the original builds.js / testing-notice.js.
import { t } from '../i18n.js';
import { canConfirm, versionOf, warningFor } from '../builds-model.js';
import { confirm, esc, icon } from '../ui/index.js';

let dlgSeq = 0;

const SAFE_BACKUP_LINE = () =>
  t('Your saves and settings are kept, and a copy of them is made first in the rollback-backups folder next to the game, so you can put them back by hand.');

const reasonsHtml = (b) => {
  const list = b.reasons ?? [];
  if (!list.length) return '';
  return `<ul class="modal-list">${list.map((r) => `<li class="warn">${icon('triangle-alert')}<div><span>${esc(r)}</span></div></li>`).join('')}</ul>`;
};

function restoreFocus(prev) {
  if (prev && prev.isConnected && typeof prev.focus === 'function') {
    prev.focus({ preventScroll: true });
  }
}

/** Question asked when switching to the Experimental channel. Resolves true if accepted. */
export function askExperimental() {
  const html = `
    <p>${esc(t('Experimental builds test new features before they reach a stable release. Each one tests its own features, so you pick the one you want to try. They are less tested than the stable releases and can have bugs, crashes or things that stop working.'))}</p>
    <p><strong>${esc(t('By joining you are helping us test, so please tell us what you find.'))}</strong> ${esc(t('Use Launcher settings > About to report a problem, say which Experimental build you have, and attach pkp.log from the game folder, plus setup.log if Set up ran.'))}</p>
    <p>${esc(t('Each Experimental build lists what to test and its known problems in its notes. Nothing updates by itself on Experimental: you pick every build yourself. Your saves, profiles and settings are kept; if you want to be safe, copy your save folder first.'))}</p>
    <p>${esc(t('To leave, switch back to Stable and pick Latest or a version.'))}</p>`;
  return confirm({
    title: t('Try Experimental builds?'),
    html,
    ok: t('I understand, show the builds'),
    cancel: t('Cancel'),
    focusCancel: true,
  });
}

/** High-risk rollback warning: the confirm button stays disabled until the checkbox is ticked. */
function strongRollbackWarning(b, w) {
  const prev = document.activeElement;
  const titleId = `ver-dlg-${++dlgSeq}`;
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.setAttribute('aria-labelledby', titleId);
    dlg.innerHTML = `
      <div class="dlg-body">
        <h2 id="${titleId}">${esc(t('Go back to {version}?', { version: versionOf(b) }))}</h2>
        <p><strong>${esc(t('This is a long way back.'))}</strong> ${esc(t('Things from the newer version may not work in the older one, and your saves, profiles or the folder layout can end up in a state the older version does not understand.'))}</p>
        ${reasonsHtml(b)}
        <p>${esc(SAFE_BACKUP_LINE())} ${esc(t('The launcher then restarts by itself.'))}</p>
        <label class="ver-tick"><input type="checkbox" id="ver-rollback-tick" /><span>${esc(t('I understand my saves, profiles and settings may not work in the older version.'))}</span></label>
      </div>
      <div class="dlg-actions">
        <button class="btn quiet" type="button" data-answer="">${esc(t('Cancel'))}</button>
        <button class="btn danger" type="button" data-answer="ok" disabled>${esc(w.ok)}</button>
      </div>`;
    document.body.appendChild(dlg);
    const tick = dlg.querySelector('#ver-rollback-tick');
    const go = dlg.querySelector('[data-answer="ok"]');
    tick.addEventListener('change', () => {
      go.disabled = !canConfirm(w, tick.checked);
    });
    dlg.addEventListener('click', (e) => {
      const a = e.target.closest('[data-answer]');
      if (a && !a.disabled) dlg.close(a.dataset.answer);
      else if (e.target === dlg) dlg.close('');
    });
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok' && canConfirm(w, tick.checked);
      dlg.remove();
      restoreFocus(prev);
      resolve(ok);
    });
    dlg.showModal();
    dlg.querySelector('[data-answer=""]')?.focus();
  });
}

/**
 * Confirmation before installing `b`.
 * Resolves `{ accepted: boolean }` to proceed, or `null` if cancelled.
 * Older builds always get low or high rollback warnings; newer builds get a plain install confirmation.
 */
export async function confirmVersionInstall(b) {
  const w = warningFor(b);
  if (w.kind === 'high') {
    return (await strongRollbackWarning(b, w)) ? { accepted: true } : null;
  }
  if (w.kind === 'low') {
    const yes = await confirm({
      title: t('Go back to {version}?', { version: versionOf(b) }),
      html: `<p>${esc(t('The game and launcher files are replaced by the ones of this older build.'))} ${esc(SAFE_BACKUP_LINE())} ${esc(t('The launcher then restarts by itself.'))}</p>${reasonsHtml(b)}`,
      ok: w.ok,
      danger: true,
      focusCancel: true,
    });
    return yes ? { accepted: true } : null;
  }
  const yes = await confirm({
    title: t('Install {version}?', { version: versionOf(b) }),
    html: `<p>${esc(t('The launcher downloads this version, installs it and restarts. Your saves and settings are kept.'))}</p>`,
    ok: t('Install'),
  });
  return yes ? { accepted: false } : null;
}
