// Several game packages, the out-of-memory stop, the close question while a backup is made, and co-op status away from its pages.
// Run: node scripts/test-beta2-fixes.mjs   (from launcher/)
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(`data:text/javascript,${encodeURIComponent(`
const ASSET = /\\.(css|png|webp|svg|jpe?g|gif|ico|woff2?)(\\?.*)?$/i;
export async function resolve(s, c, next) { return ASSET.test(s) ? { url: 'stub-asset:///' + encodeURIComponent(s), shortCircuit: true } : next(s, c); }
export async function load(u, c, next) { return u.startsWith('stub-asset:///') ? { format: 'module', shortCircuit: true, source: 'export default "";' } : next(u, c); }`)}`);

// the few DOM calls toast() makes
const toasts = [];
const el = () => ({
  style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, children: [], isConnected: true,
  set innerHTML(v) { toasts.push(String(v)); }, get innerHTML() { return ''; }, set textContent(v) { toasts.push(String(v)); }, get textContent() { return ''; },
  append() {}, appendChild() {}, prepend() {}, remove() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
  querySelector: () => el(), querySelectorAll: () => [], insertAdjacentHTML(_, v) { toasts.push(String(v)); },
});
const memory = new Map();
globalThis.localStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, String(v)), removeItem: (k) => memory.delete(k) };
globalThis.window = globalThis;
globalThis.document = { ...el(), getElementById: () => el(), createElement: () => el(), body: el(), documentElement: el(), activeElement: null };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const invoked = [];
let packages = [];
let bestError = '';
let serverStatus = {};
const report = (path) => ({
  path, exists: true, errors: ['none'], candidates: [], chosen: path.includes('nup_dump') ? { kind: 'base', path } : null, aoc: [], aoc_dir: '', build: '',
  packages: path.includes('nup_dump') ? [] : packages,
});
globalThis.__TAURI_INTERNALS__ = {
  transformCallback: () => 0,
  invoke: async (cmd, args = {}) => {
    invoked.push({ cmd, args });
    switch (cmd) {
      case 'get_config': return { world_servers: [] };
      case 'validate_dump': return report(args.path);
      case 'best_package':
        if (bestError) throw bestError;
        return args.paths.find((p) => p.includes('3.0.0'));
      case 'import_package': return 'C:/Game/nup_dump';
      case 'import_dlc': return ['0400A3A01EE4D001'];
      case 'world_server_worlds': return [{ name: 'Demo', path: 'C:/Worlds/Demo', has_save: true, game: '3.0.0' }];
      case 'world_server_game': return '3.0.0';
      case 'coop_setup': return { state: 'ready', error: '' };
      case 'profiles_list': return { active: 'default', profiles: [{ id: 'default', name: 'Player' }] };
      case 'world_server_status': return { ...serverStatus };
      case 'world_server_v2_saves': return [];
      case 'app_state': case 'get_state': return null;
      default: return null;
    }
  },
};
const calls = (cmd) => invoked.filter((x) => x.cmd === cmd).map((x) => x.args);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { store } = await import('../src/store.js');
store.refresh = async () => {};
store.refreshNotices = async () => {};
const { getFlow, takePath, takePaths } = await import('../src/pages/setup-flow.js');
const { planRecovery } = await import('../src/recover-model.js');
const { closePrompt } = await import('../src/close-guard.js');
const { createActivityTracker, deriveRunningTasks } = await import('../src/activity-model.js');
const { coopGameRunning, coopStore } = await import('../src/pages/world-state.js');
const { recompia } = await import('../src/games/recompia.js');

// 1. Two dropped packages and a DLC file: the newest game is unpacked, the DLC after it
await takePaths(['C:/Games/Pokopia (2.0.1a).nup', 'C:/Games/Pokopia (3.0.0).nup', 'C:/Games/dlc.nsp']);
assert.deepEqual(calls('import_package'), [{ path: 'C:/Games/Pokopia (3.0.0).nup' }]);
assert.deepEqual(calls('import_dlc'), [{ path: 'C:/Games/dlc.nsp' }]);
assert.deepEqual(calls('save_dump'), [{ path: 'C:/Game/nup_dump' }]);
assert.ok(toasts.some((x) => x.includes('Using Pokopia (3.0.0).nup')), 'says which file it uses');

// 2. A folder with packages in it works like the packages themselves
invoked.length = 0;
packages = ['C:/Games/Pokopia (2.0.1a).nup', 'C:/Games/Pokopia (3.0.0).nup'];
await takePath('C:/Games');
assert.deepEqual(calls('import_package'), [{ path: 'C:/Games/Pokopia (3.0.0).nup' }]);
assert.equal(getFlow().error, null);
assert.equal(getFlow().checking, null);

// 3. None of them fits: the reason is shown and nothing is unpacked
invoked.length = 0;
bestError = 'None of these packages holds a game version this launcher supports.';
await takePath('C:/Games');
assert.equal(calls('import_package').length, 0);
assert.ok(getFlow().error.includes('None of these packages'));
assert.equal(getFlow().checking, null);

// 4. Out of memory: Start again stays the main button however often it happened
const entry = { crashes: 3, tried: ['retry', 'without-mods'] };
assert.equal(planRecovery({ entry, hasMods: true, canSafeGraphics: true, cause: 'memory' }).main.id, 'retry');
assert.equal(planRecovery({ entry, hasMods: true, canSafeGraphics: true }).main.id, 'safe-graphics');
{
  const tracker = createActivityTracker();
  tracker.observe({ game: { state: 'running', message: 'pkp.exe started' } });
  tracker.observe({ game: { state: 'exited', crashed: true, code: 6, cause: 'memory', message: 'x', files: [] } });
  assert.equal(tracker.items[0].title, 'Not enough memory to start the game');
}

// 5. The close question while only the backup is left
assert.ok(closePrompt(['game'], { finishing: true }).lines[0].includes('closes by itself'));
assert.ok(closePrompt(['game'], { finishing: false }).lines[0].includes('The game keeps running'));
assert.ok(closePrompt(['game', 'editor'], { finishing: true }).lines.length === 2, 'other work is still named');

// 6. A co-op game started away from the co-op pages is followed until it ends
serverStatus = { running: false, clientExits: [], runningClients: ['default'], logTail: [] };
await coopStore.reload();
store.patch({ app: { version: '1', readiness: { kind: 'ready' } }, game: { state: 'idle' } }, 'app');
assert.equal(coopGameRunning(store.state.coop), true);
assert.equal(recompia.primary(store.state, 'coop').label, 'Running');
assert.equal(recompia.primary(store.state, 'coop').disabled, true);
await coopStore.joinLocal();
serverStatus = { running: true, ready: true, saveFails: true, worldDir: 'C:/Worlds/Demo', clientExits: [], runningClients: [], logTail: [] };
await wait(1700);
assert.equal(recompia.primary(store.state, 'coop').label, 'Join world');
assert.ok(toasts.some((x) => x.includes('The world is not being saved.')), 'the save alarm is heard on every page');

// 7. A hosted world is listed under Running, with Stop
const task = deriveRunningTasks(store.state).find((x) => x.id === 'recompia:world');
assert.equal(task.cancel.id, 'stop-world');
assert.equal(task.detail, 'The world is not being saved.');
assert.equal(deriveRunningTasks({ coop: { status: { running: false } } }).length, 0);

console.log('beta 2 fixes: ok');
process.exit(0);
