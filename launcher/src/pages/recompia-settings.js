// Recompia Settings tab: 5 groups (Display, Graphics, Audio, Controls, Files) with one live search across all
// groups and built-in extras. Patches rows incrementally so background events never lose focus, scroll or typed text.
import '../style/settings.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { button, esc, row, textField } from '../ui/index.js';
import { store } from '../store.js';
import { SETTINGS_GROUPS } from '../settings-places.js';
import {
  createSettingsState, loadPromptIcons, rememberSettingsGroup, settingsEnv,
} from './settings-state.js';
import { createSettingsWriter } from './settings-writer.js';
import { settingsBodyHtml } from './settings-rows.js';
import { createSettingsHandlers } from './settings-actions.js';

const cssEsc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
const rowsIn = (node) => [...node.querySelectorAll('[data-row]')];
const shapeOf = (node) => [
  ...[...node.querySelectorAll('[data-banner]')].map((b) => b.dataset.banner),
  ...rowsIn(node).map((r) => r.dataset.row),
  ...[...node.querySelectorAll('.set-subhead')].map((h) => h.textContent),
].join('|');

export async function render(host, ctx) {
  const [dump, cfg, dlss, overview, promptIcons, repairBackup] = await Promise.all([
    api.readSettings(),
    api.getConfig(),
    api.dlssStatus().catch(() => null),
    api.getOverview().catch(() => null),
    loadPromptIcons(),
    api.repairLast().catch(() => null),
  ]);

  const st = createSettingsState({ dump, cfg, dlss, overview, promptIcons, repairBackup }, ctx.params);

  host.innerHTML = `<div class="one set-page">
    <section>
      <div class="set-head">
        <h2 class="page-title">${esc(t('Settings'))}</h2>
        <span class="set-saved" id="set-saved" role="status" aria-live="polite"></span>
      </div>
      <div class="set-tools">
        <div class="cats" id="set-cats" role="group" aria-label="${esc(t('Settings section'))}">
          ${SETTINGS_GROUPS.map((g) => `<button type="button" data-set-group="${esc(g.id)}" aria-pressed="${!st.query && st.group === g.id ? 'true' : 'false'}">${esc(g.label)}</button>`).join('')}
        </div>
        <div class="set-search">
          ${textField('set-search', st.query, t('Search settings'), { search: true, label: t('Search settings') })}
        </div>
      </div>
      <div class="set-body" id="set-body"></div>
    </section>
    <section>
      <div class="rows">
        ${row(
          t('Launcher settings'),
          button(t('Launcher settings'), { variant: 'sm', icon: 'settings', attrs: { 'data-open-launcher': '' } }),
          { detail: t('Language, account, Steam and updates for the launcher.') },
        )}
      </div>
    </section>
  </div>`;

  const body = host.querySelector('#set-body');
  const cats = host.querySelector('#set-cats');
  const searchInput = host.querySelector('#set-search');
  const sig = new Map();
  let pointerDown = false;
  let pendingDraw = false;

  function syncGroupButtons() {
    const searching = !!st.query.trim();
    for (const btn of cats.querySelectorAll('[data-set-group]')) {
      btn.setAttribute('aria-pressed', !searching && btn.dataset.setGroup === st.group ? 'true' : 'false');
    }
  }

  function focusKey() {
    const a = document.activeElement;
    if (!a || !body.contains(a)) return null;
    if (a.id) return `#${cssEsc(a.id)}`;
    if (a.dataset?.seg) return `button[data-seg="${cssEsc(a.dataset.seg)}"][data-value="${cssEsc(a.dataset.value)}"]`;
    if (a.dataset?.openExtra) return `[data-open-extra="${cssEsc(a.dataset.openExtra)}"]`;
    if (a.dataset?.act) return `[data-act="${cssEsc(a.dataset.act)}"]${a.dataset.arg ? `[data-arg="${cssEsc(a.dataset.arg)}"]` : ''}`;
    return null;
  }

  const typingInBody = () => {
    const a = document.activeElement;
    return !!a && body.contains(a) && a.matches?.('input.field');
  };

  function draw(force = false) {
    if (!force && (pointerDown || typingInBody())) {
      pendingDraw = true;
      return;
    }
    pendingDraw = false;
    syncGroupButtons();

    const next = document.createElement('div');
    next.innerHTML = settingsBodyHtml(st, settingsEnv(st));
    const key = focusKey();

    if (force || shapeOf(body) !== shapeOf(next)) {
      body.replaceChildren(...next.childNodes);
      sig.clear();
      rowsIn(body).forEach((r) => sig.set(r.dataset.row, r.outerHTML));
    } else {
      const fresh = rowsIn(next);
      rowsIn(body).forEach((old, i) => {
        const html = fresh[i]?.outerHTML ?? '';
        if (sig.get(old.dataset.row) === html) return;
        sig.set(old.dataset.row, html);
        old.replaceWith(fresh[i]);
      });
    }

    if (key && !body.contains(document.activeElement)) {
      body.querySelector(key)?.focus({ preventScroll: true });
    }
  }

  const writer = createSettingsWriter(host, st, draw);
  const h = {
    host, ctx, st, draw,
    env: () => settingsEnv(st),
    saved: writer.saved,
    flush: writer.flush,
    reload: writer.reload,
    commit: writer.commit,
    later: writer.later,
    dropLater: writer.dropLater,
  };
  const handlers = createSettingsHandlers(h);

  const onGroupClick = (e) => {
    const btn = e.target.closest('[data-set-group]');
    if (!btn) return;
    st.group = btn.dataset.setGroup;
    rememberSettingsGroup(st.group);
    if (st.query) {
      st.query = '';
      if (searchInput) searchInput.value = '';
    }
    draw(true);
    host.closest('#view')?.scrollTo(0, 0);
  };

  const onSearchInput = () => {
    st.query = searchInput.value;
    draw(true);
  };

  const onSearchKey = (e) => {
    if (e.key === 'Escape' && st.query) {
      e.stopPropagation();
      st.query = '';
      searchInput.value = '';
      draw(true);
    }
  };

  const onBodyChange = (e) => {
    dirtyBlur.delete(e.target);
    handlers.onChange(e.target);
  };
  const onBodyInput = (e) => {
    dirtyBlur.add(e.target);
    handlers.onInput(e.target);
  };
  const onBodyClick = (e) => handlers.onClick(e);
  const dirtyBlur = new Set();

  ctx.beforePlay?.(async () => {
    for (const el of [...dirtyBlur]) {
      dirtyBlur.delete(el);
      if (el?.isConnected && body.contains(el)) handlers.onChange(el);
    }
    return writer.flush();
  });

  const onPointerDown = () => { pointerDown = true; };
  const onPointerUp = () => {
    pointerDown = false;
    setTimeout(() => pendingDraw && draw());
  };
  const onFocusOut = () => setTimeout(() => pendingDraw && draw());

  const onHostClick = async (e) => {
    if (e.target.closest('[data-open-launcher]')) {
      await writer.flush();
      ctx.openLauncher?.();
    }
  };

  cats.addEventListener('click', onGroupClick);
  searchInput?.addEventListener('input', onSearchInput);
  searchInput?.addEventListener('keydown', onSearchKey);
  host.addEventListener('click', onHostClick);
  body.addEventListener('change', onBodyChange);
  body.addEventListener('input', onBodyInput);
  body.addEventListener('click', onBodyClick);
  body.addEventListener('pointerdown', onPointerDown);
  body.addEventListener('focusout', onFocusOut);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  let hadDlss = !!store.state.dlss;
  let hadRepack = !!store.state.repack;
  let wasBusy = settingsEnv(st).gameBusy;

  ctx.on((s, why) => {
    const busy = settingsEnv(st).gameBusy;
    const dlssEnded = hadDlss && !s.dlss;
    const repackEnded = hadRepack && !s.repack;
    hadDlss = !!s.dlss;
    hadRepack = !!s.repack;

    if ((wasBusy && !busy) || dlssEnded) {
      writer.reload().catch((e) => console.error(e));
    } else if (repackEnded || why !== 'setup' || st.group === 'files' || st.query.trim()) {
      draw();
    }
    wasBusy = busy;
  });

  draw(true);
  store.refreshStorage();

  // If navigated directly to a specific row, remember its group, highlight, scroll and focus it
  if (ctx.params?.row) {
    rememberSettingsGroup(st.group);
    const rowEl = body.querySelector(`[data-row="${cssEsc(ctx.params.row)}"]`);
    if (rowEl) {
      rowEl.classList.add('set-row-focus');
      rowEl.scrollIntoView({ block: 'nearest' });
      const target = rowEl.querySelector('input:not(:disabled), select:not(:disabled), button:not(:disabled)');
      if (target) {
        target.focus({ preventScroll: true });
      } else {
        rowEl.setAttribute('tabindex', '-1');
        rowEl.focus({ preventScroll: true });
      }
    }
  }

  return () => {
    cats.removeEventListener('click', onGroupClick);
    searchInput?.removeEventListener('input', onSearchInput);
    searchInput?.removeEventListener('keydown', onSearchKey);
    host.removeEventListener('click', onHostClick);
    body.removeEventListener('change', onBodyChange);
    body.removeEventListener('input', onBodyInput);
    body.removeEventListener('click', onBodyClick);
    body.removeEventListener('pointerdown', onPointerDown);
    body.removeEventListener('focusout', onFocusOut);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    writer.dispose();
  };
}
