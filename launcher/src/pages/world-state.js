// Shared Co-op World Server state and actions, stored in store.state.coop via store.patch (like crest-store.js).
// Survives sub-page navigation so server start/wait-for-ready/stop and polling never break when switching screens,
// and lets src/games/recompia.js implement Co-op mode's Play button in primary(state, mode).
import { api } from '../api.js';
import { t } from '../i18n.js';
import { joinProfile, pickJoinProfile } from '../join-profile.js';
import { store } from '../store.js';
import { confirm, errText, esc, toast } from '../ui/index.js';
import {
  DEFAULT_PORT, MAX_PLAYERS, copyName, entryUsesRelay, firstWorld, isServerReady, newServerId,
  normalizeMaxPlayers, parseMaxPlayers, parsePort, relayOrPublic, validateHostSettings, worldFit,
} from '../world-server-model.js';
import {
  allOwnWorlds, clientExitText, coopSetupText, hostErrorText, relayFaultText, showAlbumOutcome,
} from './world-shared.js';

const POLL_MS = 1500;
const CLIENT_START_MS = 5000;
const READY_WAIT_MS = 180000;
const LAST_WORLD_KEY = 'recompia.coop.lastWorld';
const NO_FILES = new Set(['no_files', 'bad_files', 'no_exe', 'no_runtime', 'mixed_release']);

const EMPTY_STATUS = () => ({
  running: false,
  ready: false,
  stopping: false,
  port: DEFAULT_PORT,
  worldDir: '',
  logPath: '',
  exitCode: null,
  saveFails: false,
  relayState: '',
  logTail: [],
  clientExits: [],
  runningClients: [],
});

function readLastWorld() {
  try {
    const raw = globalThis.localStorage?.getItem(LAST_WORLD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.kind === 'own' && typeof parsed.path === 'string' && parsed.path) return parsed;
    if (parsed?.kind === 'friend' && typeof parsed.id === 'string' && parsed.id) return parsed;
  } catch { /* ignore storage errors */ }
  return null;
}

function writeLastWorld(val) {
  try {
    if (!val) globalThis.localStorage?.removeItem(LAST_WORLD_KEY);
    else globalThis.localStorage?.setItem(LAST_WORLD_KEY, JSON.stringify(val));
  } catch { /* ignore storage errors */ }
}

const lastClientExitSeq = (st) => Math.max(0, ...(st?.clientExits ?? []).map((e) => e.seq));

let loadPromise = null;
let pollCount = 0;
let pollTimer = null;
let clientSeenAt = 0;       // a game client was just started: its status may not say so yet
let stopRequested = false;
let shownClientExit = 0;
let setupWatcherBound = false;
let wasSetupRunning = false;

function current() {
  if (!store.state.coop) {
    store.state.coop = {
      loaded: false,
      config: null,
      host: {
        world_dir: '',
        port: DEFAULT_PORT,
        password: '',
        max_players: MAX_PLAYERS,
        mode: 'relay',
        relay: '',
        server_id: newServerId(),
      },
      servers: [],
      worlds: [],
      externalWorld: null,
      v2Saves: [],
      game: null,
      hasStarter: false,
      setup: null,
      status: EMPTY_STATUS(),
      profiles: [],
      joinProfileId: 'default',
      backupsByWorld: {},
      busy: false,
      backingUp: false,
      restoringBackup: false,
      joiningId: null,
      joiningWhenReady: false,
      stopPending: false,
      actionError: null,
      lastPlayed: readLastWorld(),
    };
  }
  return store.state.coop;
}

function patch(partial) {
  const next = { ...current(), ...partial };
  store.patch({ coop: next }, 'coop');
  return next;
}

/** The co-op status matters while a co-op page is open, and on any page while a world is hosted or a co-op game runs. */
function pollWanted() {
  const c = current();
  return pollCount > 0 || !!c.status?.running || !!c.status?.runningClients?.length || !!c.joiningWhenReady || Date.now() - clientSeenAt < CLIENT_START_MS;
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (pollWanted()) return coopStore.refreshStatus();
    clearInterval(pollTimer);
    pollTimer = null;
  }, POLL_MS);
}

