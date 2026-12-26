// Built-in extras section on the Mods tab: every gameplay extra from settings-schema.js NATIVE_MODS,
// with its sub-options and notes, on by default as defined by the runtime schema, saved through the same
// read_settings / write_settings queue. Supports scrolling to and focusing a schema row id via params.row.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { gamePhase } from '../action.js';
import { joinProfile } from '../join-profile.js';
import { nativeLine } from '../mods-model.js';
import {
  FIELDS, NATIVE_MODS, applyEdits, isEnabled, makeSource, optionsFor, readAll, rowsOf, schemaKey,
  shownChoice, splitEdits, writeField,
} from '../settings-schema.js';
import { store } from '../store.js';
import { button, errText, esc, icon, problem, row, select, toast, toggleSwitch } from '../ui/index.js';

const SAVED_SHOW_MS = 1400;
const gameBusy = (s) => ['starting', 'running', 'finishing'].includes(gamePhase(s.game));

function rowParent(r) {
  if (!r.at) return '';
  const at = Array.isArray(r.at) ? r.at[0] : r.at;
  return schemaKey(at)?.parent || '';
}

function noteHtml(r, env) {
  const n = r.note(env);
  if (!n?.text) return '';
  return `<div class="mod-extra-note" data-row="${esc(r.id)}"><p>${esc(n.text)}</p></div>`;
}

function fieldRowHtml(r, value, disabled, isChild, detail = '') {
  let ctl = '';
  if (r.type === 'toggle') {
    ctl = toggleSwitch(`extra-${r.id}`, !!value, {
      disabled,
      reason: disabled ? t('Not ready') : '',
      attrs: { 'data-extra-toggle': r.id },
    });
  } else if (r.type === 'select') {
    ctl = select(`extra-${r.id}`, optionsFor(r, value, {}), shownChoice(r, value), {
      disabled,
      reason: disabled ? t('Not ready') : '',
      attrs: { 'data-extra-select': r.id },
    });
  }
  const html = row(r.label, ctl, { id: `extra-label-${r.id}`, detail, reason: disabled ? t('Not ready') : '' });
  return html.replace('<div class="row">', `<div class="row${isChild ? ' mod-sub-row' : ''}" data-row="${esc(r.id)}">`);
}

