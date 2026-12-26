// Tests of the notices read from NOTICES.md (src/remote-notices-model.js). Run: node scripts/test-remote-notices.mjs
import assert from 'node:assert/strict';
import { noticeKey, parseNotices, placesOf, visibleNotices } from '../src/remote-notices-model.js';

const parse = (md) => {
  const { notices, problems } = parseNotices(md);
  assert.deepEqual(problems, []);
  return notices;
};
const show = (md, opts = {}) => visibleNotices(parse(md), { places: ['co-op', 'recompia', 'everywhere'], version: '0.27.0', today: '2027-01-05', ...opts });
const titles = (...args) => show(...args).map((n) => n.title);
const BETA = 'Co-op is still in beta.';

// without a file, and with an empty one: the built-in co-op notice, only there
assert.deepEqual(titles(''), [BETA]);
assert.deepEqual(titles('# Launcher notices\n'), [BETA]);
assert.deepEqual(titles('', { places: ['solo', 'everywhere'] }), []);

// the file replaces it, or takes it away
assert.deepEqual(titles('## New words\n- id: coop-beta\n- where: co-op\n\nText'), ['New words']);
assert.deepEqual(titles('## x\n- id: coop-beta\n- where: co-op\n- show: no\n'), []);

// a phone's typing: no dashes, capitals, no space after the colon, Windows line ends, a comment, an empty line before the options
const n = parse('<!--\n## not this\n-->\r\n## Down ##\r\n\r\nWhere:Coop, Zonith\r\nKind: Important\r\nClose: No\r\nbuttons: logs, discord\r\n\r\nFirst: a line.\r\n\r\n- where: a list in the text\r\n')[0];
assert.deepEqual([n.title, n.where, n.kind, n.close, n.buttons], ['Down', ['co-op', 'zonith'], 'important', false, ['logs', 'discord']]);
assert.equal(n.body, 'First: a line.\n\n- where: a list in the text');

// mistakes are named and leave out that notice only
const bad = parseNotices('## A\n- where: mars\n\n## B\n- wher: solo\n\n## C\n- where: solo\n- until: 2027-02-31\n- versions: new\n- kind: loud\n- close: maybe\n- buttons: x\n\n### xx\nHi\n\n## D\n- where: solo\n');
assert.deepEqual(bad.notices.map((x) => x.title), ['D']);
assert.equal(bad.problems.filter((p) => p.startsWith('C:')).length, 6);
assert.ok(bad.problems.some((p) => p.startsWith('A: where: "mars"')) && bad.problems.some((p) => p.startsWith('B: "wher"')));
for (const junk of [null, undefined, '## ', '##', '<!--', '\u0000', '## x\n- versions: <', '### de\n']) assert.doesNotThrow(() => parseNotices(junk));

// versions and days
const v = (range, version) => titles(`## V\n- where: recompia\n- versions: ${range}\n`, { version }).includes('V');
assert.deepEqual([v('<0.27.1', '0.27.0'), v('<0.27.1', '0.27.1'), v('>=0.27.0 <0.28.0', '0.27.4'), v('>=0.27.0 <0.28.0', '0.28.0'), v('0.27.0', '0.27.0'), v('0.27.0', '0.27.1'), v('<=0.27.0', ''), v('<0.27.0', '0.27.0-beta.3')],
  [true, false, true, false, true, false, false, true]);
const d = (today) => titles('## D\n- where: recompia\n- from: 2027-01-05\n- until: 2027-01-08\n', { today }).includes('D');
assert.deepEqual(['2027-01-04', '2027-01-05', '2027-01-08', '2027-01-09'].map(d), [false, true, true, false]);

// the most important first; languages; closing lasts until the text changes
const two = '## Info\n- where: everywhere\n\nHello\n\n### pt-br\ntitle: Aviso\n\nOlá\n\n### de\nHallo\n\n## Red\n- where: everywhere\n- kind: important\n';
assert.deepEqual(titles(two), ['Red', BETA, 'Info']);
const inLang = (language) => { const x = show(two, { language }).at(-1); return [x.title, x.body]; };
assert.deepEqual([inLang('pt-BR'), inLang('de'), inLang('fr')], [['Aviso', 'Olá'], ['Info', 'Hallo'], ['Info', 'Hello']]);
const closed = parse(two).map(noticeKey);
assert.deepEqual(titles(two, { closed }), [BETA]);
assert.deepEqual(titles(two.replace('Hello', 'Hello again'), { closed }), [BETA, 'Info']);

// places
const game = (gameId, more = {}, mode = null) => placesOf({ view: 'game', gameId, tab: 'overview', ...more }, mode);
assert.deepEqual(game('recompia', {}, 'coop'), ['everywhere', 'recompia', 'co-op']);
assert.deepEqual(game('recompia', {}, 'solo'), ['everywhere', 'recompia', 'solo']);
assert.deepEqual(game('zonith'), ['everywhere', 'zonith']);
assert.deepEqual(game('recompia', { tab: 'mods' }, 'solo'), []);
assert.deepEqual(game('recompia', { subpage: { id: 'link-play' } }, 'coop'), ['link play']);
assert.deepEqual(game('recompia', { subpage: { id: 'world-new' } }, 'coop'), []);
assert.deepEqual(placesOf({ view: 'library' }), ['everywhere', 'games']);
assert.deepEqual(placesOf({ view: 'launcher' }), []);
console.log('remote notices ok');
