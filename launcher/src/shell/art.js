// Unified artwork lookup and finished no-art fallback for cards, headers, top bar icons, logos and picture previews.
// Every surface asks one lookup: player's custom picture -> game's default (bundled or SteamGridDB) -> finished look without art.
// Changes notify all mounted surfaces via onArtLoaded so updates appear immediately everywhere without a restart.
import { convertFileSrc } from '@tauri-apps/api/core';
import { api } from '../api.js';
import { isSteamGridDbUrl, positionCss } from '../pages/game-pictures-model.js';
import { esc } from '../ui/index.js';

const SHAPES = [
  '<circle cx="100" cy="120" r="74"/>',
  '<path d="M0 60h200v26H0zM0 112h200v26H0zM0 164h200v26H0z"/>',
  '<path d="M0 200L100 40l100 160z"/>',
  '<path d="M100 40a80 80 0 010 160z M100 120a40 40 0 01-80 0z"/>',
  '<path d="M20 40h76v76H20zM104 124h76v76h-76z"/>',
  '<path d="M0 200a100 100 0 01200 0h-40a60 60 0 00-120 0z"/>',
];

const griddbCache = new Map();     // SteamGridDB CDN url -> resolved img src (or '')
const griddbInflight = new Map();  // SteamGridDB CDN url -> Promise
const listeners = new Set();

const picturesByGame = new Map();  // gameId -> GamePictures from pictures.rs
let loadPromise = null;

const isTauri = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__;

function protocolSrc(path, scheme) {
  if (!path) return '';
  if (path.startsWith('data:')) return path;
  if (!isTauri()) return '';
  try {
    return convertFileSrc(path, scheme);
  } catch {
    return '';
  }
}

export const griddbSrc = (path) => protocolSrc(path, 'griddb-data');
const pictureFileSrc = (path) => protocolSrc(path, 'pictures-data');

function notify(gameId = null) {
  for (const fn of [...listeners]) {
    try { fn(gameId); } catch (e) { console.error(e); }
  }
}

