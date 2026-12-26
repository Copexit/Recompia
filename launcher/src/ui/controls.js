// Marquee UI control builders. Every control returns real semantic HTML elements, keyboard operable with visible focus.
// Disabled controls accept `reason` so players always know why an action is unavailable.
import { t } from '../i18n.js';
import { esc, icon } from './icons.js';

let seq = 0;

const optionOf = (o) => (Array.isArray(o) ? { value: o[0], label: o[1] ?? o[0] } : typeof o === 'object' ? o : { value: o, label: String(o) });

const attrsOf = (attrs = {}) => Object.entries(attrs)
  .filter(([, v]) => v !== undefined && v !== null && v !== false)
  .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`))
  .join('');

const disabledAttrs = (disabled, reason) => {
  if (!disabled) return reason ? ` title="${esc(reason)}"` : '';
  const why = reason ? ` title="${esc(reason)}" aria-description="${esc(reason)}"` : '';
  return ` disabled${why}`;
};

const named = (label) => (label ? `aria-label="${esc(label)}"` : 'aria-labelledby="@"');

/** Button: variant '' | 'primary' | 'primary soft' | 'upd' | 'quiet' | 'danger' | 'sm'. */
export function button(label, opts = {}) {
  const {
    variant = '',
    icon: iconName = '',
    labelHtml = '',
    sublabel = '',
    busy = false,
    disabled = false,
    reason = '',
    id = '',
    type = 'button',
    attrs = {},
  } = opts;
  const cls = ['btn', variant, sublabel ? 'has-sub' : ''].filter(Boolean).join(' ');
  const idAttr = id ? ` id="${esc(id)}"` : '';
  const busyAttr = busy ? ' aria-busy="true"' : '';
  const ic = iconName ? icon(iconName, busy ? 'spin' : '') : '';
  const body = sublabel
    ? `<span class="btn-stack"><span class="btn-lbl">${esc(label)}</span><span class="btn-sub cut">${esc(sublabel)}</span></span>`
    : `<span>${labelHtml || esc(label)}</span>`;
  return `<button class="${cls}" type="${esc(type)}"${idAttr}${busyAttr}${disabledAttrs(disabled, reason)}${attrsOf(attrs)}>${ic}${body}</button>`;
}

/** Square or round icon-only button with required accessible label. */
export function iconButton(iconName, label, opts = {}) {
  const {
    variant = '',
    round = false,
    busy = false,
    disabled = false,
    reason = '',
    id = '',
    attrs = {},
  } = opts;
  const cls = ['ib', round ? 'round' : '', variant].filter(Boolean).join(' ');
  const idAttr = id ? ` id="${esc(id)}"` : '';
  const busyAttr = busy ? ' aria-busy="true"' : '';
  const tip = disabled && reason ? reason : label;
  return `<button class="${cls}" type="button"${idAttr}${busyAttr} aria-label="${esc(label)}" title="${esc(tip)}"${disabledAttrs(disabled, disabled ? reason : '')}${attrsOf(attrs)}>${icon(iconName, busy ? 'spin' : '')}</button>`;
}

/** Joins non-empty metadata parts with the standard `.meta-dot` separator (safe HTML). */
export function metaJoin(parts) {
  return (parts ?? [])
    .filter(Boolean)
    .map((p) => `<span>${esc(p)}</span>`)
    .join('<span class="meta-dot" aria-hidden="true">·</span>');
}

/** One row: label + optional detail left, control right. Disabled reason shows under the detail if provided. */
export function row(label, control, opts = {}) {
  const { detail = '', detailHtml = '', detailCls = '', reason = '', id = '' } = opts;
  const labelId = id || `row-${++seq}`;
  const target = /<(?:input|select|button)\b[^>]*?\bid="([^"]+)"/.exec(control)?.[1];
  const tag = target ? 'label' : 'span';
  const forAttr = target ? ` for="${esc(target)}"` : '';
  const body = control.replaceAll('aria-labelledby="@"', `aria-labelledby="${labelId}"`);
  const dCls = ['row-detail', detailCls].filter(Boolean).join(' ');
  const detailNode = detailHtml
    ? `<small class="${esc(dCls)}">${detailHtml}</small>`
    : detail
      ? `<small class="${esc(dCls)}">${esc(detail)}</small>`
      : '';
  return `<div class="row">
    <div class="row-text">
      <${tag} class="row-label" id="${labelId}"${forAttr}>${esc(label)}</${tag}>
      ${detailNode}
      ${reason ? `<small class="disabled-why">${esc(reason)}</small>` : ''}
    </div>
    <div class="row-control">${body}</div>
  </div>`;
}

/** Real button switch (role="switch", aria-checked). */
export function toggleSwitch(id, checked, opts = {}) {
  const { label = '', cls = '', disabled = false, reason = '', attrs = {} } = opts;
  const idAttr = id ? ` id="${esc(id)}"` : '';
  const classes = ['sw', cls].filter(Boolean).join(' ');
  return `<button class="${esc(classes)}" type="button" role="switch"${idAttr} aria-checked="${checked ? 'true' : 'false'}" ${named(label)}${disabledAttrs(disabled, reason)}${attrsOf(attrs)}></button>`;
}

/** Segmented button picker (role="group" with aria-pressed buttons; never wraps). */
export function segmented(name, options, value, opts = {}) {
  const { label = '', disabled = false, reason = '', attrs = {} } = opts;
  const items = options.map(optionOf).map((o) => {
    const isPressed = String(o.value) === String(value);
    const off = disabled || !!o.disabled;
    const why = o.reason || reason;
    return `<button type="button" data-seg="${esc(name)}" data-value="${esc(o.value)}" aria-pressed="${isPressed ? 'true' : 'false'}"${disabledAttrs(off, why)}>${o.icon ?? ''}${esc(o.label)}</button>`;
  });
  return `<div class="seg" role="group" ${named(label)}${attrsOf(attrs)}>${items.join('')}</div>`;
}

/** Native select wrapped with square border and chevron. */
export function select(id, options, value, opts = {}) {
  const { label = '', disabled = false, reason = '', cls = '', attrs = {} } = opts;
  const list = options.map(optionOf);
  if (value != null && value !== '' && !list.some((o) => String(o.value) === String(value))) {
    list.push({ value, label: String(value) });
  }
  let items = '';
  let open = null;
  for (const o of list) {
    const grp = o.group ?? null;
    if (grp !== open) {
      if (open !== null) items += '</optgroup>';
      if (grp !== null) items += `<optgroup label="${esc(grp)}">`;
      open = grp;
    }
    items += `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''} ${o.disabled ? 'disabled' : ''}>${esc(o.label)}</option>`;
  }
  if (open !== null) items += '</optgroup>';
  return `<span class="select${cls ? ` ${esc(cls)}` : ''}"${disabled && reason ? ` title="${esc(reason)}"` : ''}>
    <select id="${esc(id)}" ${label ? named(label) : ''}${disabledAttrs(disabled, reason)}${attrsOf(attrs)}>${items}</select>
    ${icon('chevron-down')}
  </span>`;
}

/** Stepper control (< value >) for cycling short option lists. */
export function stepper(id, options, value, opts = {}) {
  const { label = '', disabled = false, reason = '', attrs = {} } = opts;
  const list = options.map(optionOf);
  const current = list.find((o) => String(o.value) === String(value)) ?? list[0] ?? { value: '', label: '' };
  return `<div class="val" id="${esc(id)}" role="group" ${named(label)}${attrsOf(attrs)}>
    <button type="button" data-step="${esc(id)}" data-delta="-1" aria-label="${esc(t('Previous'))}"${disabledAttrs(disabled, reason)}>${icon('chevron-left')}</button>
    <span data-step-label>${esc(current.label)}</span>
    <button type="button" data-step="${esc(id)}" data-delta="1" aria-label="${esc(t('Next'))}"${disabledAttrs(disabled, reason)}>${icon('chevron-right')}</button>
  </div>`;
}

const fill = (v, min, max) => `${max > min ? Math.min(100, Math.max(0, (100 * (v - min)) / (max - min))) : 0}%`;

/** Native range slider with live track fill and output value. */
export function slider(id, min, max, value, opts = {}) {
  const { step = 1, suffix = '', label = '', disabled = false, reason = '', attrs = {} } = opts;
  return `<span class="slider">
    <input type="range" id="${esc(id)}" min="${min}" max="${max}" step="${step}" value="${esc(value)}" data-suffix="${esc(suffix)}" style="--pct:${fill(+value, min, max)}" ${label ? named(label) : ''}${disabledAttrs(disabled, reason)}${attrsOf(attrs)} />
    <output for="${esc(id)}">${esc(value)}${esc(suffix)}</output>
  </span>`;
}

/** Text field (or search field with leading search icon when `search: true`). */
export function textField(id, value, placeholder = '', opts = {}) {
  const {
    type = 'text',
    mono = false,
    search = false,
    label = '',
    disabled = false,
    reason = '',
    attrs = {},
  } = opts;
  const input = `<input class="${search ? '' : `field${mono ? ' mono' : ''}`}" type="${esc(type)}" id="${esc(id)}" value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off" ${label ? named(label) : ''}${disabledAttrs(disabled, reason)}${attrsOf(attrs)} />`;
  if (search) return `<label class="search">${icon('search')}${input}</label>`;
  return input;
}

