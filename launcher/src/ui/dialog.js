// Native <dialog> modals: only for irreversible confirmations (or preflight checks).
// Restores focus to the triggering control on close.
import { t } from '../i18n.js';
import { esc } from './icons.js';

let dlgSeq = 0;

function restoreFocus(prev) {
  if (prev && prev.isConnected && typeof prev.focus === 'function') {
    prev.focus({ preventScroll: true });
  }
}

export function confirm(opts = {}) {
  const {
    title = '',
    body = '',
    html = '',
    ok = t('OK'),
    cancel = t('Cancel'),
    extra = null,
    danger = false,
    alert = false,
    focusCancel = false,
    onAct = null,
  } = opts;
  const prev = document.activeElement;
  const titleId = `dlg-title-${++dlgSeq}`;
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.setAttribute('aria-labelledby', titleId);
    dlg.innerHTML = `
      <div class="dlg-body">
        <h2 id="${titleId}">${esc(title)}</h2>
        ${html || (body ? `<p>${esc(body)}</p>` : '')}
      </div>
      <div class="dlg-actions">
        ${alert ? '' : `<button class="btn quiet" type="button" data-answer="">${esc(cancel)}</button>`}
        ${extra?.label ? `<button class="btn" type="button" data-answer="extra">${esc(extra.label)}</button>` : ''}
        <button class="btn ${danger ? 'danger' : 'primary'}" type="button" data-answer="ok">${esc(ok)}</button>
      </div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      const val = dlg.returnValue;
      dlg.remove();
      restoreFocus(prev);
      if (val === 'extra') extra?.onClick?.();
      resolve(val === 'ok');
    });
    dlg.addEventListener('click', (e) => {
      const answer = e.target.closest('[data-answer]')?.dataset.answer;
      if (answer !== undefined) dlg.close(answer);
      else if (onAct && e.target.closest('[data-act]')) onAct(e.target.closest('[data-act]'));
      else if (e.target === dlg) dlg.close('');
    });
    dlg.showModal();
    dlg.querySelector((danger || focusCancel) && !alert ? '[data-answer=""]' : '[data-answer="ok"]')?.focus();
  });
}

export function askText(opts = {}) {
  const {
    title = '',
    body = '',
    label = '',
    value = '',
    ok = t('OK'),
    max = 24,
    required = false,
    requiredReason = '',
  } = opts;
  const prev = document.activeElement;
  const titleId = `dlg-title-${++dlgSeq}`;
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.setAttribute('aria-labelledby', titleId);
    dlg.innerHTML = `
      <form method="dialog">
        <div class="dlg-body">
          <h2 id="${titleId}">${esc(title)}</h2>
          ${body ? `<p>${esc(body)}</p>` : ''}
          <input class="field" id="ask-text" type="text" maxlength="${max}" value="${esc(value)}" aria-label="${esc(label || title)}" autocomplete="off" spellcheck="false" />
        </div>
        <div class="dlg-actions">
          <button class="btn quiet" type="button" data-answer="">${esc(t('Cancel'))}</button>
          <button class="btn primary" type="submit" value="ok" data-answer="ok">${esc(ok)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const input = dlg.querySelector('#ask-text');
    const okBtn = dlg.querySelector('[data-answer="ok"]');
    const syncOk = () => {
      if (!required || !okBtn) return;
      const empty = !input.value.trim();
      okBtn.disabled = empty;
      if (empty && requiredReason) {
        okBtn.title = requiredReason;
        okBtn.setAttribute('aria-description', requiredReason);
      } else {
        okBtn.removeAttribute('title');
        okBtn.removeAttribute('aria-description');
      }
    };
    input.addEventListener('input', syncOk);
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (required && !input.value.trim()) {
        syncOk();
        input.focus();
        return;
      }
      dlg.close('ok');
    });
    dlg.addEventListener('close', () => {
      const answer = dlg.returnValue === 'ok' ? input.value.trim() : null;
      dlg.remove();
      restoreFocus(prev);
      resolve(answer);
    });
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[type="button"][data-answer]') || e.target === dlg) dlg.close('');
    });
    syncOk();
    dlg.showModal();
    input.focus();
    input.select();
  });
}

export function formDialog(opts = {}) {
  const { title = '', body = '', html = '', ok = t('OK'), wide = false, check = () => true, read = () => true } = opts;
  const prev = document.activeElement;
  const titleId = `dlg-title-${++dlgSeq}`;
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = `dlg${wide ? ' wide' : ''}`;
    dlg.setAttribute('aria-labelledby', titleId);
    dlg.innerHTML = `
      <form method="dialog" novalidate>
        <div class="dlg-body">
          <h2 id="${titleId}">${esc(title)}</h2>
          ${body ? `<p>${esc(body)}</p>` : ''}
          ${html}
          <p class="form-error" role="alert" hidden></p>
        </div>
        <div class="dlg-actions">
          <button class="btn quiet" type="button" data-answer="">${esc(t('Cancel'))}</button>
          <button class="btn primary" type="submit" data-answer="ok" disabled>${esc(ok)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form');
    const okBtn = dlg.querySelector('[data-answer="ok"]');
    const err = dlg.querySelector('.form-error');
    let seq = 0;
    let value = null;
    const validate = async () => {
      const mine = ++seq;
      const r = await check(form);
      if (mine !== seq) return;
      okBtn.disabled = r !== true;
      err.textContent = typeof r === 'string' ? r : '';
      err.hidden = !err.textContent;
    };
    form.addEventListener('input', validate);
    form.addEventListener('change', validate);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await validate();
      if (okBtn.disabled) return;
      value = read(form);
      dlg.close('ok');
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      restoreFocus(prev);
      resolve(dlg.returnValue === 'ok' ? value : null);
    });
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[type="button"][data-answer]') || e.target === dlg) dlg.close('');
    });
    dlg.showModal();
    form.querySelector('input, textarea')?.focus();
    validate();
  });
}
