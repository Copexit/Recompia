// Every row of src/settings-schema.js claimed by exactly one page in the Marquee launcher, plus the 5 groups and
// cross-group search model for Recompia's Settings page. Pure module (no DOM, no Tauri): scripts/test-settings-coverage.mjs runs it.
import { t } from './i18n.js';
import { matchesQuery, synonymsFor, tokenize } from './find-model.js';
import { NATIVE_MODS, SECTIONS, isVisible } from './settings-schema.js';

/** The 5 groups of Recompia's Settings tab, referencing exact row ids from settings-schema.js. */
export const SETTINGS_GROUPS = [
  {
    id: 'display',
    label: t('Display'),
    subgroups: [
      { title: t('Picture'), rows: ['window_mode', 'window_size', 'render_scale', 'aspect', 'keep_aspect'] },
      { title: t('Frame rate'), rows: ['fps_limit', 'vsync', 'fps_show', 'compile_note'] },
    ],
  },
  {
    id: 'graphics',
    label: t('Graphics'),
    subgroups: [
      { title: t('Quality'), rows: ['quality_preset'] },
      { title: t('Upscaling'), rows: ['upscale_mode', 'upscale_quality', 'skip_game_fxaa', 'skip_game_fxaa_note', 'dlss_file'] },
      { title: t('Performance'), rows: ['uniform_snapshot', 'pool_residency', 'pool_residency_note'] },
      { title: '', rows: ['f1_graphics'] },
    ],
  },
  {
    id: 'audio',
    label: t('Audio'),
    subgroups: [
      { title: '', rows: ['volume', 'mute_unfocused'] },
    ],
  },
  {
    id: 'controls',
    label: t('Controls'),
    subgroups: [
      { title: t('Mouse'), rows: ['sensitivity', 'invert_x', 'invert_y'] },
      { title: t('Buttons'), rows: ['prompt_style', 'prompt_preview', 'f1_bindings'] },
      { title: t('Controller'), rows: ['pad_controller'] },
    ],
  },
  {
    id: 'files',
    label: t('Files'),
    subgroups: [
      { title: t('Game files'), rows: ['game_files', 'game_dir', 'romfs_mod', 'romfs_mod_note', 'setup_again', 'setup_log', 'bug_report_logs'] },
      { title: t('Shader files'), rows: ['shader_storage', 'shader_storage_note'] },
      { title: t('Troubleshooting'), rows: ['repair', 'without_mods', 'repair_undo'] },
      { title: t('Language'), rows: ['game_language', 'game_language_note'] },
      {
        title: t('Game clock'),
        rows: [
          'online_events', 'online_events_note',
          'event_copycat', 'event_hoppip', 'event_bulbasaur', 'event_sableye',
          'game_clock', 'game_clock_note',
        ],
      },
    ],
  },
];

const RECOMPIA_SETTINGS_ROWS = SETTINGS_GROUPS.flatMap((g) => g.subgroups.flatMap((sg) => sg.rows));
const BUILT_IN_ROWS = [
  'gameplay_native_mods',
  ...NATIVE_MODS.groups.flatMap((g) => g.rows.map((r) => r.id)),
];

/**
 * Ownership of every schema row id in settings-schema.js. Every row id appears in exactly one place:
 * - recompia-settings: Recompia > Settings (Display, Graphics, Audio, Controls, Files)
 * - recompia-mods:     Recompia > Mods > Built in (also surfaced in Settings search)
 * - recompia-saves:    Recompia > Saves (profiles, save folder, backups, import)
 * - recompia-versions: Recompia > Overview > Versions (update channel & builds)
 * - launcher-settings: Launcher settings (General, Account, Steam, About)
 * - pictures:          Settings > Pictures (replaces SteamGridDB background picker & key)
 * - cut:               Cut by owner (old colour themes and theme packs)
 */