/** Progress bar (determinate 0..100 or indeterminate when pct is null). */
export function progress(pct, opts = {}) {
  const { label = '', id = '' } = opts;
  const indet = pct == null;
  const clamped = indet ? 0 : Math.max(0, Math.min(100, Math.round(pct)));
  const idAttr = id ? ` id="${esc(id)}"` : '';
  const ariaVal = indet ? '' : ` aria-valuenow="${clamped}" aria-valuemin="0" aria-valuemax="100"`;
  return `<div class="bar"${idAttr} role="progressbar"${label ? ` aria-label="${esc(label)}"` : ''}${ariaVal}${indet ? ' data-indeterminate' : ''}><i style="width:${clamped}%"></i></div>`;
}

/** Ordered step checklist: items before `currentIndex` show checkmarks, `currentIndex` is active. */
export function steps(items, currentIndex = 0, opts = {}) {
  const { id = '' } = opts;
  const idAttr = id ? ` id="${esc(id)}"` : '';
  return `<ol class="steps"${idAttr}>${items.map((label, i) => {
    const state = i < currentIndex ? 'done' : i === currentIndex ? 'now' : '';
    const mark = i < currentIndex ? icon('check') : `<span class="num">${i + 1}</span>`;
    return `<li data-state="${state}"${state === 'now' ? ' aria-current="step"' : ''}>${mark}<span>${esc(label)}</span></li>`;
  }).join('')}</ol>`;
}

