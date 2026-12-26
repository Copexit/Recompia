// Shared UI helpers, error/warning text formatters, banners and common event bindings for Co-op Worlds screens.
import { api } from '../api.js';
import { memoryText, setupOverallPct, setupStepText } from '../action.js';
import { fromBackend } from '../backend-text.js';
import { t } from '../i18n.js';
import { saveLogs } from '../log-bundle.js';
import { REPORT_URL } from '../settings-schema.js';
import { formatWhen } from '../saves-model.js';
import { store } from '../store.js';
import { button, confirm, errText, esc, icon, metaJoin, problem, progress, toast } from '../ui/index.js';
import { inviteSummaryItems, inviteVersionMismatch } from '../invite-model.js';
import { EXIT_STUCK, MAX_PLAYERS, isDisplayFailure } from '../world-server-model.js';

export function formatBytes(b) {
  const n = Number(b || 0);
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function formatBackupStamp(name) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(String(name ?? ''));
  if (!m) return String(name ?? '');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isNaN(+d) ? String(name ?? '') : formatWhen(d);
}

export function folderName(path) {
  const parts = String(path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || String(path ?? '');
}

/** Own worlds from worldServerWorlds(), plus a custom folder if the player picked one outside the default directory. */
export function allOwnWorlds(coop) {
  const list = Array.isArray(coop?.worlds) ? [...coop.worlds] : [];
  const custom = String(coop?.host?.world_dir ?? '').trim();
  if (custom && !list.some((w) => w.path === custom)) {
    list.push({ name: folderName(custom), path: custom, has_save: true, game: null, custom: true });
  }
  return list;
}

export function hostErrorText(code) {
  if (code === 'no_world') return t('Choose or create a world folder first');
  if (code === 'bad_port') return t('Port must be between 1 and 65535');
  if (code === 'bad_max_players') return t('Max players must be between 1 and {max}', { max: MAX_PLAYERS });
  if (code === 'bad_server_id') return t('Server ID must be 1 to 32 letters, numbers, hyphens or underscores.');
  return '';
}

export function entryErrorText(code) {
  if (code === 'no_name') return t('Enter a world name');
  if (code === 'no_address') return t('Enter a server address');
  if (code === 'bad_port') return t('Port must be between 1 and 65535');
  if (code === 'bad_server_id') return t('Server ID must be 1 to 32 letters, numbers, hyphens or underscores.');
  return '';
}

/** Why friends cannot join the running server through the relay; '' while they can or before it is known. */
export function relayFaultText(state) {
  if (state === 'unreachable') return t('Friends cannot join: the relay cannot be reached.');
  if (state === 'id_in_use') return t('Friends cannot join: the relay did not accept this Server ID.');
  return '';
}

/** Reasons from client_end_reason (world_server.rs) in plain language; '' when unknown. */
export function exitReasonText(reason) {
  switch (reason) {
    case 'no_answer': return t('The world could not be reached. Ask the host whether the server is running, and check the Server ID or address.');
    case 'password': return t('The password is wrong. Ask the host for it, then change the saved password.');
    case 'full': return t('The world is full. Try again when somebody has left.');
    case 'other_package': return t('The host uses another version of this program. All players need the same version.');
    case 'server_newer_game': return t('The world plays game version {world}, yours is {own}. All players need the same game version.', { world: '3.0.0', own: '2.0.1a' });
    case 'server_older_game': return t('The world plays game version {world}, yours is {own}. All players need the same game version.', { world: '2.0.1a', own: '3.0.0' });
    case 'starting': return t('The server is still starting. Wait a moment, then join again.');
    case 'server_stopped': return t('The host stopped the server.');
    case 'lost': return t('The connection to the world was lost. Check your internet connection and ask whether the server still runs, then join again.');
    case 'memory': return memoryText();
    case 'kicked': return t('The host removed you from the world.');
    case 'device_lost': return t('The graphics card stopped responding, so the game had to close. Join again. You come back where you were.');
    case 'house_not_loaded': return t('A house did not finish loading, so the game had to close. Join again.');
    case 'house_memory_full': return t('A house did not finish loading because the graphics memory for the game was full, so the game had to close. Join again. If it happens again, set a lower Render resolution in Settings.');
    default: return '';
  }
}

export function clientExitText(exit, profiles = []) {
  const who = profiles.length > 1 && exit.profileName ? `${exit.profileName}: ` : '';
  const why = exitReasonText(exit.reason);
  if (why) return who + why;
  return who + (exit.code === null || exit.code === undefined
    ? t('The game closed {secs} s after launch.', { secs: exit.runSecs })
    : t('The game closed {secs} s after launch (code {code}).', { secs: exit.runSecs, code: exit.code }));
}

export function coopSetupText(setup) {
  if (!setup) return ['', ''];
  if (setup.state === 'none') {
    return [
      t('Co-op is not in this download'),
      t('This version of Recompia comes without the co-op programs, so you cannot host or join a world with it.'),
    ];
  }
  if (setup.state === 'old') {
    return [
      t('Co-op needs an update'),
      t('Update co-op before you host or join a world. It can take a while. Single-player stays as it is.'),
    ];
  }
  return [
    t('Co-op is not set up yet'),
    t('Recompia builds the co-op programs from your game files. This can take up to an hour and needs about 500 MB. Single-player stays as it is.'),
  ];
}

export async function showAlbumOutcome(album, modal) {
  if (album === 'copied') {
    toast(t('Your photo album was copied to this PC.'), 'ok');
  } else if (album === 'kept_existing') {
    const msg = t("Your co-op photo album on this PC already has photos, so it was kept and the imported save's photos were not copied over it.");
    if (modal) await confirm({ title: t('Photo album kept'), body: msg, ok: t('OK'), alert: true });
    else toast(msg, '');
  } else if (album === 'game_running') {
    toast(t('Close the co-op game first so your photo album can be copied. It will be copied the next time you start this world.'), 'error');
  } else if (album === 'failed') {
    toast(t('Could not copy your photo album to this PC.'), 'error');
  }
}

export async function copyWithFeedback(btn, text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = `${icon('check')}<span>${esc(t('Copied.'))}</span>`;
      btn.disabled = true;
      setTimeout(() => {
        if (btn.isConnected) {
          btn.innerHTML = orig;
          btn.disabled = false;
        }
      }, 1800);
    }
    if (okMsg) toast(okMsg, 'ok');
  } catch {
    toast(t('Could not copy to clipboard'), 'error');
  }
}

