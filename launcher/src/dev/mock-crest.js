// Dev only: Crest's commands for the mock (mock.js hands them here). &c=<state> picks Crest's state:
//   Existing: new (default), nodump, setup, preparing, ready, update, soon.
//   Added: downloading, unpacking, download-error, prepare-error, prepare-cpu-error, no-game, host-error,
//          setup-update, updating, running, offline, offline-ready, unsupported, no-release, native, settings-custom.
import { emit } from '@tauri-apps/api/event';

const params = new URLSearchParams(location.search);
const scenario = params.get('c') || 'new';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INSTALL = 'C:/Users/Player/AppData/Local/org.pkp-recomp.launcher/crest/game';
const rel = (tag, date, body, prerelease = false) => ({ tag, name: `Crest ${tag.slice(1)}`, date, body, url: `https://github.com/Dittobyte/Crest/releases/tag/${tag}`, prerelease });
const RELEASES = [
  rel('v0.2.0', '2026-12-04T12:00:00Z', '### Added\n- Crest can be set up and played from the Dittobyte launcher.\n\n### Fixed\n- Shadows flickering on the battle map at 120 fps.'),
  rel('v0.1.1', '2026-12-03T18:00:00Z', '### Fixed\n- The first chapter no longer stutters when the map scrolls.'),
];
const LATEST = { tag: 'v0.2.0', name: 'Crest 0.2.0', date: RELEASES[0].date, url: RELEASES[0].url, asset: 'Crest-0.2.0-win64.zip', size: 170_200_480 };
const isNative = scenario === 'native';
const PATHS = { install: INSTALL, exe: isNative ? `${INSTALL}/Crest` : `${INSTALL}/Crest.exe`, config: `${INSTALL}/Crest.ini`, controls: `${INSTALL}/controls.ini`, mods: `${INSTALL}/mods`, saves: `${INSTALL}/save`, log: `${INSTALL}/Crest.log`, setup_log: `${INSTALL}/setup.log` };
const host = (st, message) => ({
  format: 1,
  version: '0.2.0',
  state: st,
  message,
  steps: [
    { id: 'check', title: 'Check game files', state: st === 'no_game' ? 'todo' : 'done' },
    { id: 'build', title: 'Recompile the game code from your dump', state: st === 'ready' ? 'done' : 'todo' },
    { id: 'shaders', title: 'Translate the shaders', state: st === 'ready' ? 'done' : 'todo' },
  ],
  paths: PATHS,
});

const UNINSTALLED = new Set(['new', 'soon', 'offline', 'unsupported', 'no-release', 'downloading', 'unpacking', 'download-error']);
const READY_SCENARIOS = new Set(['ready', 'crash', 'crash-cpu', 'update', 'updating', 'running', 'offline-ready', 'native', 'settings-custom']);
const OLD_TAG_SCENARIOS = new Set(['update', 'updating', 'setup-update']);

let installed = UNINSTALLED.has(scenario) ? null : { tag: OLD_TAG_SCENARIOS.has(scenario) ? 'v0.1.1' : 'v0.2.0' };
let dump = UNINSTALLED.has(scenario) || scenario === 'nodump' ? '' : scenario === 'no-game' ? 'D:/Dumps/BadCrest' : 'D:/Dumps/Crest';
let state = READY_SCENARIOS.has(scenario) ? 'ready' : scenario === 'no-game' ? 'no_game' : 'setup';
let hostError = scenario === 'host-error' ? "Crest's launcher did not answer its status in time." : null;
let job = scenario === 'downloading'
  ? { state: 'download', done: Math.round(LATEST.size * 0.45), total: LATEST.size, pct: 45 }
  : scenario === 'updating'
    ? { state: 'download', done: Math.round(LATEST.size * 0.55), total: LATEST.size, pct: 55 }
    : scenario === 'unpacking'
      ? { state: 'unpack', done: null, total: null, pct: 92 }
      : scenario === 'download-error'
        ? { state: 'error', done: null, total: null, pct: null, message: 'Download stopped: connection reset by peer.' }
        : null;
