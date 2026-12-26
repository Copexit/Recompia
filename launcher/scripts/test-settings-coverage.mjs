// Proves every row id in src/settings-schema.js is claimed by exactly one page in src/settings-places.js,
// every saved field (FIELDS) belongs to a live page (never cut), every row claimed by Recompia Settings is
// present in its 5 groups, and cross-group search finds rows + built-in extras by label, note and group name.
// Run: node scripts/test-settings-coverage.mjs   (exit 1 on any failure)
import { FIELDS, NATIVE_MODS, SECTIONS, makeSource, readAll } from '../src/settings-schema.js';
import {
  SETTINGS_GROUPS,
  SETTINGS_PLACES,
  groupOfRow,
  placeOf,
  recompiaGroups,
  searchSettings,
} from '../src/settings-places.js';

let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.log(`FAIL ${what}`);
    bad++;
  }
};

// 1. Collect every row id from SECTIONS (settings-schema.js)
const schemaIds = [];
const schemaSet = new Set();
for (const sec of SECTIONS) {
  for (const grp of sec.groups) {
    for (const r of grp.rows) {
      if (!r.id) continue;
      check(!schemaSet.has(r.id), `duplicate row id in settings-schema.js: ${r.id}`);
      schemaSet.add(r.id);
      schemaIds.push(r.id);
    }
  }
}

// 2. Collect every claim in SETTINGS_PLACES and verify uniqueness + no stale ids
const claims = new Map();
for (const [place, ids] of Object.entries(SETTINGS_PLACES)) {
  for (const id of ids) {
    if (claims.has(id)) {
      check(false, `row "${id}" claimed by both "${claims.get(id)}" and "${place}"`);
    } else {
      claims.set(id, place);
    }
    check(schemaSet.has(id), `SETTINGS_PLACES["${place}"] claims unknown row "${id}"`);
  }
}

// 3. Every schema row id must be claimed by exactly one place
for (const id of schemaIds) {
  check(claims.has(id), `schema row "${id}" is not claimed by any page in src/settings-places.js`);
}

// 4. Every real saved field (FIELDS) must belong to a live page (never 'cut')
for (const id of Object.keys(FIELDS)) {
  const place = placeOf(id);
  check(!!place && place !== 'cut', `saved field "${id}" is claimed by "${place}" (must be a live page)`);
}

// 5. Recompia Settings has the 5 groups and resolves every row it claims
check(
  SETTINGS_GROUPS.map((g) => g.id).join(',') === 'display,graphics,audio,controls,files',
  'SETTINGS_GROUPS must be display,graphics,audio,controls,files',
);
const resolved = recompiaGroups();
const resolvedIds = new Set(resolved.flatMap((g) => g.subgroups.flatMap((sg) => sg.rows.map((r) => r.id))));
for (const id of SETTINGS_PLACES['recompia-settings']) {
  check(resolvedIds.has(id), `recompia-settings row "${id}" is missing from recompiaGroups()`);
  check(!!groupOfRow(id), `groupOfRow("${id}") returned null`);
}

// 6. Every built-in extra in NATIVE_MODS is claimed by recompia-mods
for (const r of NATIVE_MODS.groups.flatMap((g) => g.rows)) {
  check(placeOf(r.id) === 'recompia-mods', `built-in extra "${r.id}" must be claimed by recompia-mods`);
}

// 7. Search finds rows across all 5 groups by label, note and group name, plus built-in extras
const src = makeSource(
  {
    pkp: { 'pkp.online_events': '0', 'time.event_preset': 'off', 'time.clock_offset': '0' },
    controls: { 'display.window_mode': 'windowed', 'upscale.mode': 'dlss' },
    controls_exists: true,
  },
  { dump_dir: 'D:/Dumps/Game', game_dir: '' },
);
const values = readAll(src);
const env = {
  managed: false,
  dlssCanFetch: true,
  dlssPresent: false,
  dlssBusy: false,
  gameFiles: 'D:/Dumps/Game',
  storage: { mode: 'loose', loose_bytes: 20 * 2 ** 30, free_estimate: 15 * 2 ** 30, complete: true },
  repack: null,
  repairBackup: { name: '20261108', files: ['pkp.ini'] },
};

const hitRowIds = (res) => res.groups.flatMap((g) => g.subgroups.flatMap((sg) => sg.rows.map((r) => r.id)));

// By label across groups
check(hitRowIds(searchSettings('VSync', values, env)).includes('vsync'), 'search by label: VSync');
check(hitRowIds(searchSettings('Upscaler', values, env)).includes('upscale_mode'), 'search by label: Upscaler');
check(hitRowIds(searchSettings('Volume', values, env)).includes('volume'), 'search by label: Volume');
check(hitRowIds(searchSettings('Button icons', values, env)).includes('prompt_style'), 'search by label: Button icons');
check(hitRowIds(searchSettings('Game language', values, env)).includes('game_language'), 'search by label: Game language');

// By note text (surfaces the setting itself + its note)
check(hitRowIds(searchSettings('resizable BAR', values, env)).includes('pool_residency'), 'search by note: resizable BAR -> pool_residency');
check(hitRowIds(searchSettings('FXAA', values, env)).includes('skip_game_fxaa'), 'search by note: FXAA -> skip_game_fxaa');
check(hitRowIds(searchSettings('LD_C0_R.BIN', values, env)).includes('romfs_mod'), 'search by note: romfs note -> romfs_mod');

// By group and subgroup name
check(hitRowIds(searchSettings('Audio', values, env)).includes('mute_unfocused'), 'search by group name: Audio');
check(hitRowIds(searchSettings('Frame rate', values, env)).includes('fps_limit'), 'search by subgroup name: Frame rate');
check(hitRowIds(searchSettings('Game clock', values, env)).includes('game_clock'), 'search by subgroup name: Game clock');

// Built-in extras by label, note and group name
check(searchSettings('Camera aim', values, env).extras.some((e) => e.id === 'camera_aim'), 'search built-in extra by label: camera_aim');
check(searchSettings('360 slots', values, env).extras.some((e) => e.id === 'big_box_tabs'), 'search built-in extra by note: big_box_tabs');
check(searchSettings('Built in', values, env).extras.length >= 5, 'search built-in extras by group name');

// Saves rows surfaced in Settings search (E23)
check(searchSettings('backup', values, env).saves.some((s) => s.id === 'backup_minutes' && s.section === 'backups'), 'E23: search "backup" finds Saves backup rows');
check(searchSettings('save folder', values, env).saves.some((s) => s.id === 'save_dir' && s.section === 'folder'), 'E23: search "save folder" finds Saves folder row');

console.log(bad ? `${bad} failed` : `settings coverage: ${schemaIds.length} schema rows across ${Object.keys(SETTINGS_PLACES).length} places ok`);
process.exit(bad ? 1 : 0);
