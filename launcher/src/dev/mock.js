// Dev only: stands in for Rust in a plain browser, so every page runs with `npm run dev`. main.js loads it behind
// import.meta.env.DEV, so it never reaches the production bundle (checks/static.mjs nomock).
//   ?s=<scenario>    one of SCENARIOS below; the corner switcher flips them. &clean hides the switcher for screenshots.
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { crestMock } from './mock-crest.js';
import { readMockSave, setMockSaveChanged, writeMockSave } from './mock-save.js';

const params = new URLSearchParams(location.search);
const scenario = params.get('s') || 'ready';

const GAME_DIR = 'C:/Games/PokopiaRecomp-0.7.0';
const DUMP = { path: 'D:/Dumps/Game/updates/2.0.1a', kind: 'update', version: '2.0.1a' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RELEASE_BODIES = {
  'v0.8.1-beta.2': `### Regressions and known problems
- The new Repair and reset dialog has only been tried on the dev mock and in unit tests so far
- The launcher lag fix was measured on NVIDIA with Linux only

### What to test
- **Repair and reset:** try each choice, then Undo. Report: which choice, what the list showed, any error words
- **Launcher speed:** change pages for a minute. Report: smooth or laggy, your graphics card

### Changes in this build
- #291 Launcher: Repair and reset (settings, caches, old copies) with a preview and Undo

### Launcher
- Added **Settings > About > Repair and reset**`,
  'v0.8.1-beta.1': `### Changes in this build
- #289 Launcher: fix the lag on Linux with NVIDIA (Testing build)

### Launcher
- Fixed the launcher feeling slow on Linux with an NVIDIA card`,
  'v0.7.0': `Extract it over your 0.6.x install, then run **Set up again** once: the game code and the shader translator changed. The launcher asks for it. Link Play builds from before this one cannot join this one, so update together.

### Highlights
- Link Play now speaks the parent project's protocol, so you can play with players of the parent project on game 2.0.1.
- Text on 21:9 and 32:9 screens no longer runs together.
- House and area transitions take the same time at any frame rate, with no 60 fps hold.
- Fewer GPU freezes on NVIDIA, GPU counters that count once, and particle effects that were missing.
- Shader setup writes about 90 files instead of 361,000, which could take hours on a hard drive.
- More graphics memory for 4K, and a smaller default picture size on GPUs with 4 GB or less.

### Known issues
- Link Play cross-play passes the parent project's protocol tests but has not been confirmed in a full two-player session yet, and Story co-op has not been tried. Please report what you find.
- The larger graphics pools for 4K have not been confirmed in game yet ([#164](https://github.com/featureJosh/pokopia-recomp/issues/164)).`,
  'v0.6.2': `### Highlights
- The 3D world is drawn in the right place again below 100% scene size on Steam Deck, Legion Go S, 1440p and ultrawide screens.
- Frame limits above 60 and unlimited work again.
- Lamp lights no longer show a ghost copy at 16:10 or 1440p.
- The in-game clock shows your real time.
- New one-click presets: Steam Deck, Legion Go S, Laptop and Desktop PC.
- Steam Deck: smoother play, plus a batch of anti-stutter changes.`,
  'v0.6.1': `### Highlights
- Fixes for saves imported from an emulator.
- Fewer stutters the first time a new area loads.

### Fixes
- The launcher no longer loses the game folder after a move.`,
};

const release = (tag, name, date) => ({ tag, name, date, body: RELEASE_BODIES[tag], url: `https://github.com/featureJosh/pokopia-recomp/releases/tag/${tag}` });

const RELEASES = [
  release('v0.7.0', 'Recompia 0.7.0 (build K: Kangaroo)', '2026-10-30T18:12:00Z'),
  release('v0.6.2', 'Recompia 0.6.2 (build J: Jackrabbit)', '2026-10-11T09:40:00Z'),
  release('v0.6.1', 'Recompia 0.6.1 (build J: Jackal)', '2026-09-27T20:05:00Z'),
];

const NEXT = {
  tag: 'v0.7.1',
  name: 'Recompia 0.7.1 (build K: Koala)',
  date: '2026-11-05T17:30:00Z',
  url: 'https://github.com/featureJosh/pokopia-recomp/releases/tag/v0.7.1',
  body: `Install it from the launcher, or extract it over your 0.7.0 install.

### Highlights
- Steam Deck and Proton find hosts and are found on the LAN, with nothing to type.
- Pad combos take Switch names, and a bad value in the controls file no longer resets it.

### Fixes
- Link Play: a host under Proton is no longer invisible to Windows players.`,
};

const idle = { state: 'idle', code: null, crashed: false, files: [], message: '' };
const progress = (state = 'idle', extra = {}) => ({ state, phase: '', done: 0, total: 0, message: '', ...extra });
const sstatus = (extra = {}) => ({ progress: progress(), complete: true, started: true, rebuild: false, last_change_ms: null, cpu_active: null, ...extra });

const ready = {
  readiness: { kind: 'ready', detail: '' }, dump: DUMP, exe_exists: true, setup: sstatus(), game: idle,
};

// what each scenario changes from `ready`. A readiness detail is the sentence Rust gives for that state.
const SCENARIOS = {
  'first-run': { readiness: { kind: 'no_files', detail: 'Choose your game files first.' }, dump: null, exe_exists: false, setup: sstatus({ complete: false, started: false }) },
  'bad-files': { readiness: { kind: 'bad_files', detail: 'The game files at D:/Dumps/Game are not usable: This folder has no base/ or updates/ subfolder, and no exefs/ and romfs/ either. Pick the folder that contains them (for example Game_v2.0.1a).' }, dump: null, setup: sstatus({ complete: false, started: true }) },
  ready: {},
  update: { update: NEXT },
  updating: { update: NEXT, updating: true },
  'setup-running': { readiness: { kind: 'resume', detail: 'Setup has not finished. Press Continue setup: it picks up where it stopped.' }, setup: sstatus({ complete: false, started: true }), autoSetup: true },
  rebuild: { readiness: { kind: 'rebuild', detail: 'This update changes the game code, so the game has to be built again (about 7 minutes). Your shaders and saves are kept.' }, setup: sstatus({ complete: false, rebuild: true }) },
  'mixed-release': { readiness: { kind: 'mixed_release', detail: 'pkp_rt.dll next to the launcher is from another release than the build tools in the tools folder (API 2 and an API before 2), so Set up would build a pkp.exe that does not run with it. Only part of an update is in place: extract the whole release zip over this folder, every file, then press Set up again.' }, setup: sstatus({ complete: false }) },
  running: { game: { ...idle, state: 'running', message: 'pkp.exe started (process 18244)' } },
  crash: { game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] } },
  'crash-memory': { game: { state: 'exited', code: 6, crashed: true, cause: 'memory', message: 'pkp.exe exited with code 6 (0x00000006).', files: [{ name: 'pkp.log', fresh: true }] } },
  'crash-2': { game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] }, crashStreak: { crashes: 2, tried: ['retry'] } },
  'crash-3': { game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] }, crashStreak: { crashes: 3, tried: ['retry', 'without-mods'] } },
  'crash-4': { game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] }, crashStreak: { crashes: 4, tried: ['retry', 'without-mods', 'safe-graphics'] } },
  'setup-stuck': {
    readiness: { kind: 'resume', detail: 'Setup has not finished. Press Continue setup: it picks up where it stopped.' },
    setup: sstatus({
      complete: false,
      started: true,
      progress: progress('running', { phase: 'link', done: 0, total: 1, message: 'Linking pkp.exe' }),
      last_change_ms: Date.now() - 25 * 60 * 1000,
      cpu_active: false,
    }),
  },
  repack: { autoRepack: true },
  countdown: { updated: true, playAfter: true },
  'no-controls': { noControls: true },
  // not in the contract, for defects
  'after-update': { readiness: { kind: 'rebuild', detail: 'Finish the update.' }, setup: sstatus({ complete: false, rebuild: true }), updated: true },
  'preflight-warn': { readiness: { kind: 'setup', detail: 'Press Set up to build the game and prepare its shaders.' }, setup: sstatus({ complete: false, started: false }), preflight: 'warn' },
  'preflight-vulkan': { readiness: { kind: 'setup', detail: 'Press Set up to build the game and prepare its shaders.' }, setup: sstatus({ complete: false, started: false }), preflight: 'vulkan' },
  'preflight-block': { readiness: { kind: 'setup', detail: 'Press Set up to build the game and prepare its shaders.' }, setup: sstatus({ complete: false, started: false }), preflight: 'block' },
  retranslate: { readiness: { kind: 'retranslate', detail: 'This version fixes how some shaders are translated. Press Finish update: it translates only those shaders again.' }, setup: sstatus({ complete: false }) },
  rebase: { readiness: { kind: 'rebase', detail: 'Your update holds only the files it changes, so the launcher now adds the missing ones from the base game. Press Finish update so their shaders are prepared too.' }, setup: sstatus({ complete: false }) },
  'setup-error': { readiness: { kind: 'resume', detail: 'Setup has not finished. Press Continue setup: it picks up where it stopped.' }, setup: sstatus({ complete: false, progress: progress('error', { message: 'The shader translator stopped after 41,200 of 99,012 shaders.\nD:/Games/Recompia/shader_cache/corpus/unique.tsv could not be read: The disk is full. (os error 112)' }) }) },
  'setup-paused': { readiness: { kind: 'resume', detail: 'Setup has not finished. Press Continue setup: it picks up where it stopped.' }, setup: sstatus({ complete: false, progress: progress('cancelled', { message: 'Setup paused. Set up again continues where it stopped.' }) }) },
  'no-exe': { readiness: { kind: 'no_exe', detail: `pkp.exe was not found in ${GAME_DIR}. Put the launcher next to pkp.exe.` }, exe_exists: false },
  offline: { releases: [] },
  packed: { storage: 'packed' },
  'long-strings': {
    readiness: { kind: 'resume', detail: `Setup has not finished, and this is a very long sentence about ${'C:/Users/somebody/Games/With a really long folder name/'.repeat(3)}` },
    setup: sstatus({ complete: false, started: true }),
    releases: [{ ...RELEASES[0], name: 'Recompia 0.7.0 (build K: Kangaroo with an absurdly long release name that goes on and on and on and on)', body: `### Highlights\n- ${'A very long highlight line that will not fit on the card. '.repeat(8)}` }, { ...RELEASES[1], date: 'not a date', body: '' }],
    version: '0.7.0-dev+g1234567890abcdef1234567890',
  },
  'api-down': { down: true },
  'activity-running': { readiness: { kind: 'resume', detail: 'Setup has not finished. Press Continue setup: it picks up where it stopped.' }, setup: sstatus({ complete: false, started: true }), autoSetup: true, zDefault: 'downloading' },
  'activity-ended': {
    updated: true,
    modUpdates: [{ name: 'Community Achievements', from: '1.1.0', to: '1.2.0' }],
    game: { state: 'exited', code: -1073741819, crashed: true, message: 'pkp.exe exited with code -1073741819 (0xC0000005).', files: [{ name: 'pkp_crash.txt', fresh: true }, { name: 'pkp.log', fresh: true }] },
  },
  'update-check-error': { updateCheckState: 'error' },
  'update-pending': { updateCheckState: 'pending' },
  'update-disk-newer': { updateCheckState: 'disk-newer' },
  'update-install-error': { update: NEXT, updateInstallFail: true },
};

