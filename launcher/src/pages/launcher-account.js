// Launcher settings > Account: Cloud Islands switch and note, sign in (browser, phone/code, passkey), waiting,
// cancel, failed, expired, needs-passkey, signed in, sign out; plus online presence, online name, ID reset and online events.
import markUrl from '../art/mark.png';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { store } from '../store.js';
import { follow, rememberSkip } from '../cloud-signin.js';
import { countdown, safeQr } from '../cloud-signin-model.js';
import { onlineOn, setOnline } from '../online.js';
import { FIELDS, makeSource, readField } from '../settings-schema.js';
import { accountView } from '../launcher-settings-model.js';
import { button, confirm, errText, esc, icon, patchHtml, row, toast, toggleSwitch } from '../ui/index.js';

const NAME_DEBOUNCE_MS = 600;

async function copyText(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('Copied.'), 'ok');
  } catch {
    toast(t('Could not copy to clipboard'), 'error');
  }
}

function accountSummaryHtml(v) {
  if (v.step === 'off') return '';

  if (v.step === 'passkey') {
    const busyLine = v.note === 'passkey-opened'
      ? `<p class="ls-busy">${icon('loader-circle', 'spin')}<span>${esc(t('Finish in your browser: create the new passkey there.'))}</span></p>`
      : '';
    return `<div class="ls-prob" role="status">
      ${icon('key-round')}
      <h3>${esc(t('Signed in as {name}', { name: v.accountName }))}</h3>
      <p>${esc(t('The server moved to a new address, and your old passkey does not work there. Set up a new passkey to keep your account.'))}</p>
      <p>${esc(t('Until then, do not sign out: this {device} is your only way in.', { device: v.device }))}</p>
      ${busyLine ? `<div style="grid-column:2">${busyLine}</div>` : ''}
      <div class="acts">
        ${button(t('Set up a new passkey'), { variant: 'primary', icon: 'key-round', attrs: { 'data-acc': 'new-passkey' } })}
      </div>
    </div>`;
  }

  if (v.step === 'signed_in') {
    return `<div class="ls-card" role="status">
      <div class="ls-card-head">${icon('user-check')}<span>${esc(t('Signed in as {name}', { name: v.accountName }))}</span></div>
      <p>${esc(t('This {device} joins Cloud Islands with your account.', { device: v.device }))}</p>
      <div class="acts">
        ${button(t('Account page'), { variant: 'sm', icon: 'external-link', attrs: { 'data-acc': 'account-page' } })}
        ${button(t('Sign out'), { variant: 'sm', attrs: { 'data-acc': 'sign-out' } })}
      </div>
    </div>`;
  }

  if (v.step === 'expired') {
    return `<div class="ls-prob" role="status">
      ${icon('circle-alert')}
      <h3>${esc(t('Sign in again'))}</h3>
      <p>${esc(t("This device's sign-in has expired. Sign in again to keep joining islands with your account."))}</p>
      <div class="acts">
        ${button(t('Sign in again'), { variant: 'primary', icon: 'log-in', attrs: { 'data-acc': 'open-signin' } })}
        ${button(t('Sign out'), { variant: 'sm', attrs: { 'data-acc': 'sign-out' } })}
      </div>
    </div>`;
  }

  if (v.error) {
    return `<div class="ls-prob" role="alert">
      ${icon('circle-x')}
      <h3>${esc(t('Sign in'))}</h3>
      <p>${esc(fromBackend(v.error))}</p>
      <div class="acts">
        ${button(t('Sign in'), { variant: 'primary', icon: 'log-in', attrs: { 'data-acc': 'open-signin' } })}
      </div>
    </div>`;
  }

  if (v.note === 'signed-out') {
    return `<div class="ls-card" role="status">
      <div class="ls-card-head">${icon('circle-check')}<span>${esc(t('Signed out on this {device}.', { device: v.device }))}</span></div>
      <p>${esc(t('To revoke this device for good, remove it on your account page.'))}</p>
      <div class="acts">
        ${button(t('Sign in'), { variant: 'primary', icon: 'log-in', attrs: { 'data-acc': 'open-signin' } })}
        ${button(t('Account page'), { variant: 'sm', icon: 'external-link', attrs: { 'data-acc': 'account-page' } })}
      </div>
    </div>`;
  }

  return `<div class="acts">
    ${button(t('Sign in'), { variant: 'primary', icon: 'log-in', attrs: { 'data-acc': 'open-signin' } })}
  </div>`;
}

