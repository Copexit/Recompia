// Zonith game description for the Marquee shell.
import markUrl from '../art/zonith-mark.png';
import logoUrl from '../art/zonith-logo.webp';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { LOOKS } from '../games.js';
import { store } from '../store.js';
import { busy, heroAction, playable, sizeLine, updateAction, versionOf } from '../zonith-model.js';
import { errText, toast } from '../ui/index.js';
import * as overview from '../pages/zonith-overview.js';
import * as notes from '../pages/zonith-notes.js';
import * as settings from '../pages/zonith-settings.js';

function runZonith(run) {
  switch (run) {
    case 'play': return store.zonithPlay();
    case 'setup': return store.zonithSetup();
    case 'download': return store.zonithDownload();
    case 'retry': return store.refreshZonith(true);
  }
}

const HERO = LOOKS.zonith.arts[0];

export const zonith = {
  id: 'zonith',
  name: 'Zonith',
  product: 'zonith',
  icon: markUrl,
  logo: logoUrl,
  colour: '#1f6e66',
  colourSoft: '#d5fff2',
  art: {
    hero: HERO?.url ?? null,
    heroArtist: HERO?.artist ?? '',
    heroPosition: '50% 40%',
    slimPosition: '50% 34%',
    card: LOOKS.zonith.card.url,
    cardArtist: LOOKS.zonith.card.artist,
    cardPosition: '72% 50%',
    griddbGame: LOOKS.zonith.griddbGame,
    curated: { bg: LOOKS.zonith.arts },
    logoScale: 1.45,
    motif: 1,
  },
  kind: t('Open-world adventure'),
  modes: null,

  installed(s) {
    return !!(s.zonith?.installed || playable(s.zonith));
  },

  hasUpdate(s) {
    const z = s.zonith;
    return !!(z?.installed && !busy(z) && (z.update || (z.game?.ready && z.game.stale)));
  },

  running(s) {
    return !!s.zonith?.running;
  },

  hasCrash(s) {
    return !!s.zonithCrash;
  },

  task(s) {
    const z = s.zonith;
    if (!busy(z)) return null;
    const pct = z.job.pct == null ? null : Math.max(0, Math.min(100, Math.round(z.job.pct)));
    return {
      kind: 'zonith',
      label: z.job.state === 'unpack' ? t('Unpacking Zonith') : t('Downloading Zonith'),
      pct,
      tab: 'overview',
    };
  },

  meta(s) {
    const z = s.zonith;
    if (!z) return [this.kind];
    if (!z.supported) return [this.kind, t('Not available')];
    const parts = [];
    const ver = z.game?.release || (z.installed?.tag ? versionOf(z.installed.tag) : '') || (z.latest?.tag ? versionOf(z.latest.tag) : '');
    if (ver) parts.push(ver);
    if (!this.installed(s)) {
      parts.unshift(this.kind);
      if (z.latest?.size) parts.push(sizeLine(z.latest.size));
    }
    return parts;
  },

  tabs(s) {
    if (!this.installed(s)) return [{ id: 'overview', label: t('Overview') }];
    return [
      { id: 'overview', label: t('Overview') },
      { id: 'settings', label: t('Settings') },
    ];
  },

  status(s) {
    const z = s.zonith;
    if (!z) return { text: t('Loading'), tone: 'normal' };
    if (!z.supported) return { text: t('Not available'), tone: 'normal' };
    if (busy(z)) {
      const pct = z.job.pct == null ? '' : ` ${Math.round(z.job.pct)}%`;
      const what = z.job.state === 'unpack' ? t('Unpacking') : t('Downloading');
      return { text: `${what}${pct}`, tone: 'busy' };
    }
    if (z.running) return { text: t('Running'), tone: 'running' };
    if (this.hasCrash(s)) return { text: t('Stopped unexpectedly'), tone: 'error' };
    if (s.zonithPlayError) return { text: t('Could not start the game'), tone: 'error' };
    if (this.hasUpdate(s)) {
      if (z.update && z.latest?.tag) return { text: `${t('Update')} ${versionOf(z.latest.tag)}`, tone: 'update' };
      if (z.game?.ready && z.game.stale) return { text: t('Finish update'), tone: 'update' };
      return { text: t('Update'), tone: 'update' };
    }
    if (playable(z)) return { text: t('Ready to play'), tone: 'normal' };
    if (z.installed) return { text: t('Set up'), tone: 'normal' };
    if (z.release_error === 'not_public') return { text: t('Coming soon'), tone: 'normal' };
    if (z.release_error) return { text: t('Offline'), tone: 'error' };
    return { text: t('Not set up yet'), tone: 'new' };
  },

  primary(s) {
    const z = s.zonith;
    if (busy(z)) {
      return {
        label: t('Cancel'),
        icon: 'x',
        disabled: false,
        busy: false,
        play: false,
        action: () => store.zonithCancel(),
      };
    }
    const a = heroAction(z);
    return {
      label: a.label,
      icon: a.icon,
      disabled: a.disabled || !!s.zonithStarting,
      busy: a.busy || !!s.zonithStarting,
      reason: a.hint || (a.disabled ? a.label : ''),
      play: a.run === 'play',
      install: a.run === 'download' || a.run === 'setup',
      action: () => runZonith(a.run),
    };
  },

  secondary(s) {
    const u = updateAction(s.zonith);
    if (!u) return null;
    const ver = u.run === 'download' && s.zonith?.latest?.tag ? versionOf(s.zonith.latest.tag) : '';
    return {
      label: ver ? `${u.label} · ${ver}` : u.label,
      icon: u.icon,
      kind: 'update',
      disabled: !!s.zonithStarting,
      reason: s.zonithStarting ? t('One moment') : '',
      action: () => runZonith(u.run),
    };
  },

  notices() {
    return [];
  },

  checkUpdates() {
    return store.refreshZonith(true);
  },

  findEntries(s) {
    const installed = this.installed(s);
    const out = [];
    const name = this.name;
    out.push({
      id: 'zonith:page:notes',
      kind: 'page',
      gameId: 'zonith',
      title: `${name}: ${t('Releases')}`,
      enTitle: `${name} Releases`,
      subtitle: name,
      enSubtitle: name,
      keywords: 'changelog what changed versions',
      icon: 'newspaper',
      harmless: false,
      run: (ctx) => ctx.openGame('zonith', { subpage: 'notes' }),
    });
    if (!installed) return out;

    out.push(
      {
        id: 'zonith:page:settings',
        kind: 'page',
        gameId: 'zonith',
        title: `${name}: ${t('Settings')}`,
        enTitle: `${name} Settings`,
        subtitle: name,
        enSubtitle: name,
        keywords: 'files setup folder',
        icon: 'sliders-horizontal',
        harmless: false,
        run: (ctx) => ctx.openGame('zonith', { tab: 'settings' }),
      },
      {
        id: 'zonith:page:pictures',
        kind: 'page',
        gameId: 'zonith',
        title: `${name}: ${t('Pictures')}`,
        enTitle: `${name} Pictures`,
        subtitle: name,
        enSubtitle: name,
        keywords: 'art background logo icon steamgriddb',
        icon: 'image',
        harmless: false,
        run: (ctx) => ctx.openGame('zonith', { subpage: 'pictures' }),
      },
      {
        id: 'zonith:action:open-dir',
        kind: 'action',
        gameId: 'zonith',
        title: `${name}: ${t('Open folder')}`,
        enTitle: `${name} Open folder`,
        subtitle: `${name} · ${t('Action')}`,
        enSubtitle: `${name} Action`,
        keywords: 'install setup folder directory',
        icon: 'folder-open',
        badge: t('Action'),
        harmless: true,
        run: () => api.zonithOpenDir().catch((e) => toast(errText(e), 'error')),
      },
    );
    return out;
  },

  overview,
  pages: {
    settings: { title: t('Settings'), mod: settings },
    notes: { title: t('Releases'), parentTab: 'overview', mod: notes },
  },
};
