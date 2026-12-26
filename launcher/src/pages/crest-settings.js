// Crest Settings tab: renders every section and field type from Crest's own --describe-settings document
// (select with optgroups & custom values, toggle, size, autonum, range, number, path, text), honours native-runner
// conditions and created_by_game ("Available after the first start"), plus a Files tab for changing game files,
// Set up again and Open folder. Patches values in place so focus, scroll and typed text are preserved.
import '../style/games.css';
import { api } from '../api.js';
import { language, t } from '../i18n.js';
import { busy as crestBusy, editsFor, fieldsOf, optionsOf, shownValue, textOf, waitsForGame } from '../crest-model.js';
import { crestStore } from '../crest-store.js';
import { store } from '../store.js';
import { button, errText, esc, icon, problem, row, select, slider, toast, toggleSwitch } from '../ui/index.js';

const ID = 'cs-';
const FILES_TAB = '__files__';

function numInput(id, value, min, max, disabled, reason, fieldId, label) {
  const minAttr = min != null ? ` min="${esc(min)}"` : '';
  const maxAttr = max != null ? ` max="${esc(max)}"` : '';
  const disAttr = disabled
    ? ` disabled${reason ? ` title="${esc(reason)}" aria-description="${esc(reason)}"` : ''}`
    : '';
  return `<input class="field set-num" type="number" id="${esc(id)}" value="${esc(value)}"${minAttr}${maxAttr} step="1" aria-label="${esc(label)}" data-crest-field="${esc(fieldId)}"${disAttr} />`;
}

function controlHtml(f, v, off, reason, native) {
  const id = ID + f.id;
  const label = textOf(f.label, language);
  switch (f.type) {
    case 'select': {
      const opts = optionsOf(f, language, { native });
      if (v === 'custom') opts.push({ value: 'custom', label: t('Custom') });
      return select(id, opts, v, { label, disabled: off, reason, attrs: { 'data-crest-field': f.id } });
    }
    case 'toggle': {
      const stateText = textOf(v ? f.on_label : f.off_label, language);
      return `<span class="set-inline">
        ${stateText ? `<span class="set-val-label" data-toggle-label="${esc(f.id)}">${esc(stateText)}</span>` : ''}
        ${toggleSwitch(id, v, { label, disabled: off, reason, attrs: { 'data-crest-toggle': f.id } })}
      </span>`;
    }
    case 'size':
      return `<span class="set-inline">
        ${numInput(`${id}--w`, v[0], f.min, f.max, off, reason, f.id, `${label} (W)`)}
        <span class="set-unit" aria-hidden="true">×</span>
        ${numInput(`${id}--h`, v[1], f.min, f.max, off, reason, f.id, `${label} (H)`)}
      </span>`;
    case 'autonum': {
      const autoLabel = textOf(f.auto_label, language) || t('Auto');
      const unit = textOf(f.unit, language);
      return `<span class="set-inline">
        ${v.auto ? '' : `${numInput(`${id}--n`, v.n, f.min, f.max, off, reason, f.id, label)}${unit ? `<span class="set-unit">${esc(unit)}</span>` : ''}`}
        <span class="set-val-label">${esc(autoLabel)}</span>
        ${toggleSwitch(`${id}--auto`, v.auto, { label: `${label} (${autoLabel})`, disabled: off, reason, attrs: { 'data-crest-autonum': f.id } })}
      </span>`;
    }
    case 'range':
      return slider(id, Math.round((f.min ?? 0) * 100), Math.round((f.max ?? 1) * 100), v, {
        step: 5,
        suffix: textOf(f.unit, language),
        label,
        disabled: off,
        reason,
        attrs: { 'data-crest-field': f.id },
      });
    case 'number': {
      const unit = textOf(f.unit, language);
      return `<span class="set-inline">
        ${numInput(id, v, f.min, f.max, off, reason, f.id, label)}
        ${unit ? `<span class="set-unit">${esc(unit)}</span>` : ''}
      </span>`;
    }
    case 'path': {
      const ph = textOf(f.placeholder, language);
      const disAttr = off ? ` disabled${reason ? ` title="${esc(reason)}" aria-description="${esc(reason)}"` : ''}` : '';
      return `<input class="field mono set-path" type="text" id="${esc(id)}" value="${esc(v)}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" aria-label="${esc(label)}" data-crest-field="${esc(f.id)}"${disAttr} />`;
    }
    default: {
      const ph = textOf(f.placeholder, language);
      const disAttr = off ? ` disabled${reason ? ` title="${esc(reason)}" aria-description="${esc(reason)}"` : ''}` : '';
      return `<input class="field set-text" type="text" id="${esc(id)}" value="${esc(v)}" placeholder="${esc(ph)}" spellcheck="false" autocomplete="off" aria-label="${esc(label)}" data-crest-field="${esc(f.id)}"${disAttr} />`;
    }
  }
}

