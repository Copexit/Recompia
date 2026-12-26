// Checks NOTICES.md at the top of the launcher's repository the way the launcher reads it, and lists what players see.
// Run: node scripts/check-notices.mjs [file]   (exit 1 when a notice has a mistake)
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseNotices } from '../src/remote-notices-model.js';

const file = process.argv[2] ?? fileURLToPath(new URL('../../NOTICES.md', import.meta.url));
if (!existsSync(file)) {
  console.log('no NOTICES.md here');
  process.exit(0);
}
const text = readFileSync(file, 'utf8');
const { notices, problems } = parseNotices(text);
if (Buffer.byteLength(text) > 64 * 1024) problems.push('the file is larger than 64 KB: the launcher does not read it');
const today = new Date().toISOString().slice(0, 10);
for (const n of notices) {
  const state = !n.show ? 'hidden' : n.until && n.until < today ? 'over' : n.from && n.from > today ? `from ${n.from}` : 'shown';
  console.log(`${state}: "${n.title}" (${n.kind}) in ${n.where.join(', ')}${n.versions.length ? `, launcher ${n.versions.join(' ')}` : ''}`);
}
for (const p of problems) console.log(process.env.GITHUB_ACTIONS ? `::error file=NOTICES.md::${p}` : `MISTAKE ${p}`);
process.exit(problems.length ? 1 : 0);