const sc = { ...ready, ...SCENARIOS[scenario] };

let game = { ...idle, ...sc.game };
let setup = structuredClone(sc.setup);
let readiness = sc.readiness;
let dumpDir = sc.dump ? 'D:/Dumps/Game' : '';
let relay = null;
const steamPreset = params.get('steam') || '';
let mockSteam = {
  found: steamPreset !== 'missing',
  running: steamPreset === 'running',
  accounts: steamPreset === 'multi' ? 3 : 1,
  game_added: steamPreset === 'old' ? 1 : 0,
  launcher_added: ['added', 'multi', 'outofstep'].includes(steamPreset) ? (steamPreset === 'multi' ? 3 : 1) : 0,
  game_other_name: 0,
  launcher_other_name: steamPreset === 'othername' ? 1 : 0,
  profiles_out_of_step: steamPreset === 'outofstep' ? 1 : 0,
};
let mockMinimizeOnPlay = false;
let mockDiscordPresence = false;
let mockNotifyOnDone = true;
let mockChannel = 'stable';
let mockPicked = '';
let mockTheme = params.get('usertheme') || '';   // &usertheme=<pack>/<id> starts with one of the mock packs chosen
let mockGriddbKey = params.get('key') === '1';
const mockPictures = { games: {} };
let mockPicSeq = 0;

function mockArtDataUrl(label, bgA, bgB, wide = true) {
  const w = wide ? 640 : 300;
  const h = wide ? 300 : 450;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgA}"/><stop offset="100%" stop-color="${bgB}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${Math.round(w * 0.74)}" cy="${Math.round(h * 0.56)}" r="${Math.round(Math.min(w, h) * 0.28)}" fill="#ffffff28"/><text x="24" y="${h - 24}" fill="#ffffffcc" font-family="sans-serif" font-size="22" font-weight="700">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const MOCK_PALETTES = [
  ['#255e99', '#12294a'], ['#2a7f86', '#10353a'], ['#6b2d5c', '#2a1026'],
  ['#9c3a26', '#3d150e'], ['#3f5e94', '#162442'], ['#4d7c4f', '#1c3322'],
];

function mockGriddbUrlToSrc(url) {
  const hash = String(url || '').match(/[0-9a-f]{32}/)?.[0] || '00000000000000000000000000000000';
  const idx = Number.parseInt(hash.slice(0, 2), 16) % MOCK_PALETTES.length;
  const [a, b] = MOCK_PALETTES[idx];
  const isCard = /\/(grid|thumb|grid_thumb)\//.test(url);
  return mockArtDataUrl(`SteamGridDB #${idx + 1}`, a, b, !isCard);
}

function mockGriddbAssets(_game, kind, page) {
  if (!mockGriddbKey) throw 'Add your SteamGridDB API key first.';
  const dir = { hero: 'hero', grid: 'grid', logo: 'logo', icon: 'icon' }[kind] || 'hero';
  const thumbDir = { hero: 'hero_thumb', grid: 'thumb', logo: 'logo_thumb', icon: 'icon_thumb' }[kind] || 'hero_thumb';
  const base = page * 6;
  const items = Array.from({ length: 6 }, (_, i) => {
    const n = base + i + 1;
    const hex = n.toString(16).padStart(2, '0').repeat(16);
    return {
      url: `https://cdn2.steamgriddb.com/${dir}/${hex}.png`,
      thumb: `https://cdn2.steamgriddb.com/${thumbDir}/${hex}.jpg`,
      artist: `Artist ${n}`,
    };
  });
  return { items, more: page < 1 };
}

function mockGriddbSearch(query) {
  if (!mockGriddbKey) throw 'Add your SteamGridDB API key first.';
  const q = String(query || '').trim();
  if (!q) throw 'Enter a game name to search SteamGridDB.';
  return [
    { id: 5303117, name: `${q}` },
    { id: 5501959, name: `${q} (Special Edition)` },
  ];
}

function mockGamePics(gameId) {
  return (mockPictures.games[gameId] ??= { bg: null, card: null, logo: null, icon: null, header: 'logo', bg_position: '' });
}

function mockPicturesSetFile(gameId, slot, _path) {
  const gp = mockGamePics(gameId);
  const [a, b] = MOCK_PALETTES[mockPicSeq++ % MOCK_PALETTES.length];
  gp[slot] = { source: 'file', path: mockArtDataUrl(`Custom ${slot}`, a, b, slot !== 'card') };
  return structuredClone(gp);
}

function mockPicturesSetGriddb(gameId, slot, url, artist) {
  const gp = mockGamePics(gameId);
  gp[slot] = { source: 'griddb', path: mockGriddbUrlToSrc(url), url, artist: artist || undefined };
  return structuredClone(gp);
}

function mockPicturesSetLayout(gameId, header, bgPos) {
  const gp = mockGamePics(gameId);
  if (header) gp.header = header;
  if (bgPos !== undefined && bgPos !== null) gp.bg_position = bgPos;
  return structuredClone(gp);
}

function mockPicturesReset(gameId, slot) {
  if (!slot) {
    delete mockPictures.games[gameId];
    return { bg: null, card: null, logo: null, icon: null, header: 'logo', bg_position: '' };
  }
  const gp = mockGamePics(gameId);
  gp[slot] = null;
  return structuredClone(gp);
}

if (params.get('pics') === 'custom') {
  mockPicturesSetGriddb('recompia', 'bg', 'https://cdn2.steamgriddb.com/hero/01010101010101010101010101010101.png', 'Artist 1');
}
// the theme packs (themes.rs): the two community packs the launcher carries (themes_bundled.rs; their pictures do not load here), then
// the player's: one good pack with two themes, and one that cannot be used
const mockPacks = [
  { folder: 'community-cute-pastel', name: 'Cute Pastel', version: 1, error: null, community: true, themes: [
    { key: 'community-cute-pastel/pastel', name: 'Cute Pastel', background: 'community-cute-pastel/bg.webp', background_position: '50% 56%', colors: { base: '#35081a', accent: '#fcb3ca' }, logo: 'community-cute-pastel/logo.webp', mark: null },
  ] },
  { folder: 'community-high-voltage', name: 'High Voltage (Miku x Pokemon)', version: 1, error: null, community: true, themes: [
    { key: 'community-high-voltage/miku', name: 'High Voltage (Miku x Pokemon)', background: 'community-high-voltage/bg.webp', background_position: '50% 56%', colors: { base: '#06221f', accent: '#47e8e2' }, logo: 'community-high-voltage/logo.webp', mark: null },
  ] },
  { folder: 'camp-pack', name: 'Camp Pack', version: 1, error: null, community: false, themes: [
    { key: 'camp-pack/camp', name: 'Camp', background: 'camp-pack/bg.webp', background_position: '50% 56%', colors: { accent: '#ffc23d', base: '#1c1006' }, logo: 'camp-pack/logo.png', mark: 'camp-pack/mark.png' },
    { key: 'camp-pack/night', name: 'Night', background: null, background_position: null, colors: { accent: '#9fd8ff', base: '#08122a' }, logo: null, mark: null },
  ] },
  { folder: 'broken-pack', name: 'Broken Pack', version: 0, themes: [], error: 'theme.json: the file bg.png is not in the pack.', community: false },
];
let mockGame = params.get('game') || 'recompia';   // &game=<recompia|coop|zonith|crest> opens that game
let mockOnline = { online_asked: false, online_name: '', online_salt: 'mock-salt' };   // the switch itself is pkp.online_presence
let mockRepair = null;
let mockWorldFolders = params.get('worlds') === 'empty'
  ? []
  : [
      { name: 'Demo World', path: 'D:/WorldServers/Demo World', has_save: params.get('ws') !== 'needsinit', game: params.get('ws') === 'old' ? '2.0.1a' : '3.0.0' },
    ];
let mockWorldHost = {
  world_dir: mockWorldFolders[0]?.path || '',
  port: 47620,
  password: params.get('ws') === 'pw' ? 'moss-pass' : '',
  max_players: 3,
  mode: params.get('ws') === 'direct' ? 'direct' : 'relay',
  relay: '',
  server_id: 'demo-world-7f3k',
};
let mockWorldServers = params.get('worlds') === 'empty'
  ? []
  : [
      { id: 'srv-moss', name: 'Moss Hollow', address: '', port: 47620, password: '', relay: '', server_id: 'moss-hollow-4a9c' },
      { id: 'srv-harbor', name: 'Old Harbor', address: '', port: 47620, password: 'secret', relay: '', server_id: 'old-harbor-22' },
    ];