function signinBodyHtml(v) {
  if (v.step === 'passkey') {
    return accountSummaryHtml(v);
  }

  if (v.step === 'signed_in') {
    return `<div class="ls-card" role="status">
      <div class="ls-card-head">${icon('circle-check')}<span>${esc(t('Signed in as {name}', { name: v.accountName }))}</span></div>
      <p>${esc(t('This {device} joins Cloud Islands with your account.', { device: v.device }))}</p>
      <div class="acts">
        ${button(t('Account page'), { variant: 'sm', icon: 'external-link', attrs: { 'data-acc': 'account-page' } })}
        ${button(t('Sign out'), { variant: 'sm', attrs: { 'data-acc': 'sign-out' } })}
        ${button(t('Back'), { variant: 'sm quiet', icon: 'arrow-left', attrs: { 'data-acc': 'close-signin' } })}
      </div>
    </div>`;
  }

  if (v.step === 'browser') {
    const ph = v.phase ?? {};
    return `<p class="ls-busy">${icon('loader-circle', 'spin')}<span>${esc(t('Finish in your browser: sign in with your passkey, check that the device is “{device}”, then approve.', { device: v.device }))}</span></p>
      ${ph.fingerprint ? `<p class="ls-key">${esc(t('Device key {fingerprint}', { fingerprint: ph.fingerprint }))}</p>` : ''}
      <p class="ls-url">${esc(t('No browser opened? Use your phone instead.'))}</p>
      <div class="acts">
        ${button(t('Use my phone instead'), { icon: 'smartphone', attrs: { 'data-acc': 'signin-phone' } })}
        ${button(t('Cancel'), { variant: 'quiet', attrs: { 'data-acc': 'signin-cancel' } })}
      </div>`;
  }

  if (v.step === 'phone') {
    const ph = v.phase ?? {};
    const qr = safeQr(ph.qr_svg, markUrl);
    const steps = [
      t("Scan the code with your phone's camera."),
      t('Sign in with your passkey.'),
      t('Check that the device is “{device}”, then type the code below.', { device: v.device }),
      t('Approve.'),
    ];
    return `<div class="ls-phone">
        ${qr ? `<div class="ls-qr" aria-label="${esc(t('QR code for the sign-in page'))}" role="img">${qr}</div>` : ''}
        <div class="ls-steps">
          <ol>${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
          <div class="ls-share">
            <div>
              <small>${esc(t('Code'))}</small>
              <span class="ls-code" aria-label="${esc(t('Code'))}">${esc(ph.user_code ?? '')}</span>
            </div>
            ${ph.user_code ? button(t('Copy'), { variant: 'sm', icon: 'copy', attrs: { 'data-acc': 'copy-code', 'data-copy': ph.user_code } }) : ''}
          </div>
          <p class="dim num">${esc(t('Expires in'))} <span id="signin-left">${esc(countdown(ph.expires_in ?? 0))}</span></p>
          ${ph.fingerprint ? `<p class="ls-key">${esc(t('Device key {fingerprint}', { fingerprint: ph.fingerprint }))}</p>` : ''}
        </div>
      </div>
      ${ph.url ? `<p class="ls-url">${esc(t('No camera? Open {url} on any device.', { url: ph.url }))}</p>` : ''}
      <div class="acts">
        ${button(t('Use this PC instead'), { icon: 'monitor', attrs: { 'data-acc': 'signin-browser' } })}
        ${button(t('Cancel'), { variant: 'quiet', attrs: { 'data-acc': 'signin-cancel' } })}
      </div>`;
  }

  if (v.step === 'busy') {
    const text = v.phase?.phase === 'finishing'
      ? t("Approved. Getting this device's certificate…")
      : t('Starting…');
    return `<p class="ls-busy">${icon('loader-circle', 'spin')}<span>${esc(text)}</span></p>
      <div class="acts">
        ${button(t('Cancel'), { variant: 'quiet', attrs: { 'data-acc': 'signin-cancel' } })}
      </div>`;
  }

  // Choose sign-in method (signed_out or expired)
  const errBlock = v.error
    ? `<div class="ls-prob" role="alert">${icon('circle-x')}<h3>${esc(t('Sign in'))}</h3><p>${esc(fromBackend(v.error))}</p></div>`
    : '';
  const intro = v.step === 'expired'
    ? `<p class="ls-lead">${esc(t("This device's sign-in has expired. Sign in again to keep joining islands with your account."))}</p>`
    : `<p class="ls-lead">${esc(t('One account for your islands and everything online.'))} ${esc(t('Optional: everything plays without it.'))}</p>`;

  const pcSection = `<div class="acts">
      ${button(t('Sign in with this PC'), {
        variant: v.phoneFirst ? '' : 'primary',
        icon: 'monitor',
        attrs: { 'data-acc': 'signin-browser' },
      })}
      ${v.step === 'expired' && !v.phoneFirst ? button(t('Sign out'), { attrs: { 'data-acc': 'sign-out' } }) : ''}
    </div>`;

  const phoneSection = `<section>
      <h3>${esc(t('Sign in with my phone'))}</h3>
      <p class="ls-lead">${esc(t("Scan the code with your phone's camera."))} ${esc(t('Sign in with your passkey.'))}</p>
      <div class="acts">
        ${button(t('Sign in with my phone'), {
          variant: v.phoneFirst ? 'primary' : '',
          icon: 'smartphone',
          attrs: { 'data-acc': 'signin-phone' },
        })}
        ${v.step === 'expired' && v.phoneFirst ? button(t('Sign out'), { attrs: { 'data-acc': 'sign-out' } }) : ''}
      </div>
    </section>`;

  return `${intro}${errBlock}${v.phoneFirst ? phoneSection + pcSection : pcSection + phoneSection}`;
}

