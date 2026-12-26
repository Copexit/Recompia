// Pure model for per-game custom pictures and SteamGridDB browsing.
// No DOM and no Tauri: Node tests import this directly.
import { t } from '../i18n.js';

export const STEAMGRIDDB_KEY_URL = 'https://www.steamgriddb.com/profile/preferences/api';

export const SLOTS = [
  {
    id: 'bg',
    griddbKind: 'hero',
    previewClass: '',
    label: () => t('Background'),
    changed: () => t('The background was changed.'),
    restored: () => t('The background is back to the original.'),
    detail: () => t('Wide picture behind the name.'),
    browseTitle: () => t('Choose a background'),
    browseHint: () => t('From SteamGridDB. Pick one to try it; the header above changes at once.'),
  },
  {
    id: 'card',
    griddbKind: 'grid',
    previewClass: 'tall',
    label: () => t('Card'),
    changed: () => t('The card was changed.'),
    restored: () => t('The card is back to the original.'),
    detail: () => t('Tall picture in Games.'),
    browseTitle: () => t('Choose a card'),
    browseHint: () => t('From SteamGridDB. Pick one to try it; Games changes at once.'),
  },
  {
    id: 'logo',
    griddbKind: 'logo',
    previewClass: '',
    label: () => t('Logo'),
    changed: () => t('The logo was changed.'),
    restored: () => t('The logo is back to the original.'),
    detail: () => t('A see-through picture works best.'),
    browseTitle: () => t('Choose a logo'),
    browseHint: () => t('From SteamGridDB. Pick one to try it; the header changes at once when Logo is shown.'),
  },
  {
    id: 'icon',
    griddbKind: 'icon',
    previewClass: 'ico',
    label: () => t('Icon'),
    changed: () => t('The icon was changed.'),
    restored: () => t('The icon is back to the original.'),
    detail: () => t('Small picture in the top bar.'),
    browseTitle: () => t('Choose an icon'),
    browseHint: () => t('From SteamGridDB. Pick one to try it; the top bar changes at once.'),
  },
];

export const BG_POSITIONS = [
  { value: 'top', label: () => t('Top'), css: '50% 0%', pct: 0 },
  { value: 'upper', label: () => t('Upper middle'), css: '50% 25%', pct: 25 },
  { value: 'middle', label: () => t('Middle'), css: '50% 50%', pct: 50 },
  { value: 'lower', label: () => t('Lower middle'), css: '50% 75%', pct: 75 },
  { value: 'bottom', label: () => t('Bottom'), css: '50% 100%', pct: 100 },
];

export const slotMeta = (id) => SLOTS.find((s) => s.id === id) ?? SLOTS[0];

/** True when `url` is a SteamGridDB CDN picture address rather than a bundled local asset. */
export const isSteamGridDbUrl = (url) => typeof url === 'string' && url.startsWith('https://cdn2.steamgriddb.com/');

/** CSS object-position for the header background, using the player's height preset when set, else `fallback`. */
export function positionCss(bgPosition, fallback = '50% 35%') {
  const hit = BG_POSITIONS.find((p) => p.value === bgPosition);
  return hit ? hit.css : fallback;
}

/** Parses the vertical percentage out of a CSS position like `'50% 58%'` -> `58`, or `50`. */
function parseVerticalPct(css) {
  if (typeof css !== 'string') return 50;
  const parts = css.trim().split(/\s+/);
  const y = parts[1] ?? parts[0] ?? '';
  const n = Number.parseFloat(y);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50;
}

/** Which named height preset (`top`..`bottom`) to display in the stepper: the player's saved choice, else nearest to `fallbackCss`. */
export function displayPositionId(bgPosition, fallbackCss = '50% 50%') {
  if (BG_POSITIONS.some((p) => p.value === bgPosition)) return bgPosition;
  const pct = parseVerticalPct(fallbackCss);
  let best = BG_POSITIONS[2];
  let bestDist = Infinity;
  for (const p of BG_POSITIONS) {
    const d = Math.abs(p.pct - pct);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best.value;
}

/** Steps through BG_POSITIONS by +1 or -1, wrapping cleanly. */
export function stepPosition(currentId, delta) {
  const i = BG_POSITIONS.findIndex((p) => p.value === currentId);
  const base = i < 0 ? 2 : i;
  const next = (base + delta + BG_POSITIONS.length) % BG_POSITIONS.length;
  return BG_POSITIONS[next].value;
}

/** Whether the player has customized any picture or layout option for a game. */
export function hasCustomPictures(gp) {
  if (!gp) return false;
  return !!(gp.bg || gp.card || gp.logo || gp.icon || gp.header === 'name' || gp.bg_position);
}

/** Curated SteamGridDB items shipped on a game descriptor for `slot` (e.g. Zonith / Crest heroes), if any. */
export function curatedForSlot(game, slot) {
  const list = game?.art?.curated?.[slot];
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && isSteamGridDbUrl(item.url) && isSteamGridDbUrl(item.thumb))
    .map((item) => ({ url: item.url, thumb: item.thumb, artist: item.artist || '' }));
}

/** Appends `incoming` SteamGridDB items to `existing`, skipping duplicate URLs while preserving order. */
export function mergeBrowseItems(existing, incoming) {
  const seen = new Set(existing.map((item) => item.url));
  const out = [...existing];
  for (const item of incoming || []) {
    if (!item?.url || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

/** Artist attribution line for a SteamGridDB tile. */
export const artistLine = (artist) => (artist ? t('by {artist}', { artist }) : 'SteamGridDB');