let mockWorldBackups = new Map([
  ['D:/WorldServers/Demo World', [
    { name: '20261108-143000', path: 'D:/WorldServers/Demo World/world-server/backups/20261108-143000', bytes: 17 * 1024 * 1024 },
    { name: '20261108-120000', path: 'D:/WorldServers/Demo World/world-server/backups/20261108-120000', bytes: 16 * 1024 * 1024 },
  ]],
]);
// the co-op programs: &coop=<ready|old|missing|none|failed>
let mockCoop = params.get('coop') === 'failed' ? { state: 'missing', error: 'Setting up co-op failed.' } : { state: params.get('coop') || 'ready', error: '' };
const wsMode = params.get('ws') || '';
let mockWorldServer = {
  running: wsMode === 'running' || wsMode === 'savefails',
  ready: wsMode === 'running' || wsMode === 'savefails',
  stopping: false,
  port: 47620,
  worldDir: wsMode === 'running' || wsMode === 'savefails' ? (mockWorldFolders[0]?.path || '') : '',
  logPath: 'D:/WorldServers/Demo World/world-server/server.log',
  exitCode: wsMode === 'stuck' ? 75 : null,
  saveFails: wsMode === 'savefails',
  relayState: wsMode === 'running' || wsMode === 'savefails' ? 'ok' : '',
  logTail: wsMode === 'running' || wsMode === 'savefails'
    ? ['[0.10 I] world: server starting', '[1.20 I] world: bodies: stage up', '[2.10 I] world: relay connected']
    : [],
  clientExits: wsMode === 'clientfail'
    ? [{ seq: 1, profileId: 'default', profileName: 'Player', code: 1, runSecs: 4, reason: 'no_answer', logPath: 'C:/Users/Player/AppData/Local/Recompia/client/client.log', logTail: [] }]
    : [],
};
// the online account (cloud_signin.rs): &account=off|signed_out|signed_in|expired (default signed_out). A sign-in approves itself after a
// few seconds (5 browser, 12 phone; &hold=1: never, to look at the waiting steps). The QR code is a made-up pattern in the shape and size
// signin.rs draws (4 px a module), so safeQr takes it; it does not scan. Signed out or expired, the launcher starts on the sign-in screen
// (pages/welcome.js; ?page=welcome opens it directly, ?page=welcome&from=chip as Home's account chip opens it, with Back and, signed in,
// the account); &skipped=1 previews an install that pressed Skip before. All of it only while Cloud Islands are switched on (launcher.json
// cloud_islands, Settings > Game > Online): off by default, as in the launcher; &cloud=1, or any &account other than off, switches them on.
let mockAccount = params.get('account') || 'signed_out';
let mockCloud = params.get('cloud') === '1' || (params.has('account') && mockAccount !== 'off');
let mockSkipped = params.get('skipped') === '1';   // launcher.json signin_skipped
const mockHold = params.get('hold') === '1';
let mockSignin = null;   // { method, at }
function mockQr() {
  const n = 49, q = 4, s = n + 2 * q, b = 2 * Math.floor(n / 10) + 1, o = q + (n - b) / 2;   // the middle square as signin::qr_badge
  const finder = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([fx, fy]) => {
    const i = x - fx, j = y - fy;
    return i >= 0 && i < 7 && j >= 0 && j < 7 && (i === 0 || i === 6 || j === 0 || j === 6 || (i > 1 && i < 5 && j > 1 && j < 5));
  });
  const near = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8);
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (near(x, y) ? finder(x, y) : (x * 7 + y * 13 + x * y) % 3 === 0) d += `M${x + q},${y + q}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s * 4}" height="${s * 4}" viewBox="0 0 ${s} ${s}" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#000"/><rect x="${o}" y="${o}" width="${b}" height="${b}" fill="#fff"/></svg>`;
}
function accountState() {
  const base = { state: mockAccount, default_method: 'browser', device_name: 'Windows PC' };
  if (!mockCloud || mockAccount === 'off') return { ...base, state: 'off' };
  if (mockSignin) {
    const s = (Date.now() - mockSignin.at) / 1000;
    if (mockHold || s < (mockSignin.method === 'phone' ? 12 : 5)) {
      const fingerprint = '4F2A 9C1E 07BD 33A8';
      const phase = mockSignin.method === 'phone'
        ? { phase: 'phone', url: 'https://accounts.example.org:8444/link?ticket=mQ7vR2xK9pL4wN8sT1yB6cF3hJ5dG0aZeU-iO_tVb2M', user_code: 'KXMR-PLWT', qr_svg: mockQr(), fingerprint, expires_in: Math.round(300 - s) }
        : { phase: 'browser', fingerprint };
      return { ...base, state: 'waiting', method: mockSignin.method, phase };
    }
    mockSignin = null;
    mockAccount = 'signed_in';
  }
  if (mockAccount === 'signed_out') return { ...base, state: 'signed_out' };
  if (mockAccount === 'failed') return { ...base, state: 'signed_out', error: 'Sign-in was declined.' };
  if (mockAccount === 'needs_passkey') return { ...base, state: 'signed_in', account_name: 'Island Tester', needs_passkey: true, not_after: Math.floor(Date.now() / 1000) + 90 * 86400 };
  return { ...base, state: mockAccount, account_name: 'Island Tester', not_after: Math.floor(Date.now() / 1000) + (mockAccount === 'expired' ? -86400 : 90 * 86400) };
}
// the builds the launcher offers, as list_builds returns them, for a launcher that is 0.8.1-beta.6
const BACK = ['The game code may have to be built again for the older version, before it is installed or with Set up again after it: from a few minutes to an hour, depending on your PC.', 'Files that only the newer version has stay in the folder; they are not removed.'];
const MOCK_BUILDS = [
  { tag: 'v0.8.1-beta.7', name: 'Recompia 0.8.1-beta.7 (Testing)', date: '2026-11-09T12:00:00Z', prerelease: true, installable: true, relation: 'newer', risk: 'none', reasons: [], url: 'https://github.com/featureJosh/Recompia/releases/tag/v0.8.1-beta.7',
    notes: '### Regressions and known problems\n- Going back to an older build has only been tried in tests so far\n\n### What to test\n- Open Choose a version and read a note. Report: what the list showed' },
  { tag: 'v0.8.1-beta.6', name: 'Recompia 0.8.1-beta.6 (Testing)', date: '2026-11-08T17:00:00Z', prerelease: true, installable: true, relation: 'installed', risk: 'none', reasons: [], url: '', notes: '### Changes in this build\n- #298 The version in pkp.log' },
  { tag: 'v0.8.1-beta.5', name: 'Recompia 0.8.1-beta.5 (Testing)', date: '2026-11-08T15:11:00Z', prerelease: true, installable: true, relation: 'older', risk: 'low', reasons: BACK, url: '', notes: '### What to test\n- Repair and reset' },
  { tag: 'v0.8.0', name: 'Recompia 0.8.0 (build L: Lykoi)', date: '2026-11-08T11:32:00Z', prerelease: false, installable: true, relation: 'older', risk: 'low', reasons: BACK, url: '', notes: '### Highlights\n- Profiles\n- Update channels' },
  { tag: 'v0.7.9', name: 'Recompia 0.7.9 (build K: Kiwi)', date: '2026-11-08T02:12:00Z', prerelease: false, installable: true, relation: 'older', risk: 'high',
    reasons: ['Profiles (a separate save and name for each player) arrived in 0.8.0. An older version ignores profiles.json and uses one save, so a second player\'s save may not be found.', ...BACK], url: '', notes: '### Highlights\n- Frame pacing fixes' },
  { tag: 'v0.7.0', name: 'Recompia 0.7.0 (build K: Kangaroo)', date: '2026-10-30T18:12:00Z', prerelease: false, installable: false, relation: 'older', risk: 'high', reasons: BACK, url: '', notes: 'Old notes' },
];
const backupPreset = params.get('backup') || '';
const mockBackups = ['empty', 'off'].includes(backupPreset)
  ? []
  : [
      { version: 1, name: '20261108-143000-exit', created: '2026-11-08T19:30:00Z', kind: 'exit', key: 'k', profile: 'Player', files: 6, bytes: 17825792, hash: 'a' },
      { version: 1, name: '20261108-142000-auto', created: '2026-11-08T19:20:00Z', kind: 'auto', key: 'k', profile: 'Player', files: 6, bytes: 17825000, hash: 'b' },
    ];
let mockBackupError = backupPreset === 'error'
  ? 'Could not back up the save: the drive is full. Free some space, then try again under Saves.'
  : null;
function mockBackupSettings() {
  const raw = String(settings.pkp['backup.interval_minutes'] ?? '').trim();
  let minutes = 0;
  let enabled = false;
  if (!raw) {
    enabled = true;
  } else if (/^\d+$/.test(raw)) {
    const m = Number(raw);
    if (m >= 1 && m <= 240) {
      minutes = m;
      enabled = true;
    }
  }
  const keepRaw = Number(settings.pkp['backup.keep']);
  const keep = Number.isInteger(keepRaw) && keepRaw >= 1 ? Math.min(keepRaw, 50) : 10;
  const exitPref = !['0', 'false', 'no', 'off'].includes(String(settings.pkp['backup.on_exit'] ?? '').trim().toLowerCase());
  return { minutes, keep, on_exit: enabled && exitPref };
}
const mockProfiles = { active: 'default', profiles: [{ id: 'default', name: 'Player', uid: '', nickname: 'Player', net_uid: '' }] };
const mockProfileSettings = {};   // profile id -> its own copy of `settings`, for a profile that is not the active one
const settingsOf = (id) => (!id || id === mockProfiles.active ? settings : (mockProfileSettings[id] ??= structuredClone(settings)));
const mockPlayTimes = { default: 13104 };   // 3 h 38 min; a profile added in the mock has none yet

const settings = {
  game_dir: GAME_DIR,
  pkp_exists: true,
  controls_exists: !sc.noControls,
  pkp: {
    'fs.romfs': 'D:/Dumps/Game/updates/2.0.1a/romfs', 'fs.save_dir': '', 'audio.volume': '0.8',
    'net.protocol': 'native', 'net.mode': 'auto', 'net.internet': 'false', 'net.relay': '', 'net.server': 'auto',
    'pkp.link_interact_everywhere': '0',
    ...(backupPreset === 'off' ? { 'backup.interval_minutes': '0' } : {}),
  },
  controls: sc.noControls ? {} : {
    'display.window_mode': 'borderless', 'display.width': '1920', 'display.height': '1080', 'display.render_scale': 'auto', 'display.fps_limit': '60', 'display.vsync': '1',
    'display.quality_preset': 'high', 'display.lod_bias': '-0.5', 'display.anisotropy': '8', 'display.keep_aspect': '1',
    'upscale.mode': 'fsr1', 'upscale.quality': 'quality', 'fps.show': '0', 'audio.volume': '0.8', 'audio.mute_unfocused': '1',
    'mouse.yaw': '0.000767945', 'mouse.pitch': '0.000767945', 'mouse.invert_x': '0', 'mouse.invert_y': '0', 'prompts.style': 'auto',
  },
};

const lanReport = {
  lan: [
    { ip: '192.0.2.42', adapter: 'Ethernet', default_route: true, public_profile: false },
    { ip: '198.51.100.1', adapter: 'VirtualBox Host-Only', default_route: false, public_profile: false },
  ],
  overlay: [{ ip: '203.0.113.7', adapter: 'Tailscale', label: 'internet via Tailscale' }],
  skipped: [{ ip: '172.26.112.1', adapter: 'vEthernet (WSL)', reason: 'virtual adapter' }],
  warning: null,
  firewall_hint: null,
};
// Link Play states for review: &ini=net.mode=join:192.0.2.7 (repeatable) sets a pkp.ini key, &lan=public|none the network, &gamecode=<code> room-code.txt
for (const kv of params.getAll('ini')) settings.pkp[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1);
if (params.get('lan') === 'public') Object.assign(lanReport, { warning: 'Windows treats this network as Public, so other PCs may not reach you. Set it to Private in Settings > Network.', firewall_hint: 'If Windows Firewall asks about this program, allow it on Private networks. If it was answered wrongly once, remove the Block rules for the program in Windows Defender Firewall > Allow an app.' });
if (params.get('lan') === 'none') Object.assign(lanReport, { lan: [], overlay: [], firewall_hint: 'If Windows Firewall asks about this program, allow it on Private networks.' });

const dumpCheck = (label) => ({ label, ok: true });
const candidate = {
  kind: 'update', version: '2.0.1a', path: DUMP.path, exefs: `${DUMP.path}/exefs`, romfs: `${DUMP.path}/romfs`, romfs_base: 'D:/Dumps/Game/base/romfs',
  romfs_files: 48211, romfs_bytes: 13_204_881_920, ok: true,
  checks: ['main', 'sdk', 'subsdk0', 'rtld', 'main.npdm', 'romfs'].map(dumpCheck),
};
const dumpReport = (path) => (/bad/i.test(path) || scenario === 'bad-files'
  ? { path, exists: true, errors: ['No exefs folder was found. Expected base/ or updates/<version>/, each with exefs/ and romfs/.'], candidates: [], chosen: null, aoc_dir: '', aoc: [] }
  : { path, exists: true, errors: [], candidates: [candidate, { ...candidate, kind: 'base', version: '', path: 'D:/Dumps/Game/base', romfs_base: '' }], chosen: candidate, aoc_dir: 'D:/Dumps/Game/aoc', aoc: ['0100F4300BF2D001'] });

