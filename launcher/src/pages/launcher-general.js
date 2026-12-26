// Launcher settings > General: language (applies at once), start behaviour, Discord, mod and launcher update options.
import { api } from '../api.js';
import { AUTO, LANGUAGES, savedLanguage, setLanguage, t } from '../i18n.js';
import { store } from '../store.js';
import { canUpdate } from '../action.js';
import { REPORT_URL, updateStatusParts } from '../launcher-settings-model.js';
import { RELEASES_PAGE_URL, checkErrorNotice, diskNewerNotice } from '../updates-model.js';
import { loadPicker, onPicker, onPickerChange, pickerChannel, pickerHtml, pickerVersion } from './version-picker.js';
import { pickerNote } from '../version-model.js';
import { button, errText, esc, metaJoin, patchHtml, problem, row, select, toast, toggleSwitch } from '../ui/index.js';
import { setReopenRoute } from '../shell/router.js';

export function mountGeneral(host, ctx) {
  let cfg = { minimize_on_play: false, discord_presence: false, notify_on_done: true, mods_auto_update: false };
  let checking = false;
  let checked = false;
  let saving = new Set();
  let saveQueue = Promise.resolve();
  let alive = true;

  const langOptions = [
    [AUTO, t('Automatic (system language)')],
    ...LANGUAGES.map((l) => [l.code, l.name]),
  ];

  host.innerHTML = `<section>
    <h2>${esc(t('General'))}</h2>
    <div class="rows">
      ${row(t('Language'), select('launcher-language', langOptions, savedLanguage(), { label: t('Language') }))}
      ${row(t('Minimise while playing'), toggleSwitch('launcher-minimize', false, { label: t('Minimise while playing') }))}
      ${row(t('Show on Discord while playing'), toggleSwitch('launcher-discord', false, { label: t('Show on Discord while playing') }))}
      ${row(
        t('Notify when setup or an update finishes'),
        toggleSwitch('launcher-notify', true, { label: t('Notify when setup or an update finishes') }),
        { detail: t('Shows a system notification when long work finishes or fails while the launcher is in the background.') },
      )}
      ${row(
        t('Update mods automatically'),
        toggleSwitch('launcher-mods-auto', false, { label: t('Update mods automatically') }),
        { detail: t('Once each time the launcher starts, from the mod hub. Mods you switched off stay off.') },
      )}
    </div>
  </section>
  <section>
    <h2>${esc(t('Updates'))}</h2>
    <div id="lg-updates-alerts"></div>
    <div class="rows" id="lg-updates-rows"></div>
  </section>`;

  const minBtn = host.querySelector('#launcher-minimize');
  const discordBtn = host.querySelector('#launcher-discord');
  const notifyBtn = host.querySelector('#launcher-notify');
  const modsAutoBtn = host.querySelector('#launcher-mods-auto');
  const updatesAlertsHost = host.querySelector('#lg-updates-alerts');
  const updatesHost = host.querySelector('#lg-updates-rows');

  function syncSwitches() {
    if (minBtn) {
      minBtn.setAttribute('aria-checked', cfg.minimize_on_play ? 'true' : 'false');
      minBtn.disabled = saving.has('minimize_on_play');
    }
    if (discordBtn) {
      discordBtn.setAttribute('aria-checked', cfg.discord_presence ? 'true' : 'false');
      discordBtn.disabled = saving.has('discord_presence');
    }
    if (notifyBtn) {
      notifyBtn.setAttribute('aria-checked', cfg.notify_on_done !== false ? 'true' : 'false');
      notifyBtn.disabled = saving.has('notify_on_done');
    }
    if (modsAutoBtn) {
      modsAutoBtn.setAttribute('aria-checked', cfg.mods_auto_update ? 'true' : 'false');
      modsAutoBtn.disabled = saving.has('mods_auto_update');
    }
  }

  function drawUpdates() {
    const s = store.state;
    const chk = s.updateCheck;
    const isChecking = checking || chk?.state === 'checking';
    const statusParts = updateStatusParts({
      checking: isChecking,
      checked,
      update: s.news?.update ?? null,
      releases: s.news?.releases ?? [],
      version: s.app?.version ?? '',
      check: chk,
    });
    const updBtns = [
      ...(canUpdate(s) ? [button(t('Update'), { variant: 'primary sm', icon: 'download', attrs: { 'data-lg': 'install-update' } })] : []),
      button(t('Check now'), {
        variant: 'sm',
        icon: 'refresh-cw',
        busy: isChecking,
        disabled: isChecking,
        reason: isChecking ? t('Checking') : '',
        attrs: { 'data-lg': 'check-updates' },
      }),
    ].join('');

    const errNotice = checkErrorNotice(chk);
    const diskNotice = diskNewerNotice(chk);
    const alertsHtml = [
      diskNotice ? problem({
        tone: 'warn',
        title: diskNotice.title,
        body: diskNotice.body,
        actions: button(diskNotice.actionLabel, { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-lg': 'restart-launcher' } }),
      }) : '',
      errNotice ? problem({
        tone: 'warn',
        title: errNotice.title,
        body: errNotice.reason,
        actions: [
          button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', disabled: isChecking, reason: isChecking ? t('Checking') : '', attrs: { 'data-lg': 'check-updates' } }),
          button(t('Download it yourself'), { variant: 'quiet sm', icon: 'external-link', attrs: { 'data-lg': 'download-manual', 'data-url': errNotice.url } }),
        ].join(''),
      }) : '',
    ].join('');
    patchHtml(updatesAlertsHost, alertsHtml);

    const channel = pickerChannel();
    const note = pickerNote(channel, pickerVersion());
    const experimentalRow = channel === 'experimental'
      ? row(
          t('Experimental help'),
          button(t('Report a problem'), { variant: 'sm', icon: 'external-link', attrs: { 'data-lg': 'report' } })
            + button(t('Show pkp.log'), { variant: 'sm', icon: 'file-text', attrs: { 'data-lg': 'open-log' } }),
          { detail: t('What to test is listed with each Experimental build under Versions.') },
        )
      : '';

    const html = [
      row(t('Launcher updates'), updBtns, { detailHtml: metaJoin(statusParts) }),
      row(t('Update channel'), `<div class="ls-picker">${pickerHtml()}</div>`, { detail: note }),
      experimentalRow,
    ].join('');
    patchHtml(updatesHost, html);
  }

  function saveToggle(key, next) {
    if (saving.has(key)) return;
    const prev = !!cfg[key];
    cfg = { ...cfg, [key]: next };
    saving.add(key);
    syncSwitches();
    saveQueue = saveQueue.then(async () => {
      try {
        const fresh = await api.getConfig();
        const updated = { ...fresh, [key]: next };
        await api.saveConfig({ config: updated });
        cfg = updated;
        toast(t('Saved'), 'ok');
      } catch (e) {
        cfg = { ...cfg, [key]: prev };
        toast(errText(e), 'error');
      } finally {
        saving.delete(key);
        if (alive) syncSwitches();
      }
    });
  }

  const onChange = (e) => {
    const el = e.target;
    if (el.id === 'launcher-language') {
      setReopenRoute({ view: 'launcher', section: 'general' });
      setLanguage(el.value);
      return;
    }
    onPickerChange(el);
  };

  const onClick = async (e) => {
    const sw = e.target.closest('button[role="switch"]');
    if (sw && !sw.disabled) {
      const next = sw.getAttribute('aria-checked') !== 'true';
      if (sw.id === 'launcher-minimize') return void saveToggle('minimize_on_play', next);
      if (sw.id === 'launcher-discord') return void saveToggle('discord_presence', next);
      if (sw.id === 'launcher-notify') return void saveToggle('notify_on_done', next);
      if (sw.id === 'launcher-mods-auto') return void saveToggle('mods_auto_update', next);
    }

    const actBtn = e.target.closest('[data-lg]');
    if (!actBtn || actBtn.disabled) return;
    switch (actBtn.dataset.lg) {
      case 'check-updates': {
        checking = true;
        drawUpdates();
        try {
          await store.checkUpdates({ manual: true });
          await store.refreshNews(true);
          await loadPicker(true);
        } finally {
          checking = false;
          checked = true;
          if (alive) drawUpdates();
        }
        return;
      }
      case 'install-update':
        store.installUpdate();
        return;
      case 'restart-launcher':
        store.restartLauncher();
        return;
      case 'download-manual':
        api.openLink({ url: actBtn.dataset.url || RELEASES_PAGE_URL }).catch((err) => toast(errText(err), 'error'));
        return;
      case 'report':
        api.openLink({ url: REPORT_URL }).catch((err) => toast(errText(err), 'error'));
        return;
      case 'open-log':
        api.openGameFile({ name: 'pkp.log' }).catch((err) => toast(errText(err), 'error'));
        return;
    }
  };

  host.addEventListener('change', onChange);
  host.addEventListener('click', onClick);

  const offStore = ctx.on(() => {
    if (alive) drawUpdates();
  });
  const offPicker = onPicker(() => {
    if (alive) drawUpdates();
  });

  const ageTimer = setInterval(() => {
    if (alive && store.state.updateCheck?.last_checked_at) drawUpdates();
  }, 30_000);

  drawUpdates();
  api.getConfig()
    .then((c) => {
      if (!alive || !c) return;
      cfg = c;
      syncSwitches();
    })
    .catch((e) => toast(errText(e), 'error'));
  loadPicker();

  return () => {
    alive = false;
    clearInterval(ageTimer);
    host.removeEventListener('change', onChange);
    host.removeEventListener('click', onClick);
    offPicker();
    offStore?.();
  };
}
