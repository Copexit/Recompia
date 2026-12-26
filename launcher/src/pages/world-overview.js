// Co-op Overview (Worlds list, warnings, co-op setup, Join as profile, Game language and Link Play entry).
// Mounted by src/pages/recompia-overview.js when Recompia is ready and in Co-op mode.
import '../style/worlds.css';
import { t } from '../i18n.js';
import { button, esc, icon, metaJoin, patchHtml, select } from '../ui/index.js';
import { EXIT_STUCK, PUBLIC_WORLD_RELAY, entryUsesRelay, formatConnectAddress, worldFit } from '../world-server-model.js';
import {
  actionErrorBannerHtml, allOwnWorlds, clientExitBannersHtml, coopBetaBannerHtml, coopSetupBannerHtml, handleCommonWorldClick, relayFaultBannerHtml, saveFailsBannerHtml, stoppedItselfBannerHtml,
} from './world-shared.js';
import { coopStore, isStopping } from './world-state.js';

function ownWorldSubtitle(w, coop) {
  const st = coop.status;
  const isLive = Boolean(st?.running && st.worldDir === w.path);
  const parts = [];
  if (isLive) {
    if (isStopping(coop)) parts.push(t('Stopping...'));
    else if (st.saveFails) parts.push(t('The world is not being saved.'));
    else if (st.ready) {
      parts.push(t('Server ready'));
      if (st.relayState === 'ok') parts.push(t('Friends can join through the relay'));
    } else {
      parts.push(t('Server starting'));
    }
  } else if (!w.has_save) {
    parts.push(t('Needs one-time setup'));
  } else {
    const fit = worldFit(w.game, coop.game);
    if (fit === 'newer') {
      parts.push(t('This world belongs to a newer game version. Your co-op programs cannot open it.'));
    } else if (fit === 'copy') {
      parts.push(t('This world was made with game {old}. Your co-op programs are game {version}. You can go on with a copy; this world stays as it is.', {
        old: w.game,
        version: coop.game,
      }));
    } else {
      parts.push(t('Server stopped'));
      if (w.game) parts.push(w.game);
      if (st?.worldDir === w.path && st.exitCode && st.exitCode !== EXIT_STUCK) {
        parts.push(t('Stopped with code {code}', { code: st.exitCode }));
      }
    }
  }
  return metaJoin(parts);
}

function ownWorldRowHtml(w, coop) {
  const st = coop.status;
  const isLive = Boolean(st?.running && st.worldDir === w.path);
  const otherLive = Boolean(st?.running && !isLive);
  const fit = worldFit(w.game, coop.game);
  const stopping = isStopping(coop);
  const setupNotReady = Boolean(coop.setup && coop.setup.state !== 'ready');

  const tag = isLive && st.saveFails
    ? `<span class="world-tag danger">${esc(t('The world is not being saved.'))}</span>`
    : isLive
      ? `<span class="world-tag live">${esc(st.ready ? t('Server ready') : t('Server starting'))}</span>`
      : '';

  let actionBtn = '';
  if (isLive) {
    const disabled = !st.ready || stopping || coop.busy || coop.joiningWhenReady || setupNotReady;
    const reason = stopping ? t('Stopping...')
      : !st.ready ? t('Waiting for the world server to finish starting before joining...')
      : setupNotReady ? t('Co-op is not set up yet')
      : '';
    actionBtn = button(coop.joiningWhenReady ? t('Joining...') : t('Join world'), {
      variant: 'sm',
      icon: coop.joiningWhenReady ? 'loader-circle' : 'play',
      busy: coop.joiningWhenReady,
      disabled,
      reason,
      attrs: { 'data-world-join-local': w.path },
    });
  } else if (!w.has_save) {
    actionBtn = button(coop.busy ? t('Launching...') : t('Set up fresh world'), {
      variant: 'sm',
      icon: coop.busy ? 'loader-circle' : 'play',
      busy: coop.busy,
      disabled: coop.busy || otherLive || setupNotReady,
      reason: otherLive ? t('Stop the world server first.') : setupNotReady ? t('Co-op is not set up yet') : '',
      attrs: { 'data-world-init': w.path },
    });
  } else if (fit === 'copy') {
    actionBtn = button(t('Copy for game {version}…', { version: coop.game }), {
      variant: 'sm',
      icon: 'copy',
      disabled: coop.busy,
      reason: coop.busy ? t('One moment') : '',
      attrs: { 'data-world-copy': w.path },
    });
  } else if (fit !== 'newer') {
    const disabled = coop.busy || otherLive || setupNotReady;
    const reason = otherLive ? t('Stop the world server first.') : setupNotReady ? t('Co-op is not set up yet') : '';
    actionBtn = button(t('Play'), {
      variant: 'sm',
      icon: 'play',
      disabled,
      reason,
      attrs: { 'data-world-play': w.path },
    });
  }

  return `<div class="row">
    <div class="row-text">
      <span class="row-label">${esc(w.name)}<span class="world-tag">${esc(t('Yours'))}</span>${tag}</span>
      <small class="row-detail">${ownWorldSubtitle(w, coop)}</small>
    </div>
    <div class="row-control">
      ${button(t('Open'), {
        variant: 'sm',
        attrs: {
          'data-world-open': w.path,
          'data-world-name': w.name,
          'data-focus-key': `world-own:${w.path}`,
        },
      })}
      ${actionBtn}
    </div>
  </div>`;
}