const check = (id, level, title, detail) => ({ id, level, title, detail });
const PREFLIGHT = {
  ok: { checks: [check('disk', 'ok', 'Disk space', '112 GB free')], blocked: false, warnings: 0, need_bytes: 38e9, suggest_gentle: false },
  warn: {
    checks: [
      check('disk', 'ok', 'Disk space', '112 GB free'),
      check('cpu', 'warn', 'This CPU runs hot under a long build', 'Turn on "Slower, keeps the PC usable" below to keep it cooler. Setup takes longer.'),
      check('av', 'warn', 'Windows Security is scanning the game folder', 'Setup can take much longer. You can add the folder as an exclusion.'),
    ],
    blocked: false, warnings: 2, need_bytes: 38e9, suggest_gentle: true,
  },
  vulkan: {
    checks: [
      check('disk', 'ok', 'Disk space', '112 GB free'),
      check('vulkan', 'warn', 'No Vulkan GPU found', 'Vulkan only offers a software renderer. Update the graphics driver. Setup can finish without it, but the game cannot start.'),
    ],
    blocked: false, warnings: 1, need_bytes: 38e9, suggest_gentle: false,
  },
  block: {
    checks: [check('disk', 'fail', 'Not enough disk space', 'Setup needs 36 GB free on drive C and 11 GB are free.')],
    blocked: true, warnings: 0, need_bytes: 38e9, suggest_gentle: false,
  },
};

const emitGame = (s) => { game = s; emit('game-status', s); };

async function runPlay() {
  if (game.state === 'running') throw 'The game is already running.';
  emitGame({ ...idle, state: 'running', message: 'Checking the shaders the game builds while it runs...' });
  sleep(2500).then(async () => {
    emitGame({ ...idle, state: 'running', message: 'pkp.exe started (process 18244)' });
    await sleep(6000);
    emitGame({ ...idle, state: 'running', message: 'Translating the shaders the game built while it ran...' });
    await sleep(2000);
    emitGame({ state: 'exited', code: 0, crashed: false, files: [{ name: 'pkp.log', fresh: true }], message: 'pkp.exe exited normally.' });
  });
}

let setupTimer = null;

// The real sequence, as the build script and the shader job report it (pkp_build.py's `@progress`, shaders.rs): every
// phase has its own count, and the lift's message names the module and the step it is in. Compressed in time.
const MODULES = [['main', 230], ['sdk', 45], ['subsdk0', 4], ['rtld', 1]];
const LIFT_TOTAL = MODULES.reduce((n, m) => n + m[1], 0) * 1000;
const DUMP_FILES = ['main', 'main.npdm', 'rtld', 'sdk', 'subsdk0'];

/** pkp_build.py lift(): a module's shards are its share, and inside it the passes are 2 % discovery, 60 % flags, 38 % text. */
function liftAt(f) {
  const done = f * LIFT_TOTAL;
  let k = 0;
  let at = 0;
  while (k < MODULES.length - 1 && done >= at + MODULES[k][1] * 1000) {
    at += MODULES[k][1] * 1000;
    k += 1;
  }
  const inner = Math.min(1, (done - at) / (MODULES[k][1] * 1000));
  const step = inner < 0.02 ? 'reading the game code' : inner < 0.62 ? 'working out the flags' : 'writing the code';
  return { done: Math.round(done), total: LIFT_TOTAL, message: `Translating the game code: ${MODULES[k][0]} (${k + 1} of ${MODULES.length}), ${step}` };
}

const PLAN = [
  { phase: 'verify', ms: 500, ticks: 3, at: (f) => ({ done: Math.round(f * 5), total: 5, message: f >= 1 ? 'Game files match 2.0.1a' : `Checking your game files: ${DUMP_FILES[Math.min(4, Math.round(f * 5))]}` }) },
  { phase: 'lift', ms: 7000, ticks: 140, at: liftAt },
  { phase: 'compile', ms: 5000, ticks: 50, at: (f) => ({ done: Math.round(f * 284), total: 284, message: `Compiling: ${Math.round(f * 284)} of 284` }) },
  { phase: 'link', ms: 700, ticks: 2, at: (f) => ({ done: f >= 1 ? 1 : 0, total: 1, message: f >= 1 ? 'pkp.exe built' : 'Linking pkp.exe' }) },
  { phase: 'finish', ms: 700, ticks: 2, at: (f) => ({ done: f >= 1 ? 1 : 0, total: 1, message: f >= 1 ? 'pkp.exe is ready (68 s)' : 'Removing the build files' }) },
  { phase: 'extract', ms: 1200, ticks: 6, at: (f) => ({ done: Math.round(f * 4), total: 4, message: f > 0 ? `Scanning game files: ${Math.round(f * 4)} of 4` : "Finding the game's shaders in your game files..." }) },
  { phase: 'recheck', ms: 600, ticks: 3, at: (f) => ({ done: Math.round(f * 99012), total: 99012, message: 'Checking the shaders an earlier version translated...' }) },
  { phase: 'translate', ms: 5000, ticks: 50, at: (f) => ({ done: Math.round(f * 99012), total: 99012, message: `Translating shaders: ${Math.round(f * 99012)} of 99,012` }) },
];

function runSetup() {
  if (setup.progress.state === 'running') throw 'Setup is already running.';
  let i = 0;
  let n = 0;
  const next = () => {
    if (i >= PLAN.length) {
      setup = sstatus();
      readiness = { kind: 'ready', detail: '' };
      emit('setup-status', progress('done', { message: 'Setup finished.' }));
      return;
    }
    const p = PLAN[i];
    n += 1;
    const f = Math.min(1, n / p.ticks);
    setup.progress = progress('running', { phase: p.phase, ...p.at(f) });
    emit('setup-status', setup.progress);
    if (f >= 1) {
      i += 1;
      n = 0;
    }
    setupTimer = setTimeout(next, p.ms / p.ticks);
  };
  setup.progress = progress('running', { message: 'Checking the setup tools...' });
  emit('setup-status', setup.progress);
  setupTimer = setTimeout(next, 400);
}

function pauseSetup() {
  clearTimeout(setupTimer);
  setup.progress = { ...setup.progress, state: 'cancelled', message: 'Paused. Finished work is kept.' };
  emit('setup-status', setup.progress);
}

let updateStop = null;
let updatePlayAfter = false;
let unpackStop = false;

function runUpdate(playAfter = false) {
  updatePlayAfter = !!playAfter;
  return new Promise((resolve, reject) => {
    const total = 148_000_000;
    let done = 0;
    const timer = setInterval(() => {
      done = Math.min(total, done + 2_100_000);
      emit('update-progress', { phase: 'download', done, total });
      if (done < total) return;
      clearInterval(timer);
      (async () => {
        for (const phase of ['verify', 'extract']) {
          emit('update-progress', { phase, step: '', done: 0, total: 0 });
          await sleep(1200);
        }
        // update.rs prepares the game code with the update's own build (pkp_build.py --prepare) while Play still works
        for (let n = 0; n <= 284; n += 4) {
          emit('update-progress', { phase: 'prepare', step: 'compile', done: n, total: 284 });
          await sleep(60);
        }
        for (const phase of ['apply', 'adopt', 'restart']) {
          emit('update-progress', { phase, step: '', done: 0, total: 0 });
          await sleep(1200);
        }
        location.search = updatePlayAfter ? '?s=countdown' : '?s=ready';   // what a restart looks like from here
        resolve();
      })();
    }, 250);
    updateStop = () => {
      clearInterval(timer);
      updatePlayAfter = false;
      reject({ code: 'update_cancelled', message: 'Update cancelled.' });
    };
  });
}

// shader storage: ?s=ready has loose files (the launcher offers to pack them), ?s=packed is packed already
const LOOSE = { mode: 'loose', loose_files: 99_012, loose_bytes: 26.3 * 2 ** 30, archive_shaders: 0, archive_bytes: 0, archive_raw_bytes: 0, free_estimate: 19.4 * 2 ** 30, complete: true, running: false };
const PACKED = { mode: 'compact', loose_files: 3, loose_bytes: 0.001 * 2 ** 30, archive_shaders: 99_012, archive_bytes: 5.2 * 2 ** 30, archive_raw_bytes: 26.3 * 2 ** 30, free_estimate: 0, complete: true, running: false };
let storage = structuredClone(sc.storage === 'packed' ? PACKED : sc.storage === 'none' ? { ...LOOSE, mode: 'none', loose_files: 0, loose_bytes: 0, complete: false } : LOOSE);
let repackStop = false;
let modsAutoUpdate = false;   // config mods_auto_update
let looseShaders = false;   // config loose_shaders
async function runRepack(kind) {
  repackStop = false;
  const total = kind === 'compact' ? storage.loose_files : storage.archive_shaders;
  for (let i = 0; i <= 40; i++) {
    if (repackStop) return { finished: false, shaders: 0, raw_bytes: 0, disk_bytes: 0, seconds: 1 };
    await emit('shader-storage-progress', { kind, done: Math.floor((total * i) / 40), total });
    await sleep(150);
  }
  storage = structuredClone(kind === 'compact' ? PACKED : LOOSE);
  return { finished: true, shaders: total, raw_bytes: 26.3 * 2 ** 30, disk_bytes: 5.2 * 2 ** 30, seconds: 6 };
}

async function runTicks(event, make, count = 40) {
  for (let i = 1; i <= count; i++) {
    await sleep(150);
    emit(event, make(i, count));
  }
}

