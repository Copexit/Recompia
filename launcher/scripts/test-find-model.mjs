// Unit tests for src/find-model.js (normalization, accent & word-order tolerance, bilingual matching,
// ranking, recent places, shell index, and 12-game performance).
// Run: node scripts/test-find-model.mjs   (from launcher/)
import assert from 'node:assert/strict';
import {
  buildFindEntries,
  emptyStateGroups,
  englishFor,
  matchesQuery,
  normalizeText,
  recordRecent,
  searchEntries,
  tokenize,
} from '../src/find-model.js';

// 1. Normalization & accent folding
assert.equal(normalizeText('Écran — Auflösung / Größe'), 'ecran auflosung grosse');
assert.equal(normalizeText('  FPS_Limit-60  '), 'fps limit 60');
assert.deepEqual(tokenize('Frame-rate, limit!'), ['frame', 'rate', 'limit']);

// 2. Reverse English catalog lookup for German & Japanese
assert.equal(englishFor('Einstellungen', 'de'), 'Settings');
assert.equal(englishFor('Einstellungen', 'en'), '');
assert.ok(englishFor('設定', 'ja').includes('Settings'));

// 3. Bilingual matching via matchesQuery
assert.equal(matchesQuery('settings', ['Einstellungen'], 'de'), true);
assert.equal(matchesQuery('einstell', ['Einstellungen'], 'de'), true);
assert.equal(matchesQuery('settings', ['設定'], 'ja'), true);
assert.equal(matchesQuery('設定', ['設定'], 'ja'), true);
assert.equal(matchesQuery('limit fps', ['FPS limit'], 'en'), true);
assert.equal(matchesQuery('ecran', ['Écran'], 'fr'), true);

// 4. Ranking: exact > prefix > word-start > substring > keyword, word-order tolerant, accent tolerant
const entries = [
  { id: 'k1', kind: 'setting', title: 'Other thing', enTitle: 'Other thing', subtitle: 'Files', keywords: 'fps limit notes' },
  { id: 's1', kind: 'setting', title: 'Frame rate limit', enTitle: 'Frame rate limit', subtitle: 'Display', keywords: 'fps cap' },
  { id: 's2', kind: 'setting', title: 'FPS counter', enTitle: 'FPS counter', subtitle: 'Display', keywords: 'show fps' },
  { id: 'g1', kind: 'game', title: 'Recompia', enTitle: 'Recompia', subtitle: 'Life sim', keywords: '' },
  { id: 'a1', kind: 'action', title: 'Open mods folder', enTitle: 'Open mods folder', subtitle: 'Action', harmless: true, keywords: 'directory' },
  { id: 'de1', kind: 'setting', title: 'Fenstergröße', enTitle: 'Window size', subtitle: 'Anzeige', keywords: 'resolution' },
  { id: 'ja1', kind: 'setting', title: 'ウィンドウサイズ', enTitle: 'Window size', subtitle: '表示', keywords: 'resolution' },
];

// Word order tolerance
const byOrder = searchEntries(entries, 'limit frame');
assert.equal(byOrder[0].id, 's1', 'word-order tolerant match should rank Frame rate limit first');

const byModsOrder = searchEntries(entries, 'folder mods');
assert.equal(byModsOrder[0].id, 'a1', 'reversed words should find Open mods folder');

// Exact / prefix beats keyword
const byFps = searchEntries(entries, 'fps');
assert.equal(byFps[0].id, 's2', 'FPS counter title prefix should outrank keyword match');

// Accent-insensitive German query
const byDeAccent = searchEntries(entries, 'fenstergrosse', { langCode: 'de' });
assert.equal(byDeAccent[0].id, 'de1', 'fenstergrosse should match Fenstergröße');

// English query finds German and Japanese localized entries
const byEnInDe = searchEntries(entries, 'window size', { langCode: 'de' });
assert.ok(byEnInDe.some((e) => e.id === 'de1'), 'English query should match German entry');
const byEnInJa = searchEntries(entries, 'window size', { langCode: 'ja' });
assert.ok(byEnInJa.some((e) => e.id === 'ja1'), 'English query should match Japanese entry');

// 5. Recent places
let recent = [];
recent = recordRecent(recent, 'a1', 3);
recent = recordRecent(recent, 's1', 3);
recent = recordRecent(recent, 'g1', 3);
recent = recordRecent(recent, 'a1', 3); // moves to front, no duplicate
assert.deepEqual(recent, ['a1', 'g1', 's1']);
recent = recordRecent(recent, 's2', 3); // capped at 3
assert.deepEqual(recent, ['s2', 'a1', 'g1']);

const emptyGroups = emptyStateGroups(entries, ['s1', 'missing-id', 'a1']);
assert.equal(emptyGroups[0].id, 'recent');
assert.deepEqual(emptyGroups[0].items.map((x) => x.id), ['s1', 'a1']);
assert.ok(emptyGroups.some((g) => g.id === 'games'), 'empty state includes games');

// 6. Shell index stays game-agnostic & performance with 12 games
const fakeGames = Array.from({ length: 12 }, (_, i) => ({
  id: `game-${i}`,
  name: `Sample Game ${i}`,
  kind: 'Adventure',
  status: () => ({ text: 'Ready to play', tone: 'normal' }),
  findEntries: () => Array.from({ length: 30 }, (_, j) => ({
    id: `game-${i}:set:${j}`,
    kind: 'setting',
    title: `Option ${j} for Game ${i}`,
    enTitle: `Option ${j} for Game ${i}`,
    subtitle: `Sample Game ${i} · Settings`,
    keywords: `setting graphics audio display ${j}`,
    harmless: false,
    run: () => {},
  })),
}));

const bigIndex = buildFindEntries(fakeGames, {}, { shellActions: { checkUpdates: () => {}, reportProblem: () => {} } });
assert.ok(bigIndex.length >= 12 * 31, `expected >= 372 entries for 12 games, got ${bigIndex.length}`);

// Warm up + time 20 consecutive keystroke searches
searchEntries(bigIndex, 'opt');
const t0 = performance.now();
for (let i = 0; i < 20; i++) {
  const res = searchEntries(bigIndex, 'option 14 game 7');
  assert.equal(res[0].id, 'game-7:set:14');
}
const avgMs = (performance.now() - t0) / 20;
assert.ok(avgMs < 25, `12-game search should stay instant, avg was ${avgMs.toFixed(2)}ms`);

console.log(`find model tests passed (${bigIndex.length} entries, avg ${avgMs.toFixed(2)}ms/query)`);