export function mountBuiltin(host, ctx, { coop = false, focusRowId = '' } = {}) {
  let disposed = false;
  let src = null;
  let profile = null;
  let profiles = null;
  let loadError = '';
  let loading = true;
  let unsaved = [];
  let queue = Promise.resolve();
  const inFlight = new Set();
  let savedTimer = null;
  let highlightTimer = null;
  let pendingFocusRow = focusRowId || '';

  host.innerHTML = `<section class="mods-section" id="mods-builtin-section">
    <div class="mods-sec-head">
      <h2>${esc(t('Built-in extras'))}</h2>
      <span class="mods-saved" id="mods-builtin-saved" role="status" aria-live="polite"></span>
    </div>
    <p class="dim mods-lead" id="mods-builtin-note">${esc(nativeLine(null))}</p>
    <div id="mods-builtin-body"></div>
  </section>`;

  const noteEl = host.querySelector('#mods-builtin-note');
  const savedEl = host.querySelector('#mods-builtin-saved');
  const bodyEl = host.querySelector('#mods-builtin-body');

  function showSaved() {
    if (!savedEl || disposed) return;
    savedEl.innerHTML = `${icon('check')}<span>${esc(t('Saved'))}</span>`;
    savedEl.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => savedEl.classList.remove('show'), SAVED_SHOW_MS);
  }

  function currentFocusKey() {
    const a = document.activeElement;
    if (!a || !bodyEl.contains(a)) return null;
    if (a.id) return `#${CSS.escape(a.id)}`;
    if (a.dataset?.extraAct) return `[data-extra-act="${CSS.escape(a.dataset.extraAct)}"]`;
    return null;
  }

  function scrollAndFocusRow(rowId) {
    if (!rowId || disposed) return false;
    let target = bodyEl.querySelector(`[data-row="${CSS.escape(rowId)}"]`);
    if (!target) {
      const f = FIELDS[rowId];
      const parent = f ? rowParent(f) : '';
      if (parent) target = bodyEl.querySelector(`[data-row="${CSS.escape(parent)}"]`);
    }
    if (!target) return false;
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'center' });
    const focusable = target.querySelector('button:not(:disabled), select:not(:disabled), input:not(:disabled)');
    if (focusable) {
      focusable.focus({ preventScroll: true });
    } else {
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
    bodyEl.querySelectorAll('.mod-row-focus').forEach((n) => n.classList.remove('mod-row-focus'));
    target.classList.add('mod-row-focus');
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => target.classList.remove('mod-row-focus'), 2400);
    return true;
  }

  function draw() {
    if (disposed) return;
    const key = currentFocusKey();

    if (loadError) {
      const html = problem({
        tone: 'danger',
        icon: 'circle-x',
        title: t('Could not load settings'),
        body: loadError,
        actions: button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-extra-act': 'reload' } }),
      });
      if (bodyEl.dataset.html !== html) {
        bodyEl.innerHTML = html;
        bodyEl.dataset.html = html;
      }
      return;
    }

    if (loading || !src) {
      const html = `<div class="mods-loading">${icon('loader-circle', 'spin')}<span>${esc(t('Loading'))}</span></div>`;
      if (bodyEl.dataset.html !== html) {
        bodyEl.innerHTML = html;
        bodyEl.dataset.html = html;
      }
      return;
    }

    const values = readAll(src);
    const env = { gameBusy: gameBusy(store.state) };
    const rows = NATIVE_MODS.groups.flatMap((g) => rowsOf(g, values, env));

    const parts = [];
    if (env.gameBusy) {
      parts.push(problem({ tone: 'info', body: t('Changes apply next time the game starts'), cls: 'mods-inline-banner' }));
    }

    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.type === 'note') {
        if (r.id === 'gameplay_note') {
          items.push(`<div class="mod-extra-intro" data-row="${esc(r.id)}"><p class="dim">${esc(r.note(env).text)}</p></div>`);
        } else {
          items.push(noteHtml(r, env));
        }
        continue;
      }
      const notes = [];
      while (i + 1 < rows.length && rows[i + 1].type === 'note' && rows[i + 1].id !== 'gameplay_note') {
        const txt = rows[++i].note(env)?.text;
        if (txt) notes.push(txt);
      }
      const disabled = !isEnabled(r, src, env);
      items.push(fieldRowHtml(r, values[r.id], disabled, !!rowParent(r), notes.join(' ')));
    }
    parts.push(`<div class="rows mods-builtin-rows">${items.join('')}</div>`);
    const html = parts.join('');

    if (bodyEl.dataset.html !== html) {
      bodyEl.innerHTML = html;
      bodyEl.dataset.html = html;
      if (key && !bodyEl.contains(document.activeElement)) {
        bodyEl.querySelector(key)?.focus({ preventScroll: true });
      }
    }

    if (pendingFocusRow) {
      const rowId = pendingFocusRow;
      pendingFocusRow = '';
      scrollAndFocusRow(rowId);
    }
  }

  async function readBack() {
    const [dump, cfg] = await Promise.all([api.readSettings({ profile }), api.getConfig()]);
    if (disposed) return;
    src = unsaved.reduce(applyEdits, makeSource(dump, cfg));
    draw();
  }

  async function load() {
    loading = true;
    loadError = '';
    draw();
    try {
      profiles = await api.profilesList().catch(() => null);
      if (disposed) return;
      profile = coop && profiles?.profiles?.length ? joinProfile(profiles.profiles) : null;
      noteEl.textContent = nativeLine(profiles, coop ? profile : null);
      const [dump, cfg] = await Promise.all([api.readSettings({ profile }), api.getConfig()]);
      if (disposed) return;
      src = unsaved.reduce(applyEdits, makeSource(dump, cfg));
      loadError = '';
    } catch (e) {
      if (disposed) return;
      loadError = errText(e);
    } finally {
      loading = false;
      draw();
    }
  }

  async function persist(edits) {
    const { ini, config } = splitEdits(edits);
    if (ini.length) await api.writeSettings({ edits: ini, profile });
    if (config) await api.saveConfig({ config: { ...(await api.getConfig()), ...config } });
    showSaved();
  }

  function commit(fieldId, value) {
    const f = FIELDS[fieldId];
    if (!f || !src) return;
    const edits = writeField(f, value, src);
    if (!edits.length) return;
    src = applyEdits(src, edits);
    unsaved.push(edits);
    const clear = () => { unsaved = unsaved.filter((x) => x !== edits); };
    draw();
    const task = queue.then(async () => {
      try {
        await persist(edits);
        clear();
        return true;
      } catch (e) {
        clear();
        toast(errText(e), 'error');
        await readBack().catch((err) => console.error(err));
        return false;
      }
    });
    queue = task.then(() => {});
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  }

  async function flush() {
    if (!inFlight.size) {
      await queue;
      return true;
    }
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  const onClick = (e) => {
    const sw = e.target.closest('[data-extra-toggle]');
    if (sw && !sw.disabled) {
      const next = sw.getAttribute('aria-checked') !== 'true';
      commit(sw.dataset.extraToggle, next);
      return;
    }
    const act = e.target.closest('[data-extra-act]');
    if (act && act.dataset.extraAct === 'reload') {
      load();
    }
  };

  const onChange = (e) => {
    const sel = e.target.closest('[data-extra-select]');
    if (sel && !sel.disabled) {
      commit(sel.dataset.extraSelect, sel.value);
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  ctx?.beforePlay?.(flush);

  let wasBusy = gameBusy(store.state);
  const off = ctx?.on?.((s) => {
    const nowBusy = gameBusy(s);
    if (wasBusy && !nowBusy && src) {
      queue = queue.then(() => readBack().catch((err) => console.error(err)));
    } else if (wasBusy !== nowBusy) {
      draw();
    }
    wasBusy = nowBusy;
  });

  load();

  return {
    focusRow(rowId) {
      if (!rowId) return;
      if (loading || !src) pendingFocusRow = rowId;
      else scrollAndFocusRow(rowId);
    },
    dispose() {
      disposed = true;
      clearTimeout(savedTimer);
      clearTimeout(highlightTimer);
      host.removeEventListener('click', onClick);
      host.removeEventListener('change', onChange);
      off?.();
    },
  };
}
