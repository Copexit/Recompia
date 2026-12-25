// Saved friend's world sub-page: join, copy connection info, edit details (relay or direct), paste Copy details,
// pick Join as profile, and remove world. Shows client exit errors at top with Try again.
import '../style/worlds.css';
import { t } from '../i18n.js';
import { button, confirm, errText, esc, patchHtml, segmented, select, textField, toast } from '../ui/index.js';
import { encodeWorldInvite, hasInviteToken, inviteErrorText, parseInviteText } from '../invite-model.js';
import {
  DEFAULT_PORT, PUBLIC_WORLD_RELAY, entryUsesRelay, formatConnectAddress, parsePort,
  validateServerEntry,
} from '../world-server-model.js';
import {
  actionErrorBannerHtml, clientExitBannersHtml, coopSetupBannerHtml, copyWithFeedback, entryErrorText, handleCommonWorldClick, inviteFeedbackHtml, invitePasswordOptionHtml, inviteVersionBannerHtml, readClipboardText, saveFailsBannerHtml,
} from './world-shared.js';
import { coopStore, lastPlayTarget } from './world-state.js';

export function render(host, ctx) {
  const stopPoll = coopStore.acquirePoll();
  let alive = true;
  let serverIdParam = ctx?.params?.id || '';
  let initialized = false;
  let form = {
    mode: 'relay',
    name: '',
    address: '',
    port: String(DEFAULT_PORT),
    password: '',
    relay: '',
    server_id: '',
  };
  let renderedMode = '';
  let formError = '';
  let savedSnapshot = null;
  let removed = false;
  let includePassword = false;
  let inviteFeedback = null;
  let inviteGame = '';

  host.innerHTML = `<div class="one">
    <div id="wf-banners"></div>
    <section id="wf-body">
      <div class="acts" id="wf-quick"></div>
      <div id="wf-invite-pw"></div>
      <div id="wf-invite-status"></div>
      <div id="wf-profile"></div>
      <div class="world-form" id="wf-form">
        <div class="world-fld">
          <span>${esc(t('Connection type'))}</span>
          <div id="wf-mode-slot"></div>
        </div>
        <div class="world-fld">
          <label for="wf-name">${esc(t('World name'))}</label>
          ${textField('wf-name', '', t("Friend's Island"))}
        </div>
        <div id="wf-mode-fields"></div>
        <div class="world-inline-err" id="wf-err" role="alert" hidden></div>
        <div class="acts" id="wf-form-acts">
          ${button(t('Save changes'), { variant: 'primary sm', icon: 'check', attrs: { 'data-wf-act': 'save' } })}
          ${button(t('Remove'), { variant: 'danger sm', icon: 'trash-2', attrs: { 'data-wf-act': 'remove' } })}
        </div>
      </div>
      <p class="world-lead" style="margin-top:16px">${esc(t('Joining a co-op world uses a separate client profile — your single-player save is never overwritten.'))}</p>
    </section>
  </div>`;

  const bannersEl = host.querySelector('#wf-banners');
  const quickEl = host.querySelector('#wf-quick');
  const invitePwEl = host.querySelector('#wf-invite-pw');
  const inviteStatusEl = host.querySelector('#wf-invite-status');
  const profileEl = host.querySelector('#wf-profile');
  const modeSlotEl = host.querySelector('#wf-mode-slot');
  const modeFieldsEl = host.querySelector('#wf-mode-fields');
  const nameInputEl = host.querySelector('#wf-name');
  const errEl = host.querySelector('#wf-err');

  function findEntry(coop) {
    const list = coop.servers ?? [];
    if (!serverIdParam && list.length) serverIdParam = list[0].id;
    return list.find((s) => s.id === serverIdParam) || null;
  }

  function snapshotOf(f) {
    return JSON.stringify({
      mode: f.mode === 'direct' ? 'direct' : 'relay',
      name: String(f.name ?? '').trim(),
      address: String(f.address ?? '').trim(),
      port: String(f.port ?? DEFAULT_PORT).trim(),
      password: String(f.password ?? ''),
      relay: String(f.relay ?? '').trim(),
      server_id: String(f.server_id ?? '').trim(),
    });
  }

  function hydrateFromEntry(entry) {
    if (!entry) return;
    form = {
      mode: entryUsesRelay(entry) ? 'relay' : 'direct',
      name: entry.name || '',
      address: entry.address || '',
      port: String(entry.port || DEFAULT_PORT),
      password: entry.password || '',
      relay: entry.relay || '',
      server_id: entry.server_id || '',
    };
    savedSnapshot = snapshotOf(form);
    nameInputEl.value = form.name;
    const heading = host.closest?.('.page-host')?.querySelector?.('.subpage-head h2');
    if (heading && entry.name && heading.textContent !== entry.name) heading.textContent = entry.name;
    renderModeFields(true);
  }

  function isDirty() {
    if (!initialized || removed || savedSnapshot === null) return false;
    readInputs();
    return snapshotOf(form) !== savedSnapshot;
  }

  async function saveCurrent({ quiet = false } = {}) {
    const entry = buildValidatedEntry();
    if (!entry) return null;
    try {
      await coopStore.saveFriend(entry, serverIdParam || null);
      serverIdParam = entry.id;
      savedSnapshot = snapshotOf({
        mode: entryUsesRelay(entry) ? 'relay' : 'direct',
        name: entry.name,
        address: entry.address,
        port: String(entry.port),
        password: entry.password,
        relay: entry.relay,
        server_id: entry.server_id,
      });
      const heading = host.closest?.('.page-host')?.querySelector?.('.subpage-head h2');
      if (heading) heading.textContent = entry.name;
      if (!quiet) toast(t('World updated'), 'ok');
      return entry;
    } catch (err) {
      toast(errText(err), 'error');
      return null;
    }
  }

  function readInputs() {
    form.name = nameInputEl.value;
    const sidEl = host.querySelector('#wf-sid');
    if (sidEl) form.server_id = sidEl.value;
    const addrEl = host.querySelector('#wf-addr');
    if (addrEl) form.address = addrEl.value;
    const portEl = host.querySelector('#wf-port');
    if (portEl) form.port = portEl.value;
    const passEl = host.querySelector('#wf-pass');
    if (passEl) form.password = passEl.value;
    const relayEl = host.querySelector('#wf-relay');
    if (relayEl) form.relay = relayEl.value;
  }

  function renderModeFields(force = false) {
    if (!force && renderedMode === form.mode) return;
    renderedMode = form.mode;
    const isDirect = form.mode === 'direct';
    patchHtml(modeSlotEl, segmented('wf-mode', [
      { value: 'relay', label: t('Relay (Server ID)') },
      { value: 'direct', label: t('Direct connect (IP & Port)') },
    ], isDirect ? 'direct' : 'relay', { label: t('Connection type') }));

    modeFieldsEl.innerHTML = !isDirect
      ? `<div class="world-form" style="margin-top:0">
          <div class="world-fld">
            <label for="wf-sid">${esc(t('Server ID'))}</label>
            ${textField('wf-sid', form.server_id, 'my-island', { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wf-pass">${esc(t('Password (optional)'))}</label>
            ${textField('wf-pass', form.password, '')}
            <small>${esc(t('Leave blank if none'))}</small>
          </div>
          <div class="world-fld">
            <label for="wf-relay">${esc(t('Custom relay address (optional)'))}</label>
            ${textField('wf-relay', form.relay, PUBLIC_WORLD_RELAY, { mono: true })}
          </div>
        </div>`
      : `<div class="world-form" style="margin-top:0">
          <div class="world-fld">
            <label for="wf-addr">${esc(t('Server address'))}</label>
            ${textField('wf-addr', form.address, 'example.com', { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wf-port">${esc(t('Port'))}</label>
            ${textField('wf-port', form.port, String(DEFAULT_PORT), { mono: true })}
          </div>
          <div class="world-fld">
            <label for="wf-pass">${esc(t('Password (optional)'))}</label>
            ${textField('wf-pass', form.password, '')}
            <small>${esc(t('Leave blank if none'))}</small>
          </div>
        </div>`;
  }

  function buildValidatedEntry() {
    readInputs();
    if (!form.name.trim()) form.name = (form.mode === 'direct' ? form.address : form.server_id).trim();
    const candidate = form.mode === 'direct'
      ? { mode: 'direct', name: form.name, address: form.address, port: form.port, password: form.password, relay: '', server_id: '' }
      : { mode: 'relay', name: form.name, address: '', port: DEFAULT_PORT, password: form.password, relay: form.relay, server_id: form.server_id };
    const code = validateServerEntry(candidate);
    if (code) {
      formError = entryErrorText(code);
      errEl.textContent = formError;
      errEl.hidden = false;
      return null;
    }
    formError = '';
    errEl.hidden = true;
    return {
      id: serverIdParam || `srv-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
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
    const entry = findEntry(coop);
    if (!initialized && entry) {
      initialized = true;
      hydrateFromEntry(entry);
    } else if (!renderedMode) {
      renderModeFields(true);
    }

    const banners = [
      actionErrorBannerHtml(coop),
      saveFailsBannerHtml(coop.status, coop.stopPending),
      coopSetupBannerHtml(coop, appState),
      clientExitBannersHtml(coop.status, coop.profiles, { retryAct: 'join' }),
    ].filter(Boolean).join('');
    patchHtml(bannersEl, banners);

    const isJoining = Boolean(entry && coop.joiningId === entry.id);
    const setupNotReady = Boolean(coop.setup && coop.setup.state !== 'ready');
    const barTarget = lastPlayTarget(coop);
    const barStartsThis = ctx?.mode === 'coop' && !setupNotReady && !coop.status?.running
      && barTarget?.kind === 'friend' && barTarget.entry?.id === entry?.id;
    const usesRelay = form.mode !== 'direct';
    patchHtml(quickEl, [
      !barStartsThis
        ? button(isJoining ? t('Launching...') : t('Join'), {
            variant: 'sm',
            icon: isJoining ? 'loader-circle' : 'users',
            busy: isJoining,
            disabled: !entry || coop.busy || isJoining || setupNotReady,
            reason: setupNotReady ? t('Co-op is not set up yet') : '',
            attrs: { 'data-wf-act': 'join' },
          })
        : '',
      button(t('Copy invite'), {
        variant: 'sm',
        icon: 'copy',
        disabled: !entry,
        attrs: { 'data-wf-act': 'copy-invite' },
      }),
      button(usesRelay ? t('Copy ID') : t('Copy address'), {
        variant: 'quiet sm',
        icon: 'copy',
        disabled: !entry,
        attrs: { 'data-wf-act': 'copy' },
      }),
      button(t('Paste invite'), {
        variant: 'quiet sm',
        icon: 'file-text',
        attrs: { 'data-wf-act': 'paste-invite' },
      }),
    ].join(''));

    const hasPw = Boolean(form.password);
    if (!hasPw && includePassword) includePassword = false;
    patchHtml(invitePwEl, invitePasswordOptionHtml('wf-invite-pw-cb', includePassword, hasPw));
    patchHtml(inviteStatusEl, inviteFeedbackHtml(inviteFeedback) + inviteVersionBannerHtml(inviteGame, coop.game));

    const profiles = coop.profiles ?? [];
    if (profiles.length > 1) {
      if (document.activeElement?.id !== 'wf-join-profile') {
        patchHtml(profileEl, `<div class="world-form" style="margin-top:14px">
          <div class="world-fld">
            <label for="wf-join-profile">${esc(t('Join as'))}</label>
            ${select('wf-join-profile', profiles.map((p) => [p.id, p.name]), coop.joinProfileId, {
              label: t('Join as'),
              disabled: coop.busy || coop.joiningWhenReady,
            })}
            <small>${esc(t('Default keeps your current co-op identity, bag, and name. Pick another profile to join as a separate player.'))}</small>
          </div>
        </div>`);
      }
    } else {
      patchHtml(profileEl, '');
    }
  }

  function applyInviteText(text) {
    const res = parseInviteText(text, { expect: 'world' });
    if (!res.ok) {
      inviteFeedback = { ok: false, error: inviteErrorText(res) };
      draw(ctx.state);
      return;
    }
    const inv = res.invite;
    readInputs();
    form.mode = inv.mode;
    if (inv.name) {
      form.name = inv.name;
      nameInputEl.value = inv.name;
    }
    if (inv.mode === 'direct') {
      form.address = inv.address;
      form.port = String(inv.port);
      form.server_id = '';
      form.relay = '';
    } else {
      form.server_id = inv.server_id;
      form.relay = inv.relay;
      form.address = '';
    }
    if (inv.hasPassword) form.password = inv.password;
    inviteGame = inv.game || '';
    inviteFeedback = { ok: true, invite: inv };
    formError = '';
    errEl.hidden = true;
    renderModeFields(true);
    draw(ctx.state);
  }

  const onClick = async (e) => {
    if (handleCommonWorldClick(e.target, ctx, coopStore)) return;

    const retryBtn = e.target.closest('[data-world-act="join"]');
    if (retryBtn && !retryBtn.disabled) {
      const entry = findEntry(coopStore.state);
      if (entry) await coopStore.joinFriend(entry);
      return;
    }

    const segBtn = e.target.closest('[data-seg="wf-mode"]');
    if (segBtn && !segBtn.disabled) {
      readInputs();
      form.mode = segBtn.dataset.value === 'direct' ? 'direct' : 'relay';
      formError = '';
      errEl.hidden = true;
      renderModeFields(true);
      return;
    }

    const actBtn = e.target.closest('[data-wf-act]');
    if (!actBtn || actBtn.disabled) return;
    switch (actBtn.dataset.wfAct) {
      case 'join': {
        if (isDirty()) {
          const saved = await saveCurrent({ quiet: true });
          if (!saved) return;
        }
        if ((await ctx?.runBeforePlay?.()) === false) return;
        const entry = findEntry(coopStore.state);
        if (entry) await coopStore.joinFriend(entry);
        return;
      }
      case 'copy-invite': {
        readInputs();
        const enc = encodeWorldInvite({
          name: form.name,
          mode: form.mode,
          server_id: form.server_id,
          address: form.address,
          port: form.port,
          relay: form.relay,
          game: inviteGame,
          password: form.password,
          includePassword,
        });
        if (!enc.ok) {
          toast(t('Could not create invite. Check the fields below.'), 'error');
          return;
        }
        await copyWithFeedback(actBtn, enc.text, enc.includesPassword ? t('Invite copied (includes password)') : t('Invite copied'));
        return;
      }
      case 'copy': {
        readInputs();
        const text = form.mode !== 'direct' ? form.server_id : formatConnectAddress(form.address, form.port);
        await copyWithFeedback(actBtn, text, form.mode !== 'direct' ? t('Server ID copied') : t('Server info copied'));
        return;
      }
      case 'paste-invite': {
        const clip = await readClipboardText();
        if (!clip.ok) {
          inviteFeedback = { ok: false, error: clip.error };
          draw(ctx.state);
          return;
        }
        applyInviteText(clip.text);
        return;
      }
      case 'save': {
        await saveCurrent();
        return;
      }
      case 'remove': {
        const entry = findEntry(coopStore.state);
        if (!entry) return;
        const yes = await confirm({
          title: t('Remove {name} from your list?', { name: entry.name }),
          body: entryUsesRelay(entry)
            ? t('Its Server ID and password are forgotten. The world itself stays.')
            : t('Its address and password are forgotten. The world itself stays.'),
          ok: t('Remove'),
          danger: true,
          focusCancel: true,
        });
        if (!yes) return;
        try {
          await coopStore.removeFriend(entry.id);
          removed = true;
          ctx?.back?.();
        } catch (err) {
          toast(errText(err), 'error');
        }
        return;
      }
    }
  };

  const onPaste = (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    const isInput = e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA';
    if (!hasInviteToken(text) && isInput) return;
    if (!text.trim()) return;
    e.preventDefault();
    applyInviteText(text);
  };

  const onInput = (e) => {
    if (e.target.id === 'wf-pass') {
      form.password = e.target.value;
      const hasPw = Boolean(form.password);
      if (!hasPw && includePassword) includePassword = false;
      patchHtml(invitePwEl, invitePasswordOptionHtml('wf-invite-pw-cb', includePassword, hasPw));
    }
  };

  const onChange = (e) => {
    if (e.target.id === 'wf-join-profile') coopStore.setJoinProfile(e.target.value);
    if (e.target.id === 'wf-invite-pw-cb') {
      includePassword = Boolean(e.target.checked);
      patchHtml(invitePwEl, invitePasswordOptionHtml('wf-invite-pw-cb', includePassword, Boolean(form.password)));
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('paste', onPaste);
  host.addEventListener('input', onInput);
  host.addEventListener('change', onChange);
  ctx?.beforeLeave?.(async () => {
    if (!isDirty()) return true;
    return confirm({
      title: t('Unsaved changes'),
      body: t('Leave without saving your changes to this world?'),
      ok: t('Leave'),
      cancel: t('Stay'),
      danger: true,
      focusCancel: true,
    });
  });
  ctx?.beforePlay?.(async () => {
    if (!isDirty()) return true;
    return Boolean(await saveCurrent({ quiet: true }));
  });

  const offStore = ctx?.on?.((s) => draw(s));
  coopStore.ensureLoaded().then(() => { if (alive) draw(ctx.state); });
  draw(ctx.state);

  return () => {
    alive = false;
    stopPoll();
    offStore?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('paste', onPaste);
    host.removeEventListener('input', onInput);
    host.removeEventListener('change', onChange);
  };
}