/** Subscribes to picture and layout updates so top bar, library cards, headers and previews stay in sync. */
export function onArtLoaded(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Loads all saved per-game custom pictures from Rust once at startup (silent fallback if unavailable). */
export async function loadPictures() {
  if (!loadPromise) {
    loadPromise = api.picturesList()
      .then((res) => {
        picturesByGame.clear();
        const games = res?.games || {};
        for (const [id, gp] of Object.entries(games)) {
          if (gp) picturesByGame.set(id, gp);
        }
        notify(null);
      })
      .catch(() => {})
      .finally(() => { loadPromise = null; });
  }
  return loadPromise;
}

/** Applies an updated GamePictures object from Rust and refreshes every mounted surface immediately. */
export function applyGamePictures(gameId, gamePictures) {
  if (!gameId) return;
  if (gamePictures) picturesByGame.set(gameId, gamePictures);
  else picturesByGame.delete(gameId);
  notify(gameId);
}

/** Current saved GamePictures object for `gameId` (or an empty default). */
export function gamePicturesOf(gameId) {
  return picturesByGame.get(gameId) ?? { bg: null, card: null, logo: null, icon: null, header: 'logo', bg_position: '' };
}

/** Fetches a SteamGridDB CDN asset in the background and caches its protocol URL. */
function fetchGriddbAsset(url, gameId) {
  if (!url || !isSteamGridDbUrl(url)) return '';
  if (griddbCache.has(url)) return griddbCache.get(url);
  if (!isTauri()) return '';
  if (!griddbInflight.has(url)) {
    const call = url.includes('/hero/')
      ? api.griddbHero({ url })
      : api.griddbAsset({ url });
    const p = call
      .then((file) => {
        const src = file ? griddbSrc(file) : '';
        griddbCache.set(url, src);
        if (src) notify(gameId);
      })
      .catch(() => {
        griddbCache.set(url, '');
      })
      .finally(() => griddbInflight.delete(url));
    griddbInflight.set(url, p);
  }
  return '';
}

/** Default picture defined on the game descriptor for `slot`: either a bundled asset URL or a SteamGridDB CDN URL. */
function defaultSourceFor(game, slot) {
  if (!game) return null;
  switch (slot) {
    case 'bg': return game.art?.hero ?? null;
    case 'card': return game.art?.card ?? game.art?.hero ?? null;
    case 'logo': return game.art?.logo ?? game.logo ?? null;
    case 'icon': return game.art?.icon ?? game.icon ?? null;
    default: return null;
  }
}

/**
 * Single lookup for every surface (bg, card, logo, icon):
 *   1. Player's custom picture (local copy via pictures-data or SteamGridDB via griddb-data)
 *   2. Game's default (bundled asset or SteamGridDB CDN address)
 *   3. No-art fallback (`src: ''`)
 */
export function resolvePicture(game, slot) {
  const gp = game ? picturesByGame.get(game.id) : null;
  const custom = gp?.[slot] ?? null;

  if (custom) {
    if (custom.source === 'file' && custom.path) {
      const src = pictureFileSrc(custom.path);
      if (src) return { src, custom: true, source: 'file', artist: null, url: null };
    } else if (custom.source === 'griddb') {
      const src = custom.path ? griddbSrc(custom.path) : fetchGriddbAsset(custom.url, game.id);
      if (src) return { src, custom: true, source: 'griddb', artist: custom.artist || null, url: custom.url || null };
      // If a SteamGridDB picture is still loading or offline, keep metadata while falling through to default src.
      const fallback = resolveDefault(game, slot);
      return { ...fallback, custom: true, source: 'griddb', artist: custom.artist || null, url: custom.url || null };
    }
  }

  return resolveDefault(game, slot);
}

function resolveDefault(game, slot) {
  const def = defaultSourceFor(game, slot);
  if (!def) return { src: '', custom: false, source: 'none', artist: null, url: null };
  if (isSteamGridDbUrl(def)) {
    const src = fetchGriddbAsset(def, game.id);
    return { src, custom: false, source: src ? 'default' : 'none', artist: null, url: def };
  }
  return { src: def, custom: false, source: 'default', artist: null, url: null };
}

/** How the title is shown on the page and the card ('logo', the default, or 'name') and background crop height ('top'..'bottom' | '') for `game`. */
export function resolveLayout(game) {
  const gp = game ? picturesByGame.get(game.id) : null;
  return {
    header: gp?.header === 'name' ? 'name' : 'logo',
    bgPosition: gp?.bg_position || '',
  };
}

/** Resolved CSS object-position for `game`'s header background (tall or slim). */
export function heroObjectPosition(game, { slim = false } = {}) {
  const gp = game ? picturesByGame.get(game.id) : null;
  if (gp?.bg_position) return positionCss(gp.bg_position);
  if (gp?.bg) return '50% 35%';
  if (slim && game?.art?.slimPosition) return game.art.slimPosition;
  return game?.art?.heroPosition || '50% 35%';
}

/** Resolved CSS object-position for `game`'s card cover. */
function cardObjectPosition(game) {
  const gp = game ? picturesByGame.get(game.id) : null;
  if (gp?.card) return '50% 50%';
  return game?.art?.cardPosition || '50% 50%';
}

/** Returns dark ink on light tile backgrounds so single-letter fallbacks keep >= 4.5:1 contrast (V22). */
export function contrastInk(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const chan = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * chan((n >> 16) & 255) + 0.7152 * chan((n >> 8) & 255) + 0.0722 * chan(n & 255);
  return lum > 0.19 ? '#150912' : '#ffffff';
}

const motifShape = (game) => SHAPES[(game?.art?.motif ?? 0) % SHAPES.length];

/** Renders a card/grid cover box (.cv) with resolved card art or finished colour + motif + logo fallback. */
export function renderCover(game, { off = false, hideLogo = false } = {}) {
  const card = resolvePicture(game, 'card');
  const logoPic = resolvePicture(game, 'logo');
  const pos = cardObjectPosition(game);
  const motif = `<svg class="cv-motif" viewBox="0 0 200 200" preserveAspectRatio="xMidYMid slice" fill="${esc(game.colourSoft || '#ffffff')}" aria-hidden="true">${motifShape(game)}</svg>`;
  const logo = !hideLogo && logoPic.src ? `<img class="cv-logo" src="${esc(logoPic.src)}" alt="" />` : '';
  const img = card.src ? `<img class="cv-art" src="${esc(card.src)}" style="object-position:${esc(pos)}" alt="" onerror="this.parentElement.classList.remove('has-art');this.remove();" />` : '';
  return `<div class="cv${off ? ' off' : ''}${card.src ? ' has-art' : ''}" style="--c:${esc(game.colour)};--c-soft:${esc(game.colourSoft || '#ffffff')}">${motif}${logo}${img}</div>`;
}

/** Renders the game header background (.stage-art) with resolved bg art or finished colour + motif; the title itself is the logo (renderStageTitle). */
export function renderStageArt(game, { off = false } = {}) {
  const bg = resolvePicture(game, 'bg');
  const heroPos = heroObjectPosition(game, { slim: false });
  const slimPos = heroObjectPosition(game, { slim: true });
  const shape = motifShape(game);
  const motif = `<svg class="stage-motif" viewBox="0 0 600 200" preserveAspectRatio="xMidYMid slice" fill="${esc(game.colourSoft || '#ffffff')}" aria-hidden="true"><g transform="translate(0)">${shape}</g><g transform="translate(200)">${shape}</g><g transform="translate(400)">${shape}</g></svg>`;
  const fallback = `<div class="stage-fallback">${motif}</div>`;
  const img = bg.src ? `<img class="stage-hero" src="${esc(bg.src)}" style="--hero-pos:${esc(heroPos)};--slim-pos:${esc(slimPos)}" alt="" onerror="this.remove();" />` : '';
  return `<div class="stage-art${off ? ' off' : ''}${bg.src ? ' has-art' : ''}" style="--c:${esc(game.colour)};--c-soft:${esc(game.colourSoft || '#ffffff')}">${fallback}${img}</div>`;
}

/** Logos differ in shape: a game may ask for its own one to be drawn larger or smaller (art.logoScale), so all look the same size. */
const logoScale = (game, pic) => (!pic.custom && game.art?.logoScale ? ` style="--logo-k:${game.art.logoScale}"` : '');

/** Renders the header's game title: either the game's condensed name or its logo (the default, when there is one). */
export function renderStageTitle(game) {
  const layout = resolveLayout(game);
  const logoPic = resolvePicture(game, 'logo');
  if (layout.header === 'logo' && logoPic.src) {
    return `<h1 class="logo-title"><img class="stage-title-logo"${logoScale(game, logoPic)} src="${esc(logoPic.src)}" alt="${esc(game.name)}" /></h1>`;
  }
  return `<h1>${esc(game.name)}</h1>`;
}

/** The title on a tall card in Games: the same choice as in the header. */
export function renderCardTitle(game) {
  const logoPic = resolvePicture(game, 'logo');
  return resolveLayout(game).header === 'logo' && logoPic.src
    ? `<img class="card-logo"${logoScale(game, logoPic)} src="${esc(logoPic.src)}" alt="${esc(game.name)}" />`
    : esc(game.name);
}

/** Renders the top bar game icon tile (.q) with resolved icon or coloured initial fallback. */
export function renderTopbarIcon(game) {
  const iconPic = resolvePicture(game, 'icon');
  const initial = esc(game.name.slice(0, 1).toUpperCase());
  const style = `background:${esc(game.colour)};color:${contrastInk(game.colour)}`;
  const fallback = `<span class="q-fallback" style="${style}">${initial}</span>`;
  if (iconPic.src) {
    return `<span class="q"><img src="${esc(iconPic.src)}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false;" /><span class="q-fallback" style="${style}" hidden>${initial}</span></span>`;
  }
  return `<span class="q">${fallback}</span>`;
}

/** Renders a live preview thumbnail for one picture slot on the Pictures page. */
export function renderSlotPreview(game, slot) {
  if (slot === 'bg') {
    return `<div class="pv">${renderStageArt(game, { off: false, slim: false })}</div>`;
  }
  if (slot === 'card') {
    return `<div class="pv tall">${renderCover(game, { off: false, hideLogo: true })}</div>`;
  }
  if (slot === 'logo') {
    const logoPic = resolvePicture(game, 'logo');
    const inner = logoPic.src
      ? `<img class="pv-logo" src="${esc(logoPic.src)}" alt="" />`
      : `<span class="pv-none cd">${esc(game.name)}</span>`;
    return `<div class="pv">${inner}</div>`;
  }
  const iconPic = resolvePicture(game, 'icon');
  const initial = esc(game.name.slice(0, 1).toUpperCase());
  const inner = iconPic.src
    ? `<img class="pv-mark" src="${esc(iconPic.src)}" alt="" />`
    : `<span class="q-fallback pv-mark" style="background:${esc(game.colour)};color:${contrastInk(game.colour)}">${initial}</span>`;
  return `<div class="pv ico">${inner}</div>`;
}