/** Reads plain text from the clipboard. Only call directly from a user button press. */
export async function readClipboardText() {
  if (!navigator.clipboard?.readText) {
    return { ok: false, error: t('Could not read the clipboard. Paste with Ctrl+V into the form instead.') };
  }
  try {
    const text = await navigator.clipboard.readText();
    return { ok: true, text: String(text ?? '') };
  } catch {
    return { ok: false, error: t('Could not read the clipboard. Paste with Ctrl+V into the form instead.') };
  }
}

/** Opt-in checkbox to include a world password in a copied invite, with a plain warning. */
export function invitePasswordOptionHtml(id, checked, hasPassword) {
  if (!hasPassword) return '';
  const note = checked
    ? t('Anyone with this invite text can join without typing the password.')
    : t('The password is not included in the invite.');
  return `<div class="world-invite-pw">
    <label class="world-check">
      <input type="checkbox" id="${esc(id)}"${checked ? ' checked' : ''} />
      <span>${esc(t('Include the password'))}</span>
    </label>
    <small class="world-invite-pw-note${checked ? ' warn' : ''}">${esc(note)}</small>
  </div>`;
}

/** Summary of what was understood from a pasted invite, or a clear error block when reading failed. */
export function inviteFeedbackHtml(state) {
  if (!state) return '';
  if (!state.ok) {
    return problem({
      tone: 'danger',
      title: t('Could not read invite'),
      body: state.error,
      cls: 'world-invite-status',
    });
  }
  const items = inviteSummaryItems(state.invite);
  const list = items.map((item) => `<div class="world-invite-row"><dt>${esc(item.label)}</dt><dd${item.mono ? ' class="mono"' : ''}>${esc(item.value)}</dd></div>`).join('');
  return problem({
    tone: 'ok',
    title: t('Invite filled in'),
    bodyHtml: `<dl class="world-invite-dl">${list}</dl>`,
    cls: 'world-invite-status',
  });
}

/** Warning shown before joining when an invite names a different game version than this PC's co-op programs. */
export function inviteVersionBannerHtml(inviteGame, localGame) {
  const mm = inviteVersionMismatch(inviteGame, localGame);
  if (!mm) return '';
  return problem({
    tone: 'warn',
    title: t('Different game version'),
    body: t('The world plays game version {world}, yours is {own}. All players need the same game version.', { world: mm.world, own: mm.own }),
    cls: 'world-invite-status',
  });
}

