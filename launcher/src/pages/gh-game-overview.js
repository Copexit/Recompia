// Shared Overview renderer for GitHub-released Dittobyte games.
// Takes a game's description (`spec`) and names no game itself. Patches regions in place so focus and scroll stay intact.
import '../style/games.css';
import { t } from '../i18n.js';
import { formatDate, highlights } from '../markdown.js';
import {
  cancelPlayCountdown,
  countdownBannerHtml,
  isPlayWhenDone,
  playWhenDoneSwitchHtml,
  setPlayWhenDone,
} from '../play-when-done.js';
import { notesOf, versionOf } from '../release-model.js';
import { store } from '../store.js';
import { button, esc, icon, metaJoin, patchHtml, problem, progress, steps } from '../ui/index.js';

function renderAlert(alert) {
  if (!alert) return '';
  const tone = alert.tone === 'warn' ? 'warn' : alert.tone === 'info' ? 'info' : 'danger';
  const otherHtml = alert.otherWays?.length
    ? `<details class="recover-other">
        <summary>${icon('chevron-right')}<span>${esc(t('Other ways'))}</span></summary>
        <div class="recover-other-list">${alert.otherWays.map((a) => button(a.label, {
          variant: a.variant ?? 'sm',
          icon: a.icon ?? '',
          disabled: !!a.disabled,
          reason: a.reason ?? '',
          attrs: { 'data-game-act': a.act, ...(a.focusKey ? { 'data-focus-key': a.focusKey } : {}) },
        })).join('')}</div>
      </details>`
    : '';
  const actionsBlock = alert.actions?.length
    ? `<div class="acts recover-acts">${alert.actions.map((a) => button(a.label, {
      variant: a.variant ?? '',
      icon: a.icon ?? '',
      disabled: !!a.disabled,
      reason: a.reason ?? '',
      attrs: { 'data-game-act': a.act, ...(a.focusKey ? { 'data-focus-key': a.focusKey } : {}) },
    })).join('')}</div>`
    : '';
  const bodyHtml = [
    alert.detail ? `<p class="problem-body selectable">${esc(alert.detail)}</p>` : '',
    alert.hint ? `<p class="recover-hint">${esc(alert.hint)}</p>` : '',
    alert.path ? `<p class="game-path" title="${esc(alert.path)}">${esc(alert.path)}</p>` : '',
    actionsBlock,
    otherHtml,
  ].join('');
  return problem({
    tone,
    icon: alert.icon || '',
    title: alert.title,
    bodyHtml,
    details: alert.details || '',
    dismiss: alert.dismissible ? { label: t('Dismiss'), attrs: { 'data-game-act': 'dismiss-error' } } : null,
  });
}

function renderSetupCard(card) {
  if (!card) return '';
  const stepHtml = card.steps?.items?.length
    ? `<div class="game-steps-wrap">${steps(card.steps.items, card.steps.current)}</div>`
    : '';
  return `<section>
    <h2>${esc(card.title)}</h2>
    ${card.lines?.length ? `<div class="ov-copy">${card.lines.map((l, i) => `<p${i > 0 ? ' class="dim"' : ''}>${esc(l)}</p>`).join('')}</div>` : ''}
    ${card.path ? `<p class="game-path" title="${esc(card.path)}">${esc(card.path)}</p>` : ''}
    ${stepHtml}
    ${card.actions?.length ? `<div class="acts">${card.actions.map((a) => button(a.label, {
      variant: a.variant ?? '',
      icon: a.icon ?? '',
      disabled: !!a.disabled,
      reason: a.reason ?? '',
      attrs: { 'data-game-act': a.act, ...(a.focusKey ? { 'data-focus-key': a.focusKey } : {}) },
    })).join('')}</div>` : ''}
  </section>`;
}

