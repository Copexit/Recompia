// Launcher settings > Steam: launcher shortcut, old game shortcut, Steam running/missing, multiple accounts, games list.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { getGames } from '../games/index.js';
import { steamModel } from '../launcher-settings-model.js';
import { button, errText, esc, icon, metaJoin, patchHtml, row, toast } from '../ui/index.js';

export function mountSteam(host) {
  let status = null;
  let busy = false;
  let loadError = '';
  let actionError = '';
  let alive = true;

  host.innerHTML = `<section>
    <h2>${esc(t('Steam'))}</h2>
    <div id="ls-steam-body" aria-live="polite"></div>
  </section>`;

  const body = host.querySelector('#ls-steam-body');

  function actionBtn(a) {
    return button(a.label, {
      variant: 'sm',
      icon: a.icon,
      disabled: a.disabled,
      reason: a.disabled ? t('One moment') : '',
      attrs: { 'data-st': a.act },
    });
  }

  function draw() {
    const m = steamModel(status, { busy, error: loadError });

    if (m.state === 'loading') {
      patchHtml(body, `<p class="ls-busy">${icon('loader-circle', 'spin')}<span>${esc(t('Loading'))}</span></p>`);
      return;
    }

    if (m.state === 'error') {
      patchHtml(body, `<div class="ls-prob" role="alert">
        ${icon('circle-x')}
        <h3>${esc(t('Steam'))}</h3>
        <p>${esc(m.error)}</p>
        <div class="acts">${button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-st': 'refresh' } })}</div>
      </div>`);
      return;
    }

    if (m.state === 'missing') {
      patchHtml(body, `<div class="ls-prob" role="status">
        ${icon('triangle-alert')}
        <h3>${esc(t('Steam'))}</h3>
        <p>${esc(m.note)}</p>
        <div class="acts">${button(t('Check again'), { variant: 'sm', icon: 'refresh-cw', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-st': 'refresh' } })}</div>
      </div>`);
      return;
    }

    const alerts = [];
    if (actionError) {
      alerts.push(`<div class="ls-prob" role="alert">
        ${icon('circle-alert')}
        <h3>${esc(t('Steam'))}</h3>
        <p>${esc(actionError)}</p>
      </div>`);
    }
    if (m.running) {
      alerts.push(`<div class="ls-prob" role="status">
        ${icon('triangle-alert')}
        <h3>${esc(t('Steam'))}</h3>
        <p>${esc(m.runningNote)}</p>
        <div class="acts">${button(t('Check again'), { variant: 'sm', icon: 'refresh-cw', disabled: busy, reason: busy ? t('One moment') : '', attrs: { 'data-st': 'refresh' } })}</div>
      </div>`);
    }

    const rows = [
      row(m.launcher.label, m.launcher.actions.map(actionBtn).join(''), {
        detailHtml: m.launcher.detail.includes(' · ') ? metaJoin(m.launcher.detail.split(' · ')) : esc(m.launcher.detail),
      }),
    ];
    if (m.oldGame) {
      rows.push(row(m.oldGame.label, m.oldGame.actions.map(actionBtn).join(''), { detail: m.oldGame.detail }));
    }

    const games = getGames().filter((g) => !String(g.id).startsWith('demo-'));
    const gameRows = games.map((g) => row(
      g.name,
      `<span class="ls-row-value">${esc(t('Opens through the launcher shortcut'))}</span>`,
      { detail: g.kind || '' },
    ));

    const html = `
      ${alerts.join('')}
      <p class="ls-lead">${esc(m.introNote)}</p>
      ${m.multiAccountNote ? `<p class="ls-note">${esc(m.multiAccountNote)}</p>` : ''}
      <div class="rows">${rows.join('')}</div>
      ${gameRows.length ? `<section><h3>${esc(t('Games'))}</h3><div class="rows">${gameRows.join('')}</div></section>` : ''}
    `;
    patchHtml(body, html);
  }

  async function refresh() {
    loadError = '';
    try {
      status = await api.steamStatus();
    } catch (e) {
      loadError = errText(e);
    }
    if (alive) draw();
  }

  async function runSteam(command, args) {
    if (busy) return;
    busy = true;
    actionError = '';
    draw();
    try {
      const msg = await command(args);
      toast(fromBackend(msg), 'ok');
    } catch (e) {
      actionError = errText(e);
      toast(actionError, 'error');
    }
    busy = false;
    await refresh();
  }

  const onClick = (e) => {
    const btn = e.target.closest('[data-st]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.st) {
      case 'refresh':
        actionError = '';
        refresh();
        return;
      case 'steam-add-launcher':
        runSteam(api.steamAdd);
        return;
      case 'steam-remove-launcher':
        runSteam(api.steamRemove, { target: 'launcher' });
        return;
      case 'steam-remove-game':
        runSteam(api.steamRemove, { target: 'game' });
        return;
    }
  };

  host.addEventListener('click', onClick);
  draw();
  refresh();

  return () => {
    alive = false;
    host.removeEventListener('click', onClick);
  };
}