export const SETTINGS_PLACES = {
  'recompia-settings': RECOMPIA_SETTINGS_ROWS,
  'recompia-mods': BUILT_IN_ROWS,
  'recompia-saves': [
    'profiles_note', 'profile_new', 'save_dir',
    'backup_note', 'backup_minutes', 'backup_keep', 'backup_state', 'backup_detail',
    'import_folder', 'import_result',
  ],
  'recompia-versions': [
    'version_pick', 'version_note', 'testing_help',
  ],
  'launcher-settings': [
    'language', 'minimize_on_play', 'discord_presence', 'updates',
    'online_presence', 'online_name', 'online_note', 'online_where', 'online_id',
    'cloud_islands', 'cloud_islands_note',
    'steam_note', 'steam_launcher', 'steam_game', 'steam_running',
    'version', 'licence', 'built_with', 'repo', 'command_line', 'licences', 'privacy',
    'community', 'zonith_art_credit', 'crest_art_credit', 'bug', 'legal',
  ],
  pictures: [
    'griddb_note', 'look_art', 'griddb_key',
  ],
  cut: [
    'themes_note', 'theme_pick', 'theme_add', 'theme_packs', 'theme_errors', 'theme_folder', 'meadow-credit',
  ],
};

/** Map of every schema row id -> schema row object from SECTIONS. */
function schemaRowMap() {
  const map = new Map();
  for (const sec of SECTIONS) {
    for (const grp of sec.groups) {
      for (const r of grp.rows) {
        if (r.id) map.set(r.id, r);
      }
    }
  }
  return map;
}

const ROW_MAP = schemaRowMap();

/** Resolved Recompia Settings groups with live schema row objects. */
export function recompiaGroups() {
  return SETTINGS_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    subgroups: g.subgroups.map((sg) => ({
      title: sg.title,
      rows: sg.rows.map((id) => {
        const row = ROW_MAP.get(id);
        if (!row) throw new Error(`settings-places: unknown schema row id "${id}"`);
        return row;
      }),
    })),
  }));
}

const RESOLVED_GROUPS = recompiaGroups();

/** Built-in extras (Mods > Built in) paired with their descriptive notes for Settings search. */
function builtInExtraRows() {
  const rows = NATIVE_MODS.groups.flatMap((g) => g.rows);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.type === 'note') continue;
    const notes = [];
    for (let j = i + 1; j < rows.length && rows[j].type === 'note'; j++) {
      notes.push(rows[j]);
    }
    out.push({ row: r, notes });
  }
  return out;
}

const EXTRAS = builtInExtraRows();

/** Saves tab rows surfaced as direct links in Recompia Settings search (E23). */
function savesSearchRows() {
  const rowText = (id) => {
    const r = ROW_MAP.get(id);
    return r?.label || '';
  };
  const noteOf = (id, env) => noteTextOf(ROW_MAP.get(id), env);
  return [
    {
      id: 'backup_minutes',
      section: 'backups',
      label: rowText('backup_minutes') || t('Back up automatically'),
      keywords: (env) => `${t('Saves')} ${t('Backups')} ${t('Back up now')} ${t('Restore')} ${t('Backups to keep')} ${noteOf('backup_note', env)}`,
      detail: () => t('Automatic backups, Back up now, and Restore under Saves'),
    },
    {
      id: 'backup_keep',
      section: 'backups',
      label: rowText('backup_keep') || t('Backups to keep'),
      keywords: (env) => `${t('Saves')} ${t('Backups')} ${noteOf('backup_note', env)}`,
      detail: () => t('Number of automatic backups kept under Saves'),
    },
    {
      id: 'save_dir',
      section: 'folder',
      label: rowText('save_dir') || t('Save folder'),
      keywords: () => `${t('Saves')} ${t('Save folder')} ${t('Choose the save folder')}`,
      detail: () => t('Choose or open the save folder under Saves'),
    },
    {
      id: 'profile_new',
      section: 'profiles',
      label: t('Profiles'),
      keywords: (env) => `${t('Saves')} ${t('New profile')} ${t('Profile')} ${t('Save Editor')} ${noteOf('profiles_note', env)}`,
      detail: () => t('Switch, add, rename, or remove profiles under Saves'),
    },
    {
      id: 'import_folder',
      section: 'import',
      label: t('Import a save'),
      keywords: () => `${t('Saves')} ${t('Import a save')} ${t('From a folder')} Eden Ryujinx`,
      detail: () => t('Import a save from another folder or emulator under Saves'),
    },
  ];
}

const SAVES_LINKS = savesSearchRows();

/** Built-in extras with their paired note rows (shared with Recompia's Find anything entries). */
export const builtInExtras = () => EXTRAS;

/** Saves tab links (shared with Recompia's Find anything entries). */
export const savesLinks = () => SAVES_LINKS;