function filesTabHtml(s) {
  const c = s.crest;
  const isBusy = crestBusy(c);
  const running = !!c?.running;
  const starting = !!s.crestStarting;
  const locked = isBusy || running || starting;
  const lockReason = isBusy
    ? t('Crest is busy downloading or setting up. Let it finish first.')
    : running
      ? t('The game is running.')
      : starting
        ? t('One moment')
        : '';

  const canPrepare = !!c?.installed && !!c.dump && !locked;
  const prepareReason = !c?.installed
    ? t('Crest is not installed yet.')
    : !c.dump
      ? t('Choose your game files for Crest first.')
      : lockReason;

  const sectionWhy = !c?.installed
    ? t('Crest is not installed yet.')
    : lockReason;

  const rows = [
    row(
      t('Game files'),
      `<span class="set-inline">
        ${button(t('Choose game files'), { variant: 'sm', icon: 'folder', disabled: locked || !c?.installed, reason: sectionWhy, attrs: { 'data-cfile': 'folder' } })}
        ${button(t('Choose .nup file'), { variant: 'sm', icon: 'file-archive', disabled: locked || !c?.installed, reason: sectionWhy, attrs: { 'data-cfile': 'package' } })}
      </span>`,
      c?.dump ? { detail: c.dump, detailCls: 'mono selectable' } : { detail: t('Not chosen yet') },
    ),
    row(
      t('Set up again'),
      button(t('Set up again'), { variant: 'sm', icon: 'wrench', disabled: !canPrepare, reason: prepareReason, attrs: { 'data-cfile': 'prepare' } }),
      { detail: t('Your saves are kept.'), reason: !sectionWhy && !canPrepare ? prepareReason : '' },
    ),
    row(
      t('Install folder'),
      button(t('Open folder'), { variant: 'sm', icon: 'folder-open', disabled: !c?.installed || isBusy, reason: !c?.installed ? t('Crest is not installed yet.') : isBusy ? lockReason : '', attrs: { 'data-cfile': 'open-dir' } }),
      c?.installed?.path ? { detail: c.installed.path, detailCls: 'mono selectable' } : { detail: t('Not installed') },
    ),
  ];

  return `${sectionWhy ? `<p class="disabled-why">${esc(sectionWhy)}</p>` : ''}<div class="rows game-settings-rows">${rows.join('')}</div>`;
}