let prepare = scenario === 'preparing'
  ? { state: 'running', pct: 42, message: 'Translating the shaders', kind: null }
  : scenario === 'prepare-error'
    ? { state: 'error', pct: null, message: 'No exefs folder found in D:/Dumps/Crest.', kind: 'input' }
    : scenario === 'prepare-cpu-error'
      ? { state: 'error', pct: null, message: 'AVX2 instruction set is required.', kind: 'cpu' }
      : null;
let running = scenario === 'running';
let stop = false;
let crashSent = false;
const values = {
  game: scenario === 'settings-custom'
    ? { 'fefw.output': '1080p', 'fefw.render_ratio': '0.8', 'fefw.shadow_size': '2048', 'fefw.fps60': '1', 'fefw.fps120': '1', 'upscale.mode': 'taau' }
    : { 'fefw.output': '1080p', 'fefw.render_ratio': '0.67', 'fefw.shadow_size': '0', 'fefw.fps60': '1', 'fefw.fps120': '1', 'upscale.mode': 'fsr' },
  controls: { 'display.width': '1920', 'display.height': '1080', 'display.vsync': '1', 'audio.volume': '0.80' },
};

const status = () => {
  const unsupported = scenario === 'unsupported';
  const soon = scenario === 'soon';
  const offline = scenario === 'offline' || scenario === 'offline-ready';
  const noRelease = scenario === 'no-release';
  const noList = unsupported || soon || offline || noRelease;
  return {
    supported: !unsupported,
    releases: noList ? [] : RELEASES,
    latest: noList ? null : LATEST,
    release_error: unsupported ? null : soon ? 'not_public' : offline ? 'offline' : null,
    installed: unsupported ? null : installed && { tag: installed.tag, path: INSTALL },
    update: !unsupported && !!installed && !noList && installed.tag !== LATEST.tag,
    dump: unsupported ? '' : dump,
    host: unsupported || !installed || !dump || hostError
      ? null
      : host(state, state === 'ready'
        ? 'Ready to play'
        : state === 'no_game'
          ? 'No usable game files were found in D:/Dumps/BadCrest. Choose a folder with exefs and romfs, or a .nup file.'
          : 'Set up is needed: Recompile the game code from your dump.'),
    host_error: unsupported ? null : hostError,
    job: unsupported ? null : job,
    prepare: unsupported ? null : prepare,
    running: !unsupported && running,
  };
};