function friendWorldRowHtml(s, coop) {
  const usesRelay = entryUsesRelay(s);
  const customRelay = usesRelay && s.relay && s.relay.trim() && s.relay.trim() !== PUBLIC_WORLD_RELAY;
  const addrHtml = usesRelay
    ? (customRelay ? metaJoin([s.server_id, s.relay]) : esc(s.server_id))
    : esc(formatConnectAddress(s.address, s.port));
  const isJoining = coop.joiningId === s.id;
  const setupNotReady = Boolean(coop.setup && coop.setup.state !== 'ready');
  const tags = `<span class="world-tag">${esc(usesRelay ? t('Relay') : t('Direct'))}</span>`
    + (s.password ? `<span class="world-tag">${esc(t('Password'))}</span>` : '');

  return `<div class="row">
    <div class="row-text">
      <span class="row-label">${esc(s.name)}${tags}</span>
      <small class="row-detail mono">${addrHtml}</small>
    </div>
    <div class="row-control">
      ${button(t('Open'), {
        variant: 'sm',
        attrs: {
          'data-friend-open': s.id,
          'data-friend-name': s.name,
          'data-focus-key': `world-friend:${s.id}`,
        },
      })}
      ${button(isJoining ? t('Launching...') : t('Join'), {
        variant: 'sm',
        icon: isJoining ? 'loader-circle' : 'users',
        busy: isJoining,
        disabled: coop.busy || isJoining || setupNotReady,
        reason: setupNotReady ? t('Co-op is not set up yet') : '',
        attrs: { 'data-friend-join': s.id },
      })}
    </div>
  </div>`;
}

function renderCoopMain(coop, appState) {
  const own = allOwnWorlds(coop);
  const servers = coop.servers ?? [];

  const warnings = [
    actionErrorBannerHtml(coop),
    saveFailsBannerHtml(coop.status, coop.stopPending),
    stoppedItselfBannerHtml(coop.status),
    relayFaultBannerHtml(coop.status),
    coopSetupBannerHtml(coop, appState),
    coop.joiningWhenReady
      ? `<div class="prob prob-info" role="status">${icon('loader-circle', 'spin')}<h2>${esc(t('Waiting for the world server to finish starting before joining...'))}</h2></div>`
      : '',
    clientExitBannersHtml(coop.status, coop.profiles),
  ].filter(Boolean).join('');

  const rowsHtml = (own.length || servers.length)
    ? `<div class="rows world-list">${own.map((w) => ownWorldRowHtml(w, coop)).join('')}${servers.map((s) => friendWorldRowHtml(s, coop)).join('')}</div>`
    : `<div class="world-empty">
        <p>${esc(t('No worlds yet.'))}</p>
        <p>${esc(t("Host a shared persistent world on this PC, or join a friend's world."))}</p>
      </div>`;

  const hasOtherDisabled = Boolean(coop.status?.running && own.some((w) => w.path !== coop.status.worldDir));
  const waitingStart = Boolean(coop.status?.running && !coop.status.ready && !isStopping(coop));
  const listWhy = hasOtherDisabled
    ? t('Stop the world server first.')
    : waitingStart
      ? t('Waiting for the world server to finish starting before joining...')
      : '';

  return `${warnings}
    <section>
      <h2>${esc(t('Worlds'))}</h2>
      ${listWhy ? `<p class="disabled-why">${esc(listWhy)}</p>` : ''}
      ${rowsHtml}
      <div class="acts">
        ${button(t('New world'), { variant: 'sm', icon: 'plus', attrs: { 'data-subpage': 'world-new', 'data-focus-key': 'coop-new-world' } })}
        ${button(t('Join a world'), { variant: 'sm', icon: 'users', attrs: { 'data-subpage': 'world-join', 'data-focus-key': 'coop-join-world' } })}
      </div>
    </section>
    ${coopBetaBannerHtml()}`;
}