// ?page=mods: three installed mods (one with code not allowed yet, one the launcher locks) and a short hub list
const mockMods = {
  dir: `${GAME_DIR}/mods`, gameplay: [], host_only: [], points: 2, achievements_mod: 'community_achievements',
  mods: [
    { id: 'field_of_view', name: 'Field of View', version: '1.1.0', authors: 'The Modtopia contributors', license: 'MIT', description: 'A wider or narrower view.', source: 'field-of-view', gameplay: false, scope: 'client', tags: ['camera'], guessed: false, code: true, needs_yes: false, network: '', enabled: true, state: 'ok', message: '', hook_points: 2,
      settings: [
        { key: 'on', label: 'Change the field of view', description: '', kind: 'bool', restart: false, min: 0, max: 0, step: 0, choices: [], text: 'On', number: 1 },
        { key: 'scale', label: 'Field of view', description: '', kind: 'number', restart: false, min: 0.5, max: 1.6, step: 0.05, choices: [], text: '1.25', number: 1.25 },
      ] },
    { id: 'bigger_stacks', name: 'Bigger Stacks', version: '1.0.0', authors: 'The Modtopia contributors', license: 'MIT', description: 'More of an item in one slot.', source: 'bigger_stacks-1.0.0.pkmod', gameplay: true, scope: 'all', tags: ['gameplay', 'inventory'], guessed: false, code: true, needs_yes: true, network: '', enabled: false, state: 'off', message: 'switched off', hook_points: 1, settings: [] },
    { id: 'community_achievements', name: 'Community Achievements', version: '0.3.0', authors: 'The Modtopia contributors', license: 'MIT', description: 'Achievements for what you do in the game.', source: 'community_achievements-0.3.0.pkmod', gameplay: false, scope: 'client', tags: ['ui', 'progress'], guessed: false, code: true, needs_yes: false, network: 'achievements.pokopia-native.workers.dev', enabled: true, state: 'ok', message: '', hook_points: 0,
      settings: [
        { key: 'messages', label: 'Show a message when I earn an achievement', description: '', kind: 'bool', restart: false, min: 0, max: 0, step: 0, choices: [], text: 'On', number: 1 },
        { key: 'share', label: 'Share my achievements with other players (no name) and show how many have each', description: '', kind: 'bool', restart: false, min: 0, max: 0, step: 0, choices: [], text: 'On', number: 1 },
      ] },
  ],
};
// the launcher's locks (config achievements_unlocked / achievements_sharing_unlocked, inverted), marked on every list as mods_lock.rs does
const mockLocks = { kept: true, sharing: true };
const mockModOverrides = new Map();
function modOverrides(profile, id, create = false) {
  if (!profile) return null;
  if (!mockProfiles.profiles.some((p) => p.id === profile)) throw 'That profile does not exist.';
  if (create && !mockModOverrides.has(profile)) mockModOverrides.set(profile, new Map());
  const mods = mockModOverrides.get(profile);
  if (create && !mods.has(id)) mods.set(id, { settings: {} });
  return mods?.get(id);
}
const scopeKey = (args) => args.profile ?? null;
function markedMods(profile = null) {
  const v = structuredClone(mockMods);
  v.profile = profile;
  v.locks = { ...mockLocks };
  for (const m of v.mods) {
    const overrides = modOverrides(profile, m.id);
    m.global_enabled = m.enabled;
    m.enabled_override = overrides?.enabled ?? null;
    m.enabled = (m.enabled_override ?? m.enabled) && !m.needs_yes;
    m.lockable = m.id === 'community_achievements';
    m.locked = m.lockable && mockLocks.kept;
    for (const s of m.settings) {
      s.overridden = !!overrides && Object.hasOwn(overrides.settings, s.key);
      if (s.overridden) Object.assign(s, overrides.settings[s.key]);
      s.lockable = m.lockable && s.key === 'share';
      s.locked = s.lockable && mockLocks.sharing;
    }
  }
  return v;
}
// ?page=mods: the hub's list (mods_catalog.rs CardView): one to install, one update, one coming soon; ?ratings=off: a build without the token
const mockCard = (o) => ({ key: '', id: '', repo: '', name: '', version: '', description: '', authors: [], license: '', gameplay: false, scope: 'client', tags: [], network: [], warnings: [], size: 0,
  source: '', page: '', soon: false, available: true, installed: '', newer: false, ...o });
const mockCatalog = {
  offline: scenario === 'offline', game: '2.0.1', hub: 'https://dittobyte.github.io/modtopia/',
  tags: ['gameplay', 'camera', 'visual', 'inventory', 'ui', 'progress', 'weather'],
  mods: [
    mockCard({ key: 'example__modtopia__field-of-view-v', id: 'field_of_view', repo: 'example/modtopia', name: 'Field of View', version: '1.1.0', size: 64200, authors: ['The Modtopia contributors'], license: 'MIT',
      scope: 'client', tags: ['camera'], description: 'A wider or narrower view.',
      warnings: ['native_code'], source: 'https://github.com/example/modtopia', page: 'https://github.com/example/modtopia/releases/tag/field-of-view-v1.1.0', installed: '1.1.0', newer: false }),
    mockCard({ key: 'example__modtopia__auto-run-v', id: 'auto_run', repo: 'example/modtopia', name: 'Auto-Run', version: '1.0.0', size: 77330, authors: ['The Modtopia contributors'], license: 'MIT',
      scope: 'client', tags: ['gameplay'], description: 'Tap once to keep running: your character goes on forward (you still steer) until you tap again, pull the stick back or open a menu.\n\nWorks with the controller and the keyboard.',
      warnings: ['native_code'], source: 'https://github.com/example/modtopia', page: 'https://github.com/example/modtopia/releases/tag/auto-run-v1.0.0' }),
    mockCard({ key: 'example__bigger-stacks', id: 'bigger_stacks', repo: 'example/bigger-stacks', name: 'Bigger Stacks', version: '1.1.0', size: 4096, authors: ['someone'], gameplay: true, scope: 'all', tags: ['gameplay', 'inventory'],
      description: 'More of an item in one slot. The game still counts what you hold, only the limit moves.', warnings: ['native_code', 'no_license', 'new_repo'], installed: '1.0.0', newer: true }),
    mockCard({ key: 'example__modtopia__achievements-v', id: 'community_achievements', repo: 'example/modtopia', name: 'Community Achievements', version: '0.3.0', size: 128000, authors: ['The Modtopia contributors'], license: 'MIT',
      scope: 'client', tags: ['ui', 'progress'], network: ['achievements.pokopia-native.workers.dev'], description: 'Achievements for what you do in the game.',
      warnings: ['native_code', 'network'], source: 'https://github.com/example/modtopia', installed: '0.3.0', newer: false }),
    mockCard({ key: 'example__weather', repo: 'example/weather', name: 'weather', soon: true, available: false, source: 'https://github.com/example/weather' }),
  ],
};
const mockRatings = { counts: { 'example__modtopia__field-of-view-v': { up: 18, down: 1 }, 'example__modtopia__auto-run-v': { up: 12, down: 1 }, 'example__bigger-stacks': { up: 3, down: 2 }, 'example__modtopia__achievements-v': { up: 24, down: 0 } }, mine: { 'example__modtopia__auto-run-v': 1 } };

// ?page=achievements: a short list with counts, two earned; the mod is installed and locked (Unlock, remove it on ?page=mods, Lock again)
const mockAch = (n, name, cat, goal, players) => ({ id: n, name, desc: `Have ${goal} of the ${cat}.`, cat, goal, picture: '', players });
const mockAchievements = {
  mod_id: 'community_achievements',
  stats: { players: 240, kept: false },
  earned: { dex_5: 1762900000, habitat_5: 1762990000 },
  list: [
    mockAch('dex_5', 'New Neighbors', 'collect', 5, 200), mockAch('dex_25', 'Busy Street', 'collect', 25, 90), mockAch('dex_200', 'Living Encyclopedia', 'collect', 200, 2),
    mockAch('habitat_5', 'Home Sweet Habitat', 'build', 5, 150), mockAch('streak_30', 'Dedicated', 'farm', 30, 0), mockAch('relic_1', 'Dig It', 'explore', 1, 12),
  ],
};

