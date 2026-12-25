// Pure Find-anything matching, ranking, recent-places and shell-entry model.
// No DOM and no Tauri imports, so Node can run it directly (scripts/test-find-model.mjs).
// Shared with settings-places.js so Settings search and Find anything match identically.
import { LANGUAGES, language, t } from './i18n.js';

const CHAR_FOLDS = {
  '\u00df': 'ss', // ß
  '\u00e6': 'ae', // æ
  '\u0153': 'oe', // œ
  '\u00f8': 'o',  // ø
  '\u0142': 'l',  // ł
  '\u0111': 'd',  // đ
};

const FOLD_RE = /[\u00df\u00e6\u0153\u00f8\u0142\u0111]/g;
const COMBINING_RE = /[\u0300-\u036f]/g;
const SEP_RE = /[^\p{L}\p{N}]+/gu;

/** Accent-insensitive, punctuation-tolerant lowercase normalization for matching in any language. */
export function normalizeText(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(FOLD_RE, (ch) => CHAR_FOLDS[ch] || ch)
    .normalize('NFKD')
    .replace(COMBINING_RE, '')
    .replace(SEP_RE, ' ')
    .trim();
}

/** Splits a normalized query into non-empty tokens. */
export function tokenize(str) {
  const norm = normalizeText(str);
  return norm ? norm.split(' ') : [];
}

// Reverse lookup map for the active language catalog (translated text -> English key(s)), built lazily once.
let reverseCacheLang = null;
let reverseCacheMap = null;

function buildReverseMap(langCode) {
  const map = new Map();
  const entry = LANGUAGES.find((l) => l.code === langCode);
  const cat = entry?.catalog;
  if (!cat) return map;
  for (const [en, loc] of Object.entries(cat)) {
    if (!loc || loc === en) continue;
    const prev = map.get(loc);
    if (!prev) map.set(loc, en);
    else if (!prev.includes(en)) map.set(loc, `${prev} ${en}`);
  }
  return map;
}

/** Returns the English source string(s) for a translated string in `langCode` (defaults to current `language`). */
export function englishFor(text, langCode = language) {
  if (!text || langCode === 'en') return '';
  if (reverseCacheLang !== langCode) {
    reverseCacheLang = langCode;
    reverseCacheMap = buildReverseMap(langCode);
  }
  return reverseCacheMap.get(String(text)) || '';
}

/**
 * Bilingual, accent- and word-order-tolerant check: true when every token in `query` appears in at least one
 * of `haystacks` (either as given or via its English catalog key). Used by both Find anything and Settings search.
 */
export function matchesQuery(query, haystacks, langCode = language) {
  const tokens = Array.isArray(query) ? query : tokenize(query);
  if (!tokens.length) return true;
  const parts = [];
  for (const h of haystacks) {
    if (!h) continue;
    const s = String(h);
    parts.push(normalizeText(s));
    const en = englishFor(s, langCode);
    if (en) parts.push(normalizeText(en));
  }
  const combined = parts.filter(Boolean).join(' ');
  if (!combined) return false;
  return tokens.every((tok) => combined.includes(tok));
}

const KIND_PRIORITY = {
  game: 5,
  page: 4,
  setting: 3,
  action: 2,
  mod: 1,
};

const preparedCache = new WeakMap();

/** Pre-computes normalized search fields once per entry object so repeated keystrokes stay <1ms even with 12+ games. */
export function prepareEntry(entry, langCode = language) {
  const cached = preparedCache.get(entry);
  if (cached && cached.langCode === langCode) return cached;

  const title = String(entry.title || '');
  const enTitle = String(entry.enTitle || englishFor(title, langCode) || '');
  const sub = String(entry.subtitle || '');
  const enSub = String(entry.enSubtitle || englishFor(sub, langCode) || '');
  const kw = String(entry.keywords || '');

  const normTitle = normalizeText(title);
  const normEnTitle = normalizeText(enTitle);
  const normSub = normalizeText(sub);
  const normEnSub = normalizeText(enSub);
  const normKw = normalizeText(kw);

  const titleWords = normTitle ? normTitle.split(' ') : [];
  const enTitleWords = normEnTitle ? normEnTitle.split(' ') : [];
  const allText = [normTitle, normEnTitle, normSub, normEnSub, normKw].filter(Boolean).join(' ');
  const allWords = allText ? allText.split(' ') : [];

  const prep = {
    langCode,
    normTitle,
    normEnTitle,
    normSub,
    normEnSub,
    normKw,
    titleWords,
    enTitleWords,
    allText,
    allWords,
  };
  preparedCache.set(entry, prep);
  return prep;
}

