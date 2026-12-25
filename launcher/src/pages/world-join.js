// Join a world sub-page: enter Relay (Server ID) or Direct connect (IP & Port) details, paste Copy details,
// pick Join as profile, and either Join right away (saving the world) or save for later.
import '../style/worlds.css';
import { t } from '../i18n.js';
import { button, errText, esc, icon, patchHtml, segmented, select, textField, toast } from '../ui/index.js';
import { hasInviteToken, inviteErrorText, parseInviteText } from '../invite-model.js';
import {
  DEFAULT_PORT, PUBLIC_WORLD_RELAY, parsePort, parseShareText, resolveJoinEntryTarget, validateServerEntry,
} from '../world-server-model.js';
import {
  actionErrorBannerHtml, clientExitBannersHtml, coopSetupBannerHtml, entryErrorText, handleCommonWorldClick, inviteFeedbackHtml, inviteVersionBannerHtml, readClipboardText, saveFailsBannerHtml,
} from './world-shared.js';
import { coopStore } from './world-state.js';

const emptyDraft = () => ({
  mode: 'relay',
  name: '',
  address: '',
  port: String(DEFAULT_PORT),
  password: '',
  relay: '',
  server_id: '',
  game: '',
  savedId: null,
});

let joinDraft = emptyDraft();

export function resetJoinDraft() {
  joinDraft = emptyDraft();
}