function handle(cmd, args) {
  if (cmd.startsWith('plugin:window|') || cmd.startsWith('plugin:')) return null;
  if (sc.down && cmd !== 'get_releases') throw 'The launcher backend did not answer.';
  switch (cmd) {
    case 'launcher_state':
      return {
        readiness,
        game_dir: GAME_DIR,
        default_game_dir: GAME_DIR,
        managed: false,
        exe_exists: sc.exe_exists,
        builds_exe: true,
        dump: sc.dump,
        version: sc.version || '0.7.0',
        updated: !!sc.updated,
        play_after_update: !!(sc.playAfter || params.get('playafter') === '1'),
      };
    case 'setup_status': return structuredClone(setup);
    case 'game_status': return game;
    case 'get_releases': return { releases: sc.releases ?? (mockChannel === 'experimental' ? [{ ...release('v0.8.1-beta.2', 'Recompia 0.8.1-beta.2 (Testing)', '2026-11-12T12:00:00Z'), prerelease: true }, { ...release('v0.8.1-beta.1', 'Recompia 0.8.1-beta.1 (Testing)', '2026-11-10T12:00:00Z'), prerelease: true }, ...(sc.update ? [NEXT, ...RELEASES] : RELEASES)] : (sc.update ? [NEXT, ...RELEASES] : RELEASES)), update: sc.update && mockChannel !== 'testing' ? { tag: NEXT.tag, name: NEXT.name, url: NEXT.url, size: 148_000_000 } : null };   // Testing offers no update (update.rs Channel::offers_updates)
    case 'install_update':
      if (sc.updateInstallFail) throw 'The launcher folder (C:/Program Files/Recompia) is not writable (Access is denied). Move the launcher to a writable folder or allow it in your antivirus. Nothing was changed.';
      return runUpdate(!!args?.playAfter);
    case 'set_update_play_after': updatePlayAfter = !!args?.playAfter; return null;
    case 'cancel_update': return updateStop?.();
    case 'play': return runPlay();
    case 'preflight': return sleep(500).then(() => ({ ...PREFLIGHT[sc.preflight || 'ok'], need_bytes: (looseShaders ? 31 : 14) * 2 ** 30 }));
    case 'start_setup': if (args?.coop) mockCoop = { state: 'ready', error: '' }; return runSetup();
    case 'coop_setup': return mockCoop;
    case 'cancel_setup': return pauseSetup();
    case 'open_licenses_dir': case 'open_setup_log': case 'open_game_file': case 'open_game_dir': case 'open_save_dir': case 'open_link':
      console.info('[mock] open', cmd, args);
      return null;
    case 'save_log_bundle': return { path: 'C:/Users/Player/Downloads/recompia-logs-20260101-120000.zip' };
    case 'get_config': return { dump_dir: dumpDir, game_dir: '', minimize_on_play: mockMinimizeOnPlay, discord_presence: mockDiscordPresence, notify_on_done: mockNotifyOnDone, gentle_build: false, loose_shaders: looseShaders, channel: mockChannel, picked_version: mockPicked, mods_auto_update: modsAutoUpdate, achievements_unlocked: !mockLocks.kept, achievements_sharing_unlocked: !mockLocks.sharing, ...mockOnline, cloud_islands: mockCloud, signin_skipped: mockSkipped, game: mockGame, theme: mockTheme, world_host: structuredClone(mockWorldHost), world_servers: structuredClone(mockWorldServers) };
    case 'save_config': mockMinimizeOnPlay = !!args.config.minimize_on_play; mockDiscordPresence = !!args.config.discord_presence; if ('notify_on_done' in args.config) mockNotifyOnDone = !!args.config.notify_on_done; modsAutoUpdate = !!args.config.mods_auto_update; looseShaders = !!args.config.loose_shaders; mockChannel = args.config.channel || 'stable'; mockPicked = args.config.picked_version ?? ''; mockGame = args.config.game ?? mockGame;
      mockSkipped = !!args.config.signin_skipped; mockCloud = !!args.config.cloud_islands;
      mockOnline = { online_asked: !!args.config.online_asked, online_name: args.config.online_name ?? '', online_salt: args.config.online_salt ?? '' };
      if (args.config.world_host) mockWorldHost = structuredClone(args.config.world_host);
      if (Array.isArray(args.config.world_servers)) mockWorldServers = structuredClone(args.config.world_servers);
      return null;
    case 'apply_branding': return null;
    case 'griddb_hero': return args.url.split('/').pop();   // browser dev mode shows the finished colour + motif + logo fallback
    case 'griddb_asset': return mockGriddbUrlToSrc(args.url);
    case 'griddb_thumb': return mockGriddbUrlToSrc(args.url);
    case 'griddb_has_key': return mockGriddbKey;
    case 'griddb_set_key': {
      const k = String(args?.key || '').trim();
      if (!k) { mockGriddbKey = false; return null; }
      if (!/^[A-Za-z0-9]{16,64}$/.test(k)) throw 'That is not a SteamGridDB API key: it has only letters and digits.';
      mockGriddbKey = true;
      return null;
    }
    case 'griddb_heroes': return { heroes: mockGriddbAssets(args?.game, 'hero', args?.page || 0).items, more: (args?.page || 0) < 1 };
    case 'griddb_assets': return mockGriddbAssets(args?.game, args?.kind || 'hero', args?.page || 0);
    case 'griddb_search': return mockGriddbSearch(args?.query || '');
    case 'pictures_list': return structuredClone(mockPictures);
    case 'pictures_pick_file': return 'D:/Pictures/custom-art.png';
    case 'pictures_set_file': return mockPicturesSetFile(args?.game, args?.slot, args?.path);
    case 'pictures_set_griddb': return mockPicturesSetGriddb(args?.game, args?.slot, args?.url, args?.artist);
    case 'pictures_set_layout': return mockPicturesSetLayout(args?.game, args?.header, args?.bg_position);
    case 'pictures_reset': return mockPicturesReset(args?.game, args?.slot ?? null);
    case 'list_themes': return { packs: mockPacks };
    case 'add_theme': mockPacks.push({ folder: 'added-pack', name: 'Added Pack', version: 2, error: null, community: false, themes: [{ key: 'added-pack/one', name: 'One', background: null, background_position: null, colors: { accent: '#ff8fd0', base: '#240a1c' }, logo: null, mark: null }] }); return { name: 'Added Pack', themes: 1 };
    case 'remove_theme_pack': { const i = mockPacks.findIndex((p) => p.folder === args.pack); if (mockPacks[i]?.community) throw 'A community theme comes with the launcher and cannot be removed.'; if (i >= 0) mockPacks.splice(i, 1); if (mockTheme.startsWith(`${args.pack}/`)) mockTheme = ''; return null; }
    case 'set_theme': mockTheme = args.theme; return null;
    case 'open_themes_dir': return null;
    case 'pick_theme_file': return 'D:/Downloads/pack.zip';
    case 'get_overview': return { game_dir: GAME_DIR, default_game_dir: GAME_DIR, managed: false, exe_exists: sc.exe_exists, builds_exe: true };
    case 'pick_folder': return 'D:/Dumps/Game';
    case 'pick_package': return 'D:/Downloads/game-2.0.1a.nup';
    case 'pick_nsp': return 'D:/Downloads/Game DLC [0400A3A01EE4D001].nsp';
    case 'import_dlc': return ['0400A3A01EE4D001'];
    case 'validate_dump': return dumpReport(args.path);
    case 'save_dump':
      dumpDir = args.path;
      readiness = { kind: 'setup', detail: 'Press Set up to build the game and prepare its shaders.' };
      return null;
    case 'saved_game_build': return params.get('build') || '';
    case 'best_package': return args.paths[args.paths.length - 1];
    case 'import_package':
      unpackStop = false;
      return runTicks('unpack-progress', (i, n) => {
        if (unpackStop) throw { code: 'unpack_cancelled', message: 'Unpacking was cancelled.' };
        return { done: i, total: n, file: `romfs/data/pack_${i}.bin` };
      }).then(() => `${GAME_DIR}/nup_dump`);
    case 'cancel_unpack': unpackStop = true; return null;
    case 'read_settings': return structuredClone(settingsOf(args?.profile));
    case 'prompt_icon_pack': throw 'assets/prompts/prompt_icons.pak not found in the game folder';   // the preview row says so
    case 'write_settings':
      for (const e of args.edits) settingsOf(args.profile)[e.file][`${e.section}.${e.key}`] = e.value;
      return null;
    case 'shader_storage': return structuredClone(storage);
    case 'compact_shaders': return runRepack('compact');
    case 'expand_shaders': return runRepack('expand').then((r) => r.finished);
    case 'cancel_shader_storage': repackStop = true; return null;
    case 'dlss_status': return { available: true, present: false, dir: `${GAME_DIR}/upscalers/streamline` };
    case 'fetch_dlss': return runTicks('dlss-progress', (i, n) => ({ done: i, total: n, message: 'Downloading nvngx_dlss.dll' })).then(() => null);
    case 'repair_plan': return { changes: [
      ...(args.actions.includes('game_settings') ? [{ action: 'game_settings', file: 'pkp.ini', what: 'reset', bytes: 812, backup: true, groups: args.groups ?? [] }] : []),
      ...(args.actions.includes('controls') ? [{ action: 'controls', file: 'controls.ini', what: 'remove', bytes: 2210, backup: true }] : []),
      ...(args.actions.includes('launcher_prefs') ? [{ action: 'launcher_prefs', file: 'launcher.json', what: 'reset', bytes: 296, backup: true }] : []),
      ...(args.actions.includes('caches') ? [{ action: 'caches', file: 'pipeline_cache.bin', what: 'remove', bytes: 31457280, backup: false }] : []),
      ...(args.actions.includes('leftovers') ? [{ action: 'leftovers', file: 'pkp_rt.dll.0.7.6', what: 'remove', bytes: 18874368, backup: false }] : []),
    ] };
    case 'repair_apply': mockRepair = { name: '20261108-120000', files: ['pkp.ini'] }; return { done: ['Game settings (pkp.ini) are back to their defaults'], backup: '20261108-120000' };
    case 'repair_undo': mockRepair = null; return { done: ['pkp.ini restored'], backup: null };
    case 'repair_last': return mockRepair;
    case 'list_builds': return structuredClone(MOCK_BUILDS.filter((b) => (args.channel === 'experimental') === !!b.prerelease));
    case 'set_notify_texts': return null;
    case 'install_version': {
      const b = MOCK_BUILDS.find((x) => x.tag === args.tag);
      if (!b) throw 'That build cannot be installed on this system.';
      if (b.risk !== 'none' && !args.accepted) throw 'Going back to an older build needs your confirmation first. Nothing was changed.';
      console.info('[mock] install_version', args.tag, 'accepted', args.accepted);
      return runUpdate();
    }
    case 'steam_status': return { ...mockSteam, game_name: mockChannel === 'experimental' ? 'Recompia (Testing)' : 'Recompia', launcher_name: mockChannel === 'experimental' ? 'Recompia Launcher (Testing)' : 'Recompia Launcher' };
    case 'steam_add':
      if (mockSteam.running) throw 'Close Steam first (Steam, Exit), then press the button again. Steam only saves its shortcut list when it closes.';
      if (!mockSteam.found) throw 'Steam was not found on this PC, or nobody has signed in to it yet. Start Steam once, sign in, close it, and try again.';
      mockSteam.launcher_added = mockSteam.accounts;
      mockSteam.launcher_other_name = 0;
      mockSteam.profiles_out_of_step = 0;
      return `Added "Recompia Launcher" to Steam for ${mockSteam.accounts} account${mockSteam.accounts === 1 ? '' : 's'}. Start Steam again to see it, with its artwork.`;
    case 'cloud_signin_state': return accountState();
    case 'cloud_signin_begin': mockSignin = { method: args.method || 'browser', at: Date.now() }; return accountState();
    case 'cloud_signin_cancel': mockSignin = null; return accountState();
    case 'cloud_sign_out': mockSignin = null; mockAccount = 'signed_out'; return accountState();
    case 'cloud_account_page': console.info('[mock] open the account page'); return null;
    case 'cloud_passkey_begin': console.info('[mock] open the new passkey page'); setTimeout(() => { mockAccount = 'signed_in'; }, 6000); return accountState();
    case 'steam_remove':
      if (mockSteam.running) throw 'Close Steam first (Steam, Exit), then press the button again.';
      mockSteam[`${args.target}_added`] = 0;
      mockSteam[`${args.target}_other_name`] = 0;
      return 'Removed it from Steam. Start Steam again.';
    case 'backup_status': return { settings: mockBackupSettings(), count: mockBackups.length, bytes: mockBackups.reduce((n, b) => n + b.bytes, 0), last: mockBackups[0] ?? null, ...(mockBackupError ? { last_error: mockBackupError } : {}) };
    case 'backup_list': return structuredClone(mockBackups);
    case 'save_edit_read': return readMockSave();
    case 'save_edit_write': return writeMockSave(args.files, args.fingerprint);
    case 'save_edit_data_ready': return false;
    case 'save_edit_prepare': return runTicks('save-edit-data-progress', (i, n) => ({ done: i * 217, total: n * 217 })).then(() => null);
    case 'backup_now': mockBackupError = null; mockBackups.unshift({ version: 1, name: `20261108-15${String(mockBackups.length).padStart(2, '0')}00-manual`, created: '2026-11-08T20:00:00Z', kind: 'manual', key: 'k', profile: 'Player', files: 6, bytes: 17825792, hash: String(mockBackups.length) }); return { result: 'made', entry: mockBackups[0] };
    case 'backup_restore': return { restored: mockBackups.find((b) => b.name === args.name), safety: null };
    case 'open_backup_dir': console.info('[mock] open backups'); return null;
    case 'profiles_list': return structuredClone(mockProfiles);
    case 'profiles_play_time': return { ...mockPlayTimes };
    case 'profile_add': mockProfiles.profiles.push({ id: `p${mockProfiles.profiles.length}`, name: args.name, uid: '', nickname: args.name, net_uid: '' }); return structuredClone(mockProfiles);
    case 'profile_rename': mockProfiles.profiles.find((p) => p.id === args.id).name = args.name; return structuredClone(mockProfiles);
    case 'profile_remove': mockProfiles.profiles = mockProfiles.profiles.filter((p) => p.id !== args.id); mockProfiles.active = 'default'; return structuredClone(mockProfiles);
    case 'profile_select': mockProfiles.active = args.id; return structuredClone(mockProfiles);
    case 'save_sources': return [{ label: 'Eden', path: 'C:/Users/player/AppData/Roaming/eden/nand/user/save/0000000000000000/1/0100F4300BF2C000' }];
    case 'import_save': return { source: 'Eden', files: 12, backup: `${GAME_DIR}/save.backup-20261106`, target: `${GAME_DIR}/save` };
    case 'check_save_dir': {
      const raw = String(args?.path ?? '').trim().replaceAll('\\', '/');
      const resolved = raw || `${GAME_DIR}/save`;
      const missing = /missing|nonexistent|doesnotexist/i.test(raw);
      const empty = /empty|nosave|blank/i.test(raw);
      return { path: resolved, exists: !missing, has_save: !missing && !empty };
    }
    case 'relay_start':
      relay = { addr: `0.0.0.0:${args.port || 47610}`, udp: true, clients: 0, stats: {} };
      return relay;
    case 'relay_stop': relay = null; return null;
    case 'relay_status':
      if (relay) relay = { ...relay, clients: Math.floor(Date.now() / 8000) % 4 };
      return relay;
    case 'lan_report': return lanReport;
    case 'public_ip': return params.get('public') === 'none' ? null : '198.51.100.23';

    case 'mods_list': return markedMods(args.active ? mockProfiles.active : scopeKey(args));
    case 'mods_set_enabled': {
      const m = mockMods.mods.find((m) => m.id === args.id);
      const on = args.inherit ? m.enabled : args.on;
      if (on && m.needs_yes && !args.allow) throw 'This mod\'s code is not allowed yet.';
      if (args.allow) m.needs_yes = false;
      if (scopeKey(args)) { const o = modOverrides(scopeKey(args), m.id, true); if (args.inherit) delete o.enabled; else o.enabled = on; }
      else m.enabled = on;
      return markedMods(scopeKey(args));
    }
    case 'mods_move': {
      const i = mockMods.mods.findIndex((m) => m.id === args.id), j = i + args.delta;
      if (j >= 0 && j < mockMods.mods.length) [mockMods.mods[i], mockMods.mods[j]] = [mockMods.mods[j], mockMods.mods[i]];
      return markedMods();
    }
    case 'mods_set_setting': {
      const s = mockMods.mods.find((m) => m.id === args.id).settings.find((x) => x.key === args.key);
      const value = args.number !== undefined
        ? { number: args.number, text: s.kind === 'choice' ? s.choices[args.number] : s.kind === 'bool' ? args.number ? 'On' : 'Off' : String(args.number) }
        : { text: args.text };
      if (scopeKey(args)) { const o = modOverrides(scopeKey(args), args.id, true); if (args.inherit) delete o.settings[s.key]; else o.settings[s.key] = value; }
      else Object.assign(s, value);
      return markedMods(scopeKey(args));
    }
    case 'mods_remove': {
      mockMods.mods = mockMods.mods.filter((m) => m.id !== args.id);
      const card = mockCatalog.mods.find((c) => c.id === args.id);
      if (card) { card.installed = ''; card.newer = false; }
      return markedMods();
    }
    case 'remote_notices': return params.get('notices') ?? '';   // ?notices=<text of a NOTICES.md>
    case 'mods_catalog': return structuredClone(mockCatalog);
    case 'mods_ratings': return { available: params.get('ratings') !== 'off', offline: false, ...structuredClone(mockRatings) };
    case 'mods_rate': {
      const was = mockRatings.mine[args.key] ?? 0, c = (mockRatings.counts[args.key] ??= { up: 0, down: 0 });
      if (was === 1) c.up--; else if (was === -1) c.down--;
      if (args.vote === 1) c.up++; else if (args.vote === -1) c.down++;
      if (args.vote) mockRatings.mine[args.key] = args.vote; else delete mockRatings.mine[args.key];
      return { available: true, offline: false, ...structuredClone(mockRatings) };
    }
    case 'mods_install': {
      const card = mockCatalog.mods.find((c) => c.id === args.id);
      if (card) {
        if (mockCatalog.offline) throw 'Installing needs the mod hub, which cannot be reached now. Check the internet connection and try again.';
        const existing = mockMods.mods.find((m) => m.id === args.id);
        if (existing) {
          existing.version = card.version;
          existing.enabled = true;
          existing.needs_yes = false;
          existing.state = 'ok';
          existing.message = '';
        } else {
          mockMods.mods.push({
            id: card.id, name: card.name, version: card.version, authors: card.authors.join(', '), license: card.license,
            description: card.description, source: `${card.id}-${card.version}.pkmod`, gameplay: card.gameplay, scope: card.scope || 'client',
            tags: card.tags || [], guessed: false, code: card.warnings.includes('native_code'), needs_yes: false,
            network: card.network.join(', '), enabled: true, state: 'ok', message: '', hook_points: 0, settings: [],
          });
        }
        card.installed = card.version;
        card.newer = false;
      }
      return markedMods();
    }
    case 'mods_auto_update': {
      const done = sc.modUpdates ? structuredClone(sc.modUpdates) : [];
      sc.modUpdates = null;
      return done;
    }
    case 'mods_keep_locked': return [];
    case 'mods_set_lock': {
      mockLocks[args.what === 'mod' ? 'kept' : 'sharing'] = args.locked;
      const ca = mockMods.mods.find((m) => m.id === 'community_achievements');
      if (args.locked && ca && args.what === 'mod') ca.enabled = true;
      if (args.locked && ca && args.what === 'sharing') ca.settings.find((s) => s.key === 'share').number = 1;
      if (args.locked) for (const mods of mockModOverrides.values()) {
        const o = mods.get('community_achievements');
        if (o) { if (args.what === 'mod') delete o.enabled; else delete o.settings.share; }
      }
      return markedMods();
    }
    case 'open_mods_dir': return null;
    case 'achievements_view': return structuredClone(mockAchievements);
    case 'zonith_status': {
      if (zScenario === 'crash' && !zCrashSent) {
        zCrashSent = true;
        sleep(30).then(() => emit('zonith-game', { state: 'exited', code: -1073741819 }));
      }
      return structuredClone(zonithStatus());
    }
    case 'zonith_download': zonithDownload(); return null;
    case 'zonith_cancel': zStop = true; return null;
    case 'zonith_setup':
      if (!zInstalled) throw 'Zonith is not downloaded yet.';
      sleep(6000).then(() => {
        zGame = { path: Z_GAME, release: zInstalled.tag.slice(1), ready: true };
        emit('zonith-setup', null);
      });   // the setup window built the game
      return null;
    case 'zonith_play':
      if (!zGame?.ready) throw 'Zonith is not set up yet. Set it up first.';
      zRunning = true; emit('zonith-game', { state: 'running' });
      sleep(2500).then(() => { zRunning = false; emit('zonith-game', { state: 'exited', code: 0 }); });
      return null;
    case 'zonith_open_dir': return null;
    case 'pad_poll': return { connected: false, buttons: Array(17).fill(false), axes: [0, 0, 0, 0] };
    case 'world_server_status': return structuredClone(mockWorldServer);
    case 'world_server_worlds': return structuredClone(mockWorldFolders);
    case 'world_server_folder': return { name: args.worldDir.split(/[\\/]/).pop(), path: args.worldDir, has_save: true, game: '3.0.0' };
    case 'world_server_game': return mockCoop.state === 'none' || mockCoop.state === 'missing' ? null : '3.0.0';
    case 'world_server_copy_for_newer_game': {
      const src = mockWorldFolders.find((f) => f.path === args?.worldDir);
      const name = `${src?.name || 'World'} 3-0-0`;
      const folder = { name, path: `D:/WorldServers/${name}`, has_save: true, game: '3.0.0' };
      mockWorldFolders.push(folder);
      return structuredClone(folder);
    }
    case 'world_server_has_starter': return true;
    case 'world_server_create_new': {
      const name = (args?.name || 'My World').trim();
      const folder = { name, path: `D:/WorldServers/${name}`, has_save: false, game: null };
      mockWorldFolders.push(folder);
      return structuredClone(folder);
    }
    case 'world_server_init_world': {
      const w = mockWorldFolders.find((f) => f.path === args?.worldDir);
      if (w) { w.has_save = true; w.game = '3.0.0'; }
      return null;
    }
    case 'world_server_v2_saves':
      return args?.dir ? [] : [{ path: 'D:/Recompia/coop-saves/0011223344556677', name: 'Our Island', players: ['Ann', 'Ben'], me: 'Ann', newer: 'Ben', saved_at: 1764547200 }];
    case 'world_server_create_from_save': {
      const name = (args?.name || 'My World').trim();
      const folder = { name, path: `D:/WorldServers/${name}`, has_save: true, game: '3.0.0' };
      mockWorldFolders.push(folder);
      return structuredClone(folder);
    }
    case 'world_server_start': {
      const o = args?.opts || {};
      mockWorldServer = {
        running: true, ready: true, stopping: false, port: o.port || 47620, worldDir: o.worldDir || '', logPath: `${o.worldDir || ''}/world-server/server.log`,
        exitCode: null, saveFails: false, relayState: o.mode === 'direct' ? '' : 'ok',
        logTail: ['[0.10 I] world: server starting', '[1.20 I] world: bodies: stage up', ...(o.mode === 'direct' ? [] : ['[1.40 I] world: relay connected'])],
        clientExits: [],
      };
      return structuredClone(mockWorldServer);
    }
    case 'world_server_stop': {
      mockWorldServer = { ...mockWorldServer, running: false, ready: false, stopping: false, exitCode: 0, saveFails: false, relayState: '', logTail: [...mockWorldServer.logTail, '[9.00 I] world: server stopped'] };
      return structuredClone(mockWorldServer);
    }
    case 'world_server_send': {
      mockWorldServer.logTail.push(`> ${args?.command || ''}`);
      return null;
    }
    case 'world_server_join':
      mockWorldServer.runningClients = [args?.profileId || 'default'];
      return null;
    case 'world_server_open_dir': return null;
    case 'world_server_backups': return structuredClone(mockWorldBackups.get(args?.worldDir) || []);
    case 'world_server_backup_now': {
      const name = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15).replace(/^(\d{8})(\d{6})/, '$1-$2');
      const entry = { name, path: `${args?.worldDir || ''}/world-server/backups/${name}`, bytes: 1024 * 512 };
      const list = mockWorldBackups.get(args?.worldDir) || [];
      list.unshift(entry);
      mockWorldBackups.set(args?.worldDir, list);
      return structuredClone(entry);
    }
    case 'world_server_restore_backup': {
      if (mockWorldServer.running && mockWorldServer.worldDir === args?.worldDir) {
        throw 'Stop the world server first before restoring a backup.';
      }
      const list = mockWorldBackups.get(args?.worldDir) || [];
      const found = list.find((b) => b.name === args?.name);
      if (!found) throw 'That backup does not exist.';
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15).replace(/^(\d{8})(\d{6})/, '$1-$2');
      const safety = { name: `${stamp}-before-restore`, path: `${args?.worldDir || ''}/world-server/backups/${stamp}-before-restore`, bytes: found.bytes };
      list.unshift(safety);
      mockWorldBackups.set(args?.worldDir, list);
      return { restored: structuredClone(found), safety: structuredClone(safety) };
    }
    case 'crest_status': case 'crest_download': case 'crest_cancel': case 'crest_set_dump':
    case 'crest_prepare': case 'crest_play': case 'crest_open_dir':
    case 'crest_settings': case 'crest_write_settings':
      return crestMock(cmd, args);
    case 'update_check_status': return structuredClone(mockUpdateCheckState());
    case 'check_updates': {
      const next = mockRunUpdateCheck(args?.manual);
      emit('update-check', structuredClone(next));
      return structuredClone(next);
    }
    case 'reload_fresh_page': return false;
    case 'take_preserved_storage': return null;
    case 'restart_launcher': return null;
    default: {
      const crest = crestMock(cmd, args);   // Crest's commands (mock-crest.js, &c=<state>)
      if (crest !== undefined) return crest;
      console.warn('[mock] unknown command', cmd, args);
      throw `The mock has no command ${cmd}`;
    }
  }
}

