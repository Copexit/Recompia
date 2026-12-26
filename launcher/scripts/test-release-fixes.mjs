// The fixes made before 0.27.0: a preset says what else it changed and can be undone, a failed update says why, notifications carry the
// player's language. Run: node scripts/test-release-fixes.mjs   (from launcher/)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEdits, makeSource, presetSideEffects, readField, writeField, FIELDS } from '../src/settings-schema.js';
import { updateErrorText } from '../src/updates-model.js';
import { notifyTexts } from '../src/notify-texts.js';
import { buttonSignature } from '../src/shell/click-guard.js';
import { setupOverallPct, setupStepText } from '../src/action.js';

// a preset for a device also sets the frame rate limit and the render resolution
const src = makeSource({ pkp: {}, controls: { 'display.fps_limit': '144', 'display.render_scale': '133', 'display.quality_preset': 'high', 'display.lod_bias': '-0.5' }, controls_exists: true }, {});
assert.equal(readField(FIELDS.fps_limit, src), '144', 'the test source is read');
const note = presetSideEffects('steamdeck', src);
assert.deepEqual(note.rows, [{ id: 'render_scale', value: '75' }, { id: 'fps_limit', value: '40' }]);
const after = applyEdits(src, writeField(FIELDS.quality_preset, 'steamdeck', src));
assert.equal(readField(FIELDS.fps_limit, after), '40');
const undo = writeField({ ...FIELDS.quality_preset, write: () => note.undo, writeSame: () => true }, '', after);
const back = applyEdits(after, undo);
for (const id of ['quality_preset', 'fps_limit', 'render_scale']) assert.equal(readField(FIELDS[id], back), readField(FIELDS[id], src), `undo puts ${id} back`);
// one that leaves both alone, or sets what they already are, says nothing
assert.equal(presetSideEffects('ultra', src), null);
assert.equal(presetSideEffects('steamdeck', after), null);

// the reason comes first, in the open
assert.ok(updateErrorText('The game is running. Close it first, then update.').startsWith('The game is running. Close it first, then update. '));
assert.ok(updateErrorText('').length > 0);

// every text Rust sends as a notification is in the table the page translates
const rust = ['crest_cmds', 'gh_product_job', 'setup_job', 'update_cmds', 'zonith_cmds'].map((f) => readFileSync(new URL(`../src-tauri/src/${f}.rs`, import.meta.url), 'utf8')).join('\n');
const sent = [...rust.matchAll(/notify::task_ended\(&?app, [^,]+, "([^"]+)"/g)].map((m) => m[1]);
assert.ok(sent.length >= 9, `found ${sent.length} notifications in Rust`);
for (const text of sent) assert.ok(text in notifyTexts(), `notify-texts.js has "${text}"`);

// setup: one percentage
const p = { state: 'running', phase: 'compile', done: 284, total: 284 };
assert.equal(setupStepText(p), 'Step 1 of 3');
assert.equal(setupOverallPct(p), 31);

// a ticking percentage never makes a button look like a new one (its clicks would be dropped); another action does
const btn = (attrs, textContent) => ({ nodeType: 1, tagName: 'BUTTON', textContent, getAttribute: (k) => attrs[k] ?? null });
const tab = (pct) => btn({ 'data-top-game': 'recompia', 'aria-label': `Recompia, Downloading update ${pct}%` }, `Recompia ${pct}%`);
assert.equal(buttonSignature(tab(14)), buttonSignature(tab(15)));
assert.equal(buttonSignature(btn({}, 'Setting up 5%')), buttonSignature(btn({}, 'Setting up 6%')));
assert.notEqual(buttonSignature(btn({}, 'Pause')), buttonSignature(btn({}, 'Cancel')));
console.log('release fixes: ok');