function renderCoopAside(coop) {
  const profiles = coop.profiles ?? [];
  const profileSection = profiles.length > 1
    ? `<div class="world-aside-group">
        <h2>${esc(t('Join as'))}</h2>
        ${select('coop-ov-join-profile', profiles.map((p) => [p.id, p.name]), coop.joinProfileId, {
          label: t('Join as'),
          disabled: coop.busy || coop.joiningWhenReady,
          reason: coop.busy || coop.joiningWhenReady ? t('One moment') : '',
        })}
        <p class="world-aside-note">${esc(t('Default keeps your current co-op identity, bag, and name. Pick another profile to join as a separate player.'))}</p>
      </div>`
    : '';

  const gameRow = coop.game
    ? `<dl><div class="facts-row"><dt>${esc(t('Version'))}</dt><dd class="num">${esc(coop.game)}</dd></div></dl>`
    : '';

  return `
    <div class="world-aside-group">
      <h2>${esc(t('Other ways to play together'))}</h2>
      <p class="world-aside-copy">${esc(t('Link Play connects two solo games for a visit, as on the console.'))}</p>
      <div class="acts">
        ${button(t('Link Play'), { variant: 'sm', icon: 'link', attrs: { 'data-subpage': 'link-play', 'data-focus-key': 'coop-link-play' } })}
      </div>
    </div>
    ${profileSection}
    <div class="world-aside-group">
      <h2>${esc(t('Co-op'))}</h2>
      ${gameRow}
      <div class="acts">
        ${button(t('Game language'), { variant: 'sm', icon: 'globe', attrs: { 'data-world-common': 'open-language', 'data-focus-key': 'coop-game-language' } })}
      </div>
    </div>`;
}

export function mountCoopOverview(bodyEl, factsEl, ctx) {
  const stopPoll = coopStore.acquirePoll();
  coopStore.ensureLoaded();

  function draw(appState) {
    const coop = coopStore.state;
    patchHtml(bodyEl, renderCoopMain(coop, appState));
    patchHtml(factsEl, renderCoopAside(coop));
  }

  const onClick = async (e) => {
    if (handleCommonWorldClick(e.target, ctx, coopStore)) return;

    const openOwn = e.target.closest('[data-world-open]');
    if (openOwn) {
      ctx?.openSubpage?.('world', { path: openOwn.dataset.worldOpen, name: openOwn.dataset.worldName });
      return;
    }
    const openFriend = e.target.closest('[data-friend-open]');
    if (openFriend) {
      ctx?.openSubpage?.('world-friend', { id: openFriend.dataset.friendOpen, name: openFriend.dataset.friendName });
      return;
    }
    const playOwn = e.target.closest('[data-world-play]');
    if (playOwn && !playOwn.disabled) {
      if ((await ctx?.runBeforePlay?.()) === false) return;
      await coopStore.startServer({ worldDir: playOwn.dataset.worldPlay, andJoin: true });
      return;
    }
    const joinLocalBtn = e.target.closest('[data-world-join-local]');
    if (joinLocalBtn && !joinLocalBtn.disabled) {
      if ((await ctx?.runBeforePlay?.()) === false) return;
      await coopStore.joinLocal();
      return;
    }
    const initBtn = e.target.closest('[data-world-init]');
    if (initBtn && !initBtn.disabled) {
      if ((await ctx?.runBeforePlay?.()) === false) return;
      await coopStore.initWorld(initBtn.dataset.worldInit);
      return;
    }
    const copyBtn = e.target.closest('[data-world-copy]');
    if (copyBtn && !copyBtn.disabled) {
      const created = await coopStore.copyForNewerGame(copyBtn.dataset.worldCopy);
      if (created) ctx?.openSubpage?.('world', { path: created.path, name: created.name });
      return;
    }
    const joinFriendBtn = e.target.closest('[data-friend-join]');
    if (joinFriendBtn && !joinFriendBtn.disabled) {
      if ((await ctx?.runBeforePlay?.()) === false) return;
      const entry = coopStore.state.servers.find((s) => s.id === joinFriendBtn.dataset.friendJoin);
      if (entry) await coopStore.joinFriend(entry);
    }
  };

  const onChange = (e) => {
    if (e.target.id === 'coop-ov-join-profile') {
      coopStore.setJoinProfile(e.target.value);
    }
  };

  const host = bodyEl.parentElement?.parentElement || bodyEl;
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);

  return {
    draw,
    dispose() {
      stopPoll();
      host.removeEventListener('click', onClick);
      host.removeEventListener('change', onChange);
    },
  };
}