/** Persistent problem block for failed Start server / Join / Init / Stop actions (kept until dismissed or retried). */
export function actionErrorBannerHtml(coop) {
  const err = coop?.actionError;
  if (!err?.message) return '';
  const busy = Boolean(coop?.busy || coop?.joiningId || coop?.joiningWhenReady);
  const actions = err.retryKind
    ? button(t('Try again'), {
        variant: 'sm',
        icon: 'refresh-cw',
        disabled: busy,
        reason: busy ? t('One moment') : '',
        attrs: { 'data-world-common': 'retry-error' },
      })
    : '';
  return problem({
    tone: 'danger',
    title: err.title || t('Could not start the game'),
    body: err.message,
    dismiss: { label: t('Dismiss'), attrs: { 'data-world-common': 'dismiss-error' } },
    actions,
  });
}

/** Impossible-to-miss warning whenever the running server cannot save its world. */
export function saveFailsBannerHtml(status, stopPending = false) {
  if (!status?.running || !status.saveFails) return '';
  const stopping = stopPending || status.stopping;
  return `<div class="prob prob-danger" role="alert">
    ${icon('triangle-alert')}
    <h2>${esc(t('The world is not being saved.'))}</h2>
    <p>${esc(t('Everything since the last save will be lost. Tell the other players, stop the server and start it again. It goes on from the last save.'))}</p>
    <div class="acts">
      ${button(stopping ? t('Stopping...') : t('Stop server'), {
        variant: 'danger sm',
        icon: 'square',
        disabled: stopping,
        reason: stopping ? t('Stopping...') : '',
        attrs: { 'data-world-common': 'stop-server' },
      })}
    </div>
  </div>`;
}

/** Warning shown until the next start when the server stopped itself because a scene was stuck. */
export function stoppedItselfBannerHtml(status) {
  if (!status || status.running || status.exitCode !== EXIT_STUCK) return '';
  return `<div class="prob prob-warn" role="status">
    ${icon('triangle-alert')}
    <h2>${esc(t('The server stopped by itself.'))}</h2>
    <p>${esc(t('A scene got stuck while nobody was playing, and the world could no longer be saved. Start the server again. It goes on from the last save.'))}</p>
  </div>`;
}

/** Warning while the running server cannot register with its relay. */
export function relayFaultBannerHtml(status) {
  const fault = status?.running ? relayFaultText(status.relayState) : '';
  if (!fault) return '';
  const detail = status.relayState === 'id_in_use'
    ? t('Stop the server, press New ID, start it again and send your friends the new details.')
    : t('Check your internet connection. The server keeps trying, and you can play on alone meanwhile.');
  return `<div class="prob prob-warn" role="status">
    ${icon('triangle-alert')}
    <h2>${esc(fault)}</h2>
    <p>${esc(detail)}</p>
  </div>`;
}

/** Client exit failure banners (unknown exits include their log tail and display-failure hint). */
export function clientExitBannersHtml(status, profiles = [], opts = {}) {
  const exits = status?.clientExits ?? [];
  if (!exits.length) return '';
  const { retryAct = '' } = opts;
  return exits.map((exit) => {
    const known = Boolean(exitReasonText(exit.reason));
    const hint = !known && isDisplayFailure(exit.logTail)
      ? `<p>${esc(t('The game could not set up its display. Check that a monitor is connected and turned on, then join again.'))}</p>`
      : '';
    const log = !known && exit.logTail?.length
      ? `<pre class="world-log selectable">${esc(exit.logTail.join('\n'))}</pre>`
      : '';
    const retry = retryAct
      ? `<div class="acts">${button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-world-act': retryAct } })}</div>`
      : '';
    return `<div class="prob" role="alert">
      ${icon('circle-alert')}
      <h2>${esc(clientExitText(exit, profiles))}</h2>
      ${hint}
      ${log}
      ${exit.logPath ? `<span class="prob-meta mono selectable">${esc(exit.logPath)}</span>` : ''}
      ${retry}
    </div>`;
  }).join('');
}