function allWordStarts(words, tokens) {
  if (!words.length) return false;
  return tokens.every((tok) => words.some((w) => w.startsWith(tok)));
}

/**
 * Scores an entry against pre-tokenized query. Returns 0 when not matched, higher when better.
 * Tolerates word order, accents, and searches both the shown language and English.
 */
export function scoreEntry(entry, tokens, rawNorm, { recentIndex = -1, langCode = language } = {}) {
  if (!tokens.length) return 0;
  const p = prepareEntry(entry, langCode);
  if (!p.allText) return 0;

  // Fast reject: every token must exist somewhere in the combined bilingual text.
  for (let i = 0; i < tokens.length; i++) {
    if (!p.allText.includes(tokens[i])) return 0;
  }

  let score = 0;
  if (p.normTitle === rawNorm) {
    score = 1000;
  } else if (p.normEnTitle && p.normEnTitle === rawNorm) {
    score = 960;
  } else if (p.normTitle.startsWith(rawNorm)) {
    score = 860;
  } else if (p.normEnTitle && p.normEnTitle.startsWith(rawNorm)) {
    score = 820;
  } else if (allWordStarts(p.titleWords, tokens)) {
    score = 740;
  } else if (p.enTitleWords.length && allWordStarts(p.enTitleWords, tokens)) {
    score = 700;
  } else if (tokens.every((tok) => p.normTitle.includes(tok))) {
    score = 620;
  } else if (p.normEnTitle && tokens.every((tok) => p.normEnTitle.includes(tok))) {
    score = 580;
  } else {
    // Mixed tokens across title, English title, subtitle/group, and keywords.
    score = 300;
    for (const tok of tokens) {
      if (p.titleWords.some((w) => w.startsWith(tok))) score += 60;
      else if (p.normTitle.includes(tok)) score += 45;
      else if (p.enTitleWords.some((w) => w.startsWith(tok))) score += 50;
      else if (p.normEnTitle.includes(tok)) score += 38;
      else if (p.normSub.includes(tok) || p.normEnSub.includes(tok)) score += 25;
      else if (p.allWords.some((w) => w.startsWith(tok))) score += 15;
    }
  }

  // Prefer shorter titles on ties (more exact fit).
  score -= Math.min(40, Math.floor((p.normTitle.length || 0) / 4));

  // Kind tie-breaker and gentle boost for recent entries.
  score += (KIND_PRIORITY[entry.kind] ?? 0) * 6;
  if (recentIndex >= 0) score += Math.max(4, 24 - recentIndex * 3);
  return score;
}

/** Searches and ranks entries for `query`. Returns up to `limit` entries, best match first. */
export function searchEntries(entries, query, { recentIds = [], limit = 40, langCode = language } = {}) {
  const rawNorm = normalizeText(query);
  const tokens = rawNorm ? rawNorm.split(' ') : [];
  if (!tokens.length) return [];

  const recentMap = new Map();
  recentIds.forEach((id, i) => recentMap.set(id, i));

  const hits = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const score = scoreEntry(entry, tokens, rawNorm, {
      recentIndex: recentMap.has(entry.id) ? recentMap.get(entry.id) : -1,
      langCode,
    });
    if (score > 0) hits.push({ entry, score, order: i });
  }

  hits.sort((a, b) => (b.score - a.score) || (a.order - b.order));
  return hits.slice(0, limit).map((h) => h.entry);
}

/** Updates a recent-places id list (most recent first, deduped, bounded). */
export function recordRecent(recentIds, id, max = 8) {
  if (!id) return [...(recentIds || [])];
  const next = [id, ...(recentIds || []).filter((x) => x !== id)];
  return next.slice(0, max);
}

/**
 * Returns grouped entries to show when the Find input is empty:
 * recent places first, then games and quick actions if helpful so an empty box is immediately navigable.
 */