/** Returns the claiming page id for a schema row id, or null if unclaimed. */
export function placeOf(rowId) {
  for (const [place, ids] of Object.entries(SETTINGS_PLACES)) {
    if (ids.includes(rowId)) return place;
  }
  return null;
}

/** Returns the Recompia Settings group id ('display'..'files') containing `rowId`, or null. */
export function groupOfRow(rowId) {
  for (const g of SETTINGS_GROUPS) {
    if (g.subgroups.some((sg) => sg.rows.includes(rowId))) return g.id;
  }
  return null;
}

function noteTextOf(row, env) {
  if (!row || row.type !== 'note' || typeof row.note !== 'function') return '';
  try {
    return String(row.note(env)?.text ?? '');
  } catch {
    return '';
  }
}

function valueTextOf(row, env) {
  if (!row || row.type !== 'info') return '';
  try {
    return String(typeof row.value === 'function' ? row.value(env) ?? '' : row.value ?? '');
  } catch {
    return '';
  }
}

function optionLabelsOf(row) {
  if (!Array.isArray(row?.options)) return [];
  return row.options.map((o) => (typeof o === 'object' ? o?.label : String(o ?? ''))).filter(Boolean);
}

function matchesAll(haystacks, tokens) {
  return matchesQuery(tokens, Array.isArray(haystacks) ? haystacks : [haystacks]);
}

/**
 * Searches all 5 Recompia Settings groups, built-in extras, and Saves rows by label, note text, and group/subgroup name.
 * Shares Find anything's matching (shown language + English, accent- and word-order-tolerant).
 * Returns { groups: [{ id, label, subgroups: [{ title, rows }] }], extras: [{ id, label, badge, noteText }], saves: [{ id, section, label, detail }] }.
 */
export function searchSettings(query, values, env) {
  const tokens = tokenize(query);
  if (!tokens.length) return { groups: [], extras: [], saves: [] };

  const groups = [];
  for (const g of RESOLVED_GROUPS) {
    const matchedSubgroups = [];
    for (const sg of g.subgroups) {
      const visible = sg.rows.filter((r) => isVisible(r, values, env));
      if (!visible.length) continue;

      const groupParts = [g.label, sg.title].filter(Boolean);
      const groupHit = matchesAll(groupParts, tokens);

      // Pair each non-note row with immediately following note rows so searching by note text surfaces its setting.
      const matched = [];
      for (let i = 0; i < visible.length; i++) {
        const r = visible[i];
        if (r.type === 'note') {
          // Standalone note (no preceding non-note row already pulled it in)
          if (matched.includes(r)) continue;
          const parts = [...groupParts, noteTextOf(r, env)];
          if (groupHit || matchesAll(parts, tokens)) matched.push(r);
          continue;
        }
        const attachedNotes = [];
        for (let j = i + 1; j < visible.length && visible[j].type === 'note'; j++) {
          attachedNotes.push(visible[j]);
        }
        const parts = [
          ...groupParts,
          r.label || '',
          r.badge || '',
          valueTextOf(r, env),
          ...optionLabelsOf(r),
          synonymsFor(r.id),
          ...attachedNotes.map((n) => noteTextOf(n, env)),
        ];
        if (groupHit || matchesAll(parts, tokens)) {
          matched.push(r, ...attachedNotes);
        }
      }

      if (matched.length) {
        matchedSubgroups.push({ title: sg.title, rows: matched });
      }
    }
    if (matchedSubgroups.length) {
      groups.push({ id: g.id, label: g.label, subgroups: matchedSubgroups });
    }
  }

  const extraGroupParts = [t('Mods'), t('Built in'), t('Gameplay'), t('Native mods')];
  const extras = [];
  for (const { row, notes } of EXTRAS) {
    const noteText = notes.map((n) => noteTextOf(n, env)).filter(Boolean).join(' ');
    const parts = [...extraGroupParts, row.label || '', row.badge || '', ...notes.map((n) => noteTextOf(n, env))];
    if (matchesAll(parts, tokens)) {
      extras.push({ id: row.id, label: row.label, badge: row.badge || '', noteText });
    }
  }

  const saves = [];
  for (const item of SAVES_LINKS) {
    const detail = item.detail(env);
    const parts = [item.label, detail, item.keywords(env)];
    if (matchesAll(parts, tokens)) {
      saves.push({ id: item.id, section: item.section, label: item.label, detail });
    }
  }

  return { groups, extras, saves };
}