export async function render(host, ctx) {
  host.innerHTML = `<div class="one">
    <section>
      <div class="set-head">
        <h2 class="page-title">${esc(t('Settings'))}</h2>
        <span class="set-saved" id="set-saved" role="status" aria-live="polite"></span>
      </div>
      <div class="game-cats" id="cset-tabs" role="group" aria-label="${esc(t('Settings section'))}"></div>
      <div id="cset-body"></div>
      <p class="set-foot" id="cset-foot" hidden>${esc(t('Changes apply next time the game starts'))}</p>
    </section>
    <section>
      <div class="rows game-settings-rows">
        ${row(
          t('Launcher settings'),
          button(t('Launcher settings'), { variant: 'sm', icon: 'settings', attrs: { 'data-open-launcher': '' } }),
          { detail: t('Language, account, Steam and updates for the launcher.') },
        )}
      </div>
    </section>
  </div>`;

  const tabsEl = host.querySelector('#cset-tabs');
  const bodyEl = host.querySelector('#cset-body');
  const footEl = host.querySelector('#cset-foot');
  const savedEl = host.querySelector('#set-saved');

  let data = null;
  let error = null;
  let tab = ctx?.params?.tab || null;
  let pendingFocusField = ctx?.params?.field || '';
  let renderedKey = '';
  let writing = Promise.resolve();
  const inFlight = new Set();
  const dirtyFields = new Set();
  let alive = true;
  let savedTimer = null;

  const isNative = () => {
    const exe = store.state.crest?.host?.paths?.exe ?? '';
    return !!exe && !/\.exe$/i.test(exe);
  };
  const sections = () => data?.description?.sections ?? [];
  const descTabs = () => {
    const seen = new Map();
    for (const s of sections()) {
      const label = textOf(s.tab ?? s.title, language);
      if (!seen.has(label) && fieldsOf(s, { native: isNative() }).length) seen.set(label, label);
    }
    return [...seen.keys()];
  };
  const fieldById = (id) => {
    const nat = isNative();
    for (const s of sections()) {
      for (const f of fieldsOf(s, { native: nat })) {
        if (f.id === id) return { f, file: s.file };
      }
    }
    return null;
  };

  function showSaved() {
    if (!alive) return;
    savedEl.innerHTML = `${icon('check')}<span>${esc(t('Saved'))}</span>`;
    savedEl.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
      if (alive) savedEl.classList.remove('show');
    }, 1500);
  }

  function drawTabs() {
    const list = descTabs();
    const all = [...list.map((label) => ({ id: label, label })), { id: FILES_TAB, label: t('Files') }];
    if (data && (!tab || (tab !== FILES_TAB && !list.includes(tab)))) {
      tab = list[0] ?? FILES_TAB;
    }
    const html = all.map((x) => `<button type="button" data-ctab="${esc(x.id)}" aria-pressed="${tab === x.id ? 'true' : 'false'}">${esc(x.label)}</button>`).join('');
    if (tabsEl.dataset.html !== html) {
      tabsEl.innerHTML = html;
      tabsEl.dataset.html = html;
    }
  }

  function structureKey(nat, busyFlag) {
    if (tab === FILES_TAB) return 'files';
    if (error) return `error:${error}`;
    if (!data) return 'loading';
    const matching = sections().filter((s) => textOf(s.tab ?? s.title, language) === tab);
    const parts = matching.map((s) => {
      const file = data.files[s.file] ?? { exists: false, values: {} };
      const waits = waitsForGame(data.description, s.file, file.exists);
      const fKey = fieldsOf(s, { native: nat }).map((f) => {
        if (f.type === 'autonum') return `${f.id}:${shownValue(f, file.values).auto}`;
        if (f.type === 'select') {
          const val = shownValue(f, file.values);
          const known = optionsOf(f, language, { native: nat }).some((o) => String(o.value) === String(val));
          return `${f.id}:${known ? 'k' : `u:${val}`}`;
        }
        return f.id;
      }).join(',');
      return `${s.id}:${waits ? 1 : 0}:${fKey}`;
    });
    return `desc:${tab}:${nat ? 1 : 0}:${busyFlag ? 1 : 0}:${parts.join('|')}`;
  }

  function patchValuesInPlace(nat) {
    const matching = sections().filter((s) => textOf(s.tab ?? s.title, language) === tab);
    const active = document.activeElement;
    for (const s of matching) {
      const file = data.files[s.file] ?? { exists: false, values: {} };
      for (const f of fieldsOf(s, { native: nat })) {
        const v = shownValue(f, file.values);
        const id = ID + f.id;
        if (f.type === 'toggle') {
          const sw = bodyEl.querySelector(`#${CSS.escape(id)}`);
          if (sw) sw.setAttribute('aria-checked', v ? 'true' : 'false');
          const lbl = bodyEl.querySelector(`[data-toggle-label="${CSS.escape(f.id)}"]`);
          if (lbl) lbl.textContent = textOf(v ? f.on_label : f.off_label, language);
        } else if (f.type === 'size') {
          const w = bodyEl.querySelector(`#${CSS.escape(`${id}--w`)}`);
          const h = bodyEl.querySelector(`#${CSS.escape(`${id}--h`)}`);
          if (w && active !== w) w.value = String(v[0]);
          if (h && active !== h) h.value = String(v[1]);
        } else if (f.type === 'autonum') {
          const sw = bodyEl.querySelector(`#${CSS.escape(`${id}--auto`)}`);
          if (sw) sw.setAttribute('aria-checked', v.auto ? 'true' : 'false');
          const n = bodyEl.querySelector(`#${CSS.escape(`${id}--n`)}`);
          if (n && active !== n) n.value = String(v.n);
        } else if (f.type === 'range') {
          const sl = bodyEl.querySelector(`#${CSS.escape(id)}`);
          if (sl) {
            sl.value = String(v);
            const min = +sl.min, max = +sl.max;
            const pct = max > min ? Math.min(100, Math.max(0, (100 * (v - min)) / (max - min))) : 0;
            sl.style.setProperty('--pct', `${pct}%`);
            const out = sl.parentElement?.querySelector('output');
            if (out) out.textContent = `${v}${sl.dataset.suffix ?? ''}`;
          }
        } else {
          const el = bodyEl.querySelector(`#${CSS.escape(id)}`);
          if (el && active !== el) el.value = String(v);
        }
      }
    }
  }

  function draw() {
    if (!alive) return;
    drawTabs();

    if (tab === FILES_TAB) {
      footEl.hidden = true;
      const html = filesTabHtml(store.state);
      if (renderedKey !== 'files' || bodyEl.dataset.html !== html) {
        renderedKey = 'files';
        bodyEl.innerHTML = html;
        bodyEl.dataset.html = html;
      }
      return;
    }

    if (error || !data) {
      footEl.hidden = true;
      const key = error ? `error:${error}` : 'loading';
      if (renderedKey === key) return;
      renderedKey = key;
      bodyEl.innerHTML = error
        ? problem({
            tone: 'danger',
            icon: 'circle-x',
            title: t('Not ready'),
            body: error,
            actions: button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-cset-act': 'retry' } }),
          })
        : problem({
            tone: 'info',
            icon: 'loader-circle',
            iconSpin: true,
            title: t('Loading'),
          });
      bodyEl.dataset.html = bodyEl.innerHTML;
      return;
    }

    const nat = isNative();
    const busyFlag = !!(data.busy || store.state.crest?.running || crestBusy(store.state.crest));
    const key = structureKey(nat, busyFlag);
    footEl.hidden = false;

    if (key === renderedKey) {
      patchValuesInPlace(nat);
      return;
    }

    const focusId = document.activeElement?.id && bodyEl.contains(document.activeElement) ? document.activeElement.id : '';
    renderedKey = key;

    const matching = sections().filter((s) => textOf(s.tab ?? s.title, language) === tab);
    const banners = [];
    const busyMsg = store.state.crest?.running
      ? t('Close the game to change settings.')
      : t('Crest is busy. Wait for it to finish.');
    if (busyFlag) banners.push(busyMsg);

    const blocks = matching.map((s) => {
      const file = data.files[s.file] ?? { exists: false, values: {} };
      const waits = waitsForGame(data.description, s.file, file.exists);
      if (waits) banners.push(t('Available after the first start of the game'));
      const off = busyFlag || waits;
      const reason = waits
        ? t('Available after the first start of the game')
        : busyFlag
          ? busyMsg
          : '';
      const rows = fieldsOf(s, { native: nat }).map((f) => {
        const label = textOf(f.label, language);
        const help = textOf(f.help, language);
        return row(label, controlHtml(f, shownValue(f, file.values), off, reason, nat), { detail: help });
      });
      const showSubTitle = matching.length > 1;
      return `${showSubTitle ? `<h3 class="set-subhead">${esc(textOf(s.title, language))}</h3>` : ''}<div class="rows game-settings-rows">${rows.join('')}</div>`;
    });

    const bannerHtml = [...new Set(banners)].map((b) => problem({ tone: 'info', body: b })).join('');
    bodyEl.innerHTML = bannerHtml + blocks.join('');
    bodyEl.dataset.html = bodyEl.innerHTML;

    if (focusId) {
      const restore = bodyEl.querySelector(`#${CSS.escape(focusId)}`);
      if (restore && !restore.disabled) restore.focus({ preventScroll: true });
    }
  }

  async function load() {
    try {
      const res = await api.crestSettings();
      if (!alive) return;
      data = res;
      error = null;
    } catch (e) {
      if (!alive) return;
      error = errText(e);
    }
    draw();
  }

  function readControl(f) {
    const get = (suffix = '') => bodyEl.querySelector(`#${CSS.escape(ID + f.id + suffix)}`);
    if (f.type === 'toggle') return get()?.getAttribute('aria-checked') === 'true';
    if (f.type === 'size') return [get('--w')?.value ?? '', get('--h')?.value ?? ''];
    if (f.type === 'autonum') {
      const auto = get('--auto')?.getAttribute('aria-checked') === 'true';
      return { auto, n: get('--n')?.value ?? f.number_default ?? f.min ?? 0 };
    }
    return get()?.value ?? '';
  }

  function commitField(id, overrideValue) {
    dirtyFields.delete(id);
    const hit = fieldById(id);
    if (!hit) return;
    const val = overrideValue !== undefined ? overrideValue : readControl(hit.f);
    const edits = editsFor(hit.f, val);
    if (!edits.length) {
      draw();
      return;
    }
    const task = writing.then(async () => {
      try {
        const res = await api.crestWriteSettings({ file: hit.file, edits });
        if (!alive) return true;
        data = res;
        showSaved();
        draw();
        return true;
      } catch (err) {
        if (!alive) return false;
        toast(errText(err), 'error');
        await load();
        return false;
      }
    });
    writing = task.then(() => {});
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  }

  async function flush() {
    for (const fid of [...dirtyFields]) {
      commitField(fid);
    }
    if (!inFlight.size) {
      await writing;
      return true;
    }
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  const onClick = (e) => {
    if (e.target.closest('[data-open-launcher]')) {
      flush().then(() => ctx?.openLauncher?.());
      return;
    }
    const ctab = e.target.closest('[data-ctab]');
    if (ctab) {
      tab = ctab.dataset.ctab;
      draw();
      return;
    }
    const retry = e.target.closest('[data-cset-act="retry"]');
    if (retry) {
      error = null;
      renderedKey = '';
      draw();
      load();
      return;
    }
    const tog = e.target.closest('[data-crest-toggle]');
    if (tog && !tog.disabled) {
      const next = tog.getAttribute('aria-checked') !== 'true';
      tog.setAttribute('aria-checked', next ? 'true' : 'false');
      commitField(tog.dataset.crestToggle, next);
      return;
    }
    const autoSw = e.target.closest('[data-crest-autonum]');
    if (autoSw && !autoSw.disabled) {
      const fid = autoSw.dataset.crestAutonum;
      const hit = fieldById(fid);
      if (!hit) return;
      const nextAuto = autoSw.getAttribute('aria-checked') !== 'true';
      autoSw.setAttribute('aria-checked', nextAuto ? 'true' : 'false');
      const curN = bodyEl.querySelector(`#${CSS.escape(`${ID + fid}--n`)}`)?.value ?? hit.f.number_default ?? hit.f.min ?? 0;
      commitField(fid, { auto: nextAuto, n: curN });
      return;
    }
    const cfile = e.target.closest('[data-cfile]');
    if (cfile && !cfile.disabled) {
      switch (cfile.dataset.cfile) {
        case 'folder': return crestStore.chooseDump('folder');
        case 'package': return crestStore.chooseDump('package');
        case 'prepare': return crestStore.prepare();
        case 'open-dir': return api.crestOpenDir().catch((err) => toast(errText(err), 'error'));
      }
    }
  };

  const onChange = (e) => {
    const fid = e.target?.dataset?.crestField;
    if (fid) commitField(fid);
  };

  const onInput = (e) => {
    const fid = e.target?.dataset?.crestField;
    if (fid) dirtyFields.add(fid);
  };

  const onKeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const active = document.activeElement;
    if (!active?.closest?.('#cset-tabs')) return;
    const btns = [...tabsEl.querySelectorAll('button:not(:disabled)')];
    const idx = btns.indexOf(active);
    if (idx < 0 || btns.length < 2) return;
    e.preventDefault();
    btns[(idx + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length].focus();
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  host.addEventListener('keydown', onKeydown);
  ctx?.beforePlay?.(flush);

  let wasRunning = !!store.state.crest?.running;
  ctx?.on?.((s, why) => {
    if (why !== 'crest') return;
    const running = !!s.crest?.running;
    if (wasRunning && !running) load();
    else draw();
    wasRunning = running;
  });

  draw();
  await load();

  if (alive && pendingFocusField) {
    const fid = pendingFocusField;
    pendingFocusField = '';
    const escId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(ID + fid) : (ID + fid).replace(/["\\]/g, '\\$&');
    const target = bodyEl.querySelector(`#${escId}, #${escId}--w, #${escId}--auto, [data-crest-field="${fid}"], [data-crest-toggle="${fid}"], [data-crest-autonum="${fid}"]`);
    if (target) {
      target.closest?.('.row')?.scrollIntoView?.({ block: 'nearest' });
      if (!target.disabled) target.focus?.({ preventScroll: true });
    }
  }

  return () => {
    alive = false;
    clearTimeout(savedTimer);
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
    host.removeEventListener('input', onInput);
    host.removeEventListener('keydown', onKeydown);
  };
}