const MOCK_RELEASES_URL = 'https://github.com/Dittobyte/Recompia/releases';
let mockCheckAt = Math.floor(Date.now() / 1000) - 5 * 60;
let mockUpdateCheck = null;

function mockUpdateCheckState() {
  if (mockUpdateCheck) return mockUpdateCheck;
  const base = {
    state: 'up_to_date',
    last_checked_at: mockCheckAt,
    last_ok_at: mockCheckAt,
    update: null,
    pending_tag: null,
    error_kind: null,
    error_message: null,
    show_error: false,
    consecutive_failures: 0,
    next_check_at: mockCheckAt + 30 * 60,
    releases_url: MOCK_RELEASES_URL,
    disk_newer: false,
  };
  if (sc.updateCheckState === 'error' || scenario === 'offline') {
    mockUpdateCheck = {
      ...base,
      state: 'error',
      last_ok_at: mockCheckAt - 26 * 3600,
      error_kind: scenario === 'offline' ? 'offline' : 'rate_limited',
      error_message: scenario === 'offline' ? 'Could not reach GitHub.' : 'GitHub temporarily limited update checks from this connection.',
      show_error: sc.updateCheckState === 'error',
      consecutive_failures: 12,
    };
  } else if (sc.updateCheckState === 'pending') {
    mockUpdateCheck = { ...base, state: 'pending', pending_tag: 'v0.7.1' };
  } else if (sc.updateCheckState === 'disk-newer') {
    mockUpdateCheck = { ...base, state: 'up_to_date', disk_newer: true };
  } else if (sc.update) {
    mockUpdateCheck = {
      ...base,
      state: 'available',
      update: { tag: NEXT.tag, name: NEXT.name, url: NEXT.url, size: 148_000_000 },
    };
  } else {
    mockUpdateCheck = base;
  }
  return mockUpdateCheck;
}

