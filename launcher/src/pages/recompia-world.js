// Recompia Own World detail sub-page: status, Share ID / Direct connect, Start/Stop/Join, one-time setup,
// copy for newer game, server settings, game language, server console & log, backups and folder links.
// Patches regions in place and never replaces focused inputs or console scroll position during polling.
import '../style/worlds.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { FIELDS, makeSource, readField, writeField } from '../settings-schema.js';
import { button, confirm, errText, esc, icon, metaJoin, patchHtml, row, segmented, select, textField, toast } from '../ui/index.js';
import { encodeWorldInvite } from '../invite-model.js';
import {
  DEFAULT_PORT, EXIT_STUCK, MAX_PLAYERS, MIN_PLAYERS, PUBLIC_WORLD_RELAY, newServerId, parseMaxPlayers, parsePort,
  worldFit,
} from '../world-server-model.js';
import {
  actionErrorBannerHtml, allOwnWorlds, clientExitBannersHtml, coopSetupBannerHtml, copyWithFeedback, folderName, formatBackupStamp, formatBytes, handleCommonWorldClick, invitePasswordOptionHtml, relayFaultBannerHtml, saveFailsBannerHtml, stoppedItselfBannerHtml,
} from './world-shared.js';
import { coopStore, isStopping, lastPlayTarget } from './world-state.js';

