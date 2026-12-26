// Notices the project can change without a release: NOTICES.md of the launcher's repository (remote_notices.rs reads it). Its own text
// explains the format. Pure (no Tauri, no DOM): scripts/check-notices.mjs checks the file with it on GitHub.
import { isNewer } from './markdown.js';
import { t } from './i18n.js';

export const PLACES = ['everywhere', 'games', 'recompia', 'solo', 'co-op', 'link play', 'zonith', 'crest'];
export const KINDS = ['info', 'warning', 'important'];
export const BUTTONS = ['logs', 'report', 'discord'];
const FIELDS = ['id', 'where', 'kind', 'versions', 'from', 'until', 'close', 'buttons', 'show'];
const LANGS = ['es', 'ja', 'fr', 'it', 'de', 'pt-BR', 'ko', 'zh-CN', 'zh-TW', 'id'];
const FIELD = /^\s*(?:[-*]\s+)?(\w+)\s*:\s*(.*?)\s*$/;
const RANGE = /^(<=|>=|<|>|=)?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)$/;

/** The co-op notice every launcher has, for a player who never was online. A notice with the same id in the file replaces it. */
export const builtIn = () => [{
  id: 'coop-beta', where: ['co-op'], kind: 'warning', versions: [], from: '', until: '', close: false, show: true, buttons: ['logs', 'report'], texts: {},
  title: t('Co-op is still in beta.'),
  body: t('Things can go wrong, and a co-op world can lose progress. Your single-player saves are not changed: co-op worlds are kept apart, and a world made from a save uses a copy. If something goes wrong, save the logs and attach them to your report.'),
}];

const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const list = (v) => v.toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
const yesNo = (v) => ({ yes: true, no: false })[v.toLowerCase()];

/** The file's notices, and what is wrong with it in words. A notice with a mistake is left out; the others are shown. */
export function parseNotices(md) {
  const notices = [];
  const problems = [];
  const text = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const part of text.split(/^## +/m).slice(1)) {
    const [head, ...lines] = part.split('\n');
    const title = head.replace(/\s*#*\s*$/, '').trim();
    const bad = [];
    const f = {};
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && FIELD.test(lines[0])) {
      const [, key, value] = FIELD.exec(lines[0]);
      if (!FIELDS.includes(key.toLowerCase())) { bad.push(`"${key}" is not an option (put an empty line before the text)`); }
      f[key.toLowerCase()] = value;
      lines.shift();
    }
    const [body, ...rest] = lines.join('\n').split(/^### +/m);
    const texts = {};
    for (const r of rest) {
      const at = r.indexOf('\n');
      const lang = LANGS.find((l) => l.toLowerCase() === (at < 0 ? r : r.slice(0, at)).trim().toLowerCase());
      if (!lang) { bad.push(`"### ${r.split('\n')[0].trim()}" is not a language of the launcher`); continue; }
      const own = r.slice(at + 1).trim();
      const m = /^title\s*:\s*(.+)(?:\n|$)/i.exec(own);
      texts[lang] = { title: m?.[1].trim() || '', body: (m ? own.slice(m[0].length) : own).trim() };
    }
    const n = {
      id: f.id ?? '', title, body: body.trim(), texts,
      where: list(f.where ?? '').map((w) => ({ coop: 'co-op', linkplay: 'link play', 'link-play': 'link play' })[w] ?? w),
      kind: (f.kind || 'info').toLowerCase(),
      versions: (f.versions ?? '').split(/[\s,]+/).filter(Boolean),
      from: f.from ?? '', until: f.until ?? '',
      close: yesNo(f.close || 'yes'), show: yesNo(f.show || 'yes'), buttons: list(f.buttons ?? ''),
    };
    if (!title) bad.push('the title is empty');
    if (!n.where.length) bad.push(`"where" is missing (${PLACES.join(', ')})`);
    for (const w of n.where) if (!PLACES.includes(w)) bad.push(`where: "${w}" is none of ${PLACES.join(', ')}`);
    if (!KINDS.includes(n.kind)) bad.push(`kind: "${n.kind}" is none of ${KINDS.join(', ')}`);
    for (const v of n.versions) if (!RANGE.test(v)) bad.push(`versions: "${v}" is not like <0.27.1`);
    for (const k of ['from', 'until']) if (n[k] && !day(n[k])) bad.push(`${k}: "${n[k]}" is not a day like 2027-01-08`);
    for (const k of ['close', 'show']) if (n[k] === undefined) bad.push(`${k} must be yes or no`);
    for (const b of n.buttons) if (!BUTTONS.includes(b)) bad.push(`buttons: "${b}" is none of ${BUTTONS.join(', ')}`);
    if (bad.length) problems.push(...bad.map((b) => `${title || '(no title)'}: ${b}`));
    else notices.push(n);
  }
  return { notices, problems };
}

function versionFits(range, version) {
  return range.every((r) => {
    const [, op = '=', v] = RANGE.exec(r);
    const newer = isNewer(version, v);
    const older = isNewer(v, version);
    return { '<': older, '>': newer, '<=': !newer, '>=': !older, '=': !newer && !older }[op];
  });
}

/** What a closed notice is remembered by: its text, so a changed notice shows again. */
export function noticeKey(n) {
  let h = 5381;
  for (const c of `${n.id}\n${n.title}\n${n.body}`) h = ((h * 33) ^ c.codePointAt(0)) >>> 0;
  return h.toString(36);
}

/** The places the shown page counts as. Settings and sub-pages have none, except Link Play. */
export function placesOf(route, mode) {
  if (route?.view === 'library') return ['everywhere', 'games'];
  if (route?.view !== 'game') return [];
  if (route.subpage) return route.subpage.id === 'link-play' ? ['link play'] : [];
  if (route.tab !== 'overview') return [];
  return ['everywhere', route.gameId, ...(route.gameId === 'recompia' ? [mode === 'coop' ? 'co-op' : 'solo'] : [])];
}

/** The title and text in the player's language: the file's own translation, else the launcher's one of the same English text, else English. */
function inLanguage(n, language) {
  const own = n.texts[language];
  const known = (s) => s.split(/\n{2,}/).map((p) => t(p)).join('\n\n');
  return { ...n, key: noticeKey(n), title: own?.title || t(n.title), body: own?.body || known(n.body) };
}

/** The notices to show, the most important first. `today`: YYYY-MM-DD. */
export function visibleNotices(fromFile, { places, version = '', language = 'en', today, closed = [] }) {
  const own = new Set(fromFile.map((n) => n.id).filter(Boolean));
  return [...fromFile, ...builtIn().filter((n) => !own.has(n.id))]
    .filter((n) => n.show && n.where.some((w) => places.includes(w)))
    .filter((n) => !n.versions.length || (version && versionFits(n.versions, version)))
    .filter((n) => (!n.from || today >= n.from) && (!n.until || today <= n.until))
    .filter((n) => !n.close || !closed.includes(noticeKey(n)))
    .sort((a, b) => KINDS.indexOf(b.kind) - KINDS.indexOf(a.kind))
    .map((n) => inLanguage(n, language));
}
