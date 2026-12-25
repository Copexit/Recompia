// Shared Release Notes sub-page for GitHub-released Dittobyte games.
// Takes a game's description (`spec`) and names no game itself.
import '../style/games.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { formatDate, render as renderNote } from '../markdown.js';
import { notesOf, versionOf } from '../release-model.js';
import { store } from '../store.js';
import { button, errText, esc, patchHtml, toast } from '../ui/index.js';

const isGithub = (url) => /^https:\/\/github\.com\//.test(url ?? '');

function itemHtml(r, g) {
  const badge = g.installed?.tag === r.tag
    ? `<span class="tag">${esc(t('Installed'))}</span>`
    : g.update && g.latest?.tag === r.tag
      ? `<span class="tag">${esc(t('Update'))}</span>`
      : r.prerelease
        ? `<span class="tag">${esc(t('Testing'))}</span>`
        : '';
  const date = formatDate(r.date);
  return `<button type="button" class="notes-item" data-tag="${esc(r.tag)}">
    <span class="notes-item-title num cut">${esc(versionOf(r.tag))}</span>
    <span class="notes-item-sub"><span>${date ? esc(date) : ''}</span>${badge}</span>
  </button>`;
}

function headHtml(r, g, spec) {
  const date = formatDate(r.date, 'long');
  const newer = g.supported && g.latest?.tag === r.tag && (g.update || !g.installed);
  const isBusy = spec.busy(g);
  const starting = spec.starting(store.state);
  const action = newer
    ? button(g.installed ? t('Update') : t('Install'), {
        variant: 'sm',
        icon: isBusy ? 'loader-circle' : 'download',
        busy: isBusy,
        disabled: isBusy || starting,
        reason: isBusy ? t('One moment') : '',
        attrs: { 'data-notes-act': 'download' },
      })
    : '';
  const open = isGithub(r.url)
    ? button(t('Open on GitHub'), { variant: 'quiet sm', icon: 'external-link', attrs: { 'data-url': r.url } })
    : '';
  return `<div>
      <h3>${esc(spec.name)} ${esc(versionOf(r.tag))}</h3>
      ${date ? `<time>${esc(date)}</time>` : ''}
    </div>
    <div class="notes-head-acts">${open}${action}</div>`;
}

export function renderGameNotes(host, ctx, spec) {
  host.innerHTML = `<div class="one">
    <div class="notes-layout" id="notes-split" hidden>
      <nav class="notes-list" id="notes-list" aria-label="${esc(t('Releases'))}"></nav>
      <article class="notes-article" id="notes-article" tabindex="0">
        <header class="notes-head" id="notes-head"></header>
        <div class="md selectable" id="notes-body"></div>
      </article>
    </div>
    <div class="notes-empty" id="notes-empty" hidden>
      <p class="dim" id="notes-empty-text"></p>
      <div class="acts" id="notes-empty-acts"></div>
    </div>
  </div>`;

  const splitEl = host.querySelector('#notes-split');
  const listEl = host.querySelector('#notes-list');
  const articleEl = host.querySelector('#notes-article');
  const headEl = host.querySelector('#notes-head');
  const bodyEl = host.querySelector('#notes-body');
  const emptyEl = host.querySelector('#notes-empty');
  const emptyTextEl = host.querySelector('#notes-empty-text');
  const emptyActsEl = host.querySelector('#notes-empty-acts');

  let tag = ctx?.params?.tag ?? null;
  let shown = null;
  let checking = false;

  const items = () => [...listEl.querySelectorAll('.notes-item')];

  function draw(s) {
    const g = spec.status(s);
    const list = notesOf(g, { prerelease: true });
    splitEl.hidden = !list.length;
    emptyEl.hidden = !!list.length || !g;
    if (!list.length) {
      if (!g) return;
      emptyTextEl.textContent = g.release_error === 'not_public'
        ? spec.notOut
        : checking
          ? t('Loading')
          : t('Patch notes load when you are online.');
      const retryHtml = g.release_error === 'not_public'
        ? ''
        : button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', disabled: checking, attrs: { 'data-notes-act': 'retry' } });
      patchHtml(emptyActsEl, retryHtml);
      return;
    }

    const r = list.find((x) => x.tag === tag) ?? list[0];
    const changed = r.tag !== shown;
    shown = r.tag;

    patchHtml(listEl, list.map((x) => itemHtml(x, g)).join(''));
    patchHtml(headEl, headHtml(r, g, spec));
    patchHtml(bodyEl, renderNote(r.body, { title: versionOf(r.tag), warn: r.prerelease }));

    for (const b of items()) {
      const on = b.dataset.tag === shown;
      b.setAttribute('aria-current', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on && changed) b.scrollIntoView({ block: 'nearest' });
    }
    if (changed) articleEl.scrollTop = 0;
  }

  async function check() {
    checking = true;
    draw(store.state);
    await spec.refresh();
    checking = false;
    draw(store.state);
  }

  function select(next, focus) {
    tag = next;
    draw(store.state);
    if (focus) items().find((b) => b.dataset.tag === next)?.focus();
  }

  const onClick = (e) => {
    const hit = e.target.closest('[data-tag], [data-url], [data-notes-act]');
    if (!hit || hit.disabled) return;
    if (hit.dataset.tag) return select(hit.dataset.tag, false);
    if (hit.dataset.notesAct === 'retry') return check();
    if (hit.dataset.notesAct === 'download') return spec.download();
    if (hit.dataset.url) api.openLink({ url: hit.dataset.url }).catch((err) => toast(errText(err), 'error'));
  };

  const onKeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches?.('a[data-url]')) return e.target.click();
    if (!e.target.closest?.('#notes-list')) return;
    const all = items();
    const at = all.findIndex((b) => b.dataset.tag === shown);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    if (all[next]) select(all[next].dataset.tag, true);
  };

  host.addEventListener('click', onClick);
  host.addEventListener('keydown', onKeydown);
  ctx?.on?.(draw);

  if (notesOf(spec.status(store.state), { prerelease: true }).length) draw(store.state);
  else check();

  return () => {
    host.removeEventListener('click', onClick);
    host.removeEventListener('keydown', onKeydown);
  };
}
