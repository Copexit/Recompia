// Pure HTML section builders for the Marquee setup flow (files list, details, preflight checks, options, co-op).
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { button, esc, icon, problem, row, textField, toggleSwitch } from '../ui/index.js';
import {
  candidateVerdict,
  coopSetupCopy,
  failedPreflightChecks,
  nameOf,
  playTestNoteText,
  preflightFixFor,
  sortPreflightChecks,
  warnPreflightChecks,
} from '../setup-model.js';

const LAYOUT = `Game/
  base/
    exefs/    main, sdk, subsdk0, rtld, main.npdm
    romfs/
  updates/<version>/
    exefs/
    romfs/
  aoc/<add-on id>/romfs/    optional`;

export function filesListHtml(s, flow) {
  const report = flow.report;
  const rows = [];

  if (report?.candidates?.length) {
    for (const c of report.candidates) {
      const v = candidateVerdict(c, report.chosen);
      const failSummary = !v.ok && v.failedChecks.length
        ? `${v.label}: ${v.failedChecks.slice(0, 2).map((k) => fromBackend(k.label)).join(', ')}`
        : v.label;
      const leadIcon = v.icon
        ? `<span class="row-icon ${v.ok ? 'ok' : 'bad'}">${icon(v.icon)}</span>`
        : '<span class="row-icon" aria-hidden="true"></span>';
      rows.push(`<div class="row">
        ${leadIcon}
        <div class="row-text">
          <span class="row-label">${esc(nameOf(c.kind, c.version))}</span>
          <small class="row-detail">${esc(failSummary)}</small>
        </div>
      </div>`);
    }
  } else if (s.app?.dump) {
    rows.push(`<div class="row">
      <span class="row-icon ok">${icon('check')}</span>
      <div class="row-text">
        <span class="row-label">${esc(nameOf(s.app.dump.kind, s.app.dump.version))}</span>
        <small class="row-detail">${esc(t('Will be used'))}</small>
      </div>
    </div>`);
  }

  const aoc = report?.aoc ?? [];
  if (aoc.length) {
    rows.push(`<div class="row">
      <span class="row-icon ok">${icon('check')}</span>
      <div class="row-text">
        <span class="row-label">${esc(t('Add-on content: {count} found', { count: aoc.length }))}</span>
        <small class="row-detail">${esc(t('Will be included'))}</small>
      </div>
    </div>`);
  }

  if (!rows.length) return '';
  return `<div class="rows files">${rows.join('')}</div>`;
}

function candidateDetailHtml(c, chosen) {
  const v = candidateVerdict(c, chosen);
  const checks = (c.checks ?? []).map((k) => `<li class="${k.ok ? 'ok' : 'bad'}">${icon(k.ok ? 'circle-check' : 'circle-x')}<span>${esc(fromBackend(k.label))}</span></li>`);
  return `<div class="setup-cand-detail">
    <div class="setup-cand-head">
      <strong>${esc(nameOf(c.kind, c.version))}</strong>
      <span class="tag">${esc(v.label)}</span>
    </div>
    <div class="mono dim selectable">${esc(c.path)}</div>
    ${v.state === 'unneeded' || !checks.length ? '' : `<ul class="setup-cand-checks">${checks.join('')}</ul>`}
  </div>`;
}

export function detailsHtml(flow) {
  const r = flow.report;
  const aoc = r?.aoc ?? [];
  return `<details class="setup-details" id="setup-details">
    <summary>${icon('chevron-right')}<span>${esc(t('Show details'))}</span></summary>
    <div class="setup-details-body">
      ${(r?.candidates ?? []).map((c) => candidateDetailHtml(c, r.chosen)).join('')}
      ${aoc.length ? `<p>${esc(t('Add-on content: {count} found', { count: aoc.length }))} (<span class="selectable">${aoc.map(esc).join(', ')}</span>)</p>` : ''}
      <p>${esc(t('Pick the folder that contains base/ or updates/ (or exefs/ and romfs/), for example Game_v3.0.0 — or choose a .nup or .nx file.'))}</p>
      <pre class="setup-tree selectable">${esc(LAYOUT)}</pre>
      <p>${esc(t('The files must already be decrypted. With several game versions in it, the newest one Recompia supports is used.'))}</p>
      <p>${esc(t('A .nup or .nx is unpacked once into nup_dump next to the game and needs the free space of the full game. Add-ons (DLC) in it are unpacked to nup_dump/aoc and found on their own.'))}</p>
      <p>${esc(t('The launcher only reads this folder and never writes to it (a .nup or .nx is unpacked into its own copy).'))}</p>
      <p>${esc(t("DLC comes as a decrypted .nsp: press Add DLC (or drop the file here) and its add-on is unpacked into the folder pkp.ini's aoc_dir names, aoc next to the game when it names none."))}</p>
    </div>
  </details>`;
}

