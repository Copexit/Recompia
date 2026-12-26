// Recompia Versions sub-page: update channel (Stable / Experimental), Latest vs picked version,
// full build list with inline markdown release notes, install / rollback with warnings, live update
// progress and cancel, and offline fallback.
import '../style/versions.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import { canCancelUpdate, canInstall, gamePhase, updatePlayable } from '../action.js';
import { actionLabel, forChannel, versionOf } from '../builds-model.js';
import { EXPERIMENTAL, LATEST, STABLE, channelOf, channelOptions, pickKind, pickedOf, pickerNote } from '../version-model.js';
import { formatDate, parseReleaseName, render as renderNote } from '../markdown.js';
import { OVERVIEW_TAG, overviewEntry } from '../testing-log.js';
import { RELEASES_PAGE_URL } from '../updates-model.js';
import { button, errText, esc, icon, metaJoin, patchHtml, problem, progress, row, select, toast } from '../ui/index.js';
import { askExperimental, confirmVersionInstall } from './recompia-versions-dialogs.js';

const isGithub = (url) => /^https:\/\/github\.com\//.test(url ?? '');

const EXP_BANNER = () =>
  t('An Experimental build: it tests new features and is less tested than the stable releases. If you try it, please tell us what you find and attach pkp.log (Launcher settings > About).');

function lockReason(s, busy) {
  if (busy) return t('One moment');
  if (s.update) return s.task?.label || t('Updating');
  const phase = gamePhase(s.game);
  if (phase === 'running') return t('The game is running.');
  if (phase === 'starting') return t('Starting');
  if (phase === 'finishing') return t('Finishing up');
  if (s.task) return s.task.label || t('One moment');
  if (s.starting) return t('One moment');
  return '';
}

function noteBodyHtml(entry) {
  const ver = versionOf(entry);
  if (entry.virtual) return renderNote(entry.body, { warn: true });
  const raw = entry.notes ?? entry.body ?? '';
  if (!raw.trim()) return `<p class="dim">${esc(t('No release notes for this version.'))}</p>`;
  if (entry.prerelease) {
    return `<div class="md-banner">${icon('triangle-alert')}<span>${esc(EXP_BANNER())}</span></div>${renderNote(raw, { title: ver, warn: true })}`;
  }
  return renderNote(raw, { title: ver });
}

