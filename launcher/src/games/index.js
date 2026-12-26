// Registry of every game shown in the Marquee shell.
// Adding a game is adding one file in src/games/<id>.js and listing it in GAMES_LIST below.
import { t } from '../i18n.js';
import { esc } from '../ui/index.js';
import * as gamePictures from '../pages/game-pictures.js';
import * as gamePicturesBrowse from '../pages/game-pictures-browse.js';
import { recompia } from './recompia.js';
import { zonith } from './zonith.js';
import { crest } from './crest.js';

/** Shared sub-pages registered on every game through one helper (no per-game copies). */
function withSharedPages(game) {
  return {
    ...game,
    pages: {
      pictures: { title: t('Pictures'), parentTab: 'settings', mod: gamePictures },
      'pictures-browse': { title: t('SteamGridDB'), parentTab: 'settings', mod: gamePicturesBrowse },
      ...game.pages,
    },
  };
}

const BASE_GAMES = [recompia, zonith, crest];

// Dev mock only (?n=12): generates sample entries to exercise the 6+ games cover grid without shipping sample data in production.
function devExtraGames() {
  if (!import.meta.env?.DEV || typeof location === 'undefined') return [];
  const count = Number(new URLSearchParams(location.search).get('n') || 0);
  if (!Number.isFinite(count) || count <= BASE_GAMES.length) return [];
  const names = [
    'Lanternfall', 'Copper Tide', 'Mothwing', 'Halden Rally', 'Pico Orchard', 'Nightferry', 'Sundial', 'Brasswood',
    'Kite Harbor', 'Ember Row', 'Tin Parade', 'Glasswater', 'Old Meridian', 'Fable Yard', 'Saltmarsh', 'Rook & Lily',
    'Hollow Mile', 'Paper Comet', 'Velvet Mine', 'Oakline', 'Drift Eleven', 'Marrow Bay', 'Signal Hill', 'Juniper Lane',
    'Low Tide Radio', 'Quartz', 'Wren Company', 'Northgate', 'Pale Harvest', 'The Long Ferry', 'Cinder Post',
    'Bluebell Station', 'Undertow', 'Tall Grass', 'Zephyr Works', 'Foxglove', 'Iron Picnic',
  ];
  const colours = [
    ['#e4572e', '#ffd9a0'], ['#1f4e8c', '#f3c9d4'], ['#f0b429', '#7a1f3d'], ['#6b2d5c', '#f7b267'],
    ['#2a7f86', '#fbe8c8'], ['#d98cae', '#3b1c4a'], ['#3a3f58', '#e8d26a'], ['#b8c24a', '#23402f'],
  ];
  const demoPage = (title) => ({
    render: (host) => {
      host.innerHTML = `<div class="one"><section class="stub-page"><h2>${esc(title)}</h2><p class="dim">${esc(t('Not built yet'))}</p></section></div>`;
    },
  });
  const stubOverview = demoPage(t('Overview'));
  const stubSettings = demoPage(t('Settings'));
  return names.slice(0, count - BASE_GAMES.length).map((name, i) => {
    const isNew = i % 5 === 1;
    const hasUpd = !isNew && i % 7 === 3;
    const [colour, colourSoft] = colours[i % colours.length];
    const ver = `1.${i % 4}.${i % 3}`;
    const next = `1.${(i % 4) + 1}.0`;
    return {
      id: `demo-${i}`,
      name,
      product: `demo-${i}`,
      icon: null,
      logo: null,
      colour,
      colourSoft,
      art: { hero: null, heroPosition: '50% 40%', cardPosition: '50% 50%', motif: i % 6 },
      kind: 'Demo',
      modes: null,
      installed: () => !isNew,
      hasUpdate: () => hasUpd,
      running: () => false,
      task: () => null,
      meta: () => [ver],
      tabs: () => (isNew ? [{ id: 'overview', label: t('Overview') }] : [{ id: 'overview', label: t('Overview') }, { id: 'settings', label: t('Settings') }]),
      status: () => (hasUpd ? { text: `${t('Update')} ${next}`, tone: 'update' } : isNew ? { text: t('Not set up yet'), tone: 'new' } : { text: t('Ready to play'), tone: 'normal' }),
      primary: () => (isNew ? { label: t('Set up'), icon: 'download', disabled: false, busy: false, play: false, action: () => {} } : { label: t('Play'), icon: 'play', disabled: false, busy: false, play: true, action: () => {} }),
      secondary: () => (hasUpd ? { label: `${t('Update')} · ${next}`, icon: 'download', kind: 'update', disabled: false, action: () => {} } : null),
      notices: () => [],
      overview: stubOverview,
      pages: { settings: { title: t('Settings'), mod: stubSettings } },
    };
  });
}

const GAMES_LIST = [...BASE_GAMES, ...devExtraGames()].map(withSharedPages);

export const getGames = () => GAMES_LIST;

export const getGame = (id) => GAMES_LIST.find((g) => g.id === id) ?? null;

export const defaultGame = () => GAMES_LIST[0];

/** Orders games with the last-opened / installed ones first and not-installed ones last. */
export function orderedGames(state, lastGameId = '') {
  return [...GAMES_LIST].sort((a, b) => {
    const aLast = a.id === lastGameId && a.installed(state) ? 0 : 1;
    const bLast = b.id === lastGameId && b.installed(state) ? 0 : 1;
    if (aLast !== bLast) return aLast - bLast;
    const aInst = a.installed(state) ? 0 : 1;
    const bInst = b.installed(state) ? 0 : 1;
    return aInst - bInst;
  });
}

/** All currently running game tasks across the library (for top-bar visibility from everywhere). */
export function activeTasks(state) {
  const out = [];
  for (const g of GAMES_LIST) {
    const tk = g.task(state);
    if (tk) out.push({ game: g, task: tk });
  }
  return out;
}