export function render(host, ctx) {
  const stopPoll = coopStore.acquirePoll();
  let alive = true;
  let worldPath = ctx?.params?.path || '';
  let worldName = ctx?.params?.name || '';
  let renderedMode = '';
  let langSrc = null;
  let langValue = 'auto';
  let langProfile = '';
  let langBusy = false;
  let dirtyHost = false;
  let includePassword = false;
  let publicIp; // undefined = not asked yet, null = lookup failed
  let askingPublicIp = false;
  const inFlight = new Set();

  async function ensurePublicIp() {
    if (publicIp !== undefined || askingPublicIp) return;
    askingPublicIp = true;
    publicIp = (await api.publicIp().catch(() => null)) ?? null;
    askingPublicIp = false;
    if (alive) draw(ctx.state);
  }

  function trackWrite(promise) {
    const task = promise.then(() => true, (err) => {
      toast(errText(err), 'error');
      return false;
    });
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    return task;
  }

  async function flush() {
    if (dirtyHost) {
      dirtyHost = false;
      const h = readHostInputs();
      coopStore.setHostFields(h);
      trackWrite(coopStore.persistConfig({ host: h }));
    }
    if (!inFlight.size) return true;
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  host.innerHTML = `<div class="two">
    <div id="w-main">
      <div id="w-banners"></div>
      <section id="w-status-sec">
        <div id="w-status-line"></div>
        <div id="w-share"></div>
        <div class="acts" id="w-main-acts"></div>
        <p class="disabled-why" id="w-main-why" hidden></p>
      </section>
      <section id="w-settings-sec">
        <div class="world-sec-head">
          <h2>${esc(t('Server settings'))}</h2>
          <span class="world-tag">${esc(t('For all your worlds'))}</span>
        </div>
        <p class="dim" id="w-settings-note">${esc(t('Changes apply the next time the server starts.'))}</p>
        <div class="rows world-settings" id="w-settings-rows"></div>
        <div id="w-adv-slot"></div>
      </section>
      <section id="w-backups-sec" hidden>
        <h2>${esc(t('World backups'))}</h2>
        <p class="disabled-why" id="w-backups-why" hidden></p>
        <div class="rows" id="w-backups-list"></div>
      </section>
      <section id="w-console-sec" hidden>
        <h2>${esc(t('Server console'))}</h2>
        <p class="disabled-why" id="w-console-why" hidden></p>
        <div class="acts" id="w-console-acts"></div>
        <pre class="world-log selectable" id="ws-log"></pre>
        <div class="world-console-input">
          <input class="field mono" id="ws-cmd-input" type="text" placeholder="${esc(t('Type a console command (for example: help, list, save, backup)'))}" autocomplete="off" spellcheck="false" />
          ${button(t('Send'), { variant: 'sm', icon: 'send', id: 'ws-cmd-send', attrs: { 'data-w-act': 'send-cmd' } })}
        </div>
      </section>
    </div>
    <aside class="facts" id="w-facts" aria-label="${esc(t('About this world'))}"></aside>
  </div>`;

  const bannersEl = host.querySelector('#w-banners');
  const statusLineEl = host.querySelector('#w-status-line');
  const shareEl = host.querySelector('#w-share');
  const mainActsEl = host.querySelector('#w-main-acts');
  const mainWhyEl = host.querySelector('#w-main-why');
  const settingsNoteEl = host.querySelector('#w-settings-note');
  const settingsRowsEl = host.querySelector('#w-settings-rows');
  const advSlotEl = host.querySelector('#w-adv-slot');
  const backupsSecEl = host.querySelector('#w-backups-sec');
  const backupsWhyEl = host.querySelector('#w-backups-why');
  const backupsListEl = host.querySelector('#w-backups-list');
  const consoleSecEl = host.querySelector('#w-console-sec');
  const consoleWhyEl = host.querySelector('#w-console-why');
  const consoleActsEl = host.querySelector('#w-console-acts');
  const logEl = host.querySelector('#ws-log');
  const cmdInputEl = host.querySelector('#ws-cmd-input');
  const cmdSendEl = host.querySelector('#ws-cmd-send');
  const factsEl = host.querySelector('#w-facts');

  function resolveWorld(coop) {
    const own = allOwnWorlds(coop);
    if (!worldPath) {
      worldPath = (coop.status?.running && coop.status.worldDir) || coop.host?.world_dir || own[0]?.path || '';
    }
    const found = own.find((w) => w.path === worldPath) || null;
    const resolvedName = ctx?.params?.name || found?.name || (worldPath ? folderName(worldPath) : '');
    if (resolvedName && resolvedName !== worldName) {
      worldName = resolvedName;
      const heading = host.closest?.('.page-host')?.querySelector?.('.subpage-head h2');
      if (heading && heading.textContent !== worldName) heading.textContent = worldName;
    }
    return found || (worldPath ? { name: worldName || folderName(worldPath), path: worldPath, has_save: true, game: null } : null);
  }

  async function loadLanguage(profileId) {
    const reqProfile = profileId || '';
    langProfile = reqProfile;
    try {
      const d = await api.readSettings(reqProfile ? { profile: reqProfile } : undefined);
      if (!alive || langProfile !== reqProfile) return;
      langSrc = makeSource(d, coopStore.state.config || {});
      langValue = readField(FIELDS.game_language, langSrc) || 'auto';
      syncLanguageControl();
    } catch { /* controls.ini optional before first run */ }
  }

  function syncLanguageControl() {
    const sel = host.querySelector('#ws-game-lang');
    if (sel && document.activeElement !== sel) sel.value = langValue;
  }

  function readHostInputs() {
    const h = { ...coopStore.state.host, world_dir: worldPath || coopStore.state.host.world_dir };
    const sidEl = host.querySelector('#ws-server-id');
    if (sidEl) h.server_id = sidEl.value.trim();
    const portEl = host.querySelector('#ws-port');
    if (portEl) {
      const p = parsePort(portEl.value, null);
      h.port = p !== null ? p : portEl.value;
    }
    const passEl = host.querySelector('#ws-password');
    if (passEl) h.password = passEl.value;
    const maxEl = host.querySelector('#ws-max-players');
    if (maxEl) {
      const m = parseMaxPlayers(maxEl.value, null);
      h.max_players = m !== null ? m : maxEl.value;
    }
    const relayEl = host.querySelector('#ws-relay');
    if (relayEl) h.relay = relayEl.value.trim();
    return h;
  }

  function mountSettingsFields(coop) {
    const h = coop.host;
    const isDirect = h.mode === 'direct';
    const running = Boolean(coop.status?.running);
    const lockReason = running ? t('To change the ID or settings, stop the server.') : '';
    const playerOpts = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i).map((n) => ({
      value: String(n),
      label: n === 1 ? t('1 player') : t('{count} players', { count: n }),
    }));
    const langOpts = FIELDS.game_language.options.map((o) => ({ value: o.value, label: o.label }));

    if (renderedMode !== h.mode) {
      renderedMode = h.mode;
      settingsRowsEl.innerHTML = [
        row(t('Connection mode'), segmented('ws-host-mode', [
          { value: 'relay', label: t('Relay (Recommended)') },
          { value: 'direct', label: t('Direct connect') },
        ], isDirect ? 'direct' : 'relay', { label: t('Connection mode'), disabled: running, reason: lockReason }), {
          detail: isDirect
            ? t('Direct connect requires forwarding UDP port {port} on your router so friends can reach your PC.', { port: h.port })
            : t('Relay mode lets friends join by Server ID without forwarding ports on your router.'),
        }),
        !isDirect
          ? row(t('Server ID'), textField('ws-server-id', h.server_id, 'my-island', { mono: true, disabled: running, reason: lockReason }))
          : row(t('UDP Port'), textField('ws-port', String(h.port), String(DEFAULT_PORT), { mono: true, disabled: running, reason: lockReason })),
        row(t('Password'), textField('ws-password', h.password, t('Optional (leave blank for none)'), { disabled: running, reason: lockReason })),
        row(t('Max players'), select('ws-max-players', playerOpts, String(h.max_players), { disabled: running, reason: lockReason })),
        row(t('Game language'), select('ws-game-lang', langOpts, langValue, { disabled: langBusy, reason: langBusy ? t('One moment') : '' }), {
          detail: t('In co-op, Automatic keeps your save language (or Windows for a new save) and picking a language applies from the next start. In single player with an existing save, change the language in Settings on the title screen.'),
        }),
      ].join('');

      advSlotEl.innerHTML = !isDirect
        ? `<details class="world-adv" id="ws-adv">
            <summary>${icon('chevron-right')}<span>${esc(t('Advanced network settings'))}</span></summary>
            <div class="world-adv-body rows world-settings">
              ${row(t('Custom relay address'), textField('ws-relay', h.relay, PUBLIC_WORLD_RELAY, { mono: true, disabled: running, reason: lockReason }))}
              ${row(t('Local UDP port'), textField('ws-port', String(h.port), String(DEFAULT_PORT), { mono: true, disabled: running, reason: lockReason }))}
            </div>
          </details>`
        : '';
      return;
    }

    // Patch control values & disabled state in place without losing focus or typed text
    for (const btn of settingsRowsEl.querySelectorAll('[data-seg="ws-host-mode"]')) {
      btn.setAttribute('aria-pressed', btn.dataset.value === (isDirect ? 'direct' : 'relay') ? 'true' : 'false');
      btn.disabled = running;
      if (lockReason) btn.title = lockReason; else btn.removeAttribute('title');
    }
    const syncField = (id, val) => {
      const inp = host.querySelector(`#${id}`);
      if (!inp) return;
      if (document.activeElement !== inp && inp.value !== String(val ?? '')) inp.value = String(val ?? '');
      inp.disabled = running;
      if (lockReason) inp.title = lockReason; else inp.removeAttribute('title');
    };
    syncField('ws-server-id', h.server_id);
    syncField('ws-port', h.port);
    syncField('ws-password', h.password);
    syncField('ws-max-players', h.max_players);
    syncField('ws-relay', h.relay);
    syncLanguageControl();
  }

  function updateLog(logTail) {
    if (!logEl) return;
    const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;
    const text = logTail.length ? logTail.join('\n') : t('No log output yet.');
    if (logEl.textContent !== text) {
      logEl.textContent = text;
      if (atBottom) logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function draw(appState) {
    const coop = coopStore.state;
    const world = resolveWorld(coop);
    const st = coop.status;
    const isLive = Boolean(st?.running && st.worldDir === worldPath);
    const otherLive = Boolean(st?.running && worldPath && st.worldDir !== worldPath);
    const needsInit = Boolean(world && !world.has_save);
    const fit = worldFit(world?.game, coop.game);
    const stopping = isStopping(coop);
    const setupNotReady = Boolean(coop.setup && coop.setup.state !== 'ready');

    // Banners (impossible-to-miss warnings first)
    const banners = [
      actionErrorBannerHtml(coop),
      saveFailsBannerHtml(st, coop.stopPending),
      stoppedItselfBannerHtml(st),
      isLive ? relayFaultBannerHtml(st) : '',
      coopSetupBannerHtml(coop, appState),
      otherLive
        ? `<div class="prob prob-info" role="status">
            ${icon('info')}
            <h2>${esc(t('Stop the world server first.'))}</h2>
            <p>${esc(folderName(st.worldDir))}</p>
            <div class="acts">
              ${button(t('Open'), { variant: 'sm', attrs: { 'data-w-act': 'open-running' } })}
              ${button(stopping ? t('Stopping...') : t('Stop server'), { variant: 'danger sm', icon: 'square', disabled: stopping || coop.busy, attrs: { 'data-world-common': 'stop-server' } })}
            </div>
          </div>`
        : '',
      !isLive && needsInit
        ? `<div class="prob prob-info" role="status">
            ${icon('info')}
            <h2>${esc(t('One-time fresh world setup'))}</h2>
            <p>${esc(t('Press Set up fresh world: the game starts in this new world, and your single-player save is not touched. Pick your language, play until you arrive on the island, then close the game. After that you can start and join this world.'))}</p>
            <div class="acts">
              ${button(coop.busy ? t('Launching...') : t('Set up fresh world'), {
                variant: 'primary sm',
                icon: coop.busy ? 'loader-circle' : 'play',
                busy: coop.busy,
                disabled: coop.busy || otherLive || setupNotReady,
                reason: otherLive ? t('Stop the world server first.') : setupNotReady ? t('Co-op is not set up yet') : '',
                attrs: { 'data-w-act': 'init-world' },
              })}
            </div>
          </div>`
        : '',
      !isLive && fit !== 'ok'
        ? `<div class="prob prob-info" role="status">
            ${icon('info')}
            <h2>${esc(fit === 'copy' ? t('Copy for game {version}…', { version: coop.game }) : t('Not ready'))}</h2>
            <p>${esc(fit === 'copy'
              ? t('This world was made with game {old}. Your co-op programs are game {version}. You can go on with a copy; this world stays as it is.', { old: world?.game, version: coop.game })
              : t('This world belongs to a newer game version. Your co-op programs cannot open it.'))}</p>
          </div>`
        : '',
      coop.joiningWhenReady
        ? `<div class="prob prob-info" role="status">${icon('loader-circle', 'spin')}<h2>${esc(t('Waiting for the world server to finish starting before joining...'))}</h2></div>`
        : '',
      clientExitBannersHtml(st, coop.profiles),
    ].filter(Boolean).join('');
    patchHtml(bannersEl, banners);

    // Status line
    let statusHtml = '';
    if (isLive) {
      if (stopping) {
        statusHtml = `<p class="world-status-line">${icon('loader-circle', 'spin')}<strong>${esc(t('Stopping...'))}</strong></p>`;
      } else if (st.ready) {
        const relayNote = st.relayState === 'ok' ? ` ${esc(t('Friends can join through the relay'))}` : '';
        statusHtml = `<p class="world-status-line"><span class="world-dot ${st.saveFails ? 'danger' : 'ok'}"></span><strong>${esc(t('Server ready'))}.</strong><span class="dim">${relayNote}</span></p>`;
      } else {
        statusHtml = `<p class="world-status-line">${icon('loader-circle', 'spin')}<strong>${esc(t('Server starting'))}</strong></p>`;
      }
    } else if (!worldPath) {
      statusHtml = `<p class="world-status-line"><span class="world-dot"></span><strong>${esc(t('No world selected'))}</strong></p>`;
    } else if (needsInit) {
      statusHtml = `<p class="world-status-line">${icon('info')}<strong>${esc(t('Needs one-time setup'))}</strong></p>`;
    } else {
      const codePart = st?.worldDir === worldPath && st.exitCode && st.exitCode !== EXIT_STUCK
        ? `<span class="meta-dot" aria-hidden="true">·</span><span class="world-tag danger">${esc(t('Stopped with code {code}', { code: st.exitCode }))}</span>`
        : '';
      statusHtml = `<p class="world-status-line"><span class="world-dot"></span><strong>${esc(t('Server stopped'))}</strong>${codePart}</p>`;
    }
    patchHtml(statusLineEl, statusHtml);

    // Share block
    const isDirect = coop.host.mode === 'direct';
    const sid = coop.host.server_id || '';
    const hasPw = Boolean(coop.host.password);
    if (!hasPw && includePassword) includePassword = false;
    if (isDirect) ensurePublicIp();
    const directInviteReason = publicIp === null
      ? t("Could not find this PC's public address.")
      : !publicIp
        ? t('Looking it up…')
        : '';
    const shareHtml = !isDirect
      ? `<div class="world-share">
          <div class="world-share-id">
            <small>${esc(t('Server ID'))}</small>
            <span class="world-code mono" id="w-share-code">${esc(sid || t('Enter a Server ID below'))}</span>
          </div>
          <div class="acts">
            ${button(t('Copy invite'), { variant: 'sm', icon: 'copy', disabled: !sid, reason: sid ? '' : t('Enter a Server ID below'), attrs: { 'data-w-act': 'copy-invite' } })}
            ${button(t('Copy ID'), { variant: 'quiet sm', icon: 'copy', disabled: !sid, reason: sid ? '' : t('Enter a Server ID below'), attrs: { 'data-w-act': 'copy-sid' } })}
          </div>
        </div>
        ${invitePasswordOptionHtml('w-invite-pw', includePassword, hasPw)}
        <p class="world-lead">${esc(t('Send the invite to friends. They paste it into Co-op, Join a world. You can also paste just the Server ID.'))}</p>`
      : `<div class="prob prob-warn" role="status">
          ${icon('triangle-alert')}
          <h2>${esc(t('Direct connect (UDP port {port})', { port: coop.host.port }))}</h2>
          <p>${esc(t('Forward UDP port {port} on your router so friends can reach your PC, or switch back to Relay for zero setup.', { port: coop.host.port }))}</p>
          <div class="acts">
            ${button(t('Copy invite'), { variant: 'sm', icon: 'copy', disabled: !publicIp, reason: directInviteReason, attrs: { 'data-w-act': 'copy-invite' } })}
            ${button(publicIp ? t('Copy address') : t('Copy port'), { variant: 'quiet sm', icon: 'copy', attrs: { 'data-w-act': 'copy-share' } })}
          </div>
        </div>
        ${invitePasswordOptionHtml('w-invite-pw', includePassword, hasPw)}`;
    patchHtml(shareEl, shareHtml);

    // Main actions row (one main action per screen: omit page Play/Join when the bar already starts this world)
    const barInCoop = ctx?.mode === 'coop' && (!coop.setup || coop.setup.state === 'ready');
    const barTarget = lastPlayTarget(coop);
    const barStartsThis = barInCoop && (
      (isLive && barTarget?.kind === 'running')
      || (!isLive && !otherLive && barTarget?.kind === 'own' && barTarget.world?.path === worldPath)
    );
    let actsHtml = '';
    if (isLive) {
      const joinDisabled = !st.ready || stopping || coop.busy || coop.joiningWhenReady || setupNotReady;
      actsHtml = [
        !barStartsThis
          ? button(coop.joiningWhenReady ? t('Joining...') : t('Join world'), {
              variant: 'sm',
              icon: coop.joiningWhenReady ? 'loader-circle' : 'play',
              busy: coop.joiningWhenReady,
              disabled: joinDisabled,
              reason: stopping ? t('Stopping...') : !st.ready ? t('Waiting for the world server to finish starting before joining...') : '',
              attrs: { 'data-w-act': 'join-local' },
            })
          : '',
        button(stopping ? t('Stopping...') : t('Stop server'), {
          variant: 'danger sm',
          icon: 'square',
          disabled: coop.busy || stopping,
          reason: stopping ? t('Stopping...') : '',
          attrs: { 'data-w-act': 'stop' },
        }),
        button(t('Save'), {
          variant: 'sm',
          icon: 'save',
          disabled: stopping,
          reason: stopping ? t('Stopping...') : '',
          attrs: { 'data-w-cmd': 'save' },
        }),
        !isDirect
          ? button(t('New ID'), {
              variant: 'sm',
              icon: 'refresh-cw',
              disabled: true,
              reason: t('To change the ID or settings, stop the server.'),
              attrs: { 'data-w-act': 'regen-sid' },
            })
          : '',
      ].join('');
    } else if (needsInit) {
      actsHtml = '';
    } else if (fit === 'copy') {
      actsHtml = button(t('Copy for game {version}…', { version: coop.game }), {
        variant: 'primary sm',
        icon: coop.busy ? 'loader-circle' : 'copy',
        busy: coop.busy,
        disabled: coop.busy,
        reason: coop.busy ? t('One moment') : '',
        attrs: { 'data-w-act': 'copy-newer' },
      });
    } else {
      const startOff = coop.busy || !worldPath || fit === 'newer' || otherLive || setupNotReady;
      const startReason = !worldPath ? t('Choose or create a world folder first')
        : fit === 'newer' ? t('This world belongs to a newer game version. Your co-op programs cannot open it.')
        : otherLive ? t('Stop the world server first.')
        : setupNotReady ? t('Co-op is not set up yet')
        : '';
      actsHtml = [
        !barStartsThis
          ? button(coop.busy ? t('Starting…') : t('Start & Join'), {
              variant: 'sm',
              icon: coop.busy ? 'loader-circle' : 'play',
              busy: coop.busy,
              disabled: startOff,
              reason: startReason,
              attrs: { 'data-w-act': 'start-join' },
            })
          : '',
        button(t('Start server'), {
          variant: 'sm',
          disabled: startOff,
          reason: startReason,
          attrs: { 'data-w-act': 'start' },
        }),
        !isDirect
          ? button(t('New ID'), {
              variant: 'sm',
              icon: 'refresh-cw',
              disabled: coop.busy || st?.running,
              reason: st?.running ? t('To change the ID or settings, stop the server.') : t('Generate a new random Server ID'),
              attrs: { 'data-w-act': 'regen-sid' },
            })
          : '',
      ].join('');
    }
    patchHtml(mainActsEl, actsHtml);
    mainActsEl.hidden = !actsHtml;
    const mainWhy = isLive && !stopping && !st.ready && !barStartsThis
      ? t('Waiting for the world server to finish starting before joining...')
      : '';
    if (mainWhyEl) {
      mainWhyEl.textContent = mainWhy;
      mainWhyEl.hidden = !mainWhy;
    }

    // Server settings inputs
    const settingsNote = st?.running
      ? t('To change the ID or settings, stop the server.')
      : t('Changes apply the next time the server starts.');
    if (settingsNoteEl) {
      if (settingsNoteEl.textContent !== settingsNote) settingsNoteEl.textContent = settingsNote;
      settingsNoteEl.className = st?.running ? 'disabled-why' : 'dim';
    }
    mountSettingsFields(coop);

    // Server console & log
    const showConsole = Boolean(isLive || (st?.logTail?.length && (!st.worldDir || st.worldDir === worldPath)));
    consoleSecEl.hidden = !showConsole;
    if (showConsole) {
      const cmdOff = !isLive || stopping;
      const cmdReason = !isLive ? t('Server stopped') : t('Stopping...');
      if (consoleWhyEl) {
        consoleWhyEl.textContent = cmdOff ? cmdReason : '';
        consoleWhyEl.hidden = !cmdOff;
      }
      patchHtml(consoleActsEl, [
        button(t('Players'), { variant: 'sm', icon: 'users', disabled: cmdOff, reason: cmdReason, attrs: { 'data-w-cmd': 'list' } }),
        button(t('Save'), { variant: 'sm', icon: 'save', disabled: cmdOff, reason: cmdReason, attrs: { 'data-w-cmd': 'save' } }),
        button(t('Backup'), { variant: 'sm', icon: 'file-archive', disabled: cmdOff, reason: cmdReason, attrs: { 'data-w-cmd': 'backup' } }),
        button(t('Gather logs'), { variant: 'sm', icon: 'file-text', disabled: cmdOff, reason: cmdReason, attrs: { 'data-w-cmd': 'gather-logs' } }),
        button(t('Copy log'), { variant: 'quiet sm', icon: 'copy', attrs: { 'data-w-act': 'copy-log' } }),
      ].join(''));
      updateLog(st.logTail ?? []);
      cmdInputEl.disabled = cmdOff;
      cmdSendEl.disabled = cmdOff;
    }

    // World backups list with Restore (copies current world first, requires server stopped)
    const backups = coop.backupsByWorld[worldPath] ?? [];
    backupsSecEl.hidden = !worldPath || !backups.length;
    if (!backupsSecEl.hidden) {
      const restoreOff = isLive || coop.busy || coop.backingUp || coop.restoringBackup;
      const restoreReason = isLive
        ? t('Stop the world server first.')
        : coop.restoringBackup
          ? t('Restoring...')
          : coop.backingUp || coop.busy
            ? t('One moment')
            : '';
      if (backupsWhyEl) {
        backupsWhyEl.textContent = isLive ? t('Stop the world server first.') : '';
        backupsWhyEl.hidden = !isLive;
      }
      const listHtml = backups.map((b) => {
        const metaParts = [
          b.name.includes('-before-restore') ? t('Before a restore') : '',
          formatBytes(b.bytes),
        ].filter(Boolean);
        return `<div class="row" data-world-backup="${esc(b.name)}">
          <div class="row-text">
            <span class="row-label num">${esc(formatBackupStamp(b.name))}</span>
            <small class="row-detail num">${metaJoin(metaParts)}</small>
          </div>
          <div class="row-control">
            ${button(t('Restore'), {
              variant: 'sm',
              icon: 'rotate-ccw',
              disabled: restoreOff,
              reason: restoreReason,
              attrs: { 'data-w-restore': b.name },
            })}
          </div>
        </div>`;
      }).join('');
      patchHtml(backupsListEl, listHtml);
    }

    // Right column facts: About this world + World backups
    const newest = backups[0];
    const totalBytes = backups.reduce((n, b) => n + Number(b.bytes || 0), 0);
    const profiles = coop.profiles ?? [];
    const activeProfileName = profiles.find((p) => p.id === coop.joinProfileId)?.name || profiles[0]?.name || '';
    const ver = world?.game || coop.game || '';

    const aboutRows = [
      ver ? `<div class="facts-row"><dt>${esc(t('Version'))}</dt><dd class="num">${esc(ver)}</dd></div>` : '',
      profiles.length > 1
        ? `<div class="facts-row"><dt>${esc(t('Join as'))}</dt><dd>${select('w-join-profile', profiles.map((p) => [p.id, p.name]), coop.joinProfileId, {
            label: t('Join as'),
            cls: 'facts-select',
            disabled: coop.busy || coop.joiningWhenReady,
          })}</dd></div>`
        : activeProfileName
          ? `<div class="facts-row"><dt>${esc(t('Join as'))}</dt><dd>${esc(activeProfileName)}</dd></div>`
          : '',
    ].filter(Boolean).join('');

    const backupRows = [
      `<div class="facts-row"><dt>${esc(t('Backups'))}</dt><dd class="num">${esc(backups.length ? String(backups.length) : t('No backups yet'))}</dd></div>`,
      newest ? `<div class="facts-row"><dt>${esc(t('Last backup'))}</dt><dd class="num">${esc(formatBackupStamp(newest.name))}</dd></div>` : '',
      backups.length ? `<div class="facts-row"><dt>${esc(t('Size'))}</dt><dd class="num">${esc(formatBytes(totalBytes))}</dd></div>` : '',
    ].filter(Boolean).join('');

    const factsFocused = factsEl.contains(document.activeElement) && document.activeElement?.id === 'w-join-profile';
    if (!factsFocused) {
      patchHtml(factsEl, `
        <div class="world-aside-group">
          <h2>${esc(t('World'))}</h2>
          <dl>${aboutRows}</dl>
          ${worldPath ? `<div class="acts">${button(t('Open world folder'), { variant: 'sm', icon: 'folder-open', attrs: { 'data-w-act': 'open-world' } })}</div>` : ''}
        </div>
        ${worldPath ? `<div class="world-aside-group">
          <h2>${esc(t('World backups'))}</h2>
          <dl>${backupRows}</dl>
          <div class="acts">
            ${button(coop.backingUp ? t('Backing up...') : t('Back up now'), {
              variant: 'sm',
              icon: 'save',
              disabled: coop.backingUp || coop.busy || coop.restoringBackup,
              reason: coop.backingUp ? t('Backing up...') : coop.restoringBackup ? t('Restoring...') : '',
              attrs: { 'data-w-act': 'backup-now' },
            })}
            ${button(t('Open backups'), {
              variant: 'quiet sm',
              icon: 'folder-open',
              disabled: !backups.length,
              reason: backups.length ? '' : t('No backups yet'),
              attrs: { 'data-w-act': 'open-backups' },
            })}
          </div>
        </div>` : ''}`);
    }
  }

  const sendConsoleCmd = async () => {
    const line = cmdInputEl.value.trim();
    if (!line) return;
    cmdInputEl.value = '';
    await coopStore.sendCommand(line, worldPath);
  };

  const onClick = async (e) => {
    if (handleCommonWorldClick(e.target, ctx, coopStore)) return;

    const segBtn = e.target.closest('[data-seg="ws-host-mode"]');
    if (segBtn && !segBtn.disabled) {
      const nextMode = segBtn.dataset.value === 'direct' ? 'direct' : 'relay';
      const h = { ...readHostInputs(), mode: nextMode };
      coopStore.setHostFields(h);
      await coopStore.persistConfig({ host: h }).catch((err) => toast(errText(err), 'error'));
      return;
    }

    const cmdBtn = e.target.closest('[data-w-cmd]');
    if (cmdBtn && !cmdBtn.disabled) {
      await coopStore.sendCommand(cmdBtn.dataset.wCmd, worldPath);
      return;
    }

    const restoreBtn = e.target.closest('[data-w-restore]');
    if (restoreBtn && !restoreBtn.disabled) {
      const name = restoreBtn.dataset.wRestore;
      if (!name || !worldPath) return;
      const yes = await confirm({
        title: t('Restore this backup?'),
        html: `<p>${esc(t('This world and its players\' progress go back to {when}. Your current world is copied first as "Before a restore", so you can go back to it.', { when: '\u0001' })).replace('\u0001', `<strong>${esc(formatBackupStamp(name))}</strong>`)}</p><p>${esc(t('Your server settings stay as they are.'))}</p>`,
        ok: t('Restore'),
        danger: true,
        focusCancel: true,
      });
      if (!yes) return;
      await coopStore.restoreBackup(worldPath, name);
      return;
    }

    const actBtn = e.target.closest('[data-w-act]');
    if (!actBtn || actBtn.disabled) return;
    switch (actBtn.dataset.wAct) {
      case 'start':
        if ((await ctx?.runBeforePlay?.()) === false) return;
        await coopStore.startServer({ worldDir: worldPath, andJoin: false, hostOverrides: readHostInputs() });
        return;
      case 'start-join':
        if ((await ctx?.runBeforePlay?.()) === false) return;
        await coopStore.startServer({ worldDir: worldPath, andJoin: true, hostOverrides: readHostInputs() });
        return;
      case 'stop':
        await coopStore.stopServer();
        return;
      case 'join-local':
        if ((await ctx?.runBeforePlay?.()) === false) return;
        await coopStore.joinLocal();
        return;
      case 'init-world':
        if ((await ctx?.runBeforePlay?.()) === false) return;
        await coopStore.initWorld(worldPath);
        return;
      case 'copy-newer': {
        const created = await coopStore.copyForNewerGame(worldPath);
        if (created) ctx?.openSubpage?.('world', { path: created.path, name: created.name });
        return;
      }
      case 'open-running': {
        const runDir = coopStore.state.status?.worldDir;
        if (runDir) ctx?.openSubpage?.('world', { path: runDir, name: folderName(runDir) });
        return;
      }
      case 'copy-invite': {
        const h = readHostInputs();
        const world = resolveWorld(coopStore.state);
        const enc = encodeWorldInvite({
          name: world?.name || worldName,
          mode: h.mode,
          server_id: h.server_id,
          address: publicIp || '',
          port: h.port,
          relay: h.relay,
          game: world?.game || coopStore.state.game || '',
          password: h.password,
          includePassword,
        });
        if (!enc.ok) {
          toast(t('Could not create invite. Check the Server ID and settings below.'), 'error');
          return;
        }
        await copyWithFeedback(actBtn, enc.text, enc.includesPassword ? t('Invite copied (includes password)') : t('Invite copied'));
        return;
      }
      case 'copy-sid': {
        const h = readHostInputs();
        await copyWithFeedback(actBtn, h.server_id, t('Server ID copied'));
        return;
      }
      case 'copy-share': {
        const h = readHostInputs();
        const text = h.mode === 'direct'
          ? (publicIp ? `${publicIp}:${h.port}` : `Port: ${h.port}`)
          : h.server_id;
        await copyWithFeedback(actBtn, text, t('Connection details copied'));
        return;
      }
      case 'regen-sid': {
        const yes = await confirm({
          title: t('Generate a new Server ID?'),
          body: t('Friends using the old Server ID will need the new one to join.'),
          ok: t('New ID'),
          danger: true,
          focusCancel: true,
        });
        if (!yes) return;
        const h = { ...readHostInputs(), server_id: newServerId() };
        coopStore.setHostFields(h);
        await coopStore.persistConfig({ host: h }).catch((err) => toast(errText(err), 'error'));
        toast(t('New Server ID created'), 'ok');
        return;
      }
      case 'copy-log': {
        const tail = coopStore.state.status?.logTail ?? [];
        if (!tail.length) return toast(t('No log output yet.'), 'error');
        await copyWithFeedback(actBtn, tail.join('\n'), t('Server log copied'));
        return;
      }
      case 'open-world':
        api.worldServerOpenDir({ path: worldPath || null }).catch((err) => toast(errText(err), 'error'));
        return;
      case 'open-backups': {
        if (!worldPath) return;
        const sep = worldPath.includes('\\') ? '\\' : '/';
        api.worldServerOpenDir({ path: `${worldPath}${sep}world-server${sep}backups` }).catch((err) => toast(errText(err), 'error'));
        return;
      }
      case 'backup-now':
        await coopStore.backupNow(worldPath);
        return;
      case 'send-cmd':
        await sendConsoleCmd();
        return;
    }
  };

  const onInput = (e) => {
    if (['ws-server-id', 'ws-port', 'ws-password', 'ws-relay'].includes(e.target.id)) {
      dirtyHost = true;
    }
    if (e.target.id === 'ws-server-id') {
      const sid = e.target.value.trim();
      coopStore.setHostFields({ server_id: sid });
      const codeEl = host.querySelector('#w-share-code');
      if (codeEl) codeEl.textContent = sid || t('Enter a Server ID below');
    }
    if (e.target.id === 'ws-password') {
      coopStore.setHostFields({ password: e.target.value });
    }
  };

  const onChange = async (e) => {
    const id = e.target.id;
    if (id === 'w-invite-pw') {
      includePassword = Boolean(e.target.checked);
      draw(ctx.state);
      return;
    }
    if (id === 'w-join-profile') {
      coopStore.setJoinProfile(e.target.value);
      loadLanguage(coopStore.state.profiles.length > 1 ? e.target.value : '');
      return;
    }
    if (id === 'ws-game-lang') {
      const val = e.target.value;
      langBusy = true;
      const src = langSrc || makeSource({ pkp: {}, controls: {} }, coopStore.state.config || {});
      const edits = writeField(FIELDS.game_language, val, src).filter((ed) => ed.file !== 'config');
      const prof = coopStore.state.profiles.length > 1 ? coopStore.state.joinProfileId : undefined;
      await trackWrite((async () => {
        try {
          if (edits.length) await api.writeSettings({ edits, profile: prof });
          langValue = val;
          toast(t('Saved'), 'ok');
        } catch (err) {
          syncLanguageControl();
          throw err;
        } finally {
          langBusy = false;
        }
      })());
      return;
    }
    if (['ws-server-id', 'ws-port', 'ws-password', 'ws-max-players', 'ws-relay'].includes(id)) {
      dirtyHost = false;
      const h = readHostInputs();
      coopStore.setHostFields(h);
      await trackWrite(coopStore.persistConfig({ host: h }));
    }
  };

  const onKeydown = (e) => {
    if (e.target === cmdInputEl && e.key === 'Enter') {
      e.preventDefault();
      sendConsoleCmd();
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  host.addEventListener('change', onChange);
  host.addEventListener('keydown', onKeydown);
  ctx?.beforePlay?.(flush);

  const offStore = ctx?.on?.((s) => draw(s));

  coopStore.ensureLoaded().then((c) => {
    if (!alive) return;
    resolveWorld(c);
    if (worldPath) coopStore.refreshBackups(worldPath);
    loadLanguage(c.profiles.length > 1 ? c.joinProfileId : '');
    draw(ctx.state);
  });
  draw(ctx.state);

  return () => {
    alive = false;
    stopPoll();
    offStore?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onInput);
    host.removeEventListener('change', onChange);
    host.removeEventListener('keydown', onKeydown);
  };
}
