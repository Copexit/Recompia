// Installed mods section on the Mods tab: switch, expandable details, version, hub updates,
// load order, conflicts/errors, locks & unlocking, per-mod settings, scope/profile overrides,
// open mods folder, and automatic mod updates preference.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { gamePhase } from '../action.js';
import { modLine, modState, sharingText } from '../achievements-model.js';
import {
  allowQuestion, badges, byLine, canMove, cardSummary, installQuestion, isSlider, keepScope,
  lockAction, scopeArgs, scopeOf, scopeOptions, scopeSummary, settingValue, tagLabel,
  unlockQuestion, updatesById,
} from '../mods-model.js';
import { store } from '../store.js';
import {
  button, confirm, errText, esc, icon, metaJoin, problem, progress, row, select, slider, textField, toast,
  toggleSwitch,
} from '../ui/index.js';

const REPORT_URL = 'https://github.com/Dittobyte/modtopia/issues/new';
const gameActive = (s) => ['starting', 'running', 'finishing'].includes(gamePhase(s.game));
const questionHtml = (q) => q.lines.map((l) => `<p>${esc(l)}</p>`).join('');

function chipHtml(b) {
  const cls = b.kind ? `mod-tag ${b.kind}` : 'mod-tag';
  const ic = b.icon ? icon(b.icon) : '';
  return `<span class="${cls}">${ic}<span>${esc(b.text)}</span></span>`;
}