function mockRunUpdateCheck(manual) {
  mockCheckAt = Math.floor(Date.now() / 1000);
  const cur = mockUpdateCheckState();
  if (sc.updateCheckState === 'error' || scenario === 'offline') {
    mockUpdateCheck = { ...cur, last_checked_at: mockCheckAt, show_error: !!manual || cur.show_error };
  } else {
    mockUpdateCheck = { ...cur, last_checked_at: mockCheckAt, last_ok_at: mockCheckAt };
  }
  return mockUpdateCheck;
}

// Zonith (zonith.rs). &z=<state> picks its state:
//   Existing: new (default), setup, installed, stale, update, soon, offline.
//   Added: downloading, unpacking, download-error, running, updating, setup-update, unsupported, offline-ready.
const zScenario = params.get('z') || sc.zDefault || 'new';
const Z_BODY = `The first Zonith release.

### Added
- New name and look: Zonith, with a new logo and icon.
- Linux builds can use the execution profile (PGO), like Windows.
- Interval hold: one slow frame no longer drops the game to a lower frame rate for seconds.

### Fixed
- Flashing triangles and seams on the ground after a few minutes of walking, mostly on Linux handhelds.
- A crash on AMD GPUs when the game wrote back small render targets during a frame.`;
const zRelease = (tag, date, body = Z_BODY) => ({ tag, name: `Zonith ${tag.slice(1)}`, date, body, url: `https://github.com/Dittobyte/Zonith/releases/tag/${tag}`, prerelease: false });
const Z_RELEASES = [zRelease('v0.5.1', '2026-11-26T18:00:00Z', `### Fixed\n- Stutter when the sky islands stream in on the Steam Deck.\n- The setup keeps your DLSS choice.`), zRelease('v0.5.0', '2026-11-19T03:33:51Z')];
const Z_SETUP = { tag: 'v0.5.1', path: 'C:/Users/Player/AppData/Local/Recompia/zonith/v0.5.1' };
const Z_OLD_SETUP = { tag: 'v0.5.0', path: 'C:/Users/Player/AppData/Local/Recompia/zonith/v0.5.0' };
let zInstalled = {
  setup: Z_SETUP,
  installed: Z_SETUP,
  crash: Z_SETUP,
  stale: Z_SETUP,
  update: Z_OLD_SETUP,
  running: Z_SETUP,
  updating: Z_OLD_SETUP,
  'setup-update': Z_OLD_SETUP,
  'offline-ready': Z_SETUP,
}[zScenario] ?? null;
const Z_GAME = 'C:/Games/Zonith';
let zGame = {
  installed: { path: Z_GAME, release: '0.5.1', ready: true },
  crash: { path: Z_GAME, release: '0.5.1', ready: true },
  stale: { path: Z_GAME, release: '0.5.0', ready: true },
  update: { path: Z_GAME, release: '0.5.0', ready: true },
  running: { path: Z_GAME, release: '0.5.1', ready: true },
  updating: { path: Z_GAME, release: '0.5.0', ready: true },
  'offline-ready': { path: Z_GAME, release: '0.5.1', ready: true },
}[zScenario] ?? null;
const Z_TOTAL = 157_045_707;
let zJob = zScenario === 'downloading'
  ? { state: 'download', done: Math.round(Z_TOTAL * 0.42), total: Z_TOTAL, pct: 42 }
  : zScenario === 'updating'
    ? { state: 'download', done: Math.round(Z_TOTAL * 0.55), total: Z_TOTAL, pct: 55 }
    : zScenario === 'unpacking'
      ? { state: 'unpack', done: null, total: null, pct: 95 }
      : zScenario === 'download-error'
        ? { state: 'error', done: null, total: null, pct: null, message: 'Download stopped: connection reset while reading the release file.' }
        : null;
let zRunning = zScenario === 'running';
let zStop = false;
let zCrashSent = false;
const zLatest = () => ({ tag: 'v0.5.1', name: 'Zonith 0.5.1', date: Z_RELEASES[0].date, url: Z_RELEASES[0].url, asset: 'TotK-Setup-0.5.1-windows.zip', size: Z_TOTAL });
function zonithStatus() {
  const unsupported = zScenario === 'unsupported';
  const soon = zScenario === 'soon';
  const offline = zScenario === 'offline' || zScenario === 'offline-ready';
  return {
    supported: !unsupported,
    releases: unsupported || soon || offline ? [] : Z_RELEASES,
    latest: unsupported || soon || offline ? null : zLatest(),
    release_error: unsupported ? null : soon ? 'not_public' : offline ? 'offline' : null,
    installed: unsupported ? null : zInstalled,
    game: unsupported ? null : zGame && { ...zGame, stale: !!zInstalled && zGame.release !== zInstalled.tag.slice(1) },
    update: !unsupported && !!zInstalled && !soon && !offline && zInstalled.tag !== 'v0.5.1',
    job: unsupported ? null : zJob,
    running: !unsupported && zRunning,
  };
}
async function zonithDownload(fromStep = 0) {
  if (fromStep === 0 && zJob && ['download', 'unpack'].includes(zJob.state)) throw 'Zonith is already downloading.';
  zStop = false;
  for (let i = fromStep; i <= 30; i++) {
    if (zStop) { zJob = null; emit('zonith-progress', { state: 'cancelled' }); return null; }
    zJob = { state: 'download', done: Math.round(Z_TOTAL * i / 30), total: Z_TOTAL, pct: 90 * i / 30 };
    emit('zonith-progress', zJob);
    await sleep(150);
  }
  zJob = { state: 'unpack', done: null, total: null, pct: 95 };
  emit('zonith-progress', zJob);
  await sleep(700);
  zJob = null;
  zInstalled = Z_SETUP;
  emit('zonith-progress', { state: 'done', pct: 100 });
  return null;
}

if (sc.crashStreak) {
  try {
    const key = `recompia@${sc.version || '0.7.0'}`;
    localStorage.setItem('dittobyte.recovery.v1', JSON.stringify({ [key]: { ...sc.crashStreak, lastRun: null } }));
  } catch { /* ignore */ }
} else if (scenario === 'crash') {
  try {
    localStorage.removeItem('dittobyte.recovery.v1');
  } catch { /* ignore */ }
}

mockWindows('main');
mockIPC(handle, { shouldMockEvents: true });

if (sc.autoSetup) sleep(50).then(runSetup);
if (params.get('savechanged') === '1') setMockSaveChanged(true);
if (sc.autoRepack) sleep(300).then(() => import('../store.js').then((m) => m.store.compactShaders()));
// &theme=<sunrise|dusk|meadow> &sidebar=<hide|show> &lang=<code|auto>: the per-PC choices the launcher keeps in localStorage, for a
// screenshot. Only a flag in the URL is written (the Colours and language pickers keep working otherwise); a change reloads once.
{
  let changed = false;
  try {
    for (const [flag, key] of [['theme', 'theme'], ['sidebar', 'sidebar'], ['lang', 'language']]) {
      const v = params.get(flag);
      if (v !== null && localStorage.getItem(key) !== v) { localStorage.setItem(key, v); changed = true; }
    }
  } catch { /* no storage: the defaults */ }
  if (changed) location.reload();
}
if (params.has('zdl')) sleep(300).then(zonithDownload);   // &zdl: Zonith starts downloading at once
if (sc.updating) sleep(300).then(() => runUpdate().catch(() => {}));

function switcher() {
  if (params.has('clean')) return;
  const box = document.createElement('details');
  box.style.cssText = 'position:fixed;left:50%;bottom:4px;transform:translateX(-50%);z-index:30;font-size:11px;color:var(--color-text-2);background:var(--glass-tint-strong);border:1px solid var(--line);border-radius:10px;padding:2px 8px;max-width:640px;';
  const links = Object.keys(SCENARIOS).map((s) => `<a href="?s=${s}" style="color:${s === scenario ? 'var(--color-accent)' : 'inherit'};margin-right:10px;white-space:nowrap;display:inline-block">${s}</a>`);
  box.innerHTML = `<summary style="cursor:pointer">mock: ${scenario}</summary><div style="padding:6px 0">${links.join('')}</div>`;
  document.body.appendChild(box);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', switcher);
else switcher();

// &pad shows the launcher as a controller sees it: the hint bar, the bumper glyphs and the focus ring on the page's main button
if (params.has('pad')) {
  setTimeout(() => {
    document.body.classList.add('pad-nav');
    document.querySelector('#view [data-hero-play], #view .btn.primary')?.focus();
  }, 1500);
}