const txt = (en) => ({ en, zh: en });
const DESCRIPTION = {
  format: 1,
  languages: ['en', 'zh'],
  files: { game: { name: 'Crest.ini' }, controls: { name: 'controls.ini', created_by_game: true } },
  sections: [
    { id: 'picture', title: txt('Picture'), tab: txt('Picture'), file: 'game', fields: [
      { id: 'preset', label: txt('Quality preset'), help: txt('Sets render scale and shadow resolution together.'), type: 'select', stored: false, defaults: { 'fefw.render_ratio': '0', 'fefw.shadow_size': '0' }, options: [
        { value: 'low', label: txt('Handheld'), set: { 'fefw.render_ratio': '0.5', 'fefw.shadow_size': '1024' } },
        { value: 'medium', label: txt('Balanced'), set: { 'fefw.render_ratio': '0.67', 'fefw.shadow_size': '0' } },
        { value: 'high', label: txt('Sharp'), set: { 'fefw.render_ratio': '1.0', 'fefw.shadow_size': '4096' } }] },
      { id: 'output', label: txt('Output resolution'), help: txt('The size the game draws its picture at.'), type: 'select', key: 'fefw.output', defaults: { 'fefw.output': 'console' },
        options: [['console', 'As the console'], ['720p', '1280 x 720'], ['1080p', '1920 x 1080'], ['1440p', '2560 x 1440']].map(([value, en]) => ({ value, label: txt(en), set: { 'fefw.output': value }, group: value === 'console' ? undefined : txt('Standard 16:9') })) },
      { id: 'ultrawide', label: txt('Ultrawide'), type: 'toggle', key: 'fefw.ultrawide', defaults: { 'fefw.ultrawide': 'auto' }, on: 'auto', off: 'off', on_label: txt('Auto'), off_label: txt('Off') },
      { id: 'render_ratio', label: txt('Render scale'), type: 'select', key: 'fefw.render_ratio', defaults: { 'fefw.render_ratio': '0' },
        options: [['0', "Game's own (50%)"], ['0.5', '50%'], ['0.67', '67%'], ['1.0', '100% (native, sharpest)']].map(([value, en]) => ({ value, label: txt(en), set: { 'fefw.render_ratio': value } })) },
      { id: 'upscaler', label: txt('Upscaler'), type: 'select', key: 'upscale.mode', defaults: { 'upscale.mode': 'taau' }, native_runner_options: ['taau'], options: [
        { value: 'taau', label: txt('TAAU'), set: { 'upscale.mode': 'taau' } },
        { value: 'fsr', label: txt('FSR'), set: { 'upscale.mode': 'fsr' } },
        { value: 'dlss', label: txt('DLSS'), set: { 'upscale.mode': 'dlss' } }] },
      { id: 'fsr_dll', label: txt('FSR files'), type: 'path', key: 'upscale.fsr_dll', defaults: { 'upscale.fsr_dll': '' }, placeholder: txt('upscalers/fsr next to the launcher'), hidden_with_native_runner: true },
    ] },
    { id: 'frameRate', title: txt('Frame rate'), tab: txt('Frame Rate'), file: 'game', fields: [
      { id: 'fps_target', label: txt('Frame rate'), type: 'select', defaults: { 'fefw.fps60': '0', 'fefw.fps120': '0', 'fefw.fps240': '0' }, options: [
        { value: '30', label: txt('30 fps (as the console)'), set: { 'fefw.fps60': '0', 'fefw.fps120': '0', 'fefw.fps240': '0' } },
        { value: '60', label: txt('60 fps'), set: { 'fefw.fps60': '1', 'fefw.fps120': '0', 'fefw.fps240': '0' } },
        { value: '120', label: txt('120 fps'), set: { 'fefw.fps60': '0', 'fefw.fps120': '1', 'fefw.fps240': '0' } }] },
    ] },
    { id: 'window', title: txt('Window'), tab: txt('Window'), file: 'controls', fields: [
      { id: 'size', label: txt('Window size'), type: 'size', keys: ['display.width', 'display.height'], defaults: { 'display.width': '1280', 'display.height': '720' }, min: 320, max: 16384 },
      { id: 'vsync', label: txt('VSync'), type: 'toggle', key: 'display.vsync', defaults: { 'display.vsync': '1' }, on: '1', off: '0' },
      { id: 'fps_limit', label: txt('Frame cap'), type: 'autonum', key: 'display.fps_limit', defaults: { 'display.fps_limit': 'auto' }, auto: 'auto', min: 0, max: 1000, number_default: 60, auto_label: txt('Auto'), unit: txt('fps') },
    ] },
    { id: 'sound', title: txt('Sound and controls'), tab: txt('Sound & Pad'), file: 'controls', fields: [
      { id: 'volume', label: txt('Master volume'), type: 'range', key: 'audio.volume', defaults: { 'audio.volume': '1.0' }, min: 0, max: 2, unit: txt('%') },
      { id: 'haptic_strength', label: txt('Rumble strength'), type: 'number', key: 'pad.haptic_strength', defaults: { 'pad.haptic_strength': '-1' }, min: -1, max: 100 },
      { id: 'profile_note', label: txt('Controller preset name'), type: 'text', key: 'pad.preset_name', defaults: { 'pad.preset_name': '' } },
    ] },
  ],
};
// controls.ini is the game's: it is there once the game ran (ready and update)
const controlsExist = () => state === 'ready';
const settings = () => ({
  description: DESCRIPTION,
  files: {
    game: { path: PATHS.config, exists: true, values: { ...values.game } },
    controls: { path: PATHS.controls, exists: controlsExist(), values: controlsExist() ? { ...values.controls } : {} },
  },
  busy: running || (!!job && ['download', 'unpack'].includes(job.state)) || prepare?.state === 'running',
});

