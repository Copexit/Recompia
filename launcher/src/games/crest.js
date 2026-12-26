// Crest game description for the Marquee shell.
import markUrl from '../art/crest-mark.png';
import logoUrl from '../art/crest-logo.png';
import { api } from '../api.js';
import { language, t } from '../i18n.js';
import { LOOKS } from '../games.js';
import { crestStore } from '../crest-store.js';
import { busy, crestTask, downloading, fieldsOf, heroAction, playable, preparing, textOf, updateAction } from '../crest-model.js';
import { sizeLine, versionOf } from '../release-model.js';
import { errText, toast } from '../ui/index.js';
import * as overview from '../pages/crest-overview.js';
import * as notes from '../pages/crest-notes.js';
import * as settings from '../pages/crest-settings.js';

function runCrest(run, ctx) {
  switch (run) {
    case 'play': return crestStore.play();
    case 'prepare': return crestStore.prepare();
    case 'dump': return ctx?.openGame ? ctx.openGame('crest', { tab: 'overview' }) : crestStore.chooseDump('folder');
    case 'download': return crestStore.download();
    case 'check': return crestStore.refresh({ check: true });
    case 'retry': return crestStore.refresh({ refresh: true });
  }
}

const HERO = LOOKS.crest.arts[0];

export const crest = {
  id: 'crest',
  name: 'Crest',
  product: 'crest',
  icon: markUrl,
  logo: logoUrl,
  colour: '#5a3f94',
  colourSoft: '#f1e2ff',
  art: {
    hero: HERO?.url ?? null,
    heroArtist: HERO?.artist ?? '',
    heroPosition: '50% 22%',
    cardPosition: '33% 50%',
    griddbGame: LOOKS.crest.griddbGame,
    curated: { bg: LOOKS.crest.arts },
    logoScale: 0.9,
    motif: 2,
  },
  kind: t('Tactical role-playing'),
  modes: null,

  installed(s) {
    return !!(s.crest?.installed || playable(s.crest));
  },

  hasUpdate(s) {
    return !!(s.crest?.installed && !busy(s.crest) && s.crest.update);
  },

  running(s) {
    return !!s.crest?.running;
  },

  hasCrash(s) {
    return !!s.crestCrash;
  },

  task(s) {
    const tk = crestTask(s.crest);
    return tk ? { ...tk, tab: 'overview' } : null;
  },

  meta(s) {
    const c = s.crest;
    if (!c) return [this.kind];
    if (!c.supported) return [this.kind, t('Not available')];
    const parts = [];
    const ver = c.host?.version || (c.installed?.tag ? versionOf(c.installed.tag) : '') || (c.latest?.tag ? versionOf(c.latest.tag) : '');
    if (ver) parts.push(ver);
    if (!this.installed(s)) {
      parts.unshift(this.kind);
      if (c.latest?.size) parts.push(sizeLine(c.latest.size));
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
    const c = s.crest;
    if (!c) return { text: t('Loading'), tone: 'normal' };
    if (!c.supported) return { text: t('Not available'), tone: 'normal' };
    const tk = crestTask(c);
    if (tk) {
      const pct = tk.pct == null ? '' : ` ${tk.pct}%`;
      return { text: `${tk.label}${pct}`, tone: 'busy' };
    }
    if (c.running) return { text: t('Running'), tone: 'running' };
    if (this.hasCrash(s)) return { text: t('Stopped unexpectedly'), tone: 'error' };
    if (s.crestPlayError) return { text: t('Could not start the game'), tone: 'error' };
    if (this.hasUpdate(s)) {
      const ver = c.latest?.tag ? versionOf(c.latest.tag) : '';
      return { text: ver ? `${t('Update')} ${ver}` : t('Update'), tone: 'update' };
    }
    if (playable(c)) return { text: t('Ready to play'), tone: 'normal' };
    if (c.installed && !c.dump) return { text: t('Choose game files'), tone: 'normal' };
    if (c.installed && c.host_error) return { text: t('Not ready'), tone: 'error' };
    if (c.installed && c.host?.state === 'no_game') return { text: t('These game files will not work'), tone: 'error' };
    if (c.installed) return { text: t('Set up'), tone: 'normal' };
    if (c.release_error === 'not_public') return { text: t('Coming soon'), tone: 'normal' };
    if (c.release_error) return { text: t('Offline'), tone: 'error' };
    if (!c.latest) return { text: t('Not available yet'), tone: 'normal' };
    return { text: t('Not set up yet'), tone: 'new' };
  },

  primary(s) {
    const c = s.crest;
    if (preparing(c)) {
      const pct = c.prepare.pct == null ? null : Math.max(0, Math.min(100, Math.round(c.prepare.pct)));
      return {
        label: pct == null ? t('Setting up') : t('Setting up {pct}%', { pct }),
        icon: 'loader-circle',
        disabled: false,
        busy: true,
        hideOnOverview: true,
        play: false,
        action: (ctx) => ctx?.openGame?.('crest', { tab: 'overview' }),
      };
    }
    if (downloading(c)) {
      return {
        label: t('Cancel'),
        icon: 'x',
        disabled: false,
        busy: false,
        play: false,
        action: () => crestStore.cancel(),
      };
    }
    const a = heroAction(c);
    return {
      label: a.label,
      icon: a.icon,
      disabled: a.disabled || !!s.crestStarting,
      busy: a.busy || !!s.crestStarting,
      reason: a.hint || (a.disabled ? a.label : ''),
      hideOnOverview: a.run === 'dump',
      play: a.run === 'play',
      install: a.run === 'download' || a.run === 'prepare',
      action: (ctx) => runCrest(a.run, ctx),
    };
  },

  secondary(s) {
    const u = updateAction(s.crest);
    if (!u) return null;
    const ver = s.crest?.latest?.tag ? versionOf(s.crest.latest.tag) : '';
    return {
      label: ver ? `${u.label} · ${ver}` : u.label,
      icon: u.icon,
      kind: 'update',
      disabled: !!s.crestStarting,
      reason: s.crestStarting ? t('One moment') : '',
      action: (ctx) => runCrest(u.run, ctx),
    };
  },

  notices() {
    return [];
  },

  checkUpdates() {
    return crestStore.refresh({ refresh: true });
  },

  async loadFindData(s) {
    if (!this.installed(s)) return { settings: null };
    try {
      const settings = await api.crestSettings();
      return { settings };
    } catch {
      return { settings: null };
    }
  },

  findEntries(s, data = {}) {
    const installed = this.installed(s);
    const out = [];
    const name = this.name;
    out.push({
      id: 'crest:page:notes',
      kind: 'page',
      gameId: 'crest',
      title: `${name}: ${t('Releases')}`,
      enTitle: `${name} Releases`,
      subtitle: name,
      enSubtitle: name,
      keywords: 'changelog what changed versions',
      icon: 'newspaper',
      harmless: false,
      run: (ctx) => ctx.openGame('crest', { subpage: 'notes' }),
    });
    if (!installed) return out;

    out.push(
      {
        id: 'crest:page:settings',
        kind: 'page',
        gameId: 'crest',
        title: `${name}: ${t('Settings')}`,
        enTitle: `${name} Settings`,
        subtitle: name,
        enSubtitle: name,
        keywords: 'options config files',
        icon: 'sliders-horizontal',
        harmless: false,
        run: (ctx) => ctx.openGame('crest', { tab: 'settings' }),
      },
      {
        id: 'crest:page:pictures',
        kind: 'page',
        gameId: 'crest',
        title: `${name}: ${t('Pictures')}`,
        enTitle: `${name} Pictures`,
        subtitle: name,
        enSubtitle: name,
        keywords: 'art background logo icon steamgriddb',
        icon: 'image',
        harmless: false,
        run: (ctx) => ctx.openGame('crest', { subpage: 'pictures' }),
      },
      {
        id: 'crest:setting:files',
        kind: 'setting',
        gameId: 'crest',
        title: `${name}: ${t('Game files')}`,
        enTitle: `${name} Game files`,
        subtitle: `${name} · ${t('Settings')} · ${t('Files')}`,
        enSubtitle: `${name} Settings Files`,
        keywords: 'dump nup setup again install folder',
        icon: 'folder',
        harmless: false,
        run: (ctx) => ctx.openGame('crest', { tab: 'settings', params: { tab: '__files__' } }),
      },
      {
        id: 'crest:action:open-dir',
        kind: 'action',
        gameId: 'crest',
        title: `${name}: ${t('Open folder')}`,
        enTitle: `${name} Open folder`,
        subtitle: `${name} · ${t('Action')}`,
        enSubtitle: `${name} Action`,
        keywords: 'install folder directory',
        icon: 'folder-open',
        badge: t('Action'),
        harmless: true,
        run: () => api.crestOpenDir().catch((e) => toast(errText(e), 'error')),
      },
    );

    // Every Crest setting described by Crest's --describe-settings document (when available)
    const desc = data?.settings?.description;
    if (desc?.sections?.length) {
      const exe = s.crest?.host?.paths?.exe ?? '';
      const native = !!exe && !/\.exe$/i.test(exe);
      for (const sec of desc.sections) {
        const tabLabel = textOf(sec.tab ?? sec.title, language);
        const enTab = textOf(sec.tab ?? sec.title, 'en');
        for (const f of fieldsOf(sec, { native })) {
          const label = textOf(f.label, language);
          const enLabel = textOf(f.label, 'en');
          const help = textOf(f.help, language);
          const enHelp = textOf(f.help, 'en');
          const choiceKw = Array.isArray(f.choices || f.options)
            ? (f.choices || f.options).flatMap((c) => [textOf(c?.label ?? c, language), textOf(c?.label ?? c, 'en')]).filter(Boolean).join(' ')
            : '';
          out.push({
            id: `crest:setting:${f.id}`,
            kind: 'setting',
            gameId: 'crest',
            title: label || enLabel || f.id,
            enTitle: enLabel || label || f.id,
            subtitle: `${name} · ${t('Settings')} · ${tabLabel}`,
            enSubtitle: `${name} Settings ${enTab}`,
            keywords: [help, enHelp, choiceKw, f.id.replace(/[._-]/g, ' ')].filter(Boolean).join(' '),
            icon: 'sliders-horizontal',
            harmless: false,
            run: (ctx) => ctx.openGame('crest', { tab: 'settings', params: { tab: tabLabel, field: f.id } }),
          });
        }
      }
    }
    return out;
  },

  overview,
  pages: {
    settings: { title: t('Settings'), mod: settings },
    notes: { title: t('Releases'), parentTab: 'overview', mod: notes },
  },
};