function isInside(root, el) {
  if (!root || !el) return false;
  if (typeof root.contains === 'function') return root.contains(el);
  for (let n = el; n; n = n.parentNode) if (n === root) return true;
  return false;
}

function focusSelectorOf(el) {
  if (!el || el.nodeType !== 1) return null;
  const cssEsc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
  if (el.dataset?.focusKey) return `[data-focus-key="${cssEsc(el.dataset.focusKey)}"]`;
  if (el.id) return `#${cssEsc(el.id)}`;
  if (el.dataset?.step && el.dataset?.delta !== undefined) {
    return `[data-step="${cssEsc(el.dataset.step)}"][data-delta="${cssEsc(el.dataset.delta)}"]`;
  }
  if (el.dataset?.act) {
    return `[data-act="${cssEsc(el.dataset.act)}"]${el.dataset.arg ? `[data-arg="${cssEsc(el.dataset.arg)}"]` : ''}`;
  }
  for (const attr of ['lg', 'ab', 'st', 'acc', 'ov', 'ver', 'tag', 'gameAct', 'noticeAct', 'noticeDismiss', 'openFile', 'subpage', 'openTab']) {
    if (el.dataset?.[attr]) {
      const kebab = attr.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      return `[data-${kebab}="${cssEsc(el.dataset[attr])}"]`;
    }
  }
  return null;
}