export function render(host, ctx) {
  host.innerHTML = `<div class="one">
    <div id="ver-live"></div>
    <div id="ver-error"></div>
    <section id="ver-controls"></section>
    <div id="ver-lists"></div>
    <p class="ver-foot">${esc(t('Your saves and settings are kept, and a copy of them is made first in the rollback-backups folder next to the game, so you can put them back by hand.'))}</p>
  </div>`;

  const liveEl = host.querySelector('#ver-live');
  const errorEl = host.querySelector('#ver-error');
  const controlsEl = host.querySelector('#ver-controls');
  const listsEl = host.querySelector('#ver-lists');

  let alive = true;
  let config = null;
  let viewChannel = null; // null = follow saved channel; EXPERIMENTAL while previewing before picking a build
  let builds = { [STABLE]: [], [EXPERIMENTAL]: [] };
  let loadFailed = { [STABLE]: false, [EXPERIMENTAL]: false };
  let loading = true;
  let busy = false;
  const openNotes = new Set(ctx?.params?.tag ? [ctx.params.tag] : []);

  const savedChannel = () => channelOf(config);
  const shownChannel = () => viewChannel ?? savedChannel();
  const pickedVersion = () => pickedOf(config, store.state.app?.version);
  const locked = (s = store.state) => busy || !config || !canInstall(s) || ['starting', 'running', 'finishing'].includes(gamePhase(s.game));

  async function fetchChannel(ch, refresh = false) {
    try {
      const list = forChannel(await api.listBuilds({ channel: ch, refresh }), ch);
      builds[ch] = list;
      loadFailed[ch] = false;
    } catch (e) {
      console.warn('list_builds', ch, e);
      loadFailed[ch] = true;
    }
  }

  async function loadAll(refresh = false) {
    loading = true;
    drawAll(store.state);
    try {
      config = await api.getConfig();
    } catch (e) {
      console.warn('get_config', e);
    }
    await Promise.all([
      fetchChannel(STABLE, refresh),
      fetchChannel(EXPERIMENTAL, refresh),
      refresh ? store.refreshNews(true) : Promise.resolve(),
    ]);
    if (!alive) return;
    loading = false;
    drawAll(store.state);
  }

  async function saveChoice(channel, picked) {
    const prevChannel = savedChannel();
    const nextConfig = { ...(await api.getConfig()), channel, picked_version: picked };
    await api.saveConfig({ config: nextConfig });
    config = nextConfig;
    viewChannel = null;
    await store.refreshNews(false);
    if (prevChannel !== channel) {
      try {
        await api.applyBranding();
      } catch (e) {
        toast(t('The new icon is not everywhere yet: {error}', { error: errText(e) }), 'error');
      }
    }
  }

  function drawLive(s) {
    if (s.update) {
      const pct = s.task?.kind === 'update' ? s.task.pct : null;
      const label = s.task?.kind === 'update' ? s.task.label : t('Updating');
      const canCancel = canCancelUpdate(s);
      const html = `<section class="task-block">
        <h2>${esc(t('Updating'))}</h2>
        <p class="task-pc num">${esc(pct == null ? '…' : `${pct}%`)}</p>
        ${progress(pct, { label })}
        <p class="task-msg num">${esc(label)}</p>
        <p class="task-sub">${esc(updatePlayable(s)
          ? `${t('You can play while the update is prepared. It is installed once the game is closed.')} ${t('The launcher then restarts by itself.')}`
          : t('The launcher then restarts by itself.'))}</p>
        ${canCancel ? `<div class="acts">${button(t('Cancel'), { variant: 'sm', icon: 'x', attrs: { 'data-ver': 'cancel-update' } })}</div>` : ''}
      </section>`;
      patchHtml(liveEl, html);
    } else {
      patchHtml(liveEl, '');
    }

    if (s.updateError) {
      patchHtml(errorEl, problem({
        tone: 'danger',
        title: t('The update did not finish'),
        body: t('Your current version and saves were not changed. Try again in a moment.'),
        details: s.updateError,
        actions: button(t('Download it yourself'), { variant: 'quiet sm', icon: 'external-link', attrs: { 'data-url': RELEASES_PAGE_URL } }),
      }));
    } else {
      patchHtml(errorEl, '');
    }
  }

  function drawControls(s) {
    const ch = shownChannel();
    const savedCh = savedChannel();
    const picked = pickedVersion();
    const off = locked(s);
    const why = off ? lockReason(s, busy) : '';
    const opts = channelOptions();

    const rows = [
      row(
        t('Update channel'),
        select('ver-channel', opts, ch, {
          label: t('Update channel'),
          disabled: off,
          reason: why,
        }),
        { detail: t('Experimental builds test new features and may have bugs.'), reason: why },
      ),
    ];

    if (ch === STABLE) {
      const list = builds[STABLE];
      const newest = list.find((b) => b.installable);
      const isLatest = savedCh === STABLE && picked === LATEST;
      const statusLabel = isLatest
        ? (newest ? t('Latest ({version})', { version: versionOf(newest) }) : t('Latest'))
        : t('{version} (installed)', { version: picked.replace(/^v/i, '') });
      const detail = isLatest
        ? t('New releases are offered automatically when available.')
        : pickerNote(STABLE, picked);
      const action = isLatest
        ? `<span class="ver-tag num">${esc(statusLabel)}</span>`
        : button(newest ? t('Latest ({version})', { version: versionOf(newest) }) : t('Latest'), {
          variant: 'sm',
          icon: 'refresh-cw',
          disabled: off,
          reason: why,
          attrs: { 'data-ver': 'follow-latest', 'data-focus-key': 'ver-follow-latest' },
        });
      rows.push(row(t('Updates'), action, { detail }));
    }

    const note = ch === EXPERIMENTAL
      ? pickerNote(EXPERIMENTAL, savedCh === EXPERIMENTAL ? picked : LATEST)
      : '';

    const html = `<div class="ver-head-row">
      <div class="rows" style="flex:1">${rows.join('')}</div>
    </div>
    ${note ? `<p class="ver-note-line">${esc(note)}</p>` : ''}`;

    patchHtml(controlsEl, html);
  }

  function buildItemHtml(b, s, ch, savedCh, picked) {
    const ver = versionOf(b);
    const { build } = parseReleaseName(b.name, b.tag);
    const dateStr = formatDate(b.date);
    const isInstalled = b.relation === 'installed';
    const isPinned = savedCh === ch && picked === b.tag;
    const isPreviewExp = ch === EXPERIMENTAL && savedCh !== EXPERIMENTAL;
    const keepHere = isInstalled && (isPreviewExp || (ch === STABLE && picked === LATEST));
    const isOpen = openNotes.has(b.tag);
    const off = locked(s);
    const why = off ? lockReason(s, busy) : '';

    const tags = [];
    if (isInstalled) tags.push(`<span class="ver-tag">${esc(t('Installed'))}</span>`);
    if (isPinned) tags.push(`<span class="ver-tag">${esc(t('Pinned'))}</span>`);
    if (b.prerelease) tags.push(`<span class="ver-tag warn">${esc(t('Experimental'))}</span>`);
    if (!b.installable && !isInstalled) tags.push(`<span class="ver-tag">${esc(t('Not available yet'))}</span>`);

    const detailParts = [dateStr, build];
    if (b.relation === 'older' && b.risk === 'high' && b.reasons?.[0]) {
      detailParts.push(b.reasons[0]);
    }
    const detailHtml = metaJoin(detailParts);

    const notesBtn = button(t('What changed'), {
      variant: 'sm',
      attrs: {
        'data-ver': 'toggle-notes',
        'data-tag': b.tag,
        'aria-expanded': isOpen ? 'true' : 'false',
        'data-focus-key': `ver-notes:${b.tag}`,
      },
    });

    let actionBtn = '';
    if (keepHere) {
      const label = isPreviewExp ? t('Keep this build') : t('Stay on this version');
      actionBtn = button(label, {
        variant: 'sm',
        disabled: off,
        reason: why,
        attrs: { 'data-ver': 'keep', 'data-tag': b.tag, 'data-focus-key': `ver-act:${b.tag}` },
      });
    } else if (!isInstalled) {
      const canDo = b.installable && !off;
      const btnReason = !b.installable ? t('Not available yet') : why;
      actionBtn = button(actionLabel(b), {
        variant: b.relation === 'newer' && b.installable ? 'sm' : 'sm',
        disabled: !canDo,
        reason: btnReason,
        attrs: { 'data-ver': 'install', 'data-tag': b.tag, 'data-focus-key': `ver-act:${b.tag}` },
      });
    }

    const notesPanel = isOpen ? `<div class="ver-notes">
      <div class="ver-notes-head">
        <span class="ver-notes-meta num">${metaJoin([ver, build, formatDate(b.date, 'long')])}</span>
        ${isGithub(b.url) ? button(t('Open on GitHub'), { variant: 'quiet sm', icon: 'external-link', attrs: { 'data-url': b.url } }) : ''}
      </div>
      <div class="md selectable">${noteBodyHtml(b)}</div>
    </div>` : '';

    return `<li class="ver-item">
      <div class="row">
        <div class="row-text">
          <span class="row-label num">${esc(ver)}${tags.join('')}</span>
          ${detailHtml ? `<small class="row-detail">${detailHtml}</small>` : ''}
        </div>
        <div class="row-control">${notesBtn}${actionBtn}</div>
      </div>
      ${notesPanel}
    </li>`;
  }

  function overviewItemHtml(entry) {
    const isOpen = openNotes.has(OVERVIEW_TAG);
    const sub = entry.count === 1
      ? t('1 Experimental build')
      : t('{count} Experimental builds', { count: entry.count });
    return `<li class="ver-item">
      <div class="row">
        <div class="row-text">
          <span class="row-label">${esc(entry.name)}<span class="ver-tag warn">${esc(t('Experimental'))}</span></span>
          <small class="row-detail">${esc(sub)}</small>
        </div>
        <div class="row-control">
          ${button(t('What changed'), {
            variant: 'sm',
            attrs: {
              'data-ver': 'toggle-notes',
              'data-tag': OVERVIEW_TAG,
              'aria-expanded': isOpen ? 'true' : 'false',
              'data-focus-key': `ver-notes:${OVERVIEW_TAG}`,
            },
          })}
        </div>
      </div>
      ${isOpen ? `<div class="ver-notes">
        <div class="ver-notes-head">
          <span class="ver-notes-meta">${esc(t('Every Experimental build since the last stable release, newest first'))}</span>
        </div>
        <div class="md selectable">${noteBodyHtml(entry)}</div>
      </div>` : ''}
    </li>`;
  }

  function drawLists(s) {
    const ch = shownChannel();
    const savedCh = savedChannel();
    const picked = pickedVersion();
    const list = builds[ch] ?? [];

    if (loading && !list.length) {
      patchHtml(listsEl, `<div class="ver-empty"><p class="dim">${esc(t('Loading'))}</p></div>`);
      return;
    }

    if (!list.length) {
      const msg = loadFailed[ch]
        ? t('No builds could be loaded. Check your connection and try again.')
        : ch === EXPERIMENTAL
          ? t('No Experimental builds right now')
          : t('No builds could be loaded. Check your connection and try again.');
      patchHtml(listsEl, `<div class="ver-empty">
        <p>${esc(msg)}</p>
        ${button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', disabled: loading || busy, attrs: { 'data-ver': 'refresh', 'data-focus-key': 'ver-retry' } })}
      </div>`);
      return;
    }

    const newerList = list.filter((b) => b.relation === 'newer');
    const newest = newerList.length ? newerList : [list[0]];
    const newestTags = new Set(newest.map((b) => b.tag));
    const older = list.filter((b) => !newestTags.has(b.tag));

    const expOverview = ch === EXPERIMENTAL ? overviewEntry(store.state.news?.releases ?? []) : null;

    let html = '';
    if (loadFailed[ch]) {
      html += problem({
        tone: 'warn',
        title: t('No builds could be loaded. Check your connection and try again.'),
      });
    }
    if (expOverview) {
      html += `<section><h2>${esc(t('Experimental'))}</h2><ul class="ver-list">${overviewItemHtml(expOverview)}</ul></section>`;
    }
    html += `<section>
      <div class="ver-sec-head">
        <h2>${esc(t('Newest'))}</h2>
        ${button(t('Refresh'), {
          variant: 'quiet sm',
          icon: 'refresh-cw',
          busy: loading,
          disabled: loading || busy,
          reason: loading ? t('Loading') : '',
          attrs: { 'data-ver': 'refresh', 'data-focus-key': 'ver-refresh' },
        })}
      </div>
      <ul class="ver-list">${newest.map((b) => buildItemHtml(b, s, ch, savedCh, picked)).join('')}</ul>
    </section>`;

    if (older.length) {
      html += `<section>
        <h2>${esc(t('Older'))}</h2>
        <ul class="ver-list">${older.map((b) => buildItemHtml(b, s, ch, savedCh, picked)).join('')}</ul>
      </section>`;
    }

    patchHtml(listsEl, html);
  }

  function drawAll(s) {
    drawLive(s);
    drawControls(s);
    drawLists(s);
  }

  async function switchChannel(nextChannel) {
    if (busy || locked()) return;
    if (nextChannel === shownChannel()) return;

    if (nextChannel === EXPERIMENTAL) {
      if (savedChannel() !== EXPERIMENTAL) {
        const ok = await askExperimental();
        if (!alive) return;
        if (!ok) {
          const sel = host.querySelector('#ver-channel');
          if (sel) sel.value = shownChannel();
          return;
        }
      }
      viewChannel = EXPERIMENTAL;
      drawAll(store.state);
      if (!builds[EXPERIMENTAL].length) {
        await fetchChannel(EXPERIMENTAL, false);
        if (alive) drawAll(store.state);
      }
      return;
    }

    // Back to Stable
    if (savedChannel() === EXPERIMENTAL) {
      busy = true;
      drawAll(store.state);
      try {
        await saveChoice(STABLE, LATEST);
        toast(t('Switched to Stable'), 'ok');
      } catch (e) {
        toast(errText(e), 'error');
      } finally {
        busy = false;
        if (alive) drawAll(store.state);
      }
    } else {
      viewChannel = null;
      drawAll(store.state);
    }
  }

  async function followLatest() {
    if (busy || locked()) return;
    busy = true;
    drawAll(store.state);
    try {
      await saveChoice(STABLE, LATEST);
      toast(t('Following latest releases'), 'ok');
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      busy = false;
      if (alive) drawAll(store.state);
    }
  }

  async function keepBuild(tag) {
    if (busy || locked()) return;
    const ch = shownChannel();
    const list = builds[ch] ?? [];
    if (pickKind(list, tag) !== 'keep') return;
    busy = true;
    drawAll(store.state);
    try {
      await saveChoice(ch, tag);
      toast(t('Version choice saved'), 'ok');
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      busy = false;
      if (alive) drawAll(store.state);
    }
  }

  async function installBuild(tag) {
    if (busy || locked()) return;
    const ch = shownChannel();
    const b = (builds[ch] ?? []).find((x) => x.tag === tag);
    if (!b || !b.installable) return;

    const decision = await confirmVersionInstall(b);
    if (!alive || !decision) return;

    busy = true;
    drawAll(store.state);
    const before = { channel: savedChannel(), picked: pickedVersion() };
    try {
      await saveChoice(ch, b.tag);
      if (alive) drawAll(store.state);
      // On success Rust restarts the launcher; if this returns, install failed or was cancelled.
      await store.installVersion(b.tag, ch, decision.accepted);
      await saveChoice(before.channel, before.picked).catch((e) => console.warn('restore_config', e));
    } catch (e) {
      toast(errText(e), 'error');
      await saveChoice(before.channel, before.picked).catch((err) => console.warn('restore_config', err));
    } finally {
      busy = false;
      if (alive) drawAll(store.state);
    }
  }

  const onChange = (e) => {
    if (e.target.id === 'ver-channel' && !e.target.disabled) {
      switchChannel(e.target.value);
    }
  };

  const onClick = (e) => {
    const link = e.target.closest('[data-url]');
    if (link) {
      api.openLink({ url: link.dataset.url }).catch((err) => toast(errText(err), 'error'));
      return;
    }

    const btn = e.target.closest('[data-ver]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.ver) {
      case 'refresh':
        loadAll(true);
        return;
      case 'follow-latest':
        followLatest();
        return;
      case 'keep':
        keepBuild(btn.dataset.tag);
        return;
      case 'install':
        installBuild(btn.dataset.tag);
        return;
      case 'cancel-update':
        store.cancelUpdate();
        return;
      case 'toggle-notes': {
        const tag = btn.dataset.tag;
        if (openNotes.has(tag)) openNotes.delete(tag);
        else openNotes.add(tag);
        drawLists(store.state);
        host.querySelector(`[data-focus-key="ver-notes:${CSS.escape(tag)}"]`)?.focus({ preventScroll: true });
      }
    }
  };

  const onKeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches?.('a[data-url]')) {
      e.preventDefault();
      e.target.click();
    }
  };

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('keydown', onKeydown);

  let lastNews = store.state.news;
  const offStore = ctx?.on?.((s) => {
    if (s.news !== lastNews) {
      lastNews = s.news;
      fetchChannel(STABLE, false).then(() => fetchChannel(EXPERIMENTAL, false)).then(() => {
        if (alive) drawAll(store.state);
      });
    }
    drawAll(s);
  });

  drawAll(store.state);
  loadAll(false);

  return () => {
    alive = false;
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
    host.removeEventListener('keydown', onKeydown);
    offStore?.();
  };
}