export function mountInstalled(host, ctx, { coop = false, initialScope = null, focusModId = '' } = {}) {
  const kind = coop ? 'coop' : 'profiles';
  const inheritLabel = coop ? t('Same as Solo') : t('Use global');
  const open = new Set();

  let disposed = false;
  let pendingFocusMod = focusModId || '';
  let view = null;
  let listError = '';
  let scopes = null;
  let scope = coop ? null : initialScope;
  let updates = new Map();
  let autoUpdate = false;
  let busy = false;
  let updatingId = '';
  const inFlight = new Set();
  const dirtyControls = new Set();

  host.innerHTML = `
    <div id="mods-banners"></div>
    <section class="mods-section" id="mods-installed-section">
      <div class="mods-sec-head">
        <h2 class="page-title">${esc(t('Mods'))}</h2>
        <div class="mods-head-tools">
          <div id="mods-scope-slot"></div>
          ${!coop ? button(t('Browse mods'), {
            icon: 'search',
            attrs: { 'data-act': 'browse', 'data-focus-key': 'open-mods-browse' },
          }) : ''}
        </div>
      </div>
      <p class="dim mods-lead" id="mods-scope-note"></p>
      <div id="mods-list"></div>
      <div id="mods-footer"></div>
    </section>
  `;

  const bannersEl = host.querySelector('#mods-banners');
  const scopeSlotEl = host.querySelector('#mods-scope-slot');
  const scopeNoteEl = host.querySelector('#mods-scope-note');
  const listEl = host.querySelector('#mods-list');
  const footerEl = host.querySelector('#mods-footer');

  const isLockedBusy = (s = store.state) => busy || gameActive(s) || s.starting || !!s.task;
  const busyReason = (s = store.state) => (
    gameActive(s) ? t('Close the game to change your mods.')
      : s.task ? (s.task.label || t('One moment'))
        : busy || s.starting ? t('One moment') : ''
  );

  function focusKey() {
    const a = document.activeElement;
    if (!a || !host.contains(a)) return null;
    if (a.id) return `#${CSS.escape(a.id)}`;
    if (a.dataset?.focusKey) return `[data-focus-key="${CSS.escape(a.dataset.focusKey)}"]`;
    if (a.dataset?.act) {
      const idPart = a.dataset.id ? `[data-id="${CSS.escape(a.dataset.id)}"]` : '';
      const keyPart = a.dataset.key ? `[data-key="${CSS.escape(a.dataset.key)}"]` : '';
      return `[data-act="${CSS.escape(a.dataset.act)}"]${idPart}${keyPart}`;
    }
    return null;
  }

  function restoreFocus(key) {
    if (!key || host.contains(document.activeElement)) return;
    host.querySelector(key)?.focus({ preventScroll: true });
  }

  function patchNode(node, html) {
    if (!node || node.dataset.html === html) return;
    const key = focusKey();
    node.innerHTML = html;
    node.dataset.html = html;
    restoreFocus(key);
  }

  function drawBanners() {
    const s = store.state;
    const parts = [];
    if (s.app?.readiness?.kind === 'mods') {
      const dis = !!s.task || s.starting;
      parts.push(problem({
        tone: 'warn',
        title: t('Set up again'),
        body: fromBackend(s.app.readiness.detail),
        actions: button(t('Set up again'), {
          variant: 'sm',
          icon: 'wrench',
          disabled: dis,
          reason: dis ? (s.task?.label || t('One moment')) : '',
          attrs: { 'data-act': 'setup' },
        }),
      }));
    }
    if (gameActive(s)) {
      parts.push(problem({ tone: 'info', body: t('Close the game to change your mods.') }));
    } else if (s.task) {
      parts.push(problem({ tone: 'info', body: s.task.label || t('One moment') }));
    }
    patchNode(bannersEl, parts.join(''));
  }

  function drawScopeHeader() {
    if (coop) {
      patchNode(scopeSlotEl, `<span class="mod-tag">${esc(t('Co-op'))}</span>`);
    } else if ((scopes?.length ?? 0) > 1) {
      const dis = isLockedBusy();
      const html = `<div class="mods-scope-pick">
        <label class="dim" for="mods-scope">${esc(t('Settings for'))}</label>
        ${select('mods-scope', scopeOptions(kind, scopes), scope ?? '', {
          label: t('Settings for'),
          disabled: dis,
          reason: busyReason(),
        })}
      </div>`;
      patchNode(scopeSlotEl, html);
    } else {
      patchNode(scopeSlotEl, '');
    }

    const summary = scopeSummary(kind, scopes, scope);
    if (scopeNoteEl.textContent !== summary) scopeNoteEl.textContent = summary;
    scopeNoteEl.hidden = !summary;
  }

  function lockButtonHtml(item, what) {
    const act = lockAction(item);
    if (!act) return '';
    const dis = isLockedBusy();
    const label = act === 'unlock' ? t('Unlock') : t('Lock');
    return button(label, {
      variant: 'quiet sm',
      icon: act === 'unlock' ? 'lock-open' : 'lock',
      disabled: dis,
      reason: busyReason(),
      attrs: { 'data-act': act, 'data-id': what },
    });
  }

  function settingRowHtml(m, s, si, mi) {
    const id = `mod-${mi}-set-${si}`;
    const dis = isLockedBusy() || s.locked;
    const reason = s.locked
      ? t('Sharing is locked on. Unlock it to switch sharing off.')
      : busyReason();
    const attrs = { 'data-mod': m.id, 'data-key': s.key, 'data-kind': s.kind };
    let ctl = '';

    if (s.kind === 'bool') {
      ctl = toggleSwitch(id, s.number !== 0, {
        disabled: dis,
        reason,
        attrs: { ...attrs, 'data-act': 'setting-toggle' },
      });
    } else if (s.kind === 'choice') {
      ctl = select(id, s.choices.map((c, k) => [String(k), c]), String(s.number), {
        label: s.label,
        disabled: dis,
        reason,
        attrs,
      });
    } else if (isSlider(s)) {
      ctl = slider(id, s.min, s.max, s.number, {
        step: s.step > 0 ? s.step : 'any',
        label: s.label,
        disabled: dis,
        reason,
        attrs,
      });
    } else {
      ctl = textField(id, s.text, '', {
        mono: s.kind === 'key',
        label: s.label,
        disabled: dis,
        reason,
        attrs,
      });
    }

    const extraBtns = lockButtonHtml(s, 'sharing') + (scope ? button(s.overridden ? inheritLabel : t('Override'), {
      variant: 'sm',
      disabled: dis,
      reason,
      attrs: { 'data-act': 'setting-inheritance', 'data-id': m.id, 'data-key': s.key },
    }) : '');

    const detailParts = [s.description || ''];
    if (s.restart) detailParts.push(t('(after a restart of the game)'));
    if (scope) detailParts.push(s.overridden ? t('Override') : t('Inherited'));

    return row(s.label, ctl + extraBtns, {
      detailHtml: metaJoin(detailParts),
      reason: s.locked ? t('Sharing is locked on. Unlock it to switch sharing off.') : '',
      id: `mod-${mi}-set-lbl-${si}`,
    });
  }

  function modItemHtml(m, mi, list) {
    const opened = open.has(m.id);
    const name = m.name || m.id;
    const updCard = !coop ? updates.get(m.id) : null;
    const isUpdating = updatingId === m.id;
    const disGlobal = isLockedBusy();
    const reasonGlobal = busyReason();

    const summary = cardSummary(m, 140) || byLine(m);
    const metaHtml = metaJoin([summary, m.version]);
    const allBadges = badges(m);
    if (updCard) allBadges.unshift({ text: t('Update {version}', { version: updCard.version }), kind: 'upd' });

    let switchHtml = '';
    if (scope) {
      const val = m.enabled_override == null ? 'inherit' : m.enabled_override ? 'on' : 'off';
      const dis = disGlobal || m.locked;
      const reason = m.locked
        ? t('Locked: the launcher keeps it on, so your achievements and stats are recorded. Unlock it to switch it off or remove it.')
        : reasonGlobal;
      switchHtml = select(`mod-on-${mi}`, [
        ['inherit', `${inheritLabel} (${m.global_enabled ? t('On') : t('Off')})`],
        ['on', t('On')],
        ['off', t('Off')],
      ], val, {
        label: t('{name} on', { name }),
        disabled: dis,
        reason,
        attrs: { 'data-enabled': m.id },
      });
    } else {
      const lockedOn = m.locked && m.enabled;
      const dis = disGlobal || lockedOn;
      const reason = lockedOn
        ? t('Locked: the launcher keeps it on, so your achievements and stats are recorded. Unlock it to switch it off or remove it.')
        : reasonGlobal;
      switchHtml = toggleSwitch(`mod-on-${mi}`, !!m.enabled, {
        label: t('{name} on', { name }),
        disabled: dis,
        reason,
        attrs: { 'data-act': 'toggle-mod', 'data-id': m.id },
      });
    }

    const updateBtn = updCard ? button(isUpdating ? t('Updating') : t('Update'), {
      variant: 'sm',
      icon: isUpdating ? 'loader-circle' : 'download',
      busy: isUpdating,
      disabled: disGlobal,
      reason: reasonGlobal || t('Update to {version}', { version: updCard.version }),
      attrs: { 'data-act': 'update-mod', 'data-id': m.id },
    }) : '';

    const msg = m.message && (m.state === 'error' || m.enabled)
      ? problem({
          tone: m.state === 'error' ? 'danger' : 'warn',
          icon: m.state === 'error' ? 'circle-x' : 'circle-alert',
          body: fromBackend(m.message),
          cls: 'mod-msg',
          role: 'status',
        })
      : '';

    const installingBar = isUpdating
      ? `<div class="mod-updating">${progress(null, { label: t('Updating {name}', { name }) })}</div>`
      : '';

    let detailHtml = '';
    if (opened) {
      const achHtml = m.id === view.achievements_mod
        ? `<p class="mod-detail-text">${esc(modLine(modState(view, m.id)))}</p><p class="dim mod-detail-note">${esc(sharingText())}</p>`
        : '';
      const tagChips = (m.tags || []).map((tg) => chipHtml({ text: tagLabel(tg), kind: '' })).join('');
      const facts = [
        byLine(m),
        m.source ? t('File: {file}', { file: m.source }) : '',
        m.hook_points > 0 ? t('Hook points: {count}', { count: m.hook_points }) : '',
      ].filter(Boolean);
      const setsHtml = m.settings?.length
        ? `<div class="mod-settings"><div class="rows">${m.settings.map((s, si) => settingRowHtml(m, s, si, mi)).join('')}</div></div>`
        : '';
      const moveEarlierDis = disGlobal || !canMove(list, mi, -1);
      const moveLaterDis = disGlobal || !canMove(list, mi, 1);
      const removeDis = disGlobal || m.locked;
      const removeReason = m.locked
        ? t('Unlock it to switch it off or remove it.')
        : reasonGlobal;

      const extraDesc = m.description && m.description.trim() !== summary ? m.description : '';
      detailHtml = `<div class="mod-detail">
        ${extraDesc ? `<p class="mod-detail-text selectable">${esc(extraDesc)}</p>` : ''}
        <p class="dim mod-detail-meta selectable">${metaJoin(facts)}</p>
        ${allBadges.length || tagChips ? `<div class="mod-chips">${allBadges.map(chipHtml).join('')}${tagChips}</div>` : ''}
        ${achHtml}
        ${setsHtml}
        <div class="acts mod-actions">
          ${!scope && !coop ? button(t('Earlier'), {
            variant: 'quiet sm',
            icon: 'arrow-up',
            disabled: moveEarlierDis,
            reason: moveEarlierDis ? (reasonGlobal || t('Already first in load order.')) : t('Load {name} earlier', { name }),
            attrs: { 'data-act': 'up', 'data-id': m.id, 'aria-label': t('Load {name} earlier', { name }) },
          }) + button(t('Later'), {
            variant: 'quiet sm',
            icon: 'arrow-down',
            disabled: moveLaterDis,
            reason: moveLaterDis ? (reasonGlobal || t('Already last in load order.')) : t('Load {name} later', { name }),
            attrs: { 'data-act': 'down', 'data-id': m.id, 'aria-label': t('Load {name} later', { name }) },
          }) : ''}
          ${updCard ? button(t('Update to {version}', { version: updCard.version }), {
            variant: 'sm',
            icon: 'download',
            disabled: disGlobal,
            reason: reasonGlobal,
            attrs: { 'data-act': 'update-mod', 'data-id': m.id },
          }) : ''}
          <span class="sp"></span>
          ${lockButtonHtml(m, 'mod')}
          ${!scope && !coop ? button(t('Remove'), {
            variant: 'danger sm',
            icon: 'trash-2',
            disabled: removeDis,
            reason: removeReason,
            attrs: { 'data-act': 'remove', 'data-id': m.id },
          }) : ''}
        </div>
      </div>`;
    }

    const compactChips = !opened
      ? allBadges.filter((b) => b.kind === 'danger' || b.kind === 'warn' || b.kind === 'upd' || b.text === t('Locked'))
      : [];

    return `<div class="mod-item${opened ? ' open' : ''}" data-mod-id="${esc(m.id)}">
      <div class="row mod-row">
        <button type="button" class="mod-fold" data-act="fold" data-id="${esc(m.id)}" aria-expanded="${opened ? 'true' : 'false'}" aria-label="${esc(opened ? t('Hide {name}', { name }) : t('Show {name}', { name }))}">
          ${icon(opened ? 'chevron-down' : 'chevron-right', 'mod-chev')}
          <span class="mod-fold-tx">
            <span class="mod-title-line">
              <span class="row-label">${esc(name)}</span>
              ${compactChips.map(chipHtml).join('')}
            </span>
            <small class="row-detail num">${metaHtml}</small>
            ${m.locked ? `<small class="disabled-why">${esc(t('Locked: the launcher keeps it on, so your achievements and stats are recorded. Unlock it to switch it off or remove it.'))}</small>` : ''}
          </span>
        </button>
        <div class="row-control mod-row-controls">
          ${updateBtn}
          ${switchHtml}
        </div>
      </div>
      ${installingBar}
      ${msg}
      ${detailHtml}
    </div>`;
  }

  function drawList() {
    if (listError) {
      patchNode(listEl, problem({
        tone: 'danger',
        icon: 'circle-x',
        title: t('Could not load mods'),
        body: listError,
        actions: button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-act': 'reload' } }),
      }));
      return;
    }
    if (!view) {
      patchNode(listEl, `<div class="mods-loading">${icon('loader-circle', 'spin')}<span>${esc(t('Loading'))}</span></div>`);
      return;
    }
    if (!view.mods.length) {
      patchNode(listEl, `<div class="mods-empty">
        ${icon('puzzle')}
        <div>
          <strong>${esc(t('No mods yet'))}</strong>
          <p class="dim">${esc(t('Find mods under Browse, or put them into the mods folder.'))}</p>
        </div>
      </div>`);
      return;
    }
    const itemsHtml = view.mods.map((m, i) => modItemHtml(m, i, view.mods)).join('');
    const orderNote = !scope && !coop && view.mods.length > 1
      ? `<p class="dim mods-order-note">${esc(t('Mods load from the top down: on the same game file, the one further down wins.'))}</p>`
      : '';
    const restoreLocked = !coop && view.achievements_mod
      && !view.mods.some((m) => m.id === view.achievements_mod)
      && view.locks && !view.locks.kept
      ? `<div class="row mod-restore-row">
          <div class="row-text">
            <span class="row-label">${esc(t('Community Achievements'))}</span>
            <small class="row-detail">${esc(t('Unlocked and removed. Lock it again to install and switch it back on.'))}</small>
          </div>
          <div class="row-control">${button(t('Lock'), { variant: 'sm', icon: 'lock', disabled: isLockedBusy(), reason: busyReason(), attrs: { 'data-act': 'lock', 'data-id': 'mod' } })}</div>
        </div>`
      : '';

    patchNode(listEl, `<div class="rows mods-rows">${itemsHtml}${restoreLocked}</div>${orderNote}`);
  }

  function drawFooter() {
    const dis = isLockedBusy();
    const acts = [];
    acts.push(button(t('Open mods folder'), {
      variant: coop ? '' : 'quiet',
      icon: 'folder-open',
      attrs: { 'data-act': 'folder' },
    }));
    acts.push(button(t('Reload'), {
      variant: 'quiet',
      icon: 'refresh-cw',
      disabled: busy,
      reason: busy ? t('One moment') : '',
      attrs: { 'data-act': 'reload' },
    }));
    acts.push(button(t('Report a problem'), {
      variant: 'quiet',
      icon: 'external-link',
      attrs: { 'data-act': 'link', 'data-url': REPORT_URL },
    }));

    const localHint = !coop
      ? `<p class="dim mods-local-hint">${esc(t('To add a mod from a file, put the .pkmod file, mod folder, or zip into the mods folder, then press Reload.'))}</p>`
      : '';

    const autoRow = !scope && !coop
      ? `<div class="mods-pref-rows"><div class="rows">${row(
          t('Update mods automatically'),
          toggleSwitch('mods-auto-update', autoUpdate, {
            disabled: dis,
            reason: busyReason(),
            attrs: { 'data-act': 'auto-update' },
          }),
          { detail: t('Once each time the launcher starts, from the mod hub. Mods you switched off stay off.'), id: 'mods-auto-update-lbl' },
        )}</div></div>`
      : '';

    patchNode(footerEl, `<div class="acts">${acts.join('')}</div>${localHint}${autoRow}`);
  }

  function drawAll() {
    if (disposed) return;
    drawBanners();
    drawScopeHeader();
    drawList();
    drawFooter();
  }

  function apply(call, doneMsg) {
    if (busy) return Promise.resolve(false);
    const key = focusKey();
    busy = true;
    drawAll();
    const task = (async () => {
      try {
        view = await call();
        if (!coop && scopeOf(kind, view) !== scope) {
          view = await api.modsList(scopeArgs(kind, scope));
        }
        if (doneMsg) toast(doneMsg, 'ok');
        return true;
      } catch (e) {
        toast(errText(e), 'error');
        return false;
      } finally {
        busy = false;
        if (!disposed) {
          drawAll();
          restoreFocus(key);
          store.refresh();
        }
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    return task;
  }

  async function loadList() {
    try {
      if (coop) {
        scopes = null;
        scope = null;
        view = await api.modsList({});
      } else {
        const res = await api.profilesList().catch(() => ({ profiles: [] }));
        scopes = res.profiles || [];
        scope = keepScope(kind, scopes, scope);
        view = await api.modsList(scopeArgs(kind, scope));
      }
      listError = '';
    } catch (e) {
      listError = errText(e);
    }
    drawAll();
    if (pendingFocusMod && !disposed) {
      const id = pendingFocusMod;
      pendingFocusMod = '';
      const escId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
      const card = listEl.querySelector(`[data-mod-id="${escId}"]`);
      if (card) {
        card.scrollIntoView?.({ block: 'nearest' });
        const target = card.querySelector('button[role="switch"]:not(:disabled), select:not(:disabled), button:not(:disabled)');
        target?.focus?.({ preventScroll: true });
      }
    }
  }

  async function loadUpdatesQuietly() {
    if (coop) return;
    try {
      const cat = await api.modsCatalog({ refresh: false });
      if (disposed) return;
      updates = updatesById(cat);
      drawList();
    } catch {
      // Offline or hub unreachable: no update badges shown
    }
  }

  async function saveAutoUpdate(on) {
    autoUpdate = on;
    drawFooter();
    try {
      const cfg = await api.getConfig();
      await api.saveConfig({ config: { ...cfg, mods_auto_update: on } });
    } catch (e) {
      autoUpdate = !on;
      toast(errText(e), 'error');
      drawFooter();
    }
  }

  async function toggleModGlobal(id) {
    const m = view?.mods.find((x) => x.id === id);
    if (!m) return;
    const on = !m.enabled;
    let allow = false;
    if (on && m.needs_yes) {
      const q = allowQuestion(m);
      allow = await confirm({ title: q.title, html: questionHtml(q), ok: q.ok });
      if (!allow) return;
    }
    await apply(() => api.modsSetEnabled({ id: m.id, on, allow, ...scopeArgs(kind, scope), inherit: false }));
  }

  async function switchModProfile(sel) {
    const m = view?.mods.find((x) => x.id === sel.dataset.enabled);
    if (!m) return;
    const inherit = sel.value === 'inherit';
    const on = inherit ? m.global_enabled : sel.value === 'on';
    let allow = false;
    if (on && m.needs_yes) {
      const q = allowQuestion(m);
      allow = await confirm({ title: q.title, html: questionHtml(q), ok: q.ok });
      if (!allow) { drawList(); return; }
    }
    await apply(() => api.modsSetEnabled({ id: m.id, on, allow, ...scopeArgs(kind, scope), inherit }));
  }

  async function updateInstalledMod(id) {
    const card = updates.get(id);
    if (!card) return;
    const q = installQuestion(card);
    if (!await confirm({ title: q.title, html: questionHtml(q), ok: q.ok })) return;
    updatingId = id;
    const ok = await apply(() => api.modsInstall({ id: card.id }), t('{name} is installed', { name: card.name }));
    updatingId = '';
    if (ok) {
      store.notifyActivity?.({ kind: 'mod-update', tone: 'ok', title: t('{name} is installed', { name: card.name }) });
      await loadUpdatesQuietly();
    } else drawList();
  }

  async function removeMod(id) {
    const m = view?.mods.find((x) => x.id === id);
    if (!m) return;
    const yes = await confirm({
      title: t('Remove {name}?', { name: m.name || m.id }),
      body: t('{file} is deleted from the mods folder. Its settings are kept, in case you install it again.', { file: m.source }),
      ok: t('Remove'),
      danger: true,
    });
    if (yes) {
      const ok = await apply(() => api.modsRemove({ id }), t('{name} was removed', { name: m.name || m.id }));
      if (ok) loadUpdatesQuietly();
    }
  }

  async function setLock(what, locked) {
    if (!locked) {
      const q = unlockQuestion(what);
      if (!await confirm({ title: q.title, html: questionHtml(q), ok: q.ok, danger: true })) return;
    }
    await apply(() => api.modsSetLock({ what, locked }), locked ? t('Locked again') : t('Unlocked'));
  }

  function commitSetting(modId, key, control) {
    const m = view?.mods.find((x) => x.id === modId);
    const s = m?.settings.find((x) => x.key === key);
    if (!s) return Promise.resolve(true);
    return apply(() => api.modsSetSetting({ id: m.id, key: s.key, ...settingValue(s, control), ...scopeArgs(kind, scope) }));
  }

  async function flush() {
    for (const c of [...dirtyControls]) {
      dirtyControls.delete(c);
      if (c?.isConnected && c.dataset?.mod && c.dataset?.key) {
        const ok = await commitSetting(c.dataset.mod, c.dataset.key, c);
        if (!ok) return false;
      }
    }
    if (!inFlight.size) return true;
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  const onClick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const id = b.dataset.id;
    switch (b.dataset.act) {
      case 'fold':
        if (!open.delete(id)) open.add(id);
        drawList();
        return;
      case 'toggle-mod':
        toggleModGlobal(id);
        return;
      case 'update-mod':
        updateInstalledMod(id);
        return;
      case 'setting-toggle': {
        const next = b.getAttribute('aria-checked') !== 'true';
        commitSetting(b.dataset.mod, b.dataset.key, { checked: next });
        return;
      }
      case 'setting-inheritance': {
        const m = view?.mods.find((x) => x.id === id);
        const s = m?.settings.find((x) => x.key === b.dataset.key);
        if (!s || !scope) return;
        const val = settingValue(s, { checked: s.number !== 0, value: s.kind === 'choice' ? s.number : s.text });
        apply(() => api.modsSetSetting({ id, key: s.key, ...val, ...scopeArgs(kind, scope), inherit: !!s.overridden }));
        return;
      }
      case 'up':
        apply(() => api.modsMove({ id, delta: -1 }));
        return;
      case 'down':
        apply(() => api.modsMove({ id, delta: 1 }));
        return;
      case 'remove':
        removeMod(id);
        return;
      case 'unlock':
        setLock(id, false);
        return;
      case 'lock':
        setLock(id, true);
        return;
      case 'auto-update':
        saveAutoUpdate(b.getAttribute('aria-checked') !== 'true');
        return;
      case 'browse':
        ctx?.openSubpage?.('mods-browse');
        return;
      case 'folder':
        api.openModsDir().catch((err) => toast(errText(err), 'error'));
        return;
      case 'link':
        api.openLink({ url: b.dataset.url }).catch((err) => toast(errText(err), 'error'));
        return;
      case 'reload':
        loadList();
        loadUpdatesQuietly();
        return;
      case 'setup':
        store.startSetup();
        return;
    }
  };

  const onChange = (e) => {
    const c = e.target;
    if (c.id === 'mods-scope') {
      if (busy) return;
      scope = c.value || null;
      apply(async () => {
        view = null;
        try {
          const next = await api.modsList(scopeArgs(kind, scope));
          listError = '';
          return next;
        } catch (err) {
          listError = errText(err);
          throw err;
        }
      });
      return;
    }
    if (c.dataset?.enabled) {
      switchModProfile(c);
      return;
    }
    if (c.dataset?.mod && c.dataset?.key) {
      dirtyControls.delete(c);
      commitSetting(c.dataset.mod, c.dataset.key, c);
    }
  };

  const onInput = (e) => {
    const c = e.target;
    if (c?.dataset?.mod && c?.dataset?.key) dirtyControls.add(c);
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  ctx?.beforePlay?.(flush);

  const offStore = ctx?.on?.((_s, why) => {
    if (['app', 'game', 'task', 'setup', 'update', 'storage'].includes(why)) drawAll();
  });

  api.getConfig()
    .then((c) => {
      if (disposed) return;
      autoUpdate = !!c?.mods_auto_update;
      drawFooter();
    })
    .catch((err) => console.warn('get_config', err));

  drawAll();
  loadList();
  loadUpdatesQuietly();

  return {
    dispose() {
      disposed = true;
      dirtyControls.clear();
      host.removeEventListener('click', onClick);
      host.removeEventListener('change', onChange);
      host.removeEventListener('input', onInput);
      offStore?.();
    },
  };
}