/** Replaces `node.innerHTML` only when `html` changed, restoring focus inside `node` (or moving to `fallback` if vanished/disabled). */
export function patchHtml(node, html, { fallback = null } = {}) {
  if (!node || node.dataset.html === html) return false;
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const hadFocus = isInside(node, active);
  const sel = hadFocus ? focusSelectorOf(active) : null;
  const selStart = hadFocus && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = hadFocus && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;

  node.innerHTML = html;
  node.dataset.html = html;

  if (hadFocus) {
    const next = sel ? node.querySelector(sel) : null;
    if (next && !next.disabled) {
      next.focus({ preventScroll: true });
      if (selStart !== null && typeof next.setSelectionRange === 'function') {
        try { next.setSelectionRange(selStart, selEnd ?? selStart); } catch { /* ignore */ }
      }
    } else if (fallback) {
      const target = typeof fallback === 'function' ? fallback() : (typeof document !== 'undefined' ? document.querySelector(fallback) : null);
      if (target && !target.disabled) target.focus({ preventScroll: true });
    }
  }
  return true;
}

/**
 * Unified problem / status block (tones: 'danger' | 'warn' | 'warning' | 'info' | 'ok').
 * Shows what happened, what it means for player data, optional expandable raw details, and actions.
 */
export function problem(opts = {}) {
  const {
    tone = 'danger',
    title = '',
    body = '',
    bodyHtml = '',
    details = '',
    detailsLabel = '',
    actions = '',
    dismiss = null,
    icon: iconName = '',
    iconSpin = false,
    role = '',
    headingTag = 'h2',
    id = '',
    cls = '',
    hidden = false,
    attrs = {},
  } = opts;
  const normTone = tone === 'warning' ? 'warn' : tone;
  const defaultIcon = normTone === 'warn'
    ? 'triangle-alert'
    : normTone === 'info'
      ? 'info'
      : normTone === 'ok'
        ? 'circle-check'
        : 'circle-alert';
  const ic = icon(iconName || defaultIcon, iconSpin ? 'spin' : '');
  const ariaRole = role || (normTone === 'danger' ? 'alert' : 'status');
  const tag = headingTag === 'h3' ? 'h3' : 'h2';
  const classes = ['problem', normTone, cls].filter(Boolean).join(' ');
  const idAttr = id ? ` id="${esc(id)}"` : '';
  const hiddenAttr = hidden ? ' hidden' : '';
  const dismissBtn = dismiss
    ? iconButton('x', dismiss.label || t('Dismiss'), { variant: 'quiet', attrs: dismiss.attrs || {} })
    : '';
  const headHtml = title
    ? `<div class="problem-head"><${tag}>${esc(title)}</${tag}>${dismissBtn}</div>`
    : '';
  const bodyBlock = bodyHtml
    ? bodyHtml
    : body
      ? `<p class="problem-body${title ? '' : ' problem-solo'}">${esc(body)}</p>`
      : '';
  const detailsBlock = details
    ? `<details class="tech-details"><summary>${icon('chevron-right')}<span>${esc(detailsLabel || t('Show details'))}</span></summary><pre class="tech-details-pre selectable">${esc(details)}</pre></details>`
    : '';
  const actionsBlock = actions ? `<div class="acts">${actions}</div>` : '';
  return `<div class="${classes}" role="${esc(ariaRole)}"${idAttr}${hiddenAttr}${attrsOf(attrs)}>
    <span class="problem-ic" aria-hidden="true">${ic}</span>
    <div class="problem-content">${headHtml}${bodyBlock}${detailsBlock}${actionsBlock}</div>
  </div>`;
}

// Keep every slider's visual fill and output synced globally
if (typeof document !== 'undefined') {
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.matches?.('.slider input')) return;
    el.style.setProperty('--pct', fill(+el.value, +el.min, +el.max));
    const out = el.parentElement?.querySelector('output');
    if (out) out.textContent = el.value + (el.dataset.suffix ?? '');
  });
}