function renderReleaseSection(g, spec) {
  if (!g || !g.supported) return '';
  const releases = notesOf(g);
  const target = g.update && g.latest
    ? releases.find((r) => r.tag === g.latest.tag) || releases[0] || null
    : releases[0] || null;

  if (!target) {
    if (g.release_error === 'not_public') return '';
    if (!g.installed && !spec.playable(g)) return '';
    return `<section>
      <h2>${esc(t('What changed'))}</h2>
      <p class="dim">${esc(t('Patch notes load when you are online.'))}</p>
      <div class="acts">
        ${button(t('Try again'), { variant: 'sm', icon: 'refresh-cw', attrs: { 'data-game-act': 'refresh-notes' } })}
      </div>
    </section>`;
  }

  const ver = versionOf(target.tag);
  const dateStr = formatDate(target.date);
  const heading = g.update && g.latest?.tag === target.tag
    ? t('New in {version}', { version: ver })
    : t('What changed');
  const lines = highlights(target.body, 5);
  const metaParts = [g.update ? '' : ver, dateStr].filter(Boolean);
  const showUpdateOffer = !!spec.canUpdateAndPlay?.(g);

  return `<section>
    <h2>${esc(heading)}</h2>
    ${metaParts.length ? `<p class="news-meta num cut" title="${esc(metaParts.join(' · '))}">${metaJoin(metaParts)}</p>` : ''}
    ${lines.length
      ? `<ul class="news-list">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
      : `<p class="dim">${esc(target.name || ver)}</p>`}
    <div class="acts">
      ${showUpdateOffer ? button(t('Update and play'), { variant: 'sm', icon: 'play', attrs: { 'data-game-act': 'update-and-play', 'data-focus-key': 'ov-update-and-play' } }) : ''}
      ${showUpdateOffer ? button(t('Update'), { variant: 'sm', icon: 'download', attrs: { 'data-game-act': 'download', 'data-focus-key': 'ov-update-only' } }) : ''}
      ${button(t('Releases'), { variant: 'sm', attrs: { 'data-subpage': spec.notesSubpage || 'notes', 'data-focus-key': 'ov-notes' } })}
    </div>
  </section>`;
}

function renderFacts(rows) {
  if (!rows?.length) return '';
  return `<h2>${esc(t('At a glance'))}</h2><dl>${rows.map((r) => {
    const valCls = r.mono ? 'game-path cut' : 'num';
    const titleAttr = r.title ? ` title="${esc(r.title)}"` : '';
    let dd = `<span class="${valCls}"${titleAttr}>${esc(r.value)}</span>`;
    if (r.subpage) {
      dd = `<button type="button" class="facts-link" data-subpage="${esc(r.subpage)}" data-focus-key="fact-${esc(r.subpage)}">${esc(r.value)}${icon('chevron-right')}</button>`;
    } else if (r.openTab) {
      dd = `<button type="button" class="facts-link" data-open-tab="${esc(r.openTab)}" data-focus-key="fact-${esc(r.openTab)}">${esc(r.value)}${icon('chevron-right')}</button>`;
    }
    return `<div class="facts-row"><dt>${esc(r.label)}</dt><dd${titleAttr}>${dd}</dd></div>`;
  }).join('')}</dl>`;
}

export function renderGameOverview(host, ctx, spec) {
  host.innerHTML = `<div class="two">
    <div id="ov-main">
      <div id="ov-countdown"></div>
      <div id="ov-alerts"></div>
      <div id="ov-live" hidden></div>
      <div id="ov-body"></div>
    </div>
    <aside class="facts" id="ov-facts" aria-label="${esc(t('At a glance'))}"></aside>
  </div>`;

  const countdownEl = host.querySelector('#ov-countdown');
  const alertsEl = host.querySelector('#ov-alerts');
  const liveEl = host.querySelector('#ov-live');
  const bodyEl = host.querySelector('#ov-body');
  const factsEl = host.querySelector('#ov-facts');

  let liveKind = '';

  function drawLive(g, starting) {
    const tk = spec.taskInfo(g);
    if (!tk) {
      liveEl.hidden = true;
      liveKind = '';
      return;
    }
    liveEl.hidden = false;
    if (liveKind !== tk.kind) {
      liveKind = tk.kind;
      liveEl.innerHTML = `<section class="task-block">
        <h2 id="ov-task-head">${esc(tk.heading)}</h2>
        <div class="task-pc-row">
          <p class="task-pc num" id="ov-task-pc"></p>
          <div class="acts" id="ov-task-acts"></div>
        </div>
        ${progress(null, { label: tk.heading, id: 'ov-task-bar' })}
        <p class="task-msg num" id="ov-task-msg"></p>
        <div id="ov-task-steps"></div>
        <p class="task-sub" id="ov-task-sub"></p>
      </section>`;
    }

    const headEl = liveEl.querySelector('#ov-task-head');
    if (headEl && headEl.textContent !== tk.heading) headEl.textContent = tk.heading;

    const pcEl = liveEl.querySelector('#ov-task-pc');
    if (pcEl) pcEl.textContent = tk.pct == null ? '…' : `${tk.pct}%`;

    const actsEl = liveEl.querySelector('#ov-task-acts');
    if (actsEl) {
      const jobKey = tk.pwdJobKey || '';
      const swId = jobKey ? `ov-pwd-${jobKey.replace(/[^a-z0-9]/gi, '-')}` : '';
      const existingSw = swId ? actsEl.querySelector(`#${swId}`) : null;
      if (actsEl.dataset.actKey !== jobKey) {
        actsEl.dataset.actKey = jobKey;
        patchHtml(actsEl, jobKey ? playWhenDoneSwitchHtml(jobKey, swId) : '');
      } else if (existingSw) {
        existingSw.setAttribute('aria-checked', isPlayWhenDone(jobKey) ? 'true' : 'false');
      }
    }

    const barEl = liveEl.querySelector('#ov-task-bar');
    if (barEl) {
      const fillEl = barEl.querySelector('i');
      if (tk.pct == null) {
        barEl.setAttribute('data-indeterminate', '');
        barEl.removeAttribute('aria-valuenow');
      } else {
        barEl.removeAttribute('data-indeterminate');
        barEl.setAttribute('aria-valuenow', String(tk.pct));
        if (fillEl) fillEl.style.width = `${tk.pct}%`;
      }
    }

    const msgEl = liveEl.querySelector('#ov-task-msg');
    if (msgEl) {
      msgEl.textContent = tk.message || '';
      msgEl.title = tk.message || '';
      msgEl.hidden = !tk.message;
    }

    const stepsEl = liveEl.querySelector('#ov-task-steps');
    if (stepsEl) {
      const html = tk.steps?.items?.length ? steps(tk.steps.items, tk.steps.current) : '';
      patchHtml(stepsEl, html);
    }

    const subEl = liveEl.querySelector('#ov-task-sub');
    if (subEl) {
      const sub = tk.sub ?? t('You can go back or start another game. This goes on.');
      subEl.textContent = sub;
      subEl.hidden = !sub;
    }
  }

  function draw(s) {
    const g = spec.status(s);
    const starting = !!spec.starting(s);
    const alert = spec.alert(g, starting, s);
    const cdHtml = spec.gameId ? countdownBannerHtml(spec.gameId, spec.gameName || ctx?.game?.name || spec.gameId) : '';
    patchHtml(countdownEl, cdHtml);
    patchHtml(alertsEl, renderAlert(alert));
    drawLive(g, starting);

    const setupHtml = spec.busy(g) ? '' : renderSetupCard(spec.setupCard(g, starting));
    const notesHtml = renderReleaseSection(g, spec);
    patchHtml(bodyEl, setupHtml + notesHtml);

    patchHtml(factsEl, renderFacts(spec.facts(g, s, ctx)));
  }

  const onClick = (e) => {
    const pwdBtn = e.target.closest('[data-pwd-job]');
    if (pwdBtn && !pwdBtn.disabled) {
      const next = pwdBtn.getAttribute('aria-checked') !== 'true';
      setPlayWhenDone(pwdBtn.dataset.pwdJob, next);
      return;
    }
    if (e.target.closest('[data-pwd-cancel]')) {
      cancelPlayCountdown();
      return;
    }
    const sub = e.target.closest('[data-subpage]');
    if (sub) {
      ctx?.openSubpage?.(sub.dataset.subpage);
      return;
    }
    const tab = e.target.closest('[data-open-tab]');
    if (tab) {
      ctx?.openTab?.(tab.dataset.openTab);
      return;
    }
    const act = e.target.closest('[data-game-act]');
    if (!act || act.disabled) return;
    spec.onAction(act.dataset.gameAct, ctx, () => draw(store.state));
  };

  host.addEventListener('click', onClick);
  ctx?.on?.(draw);
  draw(store.state);
  const unmount = spec.onMount?.(ctx, () => draw(store.state));

  return () => {
    host.removeEventListener('click', onClick);
    if (typeof unmount === 'function') unmount();
  };
}