/** Co-op program setup block (missing / old / none / failed / paused / running). */
export function coopSetupBannerHtml(coop, appState) {
  const cs = coop?.setup;
  if (!cs || cs.state === 'ready') return '';
  const [title, line] = coopSetupText(cs);
  const p = appState?.setup?.progress;
  if (p?.state === 'running') {
    const pct = setupOverallPct(p);
    const stepLine = setupStepText(p);
    return `<div class="prob prob-info" role="status">
      ${icon('loader-circle', 'spin')}
      <h2>${esc(title)}</h2>
      <p class="num">${metaJoin([stepLine, fromBackend(p.message)])}</p>
      ${progress(pct, { label: t('Setup progress') })}
      <div class="acts">
        ${button(t('Pause'), { variant: 'sm', icon: 'pause', attrs: { 'data-world-common': 'pause-setup' } })}
        ${button(t('Open setup log'), { variant: 'sm', icon: 'file-text', attrs: { 'data-world-common': 'open-setup-log' } })}
      </div>
    </div>`;
  }
  const progressErr = p?.state === 'error' ? (fromBackend(p.message) || t('Setup stopped with an error')) : '';
  const errMsg = cs.error ? fromBackend(cs.error) : progressErr;
  const hasErr = Boolean(errMsg);
  const isPaused = !hasErr && p?.state === 'cancelled';

  if (cs.state === 'none') {
    return `<div class="prob prob-warn" role="status">
      ${icon('triangle-alert')}
      <h2>${esc(title)}</h2>
      <p>${esc(line)}</p>
    </div>`;
  }

  if (hasErr) {
    return `<div class="prob prob-danger" role="alert">
      ${icon('circle-x')}
      <h2>${esc(title)}</h2>
      <p>${esc(line)}</p>
      <p class="selectable">${esc(t('The last try failed: {error}', { error: errMsg }))}</p>
      <div class="acts">
        ${button(t('Try again'), { variant: 'primary sm', icon: 'rotate-ccw', attrs: { 'data-world-common': 'setup-coop' } })}
        ${button(t('Open setup log'), { variant: 'sm', icon: 'file-text', attrs: { 'data-world-common': 'open-setup-log' } })}
      </div>
    </div>`;
  }

  if (isPaused) {
    const pauseLine = fromBackend(p.message) || t('Finished work is kept.');
    return `<div class="prob prob-warn" role="status">
      ${icon('triangle-alert')}
      <h2>${esc(t('Setup paused'))}</h2>
      <p>${esc(pauseLine)}</p>
      <div class="acts">
        ${button(t('Continue setup'), { variant: 'primary sm', icon: 'play', attrs: { 'data-world-common': 'setup-coop' } })}
        ${button(t('Open setup log'), { variant: 'sm', icon: 'file-text', attrs: { 'data-world-common': 'open-setup-log' } })}
      </div>
    </div>`;
  }

  return `<div class="prob prob-warn" role="status">
    ${icon('triangle-alert')}
    <h2>${esc(title)}</h2>
    <p>${esc(line)}</p>
    <div class="acts">
      ${button(cs.state === 'old' ? t('Update co-op') : t('Set up co-op'), {
        variant: 'primary sm',
        icon: 'wrench',
        attrs: { 'data-world-common': 'setup-coop' },
      })}
    </div>
  </div>`;
}

/** Beta notice shown on Co-op Overview (with Save logs and Report a problem buttons). */
export function coopBetaBannerHtml() {
  return `<div class="world-beta" role="status">
    ${icon('triangle-alert')}
    <strong>${esc(t('Co-op is still in beta.'))}</strong>
    <p>${esc(t('Things can go wrong, and a co-op world can lose progress. Your single-player saves are not changed: co-op worlds are kept apart, and a world made from a save uses a copy. If something goes wrong, save the logs and attach them to your report.'))}</p>
    <div class="acts">
      ${button(t('Save logs'), { variant: 'sm', icon: 'file-archive', attrs: { 'data-world-common': 'save-logs' } })}
      ${button(t('Report a problem'), { variant: 'sm', icon: 'external-link', attrs: { 'data-world-common': 'report-problem' } })}
    </div>
  </div>`;
}

/** Handles clicks on shared banner actions (data-world-common). Returns true synchronously when handled. */
export function handleCommonWorldClick(target, ctx, coopStore) {
  const btn = target.closest?.('[data-world-common]');
  if (!btn || btn.disabled) return false;
  switch (btn.dataset.worldCommon) {
    case 'save-logs':
      saveLogs();
      return true;
    case 'report-problem':
      api.openLink({ url: REPORT_URL }).catch((e) => toast(errText(e), 'error'));
      return true;
    case 'setup-coop':
      coopStore.startCoopSetup(ctx);
      return true;
    case 'pause-setup':
      store.pauseSetup();
      return true;
    case 'open-setup-log':
      api.openSetupLog().catch((e) => toast(errText(e), 'error'));
      return true;
    case 'stop-server':
      coopStore.stopServer();
      return true;
    case 'open-language':
      ctx?.openTab?.('settings', { row: 'game_language' });
      return true;
    case 'dismiss-error':
      coopStore.dismissError();
      return true;
    case 'retry-error':
      coopStore.retryError();
      return true;
    default:
      return false;
  }
}