async function download() {
  if ((job && ['download', 'unpack'].includes(job.state)) || prepare?.state === 'running') throw 'Crest is busy downloading or setting up. Let it finish first.';
  stop = false;
  (async () => {
    const total = LATEST.size;
    for (let i = 0; i <= 30; i++) {
      if (stop) { job = null; emit('crest-progress', { state: 'cancelled' }); return; }
      job = { state: 'download', done: Math.round(total * i / 30), total, pct: 90 * i / 30 };
      emit('crest-progress', job);
      await sleep(120);
    }
    job = { state: 'unpack', pct: 90 };
    emit('crest-progress', job);
    await sleep(700);
    job = null;
    installed = { tag: LATEST.tag };
    state = 'setup';   // the new release asks for Set up again
    emit('crest-progress', { state: 'done', pct: 100 });
  })();
  return null;
}

async function runPrepare(from = 0) {
  stop = false;
  for (let pct = from; pct <= 100; pct += 4) {
    if (stop) { prepare = null; emit('crest-prepare', { state: 'cancelled', pct: null, message: '', kind: null }); return; }
    prepare = { state: 'running', pct, message: pct < 50 ? 'Recompiling the game code' : 'Translating the shaders', kind: null };
    emit('crest-prepare', prepare);
    await sleep(250);
  }
  prepare = null;
  state = 'ready';
  emit('crest-prepare', { state: 'done', pct: 100, message: 'Ready to play', kind: null });
}

/** Crest's command `cmd`, or undefined when it is none of Crest's. */
export function crestMock(cmd, args) {
  switch (cmd) {
    case 'crest_status': {
      if ((scenario === 'crash' || scenario === 'crash-cpu') && !crashSent) {
        crashSent = true;
        sleep(30).then(() => emit('crest-game', scenario === 'crash-cpu'
          ? { state: 'exited', code: 4, message: 'This build uses AVX2 instructions that this processor does not support.', setup: true }
          : { state: 'exited', code: -1073741819, message: 'Graphics device was lost during battle map draw.', setup: false }));
      }
      return structuredClone(status());
    }
    case 'crest_download': return download();
    case 'crest_cancel': stop = true; return null;
    case 'crest_set_dump': dump = args.path; hostError = null; state = /bad/i.test(args.path) ? 'no_game' : 'setup'; return null;
    case 'crest_prepare':
      if (!dump) throw 'Choose your game files for Crest first.';
      prepare = null;
      runPrepare();
      return null;
    case 'crest_play':
      if (state !== 'ready') throw 'Crest is not set up yet. Set it up first.';
      running = true; emit('crest-game', { state: 'running' });
      sleep(2500).then(() => { running = false; emit('crest-game', { state: 'exited', code: 0, message: null, setup: false }); });
      return null;
    case 'crest_open_dir': return null;
    case 'crest_settings':
      if (!installed) throw 'Crest is not installed yet.';
      return structuredClone(settings());
    case 'crest_write_settings': {
      const file = args.file;
      if (file === 'controls' && !controlsExist()) throw 'controls.ini is made by Crest at its first start. Play once, then change these.';
      for (const e of args.edits) values[file][e.key.toLowerCase()] = e.value;
      return structuredClone(settings());
    }
    default: return undefined;
  }
}

if (scenario === 'preparing' && !params.has('freeze')) sleep(400).then(() => runPrepare(42));