export function emptyStateGroups(entries, recentIds = [], { maxRecent = 8, maxSuggested = 8 } = {}) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const recent = [];
  const used = new Set();
  for (const id of recentIds) {
    const item = byId.get(id);
    if (item && !used.has(item.id)) {
      recent.push(item);
      used.add(item.id);
      if (recent.length >= maxRecent) break;
    }
  }

  const groups = [];
  if (recent.length) {
    groups.push({ id: 'recent', label: t('Recent'), items: recent });
  }

  const games = entries.filter((e) => e.kind === 'game' && !used.has(e.id)).slice(0, maxSuggested);
  if (games.length) {
    groups.push({ id: 'games', label: t('Games'), items: games });
  }

  const actions = entries.filter((e) => e.kind === 'action' && e.harmless && !used.has(e.id)).slice(0, 6);
  if (actions.length) {
    groups.push({ id: 'actions', label: t('Actions'), items: actions });
  }

  return groups;
}

/** Launcher settings rows indexed by Find anything (shell-level, game-agnostic). */
export function launcherSettingsEntries(actions = {}) {
  const ls = t('Launcher settings');
  const open = (section, focus = '') => (ctx) => ctx.openLauncher(section, focus ? { focus } : {});
  const item = (id, section, focus, title, enTitle, keywords = '', iconName = 'settings') => ({
    id: `launcher:${id}`,
    kind: 'setting',
    title,
    enTitle,
    subtitle: `${ls} · ${section.label}`,
    enSubtitle: `Launcher settings ${section.en}`,
    keywords,
    icon: iconName,
    harmless: false,
    run: open(section.id, focus),
  });

  const secGen = { id: 'general', label: t('General'), en: 'General' };
  const secAcc = { id: 'account', label: t('Account'), en: 'Account' };
  const secSteam = { id: 'steam', label: t('Steam'), en: 'Steam' };
  const secAbout = { id: 'about', label: t('About'), en: 'About' };

  const entries = [
    {
      id: 'shell:library',
      kind: 'page',
      title: t('Games'),
      enTitle: 'Games Library Home',
      subtitle: t('All games'),
      enSubtitle: 'All games',
      keywords: 'library switcher',
      icon: 'house',
      harmless: false,
      run: (ctx) => ctx.openLibrary(),
    },
    {
      id: 'shell:launcher-settings',
      kind: 'page',
      title: ls,
      enTitle: 'Launcher settings',
      subtitle: t('General, Account, Steam, About'),
      enSubtitle: 'General Account Steam About',
      keywords: 'preferences options config',
      icon: 'settings',
      harmless: false,
      run: open('general'),
    },
    {
      id: 'shell:launcher-account',
      kind: 'page',
      title: t('Account'),
      enTitle: 'Account',
      subtitle: ls,
      enSubtitle: 'Launcher settings',
      keywords: 'sign in login passkey cloud islands online',
      icon: 'user',
      harmless: false,
      run: open('account'),
    },
    {
      id: 'shell:launcher-steam',
      kind: 'page',
      title: t('Steam'),
      enTitle: 'Steam',
      subtitle: ls,
      enSubtitle: 'Launcher settings',
      keywords: 'steam deck shortcut non-steam game',
      icon: 'gamepad-2',
      harmless: false,
      run: open('steam'),
    },
    {
      id: 'shell:launcher-about',
      kind: 'page',
      title: t('About'),
      enTitle: 'About',
      subtitle: ls,
      enSubtitle: 'Launcher settings',
      keywords: 'version changelog credits licences github',
      icon: 'info',
      harmless: false,
      run: open('about'),
    },
    item('language', secGen, '#launcher-language', t('Language'), 'Language', 'locale translation deutsch japanese english'),
    item('minimize', secGen, '#launcher-minimize', t('Minimise while playing'), 'Minimise while playing', 'minimize hide window'),
    item('discord', secGen, '#launcher-discord', t('Show on Discord while playing'), 'Show on Discord while playing', 'rich presence status'),
    item('mods-auto', secGen, '#launcher-mods-auto', t('Update mods automatically'), 'Update mods automatically', 'auto update mods hub'),
    item('updates', secGen, '[data-lg="check-updates"]', t('Launcher updates'), 'Launcher updates', 'check for updates version'),
    item('channel', secGen, '#version-channel', t('Update channel'), 'Update channel', 'stable experimental beta testing'),
    item('cloud-islands', secAcc, '#launcher-cloud-islands', t('Cloud Islands'), 'Cloud Islands', 'account online islands experimental'),
    item('signin', secAcc, '[data-acc="open-signin"]', t('Sign in'), 'Sign in', 'passkey login account phone qr', 'log-in'),
    item('online-presence', secAcc, '#launcher-online-presence', t('Share that I am online'), 'Share that I am online', 'online presence'),
    item('online-name', secAcc, '#launcher-online-name', t('Online name'), 'Online name', 'nickname anonymous'),
    item('online-id', secAcc, '[data-acc="online-reset"]', t('Online ID'), 'Online ID', 'reset online id salt'),
    item('online-events', secAcc, '#launcher-online-events', t('Online events'), 'Online events', 'internet events'),
    item('steam-shortcut', secSteam, '[data-st]', t('Steam'), 'Add to Steam', 'shortcut steam deck library'),
    item('version', secAbout, '[data-ab="toggle-notes"]', t('What changed'), 'What changed', 'release notes changelog version'),
    item('bug-logs', secAbout, '[data-ab="save-logs"]', t('Save logs'), 'Save logs', 'bug report zip diagnostics'),
    item('licences', secAbout, '[data-ab="licences"]', t('Licences'), 'Licences', 'licenses open source gpl'),
    item('credits', secAbout, '[data-ab="toggle-credits"]', t('Picture credits'), 'Picture credits', 'artists steamgriddb art'),
  ];

  // Harmless shell-level actions
  if (actions.checkUpdates) {
    entries.push({
      id: 'action:check-updates',
      kind: 'action',
      title: t('Check for updates'),
      enTitle: 'Check for updates',
      subtitle: t('Action'),
      enSubtitle: 'Action',
      keywords: 'refresh releases versions download',
      icon: 'refresh-cw',
      badge: t('Action'),
      harmless: true,
      run: () => actions.checkUpdates(),
    });
  }
  if (actions.reportProblem) {
    entries.push({
      id: 'action:report-problem',
      kind: 'action',
      title: t('Report a problem'),
      enTitle: 'Report a problem',
      subtitle: t('Action'),
      enSubtitle: 'Action',
      keywords: 'bug report issue github crash help',
      icon: 'external-link',
      badge: t('Action'),
      harmless: true,
      run: () => actions.reportProblem(),
    });
  }
  if (actions.saveLogs) {
    entries.push({
      id: 'action:save-logs',
      kind: 'action',
      title: t('Save logs'),
      enTitle: 'Save logs',
      subtitle: t('Action'),
      enSubtitle: 'Action',
      keywords: 'bug report zip log bundle',
      icon: 'file-archive',
      badge: t('Action'),
      harmless: true,
      run: () => actions.saveLogs(),
    });
  }

  return entries;
}