export function pathFormHtml(flow) {
  return `<form class="setup-path-form" data-setup-form="path">
    ${textField('setup-path-input', flow.saved, 'C:/path/to/Game', { mono: true, label: t('Game files path') })}
    ${button(t('Use this path'), { type: 'submit' })}
    ${button(t('Cancel'), { variant: 'quiet', attrs: { 'data-setup-act': 'cancel-type' } })}
  </form>`;
}

export function preflightChecksHtml(pre, flow, { canOpenSettings }) {
  if (!pre?.checks?.length) return '';
  // Blocking items and warnings are already shown above the Set up button; keep passing checks here.
  const items = sortPreflightChecks(pre.checks).filter((c) => c.level === 'ok');
  if (!items.length) return '';
  const rowsHtml = items.map((c) => {
    const isFail = c.level === 'fail';
    const isWarn = c.level === 'warn';
    const isOk = c.level === 'ok';
    const fix = preflightFixFor(c, { gentle: flow.gentle, canOpenSettings });
    const title = fromBackend(c.title);
    const detail = fromBackend(c.detail);
    const iconCls = isFail ? ' fail' : isWarn ? ' warn' : isOk ? ' ok' : '';
    const iconName = isOk ? 'check' : isFail ? 'circle-x' : 'triangle-alert';
    return `<div class="row">
      <span class="setup-check-icon${iconCls}">${icon(iconName)}</span>
      <div class="row-text">
        <span class="row-label">${esc(title)}${isFail ? `<span class="tag danger">${esc(t('Must be fixed'))}</span>` : ''}</span>
        ${detail ? `<small class="row-detail selectable">${esc(detail)}</small>` : ''}
      </div>
      ${fix ? `<div class="row-control">${button(fix.label, { variant: 'sm', icon: fix.icon, attrs: { 'data-setup-act': fix.action } })}</div>` : ''}
    </div>`;
  }).join('');

  return `<section>
    <h2>${esc(t('Checks'))}</h2>
    <div class="rows setup-checks-list">${rowsHtml}</div>
    ${!pre.blocked ? `<div class="acts">${button(t('Check again'), { variant: 'sm', icon: 'refresh-cw', busy: flow.checkingPreflight, disabled: flow.checkingPreflight, attrs: { 'data-setup-act': 'recheck-preflight' } })}</div>` : ''}
  </section>`;
}

export function preflightWarnBannerHtml(pre, flow, { canOpenSettings = true } = {}) {
  const warns = warnPreflightChecks(pre);
  if (!warns.length) return '';
  const expanded = !!flow.warnsExpanded;
  const rest = warns.length - 1;
  const itemsHtml = `<ul class="setup-block-fails setup-warn-list">${warns.map((c, i) => {
    const fix = preflightFixFor(c, { gentle: flow.gentle, canOpenSettings });
    return `<li data-warn-id="${esc(c.id)}"${i > 0 ? ' class="setup-warn-extra"' : ''}>
      <div class="setup-block-fail-tx">
        <strong>${esc(fromBackend(c.title))}</strong>
        ${c.detail ? `<span class="selectable">${esc(fromBackend(c.detail))}</span>` : ''}
      </div>
      ${fix ? button(fix.label, { variant: 'sm', icon: fix.icon, attrs: { 'data-setup-act': fix.action } }) : ''}
    </li>`;
  }).join('')}</ul>`;
  const toggleBtn = rest > 0
    ? button(
        expanded
          ? t('Show fewer')
          : (rest === 1 ? t('1 more warning') : t('{count} more warnings', { count: rest })),
        {
          variant: 'quiet sm setup-warn-toggle',
          icon: expanded ? 'chevron-up' : 'chevron-down',
          attrs: { 'data-setup-act': 'toggle-warns', 'aria-expanded': expanded ? 'true' : 'false' },
        },
      )
    : '';
  return problem({
    tone: 'warn',
    icon: 'triangle-alert',
    cls: `setup-warn-banner${expanded ? ' expanded' : ''}`,
    title: t('Check these before you start'),
    bodyHtml: `${itemsHtml}${toggleBtn ? `<div class="setup-warn-more">${toggleBtn}</div>` : ''}`,
  });
}