function bindSetupWatcher() {
  if (setupWatcherBound) return;
  setupWatcherBound = true;
  wasSetupRunning = store.state.setup?.progress?.state === 'running';
  store.subscribe((s, why) => {
    if (why !== 'setup') return;
    const now = s.setup?.progress?.state === 'running';
    if (now === wasSetupRunning) return;
    wasSetupRunning = now;
    if (!now && current().loaded) {
      Promise.all([
        api.coopSetup().catch(() => null),
        api.worldServerGame().catch(() => null),
      ]).then(([setup, game]) => {
        patch({ setup, game });
      });
    }
  });
}

function normalizeHost(cfgHost, status, worlds, game) {
  return {
    world_dir: cfgHost?.world_dir || (status?.running && status.worldDir ? status.worldDir : '') || (firstWorld(worlds, game)?.path ?? ''),
    port: cfgHost?.port || DEFAULT_PORT,
    password: cfgHost?.password || '',
    max_players: normalizeMaxPlayers(cfgHost?.max_players),
    mode: cfgHost?.mode || 'relay',
    relay: cfgHost?.relay || '',
    server_id: cfgHost?.server_id || newServerId(),
  };
}

export function isStopping(coop = current()) {
  return Boolean(coop.status?.running && (coop.stopPending || coop.status?.stopping));
}

// Keep picked folders out of the managed library used by the Saves page.
async function externalWorldFor(worldDir, worlds) {
  if (!worldDir || worlds.some((w) => w.path === worldDir)) return null;
  return api.worldServerFolder({ worldDir });
}

function worldNeedsInit(worldDir, coop = current()) {
  if (!worldDir) return false;
  const match = allOwnWorlds(coop).find((w) => w.path === worldDir);
  return Boolean(match && !match.has_save);
}

function worldFitFor(worldDir, coop = current()) {
  const match = allOwnWorlds(coop).find((w) => w.path === worldDir);
  return worldFit(match?.game, coop.game);
}

/** Resolves the world that Co-op mode's Play button in the game bar should start or join. */
export function lastPlayTarget(coop = current()) {
  if (coop.status?.running) {
    return { kind: 'running', path: coop.status.worldDir };
  }
  const own = allOwnWorlds(coop);
  const servers = coop.servers ?? [];
  const lp = coop.lastPlayed;
  if (lp?.kind === 'friend') {
    const entry = servers.find((s) => s.id === lp.id);
    if (entry) return { kind: 'friend', entry };
  }
  if (lp?.kind === 'own') {
    const world = own.find((w) => w.path === lp.path);
    if (world) return { kind: 'own', world };
  }
  if (coop.host?.world_dir) {
    const world = own.find((w) => w.path === coop.host.world_dir);
    if (world) return { kind: 'own', world };
  }
  const first = firstWorld(own, coop.game);
  if (first) return { kind: 'own', world: first };
  if (servers.length) return { kind: 'friend', entry: servers[0] };
  return null;
}

function clientStarted() {
  clientSeenAt = Date.now();
  startPolling();
}

/** The co-op game runs for the player who would join now. Another player's game on this PC does not stop them from joining. */
export function coopGameRunning(coop) {
  const running = coop?.status?.runningClients ?? [];
  if (!running.length) return false;
  return (coop.profiles?.length ?? 0) > 1 ? running.includes(coop.joinProfileId) : true;
}

