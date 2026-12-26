// Behaviour tests for the close-window confirmation guard (src/close-guard.js) and window title config (E2/U17, E15).
// Run: node scripts/test-window-close.mjs   (from launcher/)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closePrompt, startCloseGuard } from '../src/close-guard.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let bad = 0;
const check = (ok, what) => {
  if (!ok) {
    console.log(`FAIL ${what}`);
    bad++;
  }
};

// 1. E15: tauri.conf.json window title is "Dittobyte" without changing productName or identifier.
const conf = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
check(conf.app.windows[0].title === 'Dittobyte', 'window title is Dittobyte');
check(conf.productName === 'Recompia', 'productName unchanged');
check(conf.identifier === 'org.pkp-recomp.launcher', 'identifier unchanged');

// 2. closePrompt copy for every background activity
{
  const setup = closePrompt(['setup']);
  check(setup.title === 'Close Dittobyte?', 'close dialog title');
  check(setup.cancel === 'Keep open', 'default cancel label is Keep open');
  check(setup.ok === 'Close anyway', 'confirm label is Close anyway');
  check(setup.lines.length === 1 && setup.lines[0] === 'Setup stops and continues next time.', 'setup wording');

  const world = closePrompt(['world']);
  check(world.lines.length === 1 && world.lines[0] === 'Your world closes for everyone.', 'world wording');
  check(!world.minimise, 'non-game close prompt omits Minimise');

  const game = closePrompt(['game']);
  check(
    game.lines.length === 1
      && game.lines[0] === 'Backups while you play and crash reports stop. The game keeps running.',
    'X1: game wording matches spec',
  );
  check(game.minimise === 'Minimise', 'X1: game close prompt offers Minimise');

  const editor = closePrompt(['editor']);
  check(
    editor.lines.length === 1 && editor.lines[0] === 'Unsaved changes in the save editor will be lost.',
    'X2: editor wording',
  );
  check(!editor.minimise, 'editor-only prompt omits Minimise');

  const multi = closePrompt(['setup', 'world', 'storage', 'update', 'download', 'game', 'editor', 'setup']);
  check(multi.lines.length === 7, 'deduplicates and includes every active reason');
  check(multi.lines[0].includes('Setup'), 'setup line first');
  check(multi.lines[1].includes('world'), 'world line second');
  check(multi.lines[2].toLowerCase().includes('shader'), 'storage line third');
  check(multi.lines[3].toLowerCase().includes('update'), 'update line fourth');
  check(multi.lines[4].toLowerCase().includes('download'), 'download line fifth');
  check(multi.lines[5].includes('game keeps running'), 'game line sixth');
  check(multi.lines[6].includes('save editor'), 'editor line seventh');
  check(multi.minimise === 'Minimise', 'combined prompt with game offers Minimise');

  const fallback = closePrompt([]);
  check(fallback.lines.length === 1 && fallback.lines[0].length > 0, 'empty reasons still produces a sentence');
}

// 3. startCloseGuard protocol: immediate ack, Keep open default focus, single dialog on re-click, close-answer reply.
{
  let handler = null;
  const emitted = [];
  const confirms = [];

  const listen = async (event, fn) => {
    check(event === 'close-requested', 'listens to close-requested');
    handler = fn;
    return () => { handler = null; };
  };
  const emit = async (event, payload) => {
    emitted.push({ event, payload });
  };

  let minimized = 0;
  let pendingResolve = null;
  const confirm = (opts) => new Promise((resolve) => {
    confirms.push(opts);
    pendingResolve = resolve;
  });

  await startCloseGuard({ listen, emit, confirm, minimize: () => { minimized++; } });
  check(typeof handler === 'function', 'close-requested handler registered');

  // First close request while setup runs: ack arrives BEFORE user answers, and Keep open is default (focusCancel: true).
  const p1 = handler({ payload: { id: 1, reasons: ['setup'] } });
  await Promise.resolve();
  await Promise.resolve();
  check(emitted.length === 1 && emitted[0].event === 'close-ack' && emitted[0].payload.id === 1, 'sends close-ack immediately before user answers');
  check(confirms.length === 1, 'opens one confirmation dialog');
  check(confirms[0].focusCancel === true && confirms[0].cancel === 'Keep open', 'Keep open is the default focused button');
  check(confirms[0].body === 'Setup stops and continues next time.', 'shows setup message');

  // User clicks Keep open -> close-answer { id: 1, close: false }
  pendingResolve(false);
  await p1;
  check(emitted.length === 2 && emitted[1].event === 'close-answer' && emitted[1].payload.id === 1 && emitted[1].payload.close === false, 'Keep open replies close: false');

  // Second close request while world runs, followed by a duplicate close click before answering:
  // must ack BOTH ids, must NOT open a second dialog, and must answer with the latest id.
  emitted.length = 0;
  confirms.length = 0;
  const p2 = handler({ payload: { id: 2, reasons: ['world'] } });
  await Promise.resolve();
  await Promise.resolve();
  const p3 = handler({ payload: { id: 3, reasons: ['world'] } });
  await p3;

  check(confirms.length === 1, 'duplicate close request while dialog open asks only once');
  check(emitted.filter((e) => e.event === 'close-ack').map((e) => e.payload.id).join(',') === '2,3', 'acks both initial and re-pinged close requests');
  check(emitted.filter((e) => e.event === 'close-answer').length === 0, 'does not answer until the user clicks');

  pendingResolve(true);
  await p2;
  const ans = emitted.filter((e) => e.event === 'close-answer');
  check(ans.length === 1 && ans[0].payload.id === 3 && ans[0].payload.close === true, 'Close anyway replies with latest id and close: true');

  // X1: Running game prompt offers Minimise third button; clicking it replies close: false and minimizes.
  emitted.length = 0;
  confirms.length = 0;
  minimized = 0;
  const p4 = handler({ payload: { id: 4, reasons: ['game'] } });
  await Promise.resolve();
  await Promise.resolve();
  check(confirms.length === 1 && confirms[0].extra?.label === 'Minimise', 'X1: game close dialog passes Minimise extra button');
  confirms[0].extra.onClick();
  pendingResolve(false);
  await p4;
  check(
    emitted.some((e) => e.event === 'close-answer' && e.payload.id === 4 && e.payload.close === false),
    'X1: Minimise replies close: false',
  );
  check(minimized === 1, 'X1: Minimise invokes window minimize after keeping window open');
}

console.log(bad ? `TEST FAILED (${bad})` : 'window close guard tests passed');
process.exit(bad ? 1 : 0);