export function mountAccount(host, subHost, { onSigninMode }) {
  let cfg = { cloud_islands: false, online_name: '', online_salt: '' };
  let onlinePresence = false;
  let onlineEvents = true;
  let accountState = null;
  let note = '';
  let inSignin = false;
  let closingSignin = false;
  let deadline = 0;
  let drawnSubKey = '';
  let nameTimer = 0;
  let saving = new Set();
  let configQueue = Promise.resolve();
  let alive = true;

  const enqueueConfig = (patchFn) => {
    const run = configQueue.then(async () => {
      const fresh = await api.getConfig();
      const updated = patchFn(fresh);
      await api.saveConfig({ config: updated });
      cfg = updated;
      return updated;
    });
    configQueue = run.catch(() => {});
    return run;
  };

  const cloudRowHtml = row(
    t('Cloud Islands'),
    toggleSwitch('launcher-cloud-islands', false, { label: t('Cloud Islands') }),
    { detail: t('Online islands, with an optional account. It may break; turn it off to get the plain launcher.') },
  ).replace('</label>', `<span class="ls-tag">${esc(t('Experimental'))}</span></label>`);

  const onlinePresenceRow = row(
    t('Share that I am online'),
    toggleSwitch('launcher-online-presence', false, { label: t('Share that I am online') }),
    { detail: t('While the game runs, the launcher sends your online name (empty: anonymous), the Recompia version, Windows or Linux, and how many creatures have a home in your save to the Recompia online server. Your save, your profile nickname and your user ID are never sent. recompia.com says how long it is kept.') },
  );

  const onlineNameRow = `<div class="row">
    <div class="row-text">
      <label class="row-label" for="launcher-online-name">${esc(t('Online name'))}</label>
      <small class="disabled-why" id="launcher-online-name-why" hidden>${esc(t('Switch on Share that I am online to set a name.'))}</small>
    </div>
    <div class="row-control">
      <input class="field ls-inline-field" id="launcher-online-name" type="text" maxlength="32" value="" placeholder="${esc(t('anonymous'))}" autocomplete="off" spellcheck="false" />
    </div>
  </div>`;

  const onlineIdRow = row(
    t('Online ID'),
    button(t('Reset my online ID'), { variant: 'sm', icon: 'rotate-ccw', attrs: { 'data-acc': 'online-reset' } }),
    { detail: t('The next time you play online, you start with a new online ID. What the old ID sent stays with the old ID and is not linked to the new one.') },
  );

  const onlineEventsRow = row(
    t('Online events'),
    toggleSwitch('launcher-online-events', true, { label: t('Online events') }),
    { detail: t('Tells the game it has an internet connection, so events that need one the first time can start. Nothing is sent. Takes effect the next time the game starts.') },
  );

  host.innerHTML = `<section>
    <h2>${esc(t('Account'))}</h2>
    <p class="ls-lead">${esc(t('One account for your islands and everything online.'))} ${esc(t('Optional: everything plays without it.'))}</p>
    <div class="rows">${cloudRowHtml}</div>
    <div id="la-cloud-box" aria-live="polite"></div>
  </section>
  <section>
    <h2>${esc(t('Online'))}</h2>
    <div class="rows">
      ${onlinePresenceRow}
      ${onlineNameRow}
      ${onlineIdRow}
      ${onlineEventsRow}
    </div>
  </section>`;

  subHost.innerHTML = `<div class="ls-sub">
    <button type="button" class="ls-crumb" data-acc="close-signin" data-pad-back>
      ${icon('chevron-left')}<span>${esc(t('Account'))}</span>
    </button>
    <div class="ls-sub-title">
      <h2>${esc(t('Sign in'))}</h2>
      <span class="ls-tag">${esc(t('Experimental'))}</span>
    </div>
    <div id="la-signin-body" aria-live="polite"></div>
  </div>`;

  const cloudBtn = host.querySelector('#launcher-cloud-islands');
  const cloudBox = host.querySelector('#la-cloud-box');
  const presenceBtn = host.querySelector('#launcher-online-presence');
  const nameInput = host.querySelector('#launcher-online-name');
  const nameWhy = host.querySelector('#launcher-online-name-why');
  const eventsBtn = host.querySelector('#launcher-online-events');
  const signinBody = subHost.querySelector('#la-signin-body');

  function setSigninOpen(open) {
    if (inSignin === open) return;
    inSignin = open;
    onSigninMode(open);
    if (open) {
      closingSignin = false;
      drawnSubKey = '';
      drawAccount();
      subHost.querySelector('.btn.primary, [data-acc="close-signin"]')?.focus({ preventScroll: true });
    } else {
      closingSignin = true;
      if (accountState?.state === 'waiting') {
        watch.run(() => api.cloudSigninCancel()).finally(() => { closingSignin = false; });
      } else {
        closingSignin = false;
      }
      drawAccount();
    }
  }

  function syncControls() {
    if (cloudBtn) {
      cloudBtn.setAttribute('aria-checked', cfg.cloud_islands ? 'true' : 'false');
      cloudBtn.disabled = saving.has('cloud_islands');
    }
    if (presenceBtn) {
      presenceBtn.setAttribute('aria-checked', onlinePresence ? 'true' : 'false');
      presenceBtn.disabled = saving.has('online_presence');
    }
    if (eventsBtn) {
      eventsBtn.setAttribute('aria-checked', onlineEvents ? 'true' : 'false');
      eventsBtn.disabled = saving.has('online_events');
    }
    if (nameInput) {
      nameInput.disabled = !onlinePresence;
      if (document.activeElement !== nameInput) {
        nameInput.value = cfg.online_name || '';
      }
    }
    if (nameWhy) nameWhy.hidden = onlinePresence;
  }

  function drawAccount() {
    const v = accountView(accountState, { note });
    if (v.step === 'off' && inSignin) {
      inSignin = false;
      onSigninMode(false);
    }
    if (['browser', 'phone', 'busy'].includes(v.step) && !inSignin && !closingSignin) {
      inSignin = true;
      onSigninMode(true);
    }

    patchHtml(cloudBox, accountSummaryHtml(v));

    if (inSignin) {
      const subKey = JSON.stringify({
        step: v.step,
        accountName: v.accountName,
        error: v.error,
        note: v.note,
        phoneFirst: v.phoneFirst,
        phase: v.phase ? { ...v.phase, expires_in: 0 } : null,
      });
      if (subKey !== drawnSubKey) {
        drawnSubKey = subKey;
        signinBody.innerHTML = signinBodyHtml(v);
        deadline = v.phase?.expires_in ? Date.now() + v.phase.expires_in * 1000 : 0;
      }
      tickCountdown();
    }
  }

  function tickCountdown() {
    const el = subHost.querySelector('#signin-left');
    if (el && deadline > 0) {
      el.textContent = countdown((deadline - Date.now()) / 1000);
    }
  }

  const countdownTimer = setInterval(() => {
    if (alive && inSignin) tickCountdown();
  }, 500);

  const watch = follow((next) => {
    if (!alive) return;
    const justSignedIn = next?.state === 'signed_in' && accountState?.state !== 'signed_in';
    const passkeyDone = accountState?.needs_passkey && next?.state === 'signed_in' && !next?.needs_passkey;
    accountState = next;
    if (justSignedIn && !next.needs_passkey) {
      rememberSkip(false);
      note = '';
      store.refreshNotices().catch(() => {});
    }
    if (passkeyDone) {
      note = '';
      toast(t('Passkey updated'), 'ok');
      store.refreshNotices().catch(() => {});
    }
    drawAccount();
  });

  async function toggleCloudIslands(on) {
    if (saving.has('cloud_islands')) return;
    const prev = !!cfg.cloud_islands;
    cfg = { ...cfg, cloud_islands: on };
    saving.add('cloud_islands');
    syncControls();
    try {
      if (!on && accountState?.state === 'waiting') {
        await api.cloudSigninCancel().catch(() => {});
      }
      await enqueueConfig((fresh) => ({ ...fresh, cloud_islands: on }));
      note = '';
      await watch.poll();
      await store.refreshNotices().catch(() => {});
      toast(t('Saved'), 'ok');
    } catch (e) {
      cfg = { ...cfg, cloud_islands: prev };
      toast(errText(e), 'error');
    } finally {
      saving.delete('cloud_islands');
      if (alive) {
        syncControls();
        drawAccount();
      }
    }
  }

  async function togglePresence(on) {
    if (saving.has('online_presence')) return;
    const prev = onlinePresence;
    onlinePresence = on;
    saving.add('online_presence');
    syncControls();
    try {
      await setOnline(on);
      toast(on ? t('You will show as online while you play') : t('You no longer show as online'), 'ok');
    } catch (e) {
      onlinePresence = prev;
      toast(errText(e), 'error');
    } finally {
      saving.delete('online_presence');
      if (alive) syncControls();
    }
  }

  async function toggleOnlineEvents(on) {
    if (saving.has('online_events')) return;
    const prev = onlineEvents;
    onlineEvents = on;
    saving.add('online_events');
    syncControls();
    try {
      await api.writeSettings({ edits: [{ file: 'pkp', section: 'pkp', key: 'online_events', value: on ? '1' : '0' }] });
      toast(t('Saved'), 'ok');
    } catch (e) {
      onlineEvents = prev;
      toast(errText(e), 'error');
    } finally {
      saving.delete('online_events');
      if (alive) syncControls();
    }
  }

  async function saveOnlineName(value) {
    const trimmed = String(value ?? '').slice(0, 32);
    if (trimmed === (cfg.online_name || '')) return;
    try {
      await enqueueConfig((fresh) => ({ ...fresh, online_name: trimmed }));
      toast(t('Saved'), 'ok');
    } catch (e) {
      toast(errText(e), 'error');
    }
  }

  async function resetOnlineId() {
    const yes = await confirm({
      title: t('Reset your online ID?'),
      body: t('The next time you play online, you start with a new online ID. What the old ID sent stays with the old ID and is not linked to the new one.'),
      ok: t('Reset my online ID'),
      danger: true,
    });
    if (!yes) return;
    try {
      await enqueueConfig((fresh) => ({ ...fresh, online_salt: '' }));
      toast(t('Online ID reset'), 'ok');
    } catch (e) {
      toast(errText(e), 'error');
    }
  }

  const handleAction = (e) => {
    const sw = e.target.closest('button[role="switch"]');
    if (sw && !sw.disabled) {
      const next = sw.getAttribute('aria-checked') !== 'true';
      if (sw.id === 'launcher-cloud-islands') return void toggleCloudIslands(next);
      if (sw.id === 'launcher-online-presence') return void togglePresence(next);
      if (sw.id === 'launcher-online-events') return void toggleOnlineEvents(next);
    }

    const btn = e.target.closest('[data-acc]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.acc) {
      case 'open-signin':
        note = '';
        setSigninOpen(true);
        return;
      case 'close-signin':
        setSigninOpen(false);
        return;
      case 'signin-browser':
        note = '';
        watch.run(() => api.cloudSigninBegin({ method: 'browser' }));
        return;
      case 'signin-phone':
        note = '';
        watch.run(() => api.cloudSigninBegin({ method: 'phone' }));
        return;
      case 'signin-cancel':
        watch.run(() => api.cloudSigninCancel());
        return;
      case 'sign-out':
        note = 'signed-out';
        watch.run(() => api.cloudSignOut().then((s) => {
          rememberSkip(false);
          store.refreshNotices().catch(() => {});
          return s;
        }));
        return;
      case 'new-passkey':
        note = 'passkey-opened';
        watch.run(() => api.cloudPasskeyBegin());
        return;
      case 'account-page':
        api.cloudAccountPage().catch((err) => toast(errText(err), 'error'));
        return;
      case 'copy-code':
        copyText(btn.dataset.copy);
        return;
      case 'online-reset':
        resetOnlineId();
        return;
    }
  };

  const onNameInput = () => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(() => saveOnlineName(nameInput.value), NAME_DEBOUNCE_MS);
  };
  const onNameBlur = () => {
    clearTimeout(nameTimer);
    saveOnlineName(nameInput.value);
  };
  const onNameKeydown = (e) => {
    if (e.key === 'Enter') {
      clearTimeout(nameTimer);
      saveOnlineName(nameInput.value);
    }
  };

  host.addEventListener('click', handleAction);
  subHost.addEventListener('click', handleAction);
  nameInput.addEventListener('input', onNameInput);
  nameInput.addEventListener('blur', onNameBlur);
  nameInput.addEventListener('keydown', onNameKeydown);

  Promise.all([
    api.getConfig().catch(() => null),
    api.readSettings().catch(() => null),
  ]).then(([loadedCfg, dump]) => {
    if (!alive) return;
    if (loadedCfg) cfg = loadedCfg;
    if (dump) {
      onlinePresence = onlineOn(dump.pkp);
      const src = makeSource(dump, cfg);
      onlineEvents = !!readField(FIELDS.online_events, src);
    }
    syncControls();
  });

  watch.poll();

  return {
    isSigninOpen: () => inSignin,
    closeSignin: () => setSigninOpen(false),
    dispose() {
      alive = false;
      clearTimeout(nameTimer);
      clearInterval(countdownTimer);
      watch.stop();
      host.removeEventListener('click', handleAction);
      subHost.removeEventListener('click', handleAction);
      nameInput.removeEventListener('input', onNameInput);
      nameInput.removeEventListener('blur', onNameBlur);
      nameInput.removeEventListener('keydown', onNameKeydown);
    },
  };
}