export function render(host, ctx) {
  const stopPoll = coopStore.acquirePoll();
  let alive = true;
  let added = false;
  let form = { ...joinDraft };
  let renderedMode = '';
  let inviteFeedback = null;

  host.innerHTML = `<div class="one">
    <div id="wj-banners"></div>
    <section>
      <div class="world-invite-bar">
        ${button(t('Paste invite'), { variant: 'sm', icon: 'file-text', attrs: { 'data-wj-act': 'paste-invite' } })}
        <span class="world-invite-hint">${esc(t('Or paste an invite anywhere in this form. You can also paste just the Server ID.'))}</span>
      </div>
      <div id="wj-invite-status"></div>
      <div id="wj-ver-warn"></div>
      <div class="world-form">
        <div class="world-fld">
          <span>${esc(t('Connection type'))}</span>
          <div id="wj-mode-slot"></div>
        </div>
        <div id="wj-mode-fields"></div>
        <div class="world-fld">
          <label for="wj-name">${esc(t('World name'))}</label>
          ${textField('wj-name', form.name, t("Friend's Island"))}
        </div>
        <div id="wj-profile"></div>
        <div class="world-inline-err" id="wj-err" role="alert" hidden></div>
        <div class="acts" id="wj-acts"></div>
      </div>
      <p class="world-lead" style="margin-top:16px">${esc(t('Joining a co-op world uses a separate client profile — your single-player save is never overwritten.'))}</p>
      <p class="world-lead" id="wj-ver-note" hidden></p>
    </section>
  </div>`;

  const bannersEl = host.querySelector('#wj-banners');
  const inviteStatusEl = host.querySelector('#wj-invite-status');
  const verWarnEl = host.querySelector('#wj-ver-warn');
  const modeSlotEl = host.querySelector('#wj-mode-slot');
  const modeFieldsEl = host.querySelector('#wj-mode-fields');
  const nameInputEl = host.querySelector('#wj-name');
  const profileEl = host.querySelector('#wj-profile');
  const errEl = host.querySelector('#wj-err');
  const actsEl = host.querySelector('#wj-acts');
  const verNoteEl = host.querySelector('#wj-ver-note');

  function readInputs() {
    form.name = nameInputEl.value;
    const sidEl = host.querySelector('#wj-sid');
    if (sidEl) form.server_id = sidEl.value;
    const addrEl = host.querySelector('#wj-addr');
    if (addrEl) form.address = addrEl.value;
    const portEl = host.querySelector('#wj-port');
    if (portEl) form.port = portEl.value;
    const passEl = host.querySelector('#wj-pass');
    if (passEl) form.password = passEl.value;
    const relayEl = host.querySelector('#wj-relay');
    if (relayEl) form.relay = relayEl.value;
    const share = parseShareText(form.server_id);
    if (share) {
      form.server_id = share.server_id;
      if (share.relay) form.relay = share.relay;
      if (share.password) form.password = share.password;
    }
  }

  function renderModeFields(force = false) {
    if (!force && renderedMode === form.mode) return;
    renderedMode = form.mode;
    const isDirect = form.mode === 'direct';
    patchHtml(modeSlotEl, segmented('wj-mode', [
      { value: 'relay', label: t('Relay (Server ID)') },
      { value: 'direct', label: t('Direct connect (IP & Port)') },
    ], isDirect ? 'direct' : 'relay', { label: t('Connection type') }));

    modeFieldsEl.innerHTML = !isDirect
      ? `<div class="world-form" style="margin-top:0">
          <div class="world-fld">
            <label for="wj-sid">${esc(t('Server ID'))}</label>
            ${textField('wj-sid', form.server_id, 'my-island', { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wj-pass">${esc(t('Password (optional)'))}</label>
            ${textField('wj-pass', form.password, '')}
            <small>${esc(t('Leave blank if none'))}</small>
          </div>
          <details class="world-adv"${form.relay ? ' open' : ''}>
            <summary>${icon('chevron-right')}<span>${esc(t('Advanced network settings'))}</span></summary>
            <div class="world-adv-body">
              <div class="world-fld">
                <label for="wj-relay">${esc(t('Custom relay address (optional)'))}</label>
                ${textField('wj-relay', form.relay, PUBLIC_WORLD_RELAY, { mono: true })}
              </div>
            </div>
          </details>
        </div>`
      : `<div class="world-form" style="margin-top:0">
          <div class="world-fld">
            <label for="wj-addr">${esc(t('Server address'))}</label>
            ${textField('wj-addr', form.address, 'example.com', { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wj-port">${esc(t('Port'))}</label>
            ${textField('wj-port', form.port, String(DEFAULT_PORT), { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wj-pass">${esc(t('Password (optional)'))}</label>
            ${textField('wj-pass', form.password, '')}
            <small>${esc(t('Leave blank if none'))}</small>
          </div>
        </div>`;
  }

  function buildValidatedEntry() {
    readInputs();
    const effectiveName = form.name.trim() || (form.mode === 'direct' ? form.address : form.server_id).trim();
    const candidate = form.mode === 'direct'
      ? { mode: 'direct', name: effectiveName, address: form.address, port: form.port, password: form.password, relay: '', server_id: '' }
      : { mode: 'relay', name: effectiveName, address: '', port: DEFAULT_PORT, password: form.password, relay: form.relay, server_id: form.server_id };
    const code = validateServerEntry(candidate);
    if (code) {
      errEl.textContent = entryErrorText(code);
      errEl.hidden = false;
      return null;
    }
    errEl.hidden = true;
    return {
      id: `srv-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      name: candidate.name.trim(),
      address: candidate.address.trim(),
      port: parsePort(candidate.port, DEFAULT_PORT) ?? DEFAULT_PORT,
      password: candidate.password,
      relay: candidate.relay.trim(),
      server_id: candidate.server_id.trim(),
    };
  }

  function draw(appState) {
    const coop = coopStore.state;
    renderModeFields();

    const banners = [
      actionErrorBannerHtml(coop),
      saveFailsBannerHtml(coop.status, coop.stopPending),
      coopSetupBannerHtml(coop, appState),
      clientExitBannersHtml(coop.status, coop.profiles),
    ].filter(Boolean).join('');
    patchHtml(bannersEl, banners);
    patchHtml(inviteStatusEl, inviteFeedbackHtml(inviteFeedback));
    patchHtml(verWarnEl, inviteVersionBannerHtml(form.game, coop.game));

    const profiles = coop.profiles ?? [];
    if (profiles.length > 1) {
      if (document.activeElement?.id !== 'wj-join-profile') {
        patchHtml(profileEl, `<div class="world-fld">
          <label for="wj-join-profile">${esc(t('Join as'))}</label>
          ${select('wj-join-profile', profiles.map((p) => [p.id, p.name]), coop.joinProfileId, { label: t('Join as'), disabled: coop.busy })}
          <small>${esc(t('Default keeps your current co-op identity, bag, and name. Pick another profile to join as a separate player.'))}</small>
        </div>`);
      }
    } else {
      patchHtml(profileEl, '');
    }

    const setupNotReady = Boolean(coop.setup && coop.setup.state !== 'ready');
    const busy = Boolean(coop.busy || coop.joiningId);
    patchHtml(actsEl, [
      button(coop.joiningId ? t('Launching...') : t('Join'), {
        variant: 'primary sm',
        icon: coop.joiningId ? 'loader-circle' : 'users',
        busy: Boolean(coop.joiningId),
        disabled: busy || setupNotReady,
        reason: setupNotReady ? t('Co-op is not set up yet') : '',
        attrs: { 'data-wj-act': 'join' },
      }),
      button(t('Add world'), {
        variant: 'sm',
        icon: 'plus',
        disabled: busy,
        attrs: { 'data-wj-act': 'save' },
      }),
    ].join(''));

    if (coop.game) {
      verNoteEl.textContent = `${t('Version')}: ${coop.game}`;
      verNoteEl.hidden = false;
    } else {
      verNoteEl.hidden = true;
    }
  }

  function syncDraft() {
    readInputs();
    joinDraft = { ...form };
  }

  function applyInviteText(text) {
    const res = parseInviteText(text, { expect: 'world' });
    if (!res.ok) {
      inviteFeedback = { ok: false, error: inviteErrorText(res) };
      draw(ctx.state);
      return;
    }
    const inv = res.invite;
    form = {
      mode: inv.mode,
      name: inv.name || '',
      address: inv.address || '',
      port: String(inv.port || DEFAULT_PORT),
      password: inv.password || '',
      relay: inv.relay || '',
      server_id: inv.server_id || '',
      game: inv.game || '',
    };
    nameInputEl.value = form.name;
    joinDraft = { ...form };
    inviteFeedback = { ok: true, invite: inv };
    errEl.hidden = true;
    renderModeFields(true);
    draw(ctx.state);
  }

  const onClick = async (e) => {
    if (handleCommonWorldClick(e.target, ctx, coopStore)) return;

    const segBtn = e.target.closest('[data-seg="wj-mode"]');
    if (segBtn && !segBtn.disabled) {
      readInputs();
      form.mode = segBtn.dataset.value === 'direct' ? 'direct' : 'relay';
      joinDraft = { ...form };
      errEl.hidden = true;
      renderModeFields(true);
      return;
    }

    const actBtn = e.target.closest('[data-wj-act]');
    if (!actBtn || actBtn.disabled) return;
    if (actBtn.dataset.wjAct === 'paste-invite') {
      const clip = await readClipboardText();
      if (!clip.ok) {
        inviteFeedback = { ok: false, error: clip.error };
        draw(ctx.state);
        return;
      }
      applyInviteText(clip.text);
      return;
    }
    const entry = buildValidatedEntry();
    if (!entry) return;

    if (actBtn.dataset.wjAct === 'save') {
      try {
        const target = resolveJoinEntryTarget(coopStore.state.servers, entry, form.savedId);
        if (target.id) entry.id = target.id;
        await coopStore.saveFriend(entry, target.replaceId, { dropId: target.dropId });
        added = true;
        resetJoinDraft();
        toast(target.replaceId ? t('World updated') : t('World added'), 'ok');
        ctx?.back?.();
      } catch (err) {
        toast(errText(err), 'error');
      }
      return;
    }

    if (actBtn.dataset.wjAct === 'join') {
      try {
        const target = resolveJoinEntryTarget(coopStore.state.servers, entry, form.savedId);
        if (target.id) entry.id = target.id;
        await coopStore.saveFriend(entry, target.replaceId, { dropId: target.dropId });
        form.savedId = entry.id;
        joinDraft = { ...form };
        const ok = await coopStore.joinFriend(entry);
        if (ok) {
          added = true;
          resetJoinDraft();
          if (alive) ctx?.openSubpage?.('world-friend', { id: entry.id, name: entry.name });
        }
      } catch (err) {
        toast(errText(err), 'error');
      }
    }
  };

  const onInput = () => {
    syncDraft();
  };

  const onPaste = (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    const isInput = e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA';
    if (!hasInviteToken(text) && isInput) return;
    if (!text.trim()) return;
    e.preventDefault();
    applyInviteText(text);
  };

  const onChange = (e) => {
    if (e.target.id === 'wj-join-profile') coopStore.setJoinProfile(e.target.value);
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('paste', onPaste);
  host.addEventListener('change', onChange);

  const offStore = ctx?.on?.((s) => draw(s));
  coopStore.ensureLoaded().then(() => { if (alive) draw(ctx.state); });
  draw(ctx.state);

  return () => {
    if (!added) syncDraft();
    alive = false;
    stopPoll();
    offStore?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onInput);
    host.removeEventListener('paste', onPaste);
    host.removeEventListener('change', onChange);
  };
}