export const coopStore = {
  get state() { return current(); },

  ensureLoaded() {
    bindSetupWatcher();
    if (current().loaded) return Promise.resolve(current());
    if (!loadPromise) {
      loadPromise = coopStore.reload().finally(() => { loadPromise = null; });
    }
    return loadPromise;
  },

  async reload() {
    bindSetupWatcher();
    const [config, worlds, game, hasStarter, setup, profilesStore, status, v2Saves] = await Promise.all([
      api.getConfig().catch(() => ({})),
      api.worldServerWorlds().catch(() => []),
      api.worldServerGame().catch(() => null),
      api.worldServerHasStarter().catch(() => false),
      api.coopSetup().catch(() => null),
      api.profilesList().catch(() => ({ active: 'default', profiles: [] })),
      api.worldServerStatus({ tailLines: 120 }).catch(() => EMPTY_STATUS()),
      api.worldServerV2Saves().catch(() => []),
    ]);
    const profiles = Array.isArray(profilesStore?.profiles) ? profilesStore.profiles : [];
    const joinProfileId = joinProfile(profiles);
    const host = normalizeHost(config?.world_host, status, worlds, game);
    const servers = Array.isArray(config?.world_servers) ? config.world_servers.map((s) => ({ ...s })) : [];
    shownClientExit = Math.max(shownClientExit, lastClientExitSeq(status));
    return patch({
      loaded: true,
      config: config || {},
      host,
      servers,
      worlds,
      externalWorld: await externalWorldFor(host.world_dir, worlds).catch(() => null),
      v2Saves,
      game,
      hasStarter: Boolean(hasStarter),
      setup,
      status: { ...EMPTY_STATUS(), ...status },
      profiles,
      joinProfileId,
    });
  },

  async refreshBackups(worldDir) {
    if (!worldDir) return [];
    const list = await api.worldServerBackups({ worldDir }).catch(() => []);
    const c = current();
    patch({ backupsByWorld: { ...c.backupsByWorld, [worldDir]: list } });
    return list;
  },

  async refreshStatus() {
    const c = current();
    if (c.stopPending) return;
    const prior = c.status;
    const next = await api.worldServerStatus({ tailLines: 120 }).catch(() => null);
    if (!next || current().stopPending || current().status !== prior) return;

    const merged = { ...EMPTY_STATUS(), ...next };
    const wasRunning = prior.running;
    const prevSaveFails = Boolean(prior.saveFails);
    const prevRelay = prior.relayState;

    let worlds = current().worlds;
    const selected = current().host.world_dir;
    const external = current().externalWorld;
    if (!merged.running && external && external.path === selected && !external.has_save) {
      const updated = await externalWorldFor(selected, worlds).catch(() => null);
      if (updated && current().externalWorld === external) patch({ externalWorld: updated });
    }
    if (!merged.running && worlds.some((w) => !w.has_save)) {
      const updated = await api.worldServerWorlds().catch(() => null);
      if (updated) worlds = updated;
    }

    for (const exit of merged.clientExits ?? []) {
      if (exit.seq > shownClientExit) toast(clientExitText(exit, current().profiles), 'error');
    }
    shownClientExit = Math.max(shownClientExit, lastClientExitSeq(merged));

    if (merged.saveFails && !prevSaveFails) toast(t('The world is not being saved.'), 'error');
    if (relayFaultText(merged.relayState) && !relayFaultText(prevRelay)) {
      toast(relayFaultText(merged.relayState), 'error');
    }

    patch({ status: merged, worlds });

    if (wasRunning && !merged.running && (prior.worldDir || current().host.world_dir)) {
      await coopStore.refreshBackups(prior.worldDir || current().host.world_dir);
    }
  },

  acquirePoll() {
    pollCount += 1;
    startPolling();
    return () => { pollCount = Math.max(0, pollCount - 1); };   // the timer ends itself once nothing needs it
  },

  rememberLastWorld(val) {
    writeLastWorld(val);
    patch({ lastPlayed: val });
  },

  setJoinProfile(id) {
    pickJoinProfile(id);
    patch({ joinProfileId: id });
  },

  setHostFields(partial) {
    const c = current();
    patch({ host: { ...c.host, ...partial } });
  },

  async persistConfig(override = {}) {
    const c = current();
    const rawHost = { ...c.host, ...(override.host || {}) };
    const safeHost = {
      ...rawHost,
      port: parsePort(rawHost.port, DEFAULT_PORT) ?? DEFAULT_PORT,
      max_players: parseMaxPlayers(rawHost.max_players, MAX_PLAYERS) ?? MAX_PLAYERS,
    };
    const servers = (override.servers ?? c.servers).map((s) => ({ ...s }));
    const latest = await api.getConfig().catch(() => c.config || {});
    const config = { ...latest, world_host: safeHost, world_servers: servers };
    await api.saveConfig({ config });
    patch({ config, host: safeHost, servers });
  },

  dismissError() {
    if (current().actionError) patch({ actionError: null });
  },

  async retryError() {
    const err = current().actionError;
    if (!err?.retryKind) return false;
    switch (err.retryKind) {
      case 'start':
        return coopStore.startServer({ worldDir: err.worldDir, andJoin: Boolean(err.andJoin) });
      case 'join-local':
        return coopStore.joinLocal();
      case 'join-friend': {
        const entry = current().servers.find((s) => s.id === err.serverId);
        return entry ? coopStore.joinFriend(entry) : false;
      }
      case 'init':
        return coopStore.initWorld(err.worldDir);
      default:
        return false;
    }
  },

  coopBlocked() {
    const cs = current().setup;
    if (!cs || cs.state === 'ready') return false;
    const msg = coopSetupText(cs)[0];
    patch({ actionError: { title: t('Could not start the world server'), message: msg, retryKind: '' } });
    toast(msg, 'error');
    return true;
  },

  async startCoopSetup(ctx) {
    if (current().status?.running) {
      toast(t('Stop the world server first.'), 'error');
      return false;
    }
    if (NO_FILES.has(store.state.app?.readiness?.kind)) {
      ctx?.openSubpage?.('setup');
      return false;
    }
    return store.startSetup({ coop: true });
  },

  async startServer({ worldDir, andJoin = false, hostOverrides = null } = {}) {
    patch({ actionError: null });
    if (coopStore.coopBlocked()) return false;
    const c = current();
    const targetDir = worldDir || c.host.world_dir;
    const host = { ...c.host, ...(hostOverrides || {}), world_dir: targetDir };
    const failStart = (message, retryable = true) => {
      patch({
        actionError: {
          title: t('Could not start the world server'),
          message,
          retryKind: retryable ? 'start' : '',
          worldDir: targetDir,
          andJoin,
        },
      });
      toast(message, 'error');
      return false;
    };
    const err = validateHostSettings(host);
    if (err) return failStart(hostErrorText(err), false);
    if (worldNeedsInit(targetDir, c)) {
      return failStart(t('This fresh world needs one-time setup first. Press Set up fresh world to begin.'), false);
    }
    if (worldFitFor(targetDir, c) === 'newer') {
      return failStart(t('This world belongs to a newer game version. Your co-op programs cannot open it.'), false);
    }
    stopRequested = false;
    patch({ busy: true, host });
    coopStore.rememberLastWorld({ kind: 'own', path: targetDir });
    try {
      await coopStore.persistConfig({ host });
      const status = {
        ...EMPTY_STATUS(),
        ...(await api.worldServerStart({
          opts: {
            worldDir: targetDir,
            port: parsePort(host.port, DEFAULT_PORT) ?? DEFAULT_PORT,
            password: host.password,
            maxPlayers: parseMaxPlayers(host.max_players, MAX_PLAYERS) ?? MAX_PLAYERS,
            mode: host.mode,
            relay: relayOrPublic(host.relay),
            serverId: host.server_id,
          },
        })),
      };
      patch({ status });
      startPolling();
      toast(t('World server started'), 'ok');
      showAlbumOutcome(status.album, false);

      if (andJoin) {
        patch({ joiningWhenReady: true, busy: false });
        const deadline = Date.now() + READY_WAIT_MS;
        while (!stopRequested && Date.now() < deadline) {
          const st = await api.worldServerStatus({ tailLines: 120 }).catch(() => null);
          if (stopRequested) return false;
          if (!st || !st.running) {
            patch({ joiningWhenReady: false, status: st ? { ...EMPTY_STATUS(), ...st } : current().status });
            const msg = st?.exitCode && st.exitCode !== 0
              ? t('World server stopped before becoming ready (code {code})', { code: st.exitCode })
              : t('World server stopped before becoming ready');
            return failStart(msg);
          }
          const merged = { ...EMPTY_STATUS(), ...st };
          patch({ status: merged });
          if (merged.stopping) {
            patch({ joiningWhenReady: false });
            return false;
          }
          if (merged.ready || isServerReady(merged.logTail)) {
            const cur = current();
            await api.worldServerJoin({
              address: '127.0.0.1',
              port: merged.port || parsePort(host.port, DEFAULT_PORT) || DEFAULT_PORT,
              password: host.password,
              relay: null,
              serverId: null,
              profileId: cur.profiles.length > 1 ? cur.joinProfileId : null,
            });
            patch({ joiningWhenReady: false });
            clientStarted();
            toast(t('Joining local world server'), 'ok');
            return true;
          }
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
        patch({ joiningWhenReady: false });
        if (!stopRequested) return failStart(t('Timed out waiting for the world server to become ready'));
        return false;
      }
      return true;
    } catch (e) {
      patch({ joiningWhenReady: false });
      return failStart(errText(e));
    } finally {
      patch({ joiningWhenReady: false, busy: false });
    }
  },

  async stopServer() {
    if (!current().status?.running || isStopping()) return false;
    const yes = await confirm({
      title: t('Stop the world server?'),
      body: t('Everyone currently playing in this world will be disconnected.'),
      ok: t('Stop server'),
      danger: true,
      focusCancel: true,
    });
    if (!yes) return false;
    stopRequested = true;
    patch({ stopPending: true, joiningWhenReady: false, busy: true, actionError: null });
    try {
      const status = { ...EMPTY_STATUS(), ...(await api.worldServerStop()) };
      patch({ status });
      const dir = status.worldDir || current().host.world_dir;
      if (dir) await coopStore.refreshBackups(dir);
      toast(t('World server stopped'), 'ok');
      return true;
    } catch (e) {
      const msg = errText(e);
      patch({ actionError: { title: t('Could not stop the world server'), message: msg, retryKind: '' } });
      toast(msg, 'error');
      return false;
    } finally {
      patch({ stopPending: false, busy: false });
    }
  },

  async joinLocal() {
    patch({ actionError: null });
    if (coopStore.coopBlocked()) return false;
    const c = current();
    patch({ busy: true });
    try {
      await api.worldServerJoin({
        address: '127.0.0.1',
        port: c.status.port || parsePort(c.host.port, DEFAULT_PORT) || DEFAULT_PORT,
        password: c.host.password,
        relay: null,
        serverId: null,
        profileId: c.profiles.length > 1 ? c.joinProfileId : null,
      });
      clientStarted();
      if (c.status.worldDir) coopStore.rememberLastWorld({ kind: 'own', path: c.status.worldDir });
      toast(t('Joining local world server'), 'ok');
      return true;
    } catch (e) {
      const msg = errText(e);
      patch({ actionError: { title: t('Could not join the world'), message: msg, retryKind: 'join-local' } });
      toast(msg, 'error');
      return false;
    } finally {
      patch({ busy: false });
    }
  },

  async joinFriend(entry) {
    patch({ actionError: null });
    if (!entry || coopStore.coopBlocked()) return false;
    const c = current();
    patch({ joiningId: entry.id });
    try {
      const usesRelay = entryUsesRelay(entry);
      await api.worldServerJoin({
        address: usesRelay ? '' : (entry.address || ''),
        port: entry.port || DEFAULT_PORT,
        password: entry.password || '',
        relay: usesRelay ? relayOrPublic(entry.relay) : null,
        serverId: usesRelay ? (entry.server_id || null) : null,
        profileId: c.profiles.length > 1 ? c.joinProfileId : null,
      });
      clientStarted();
      coopStore.rememberLastWorld({ kind: 'friend', id: entry.id });
      toast(t('Joining {name}', { name: entry.name }), 'ok');
      return true;
    } catch (e) {
      const msg = errText(e);
      patch({ actionError: { title: t('Could not join the world'), message: msg, retryKind: 'join-friend', serverId: entry.id } });
      toast(msg, 'error');
      return false;
    } finally {
      patch({ joiningId: null });
    }
  },

  async initWorld(worldDir) {
    patch({ actionError: null });
    if (!worldDir || coopStore.coopBlocked()) return false;
    const c = current();
    patch({ busy: true });
    try {
      await api.worldServerInitWorld({ worldDir, profileId: c.profiles.length > 1 ? c.joinProfileId : null });
      toast(t('Game launched to initialize fresh world. Close the game once you reach the island, then start the server.'), 'ok');
      return true;
    } catch (e) {
      const msg = errText(e);
      patch({ actionError: { title: t('Could not start the game'), message: msg, retryKind: 'init', worldDir } });
      toast(msg, 'error');
      return false;
    } finally {
      patch({ busy: false });
    }
  },

  async copyForNewerGame(worldDir) {
    const c = current();
    const source = allOwnWorlds(c).find((w) => w.path === worldDir)?.name ?? worldDir;
    const names = [
      t('World to copy: {name}', { name: source }),
      t('New world: {name}', { name: copyName(c.worlds, source, c.game) }),
    ];
    const yes = await confirm({
      title: t('Copy this world for game {version}?', { version: c.game }),
      html: [
        ...names,
        t('The copy has everything: the players, their bags and money, the houses and the progress. Backups are not copied. Once it was played in the newer game, the older game cannot open the copy. Your present world is not changed.'),
      ].map((p) => `<p>${esc(p)}</p>`).join(''),
      ok: t('Make the copy'),
    });
    if (!yes) return null;
    patch({ busy: true });
    try {
      const created = await api.worldServerCopyForNewerGame({ worldDir });
      const worlds = await api.worldServerWorlds().catch(() => current().worlds);
      const host = { ...current().host, world_dir: created.path };
      patch({ worlds, host });
      coopStore.rememberLastWorld({ kind: 'own', path: created.path });
      await coopStore.refreshBackups(created.path);
      await coopStore.persistConfig({ host });
      toast(t('Created server world {name}', { name: created.name }), 'ok');
      return created;
    } catch (e) {
      toast(errText(e), 'error');
      return null;
    } finally {
      patch({ busy: false });
    }
  },

  async createNewWorld(name) {
    patch({ busy: true });
    try {
      const created = await api.worldServerCreateNew({ name: name || t('My World') });
      const worlds = await api.worldServerWorlds().catch(() => current().worlds);
      const host = { ...current().host, world_dir: created.path };
      patch({ worlds, host });
      coopStore.rememberLastWorld({ kind: 'own', path: created.path });
      await coopStore.refreshBackups(created.path);
      await coopStore.persistConfig({ host });
      if (created.has_save) {
        toast(t('Created server world {name}', { name: created.name }), 'ok');
      } else {
        toast(t('Created fresh world {name} — click Set up fresh world to generate the island', { name: created.name }), 'ok');
      }
      return created;
    } catch (e) {
      toast(errText(e), 'error');
      return null;
    } finally {
      patch({ busy: false });
    }
  },

  async createWorldFromSave({ name, sourceDir = null }) {
    const c = current();
    patch({ busy: true });
    try {
      const created = await api.worldServerCreateFromSave({
        name: name || t('My World'),
        sourceDir,
        profileId: c.profiles.length > 1 ? c.joinProfileId : null,
      });
      const worlds = await api.worldServerWorlds().catch(() => current().worlds);
      const host = { ...current().host, world_dir: created.path };
      patch({ worlds, host });
      coopStore.rememberLastWorld({ kind: 'own', path: created.path });
      await coopStore.refreshBackups(created.path);
      await coopStore.persistConfig({ host });
      toast(t('Created server world {name}', { name: created.name }), 'ok');
      await showAlbumOutcome(created.album, true);
      return created;
    } catch (e) {
      toast(errText(e), 'error');
      return null;
    } finally {
      patch({ busy: false });
    }
  },

  async createFromV2Save(save, customName = '') {
    const newer = save.newer ? `<p>${esc(t('{player} hosted last and has a newer copy.', { player: save.newer }))}</p>` : '';
    const yes = await confirm({
      title: t('Make a world from {name}?', { name: save.name }),
      html: `
        <p>${esc(t('The world gets the islands, houses and creatures of this save, and the story progress and character of {player}.', { player: save.me }))}</p>
        <p>${esc(t('If other players have more story progress in their own copies, that is not carried over. Agree on the player who is furthest and make the world from their copy. The other players get their own character, items and coins when they join from the PC that has their copy. Players 2 to 4 of a split screen save start new.'))}</p>
        ${newer}
        <p>${esc(t('Your co-op save is not changed.'))}</p>`,
      ok: t('Make the world'),
    });
    if (!yes) return null;
    return coopStore.createWorldFromSave({ name: customName || save.name, sourceDir: save.path });
  },

  async backupNow(worldDir) {
    if (!worldDir) return false;
    const c = current();
    if (c.status?.running && c.status.worldDir === worldDir) {
      try {
        await api.worldServerSend({ command: 'backup' });
        toast(t('Backup requested from running server'), 'ok');
        setTimeout(() => coopStore.refreshBackups(worldDir), 1500);
        return true;
      } catch (e) {
        toast(errText(e), 'error');
        return false;
      }
    }
    patch({ backingUp: true });
    try {
      await api.worldServerBackupNow({ worldDir });
      await coopStore.refreshBackups(worldDir);
      toast(t('World backup created'), 'ok');
      const wMatch = (current().worlds ?? []).find((w) => w.path === worldDir);
      store.notifyActivity?.({ kind: 'backup', gameId: 'recompia', tone: 'ok', title: t('World backup created'), detail: wMatch?.name || '', worldDir, worldName: wMatch?.name || '' });
      return true;
    } catch (e) {
      toast(errText(e), 'error');
      return false;
    } finally {
      patch({ backingUp: false });
    }
  },

  async restoreBackup(worldDir, name) {
    if (!worldDir || !name) return false;
    patch({ restoringBackup: true, actionError: null });
    try {
      await api.worldServerRestoreBackup({ worldDir, name });
      const worlds = await api.worldServerWorlds().catch(() => current().worlds);
      const externalWorld = await externalWorldFor(current().host.world_dir, worlds).catch(() => current().externalWorld);
      patch({ worlds, externalWorld });
      await coopStore.refreshBackups(worldDir);
      toast(t('World restored'), 'ok');
      return true;
    } catch (e) {
      const msg = errText(e);
      patch({ actionError: { title: t('Could not restore this backup'), message: msg, retryKind: '' } });
      toast(msg, 'error');
      return false;
    } finally {
      patch({ restoringBackup: false });
    }
  },

  async sendCommand(command, worldDir = '') {
    const line = String(command ?? '').trim();
    if (!line) return false;
    try {
      await api.worldServerSend({ command: line });
      if (line === 'backup') {
        toast(t('Backup requested'), 'ok');
        const dir = worldDir || current().status?.worldDir || current().host.world_dir;
        if (dir) setTimeout(() => coopStore.refreshBackups(dir), 1500);
      }
      setTimeout(() => coopStore.refreshStatus(), 400);
      return true;
    } catch (e) {
      toast(errText(e), 'error');
      return false;
    }
  },

  async saveFriend(entry, editingId = null, { dropId = null } = {}) {
    const c = current();
    const base = dropId ? c.servers.filter((s) => s.id !== dropId) : c.servers;
    const servers = editingId && base.some((s) => s.id === editingId)
      ? base.map((s) => (s.id === editingId ? entry : s))
      : [...base, entry];
    await coopStore.persistConfig({ servers });
    return entry;
  },

  async removeFriend(id) {
    const c = current();
    const servers = c.servers.filter((s) => s.id !== id);
    if (c.lastPlayed?.kind === 'friend' && c.lastPlayed.id === id) {
      coopStore.rememberLastWorld(null);
    }
    await coopStore.persistConfig({ servers });
  },

  async pickWorldFolder() {
    const c = current();
    const picked = await api.pickFolder({ title: t('Choose a world folder'), start: c.host.world_dir || null });
    if (!picked) return null;
    const host = { ...c.host, world_dir: picked };
    const externalWorld = await externalWorldFor(picked, c.worlds);
    patch({ host, externalWorld });
    coopStore.rememberLastWorld({ kind: 'own', path: picked });
    await coopStore.refreshBackups(picked);
    await coopStore.persistConfig({ host });
    return picked;
  },

  /** Action for Co-op mode's Play button in the game bar (called from src/games/recompia.js primary(s, mode)). */
  async playPrimary(ctx) {
    const c = await coopStore.ensureLoaded();
    if (c.setup && c.setup.state !== 'ready') {
      if (c.setup.state === 'none') {
        toast(coopSetupText(c.setup)[0], 'error');
        return;
      }
      await coopStore.startCoopSetup(ctx);
      return;
    }
    const target = lastPlayTarget(c);
    if (!target) {
      ctx?.openSubpage?.('world-new');
      return;
    }
    if (target.kind === 'running') {
      if (c.status.ready) await coopStore.joinLocal();
      else toast(t('Waiting for the world server to finish starting before joining...'), '');
      return;
    }
    if (target.kind === 'friend') {
      await coopStore.joinFriend(target.entry);
      return;
    }
    // Own world
    const w = target.world;
    if (!w.has_save || worldFit(w.game, c.game) !== 'ok') {
      ctx?.openSubpage?.('world', { path: w.path, name: w.name });
      return;
    }
    await coopStore.startServer({ worldDir: w.path, andJoin: true });
  },
};