export function preflightBlockBannerHtml(pre, flow, { canOpenSettings = true } = {}) {
  if (!pre?.blocked) return '';
  const fails = failedPreflightChecks(pre);
  const failsHtml = fails.length
    ? `<ul class="setup-block-fails">${fails.map((c) => {
        const fix = preflightFixFor(c, { gentle: flow.gentle, canOpenSettings });
        return `<li>
          <div class="setup-block-fail-tx">
            <strong>${esc(fromBackend(c.title))}</strong>
            ${c.detail ? `<span class="selectable">${esc(fromBackend(c.detail))}</span>` : ''}
          </div>
          ${fix ? button(fix.label, { variant: 'primary sm', icon: fix.icon, attrs: { 'data-setup-act': fix.action } }) : ''}
        </li>`;
      }).join('')}</ul>`
    : '';
  return problem({
    tone: 'danger',
    icon: 'triangle-alert',
    title: t("Setup can't start yet"),
    bodyHtml: `<p class="problem-body">${esc(t('Your saves and game files were not changed.'))}</p>${failsHtml}`,
    actions: button(t('Check again'), { variant: 'sm', icon: 'refresh-cw', busy: flow.checkingPreflight, disabled: flow.checkingPreflight, attrs: { 'data-setup-act': 'recheck-preflight' } }),
  });
}

export function optionsSectionHtml(s, flow, { showSmall }) {
  const note = playTestNoteText(flow.playTestNote);
  const items = [];
  if (showSmall) {
    items.push(row(
      t('Packed shader files (about 20 GB smaller)'),
      toggleSwitch('setup-opt-small', flow.small, { attrs: { 'data-setup-opt': 'small' } }),
    ));
  }
  items.push(row(
    t('Slower, keeps the PC usable'),
    toggleSwitch('setup-opt-gentle', flow.gentle, { attrs: { 'data-setup-opt': 'gentle' } }),
  ));
  if (flow.canOptimize) {
    items.push(row(
      t('Optimized build (experimental)'),
      toggleSwitch('setup-opt-optimize', flow.optimize, { attrs: { 'data-setup-opt': 'optimize' } }),
      { detail: t('About 10 % less CPU work per frame. The first build takes about 2.5 times longer: it builds a test version and plays a short automatic session to learn how the game runs.') },
    ));
  }
  items.push(row(
    t('Tune for this CPU'),
    toggleSwitch('setup-opt-tune', flow.tune, { attrs: { 'data-setup-opt': 'tune' } }),
    { detail: t('About 3 to 5 % more fps. The game then only runs on this PC. No extra build time.') },
  ));
  return `<section>
    <h2>${esc(t('Options'))}</h2>
    <div class="rows">${items.join('')}</div>
    ${note ? `<p class="setup-playtest-note">${esc(note)}</p>` : ''}
  </section>`;
}

export function coopSectionHtml(flow) {
  const coop = flow.coop;
  if (!coop) return '';
  const copy = coopSetupCopy(coop);
  if (!copy) return '';
  const errLine = coop.error
    ? `<p class="setup-playtest-note selectable">${esc(t('The last try failed: {error}', { error: fromBackend(coop.error) }))}</p>`
    : '';
  return `<section>
    <h2>${esc(t('Co-op'))}</h2>
    <div class="rows">
      ${row(
        copy.title,
        copy.actionLabel
          ? button(copy.actionLabel, { variant: 'sm', icon: 'wrench', attrs: { 'data-setup-act': 'setup-coop' } })
          : `<span class="row-icon ok">${icon('check')}</span>`,
        { detail: copy.detail },
      )}
    </div>
    ${errLine}
  </section>`;
}