/**
 * Builds the full Find index from registered game descriptors without knowing any game by name.
 * Each game supplies its own pages, settings, saves, mods and actions through `game.findEntries(state, extras)`.
 */
export function buildFindEntries(games, state, { extras = {}, shellActions = {} } = {}) {
  const entries = [];

  for (const g of games) {
    const st = g.status ? g.status(state) : null;
    entries.push({
      id: `game:${g.id}`,
      kind: 'game',
      gameId: g.id,
      title: g.name,
      enTitle: g.name,
      subtitle: g.kind || t('Game'),
      enSubtitle: g.kind || 'Game',
      keywords: st?.text || '',
      icon: 'gamepad-2',
      badge: st?.text || '',
      harmless: false,
      run: (ctx) => ctx.openGame(g.id, { tab: 'overview', remember: true }),
    });

    if (typeof g.findEntries === 'function') {
      const gameData = extras && typeof extras === 'object' && g.id in extras ? extras[g.id] : extras;
      const gameItems = g.findEntries(state, gameData) || [];
      for (const item of gameItems) entries.push(item);
    } else if (typeof g.tabs === 'function') {
      for (const tb of g.tabs(state)) {
        if (tb.id === 'overview') continue;
        entries.push({
          id: `game:${g.id}:tab:${tb.id}`,
          kind: 'page',
          gameId: g.id,
          title: `${g.name}: ${tb.label}`,
          enTitle: `${g.name} ${englishFor(tb.label) || tb.label}`,
          subtitle: g.name,
          enSubtitle: g.name,
          keywords: tb.id,
          icon: tb.id === 'settings' ? 'sliders-horizontal' : 'folder',
          harmless: false,
          run: (ctx) => ctx.openGame(g.id, { tab: tb.id }),
        });
      }
    }
  }

  for (const item of launcherSettingsEntries(shellActions)) {
    entries.push(item);
  }

  return entries;
}
