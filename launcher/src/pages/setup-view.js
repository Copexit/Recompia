// Shared Marquee UI renderer for setup and not-ready Overview states.
// Mounts into Overview (#ov-setup) when Recompia is not ready, and into recompia-setup.js as a sub-page.
// Patches live progress, toggles, estimates and preflight checks in place so focus, scroll and typed text stay intact.
import '../style/setup.css';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { needsFinish, setupOverallPct, setupStepOf, setupStepText } from '../action.js';
import { store } from '../store.js';
import { isPlayWhenDone, playWhenDoneSwitchHtml, setPlayWhenDone } from '../play-when-done.js';
import { createStuckTracker } from '../stuck-model.js';
import { button, esc, icon, patchHtml, problem, progress, steps, toast } from '../ui/index.js';
import {
  SETUP_KINDS,
  createEtaTracker,
  estimateText,
  firstSetupInfoText,
  plainSetupError,
  plainSetupProgress,
  playTestNoteText,
  preflightFixFor,
  setupActionOf,
  setupHeading,
  setupStepLabels,
  viewOf,
} from '../setup-model.js';
import {
  coopSectionHtml,
  detailsHtml,
  filesListHtml,
  optionsSectionHtml,
  pathFormHtml,
  preflightBlockBannerHtml,
  preflightChecksHtml,
  preflightWarnBannerHtml,
} from './setup-sections.js';
import {
  cancelChange,
  getFlow,
  loadSaved,
  markWarningsSeen,
  pickDlc,
  pickFolder,
  pickPackage,
  pollSetupActivity,
  refreshCoopMeta,
  refreshOverviewMeta,
  refreshPreflight,
  resetFlowForMount,
  runCancelUnpack,
  runOpenGameDir,
  runOpenSetupLog,
  runPauseSetup,
  runRestartSetupStep,
  runStartSetup,
  saveGentle,
  saveOption,
  saveSmall,
  setFlowFlags,
  subscribeFlow,
  takePath,
  takePaths,
} from './setup-flow.js';

/**
 * Mounts the Marquee setup flow into `host`.
 * `opts.mode`: 'overview' (inside Recompia Overview when not ready) | 'subpage' (recompia-setup.js).
 */
export function mountSetupView(host, ctx, opts = {}) {
  const isSubpage = opts.mode === 'subpage';
  if (isSubpage) {
    resetFlowForMount({ change: !!opts.change, again: !!opts.again });
  }

  host.innerHTML = `<div class="setup-view" id="setup-view-root"></div>`;
  const root = host.querySelector('#setup-view-root');
  const eta = createEtaTracker();
  const stuck = createStuckTracker();
  let stuckTimer = null;
  let shownView = '';
  let shownKey = '';
  let alive = true;

  const canOpenSettings = () => {
    const tabs = ctx?.game?.tabs?.(store.state, ctx.mode) ?? [];
    return tabs.some((tb) => tb.id === 'settings');
  };

  function primaryButtonHtml(s, view, flow) {
    const a = setupActionOf(s, view, flow.preflight);
    return button(a.label, {
      variant: 'primary',
      icon: a.icon,
      busy: a.busy,
      disabled: a.disabled,
      reason: a.reason,
      id: 'setup-primary-btn',
      attrs: { 'data-setup-act': 'primary', 'data-focus': '' },
    });
  }

  function renderViewMarkup(s, view, flow) {
    const kind = s.app?.readiness?.kind;
    const savedPath = flow.report?.path || s.app?.dump?.path || flow.saved;
    const canCancel = flow.changing && (s.app?.dump || flow.saved);

    switch (view) {
      case 'loading':
        return `<section><h2>${esc(t('Loading'))}</h2></section>`;

      case 'down':
        return problem({
          tone: 'danger',
          icon: 'triangle-alert',
          title: t('The launcher is not answering'),
          body: t('The launcher could not reach its background service. Try again, or restart the launcher.'),
          details: s.loadError || '',
          actions: button(t('Try again'), { variant: 'primary', icon: 'refresh-cw', attrs: { 'data-setup-act': 'refresh', 'data-focus': '' } }),
        });

      case 'choose': {
        const firstRun = !flow.changing && kind === 'no_files';
        return `<section>
          <h2>${esc(t('Choose your game files'))}</h2>
          <p class="setup-lead">${esc(t('You need your own copy of the game. None is included.'))} ${esc(t("Choose your game file or folder. We'll check it for you."))}</p>
          <p class="setup-lead" id="setup-choose-need">${esc(t('A decrypted copy: a folder with the base game or update, or one .nup or .nx file.'))}</p>
          ${firstRun ? `<p class="setup-lead dim num" id="setup-choose-fact">${esc(firstSetupInfoText(flow.preflight?.need_bytes))}</p>` : ''}
          <p class="setup-lead dim">${esc(t('The launcher only reads this folder and never writes to it (a .nup or .nx is unpacked into its own copy).'))}</p>
          <div class="acts">
            ${button(t('Choose a folder'), { variant: 'primary', icon: 'folder-open', attrs: { 'data-setup-act': 'folder', 'data-focus': '' } })}
            ${button(t('Choose a .nup or .nx file'), { icon: 'file-archive', attrs: { 'data-setup-act': 'package' } })}
            ${flow.typing ? '' : button(t('Enter a path'), { attrs: { 'data-setup-act': 'type' } })}
            ${canCancel ? button(t('Cancel'), { variant: 'quiet', attrs: { 'data-setup-act': 'cancel-change' } }) : ''}
          </div>
          ${flow.typing ? pathFormHtml(flow) : ''}
          ${detailsHtml(flow)}
        </section>`;
      }

      case 'checking':
        return `<section>
          <h2>${esc(t('Checking your game files'))}</h2>
          <div class="setup-checking">
            ${icon('loader-circle', 'spin')}
            <span class="mono dim cut selectable" title="${esc(typeof flow.checking === 'string' ? flow.checking : flow.saved)}">${esc(typeof flow.checking === 'string' ? flow.checking : flow.saved)}</span>
          </div>
        </section>`;

      case 'bad': {
        const errors = flow.error
          ? [flow.error]
          : flow.report?.errors?.length
            ? flow.report.errors.map(fromBackend)
            : [fromBackend(s.app?.readiness?.detail) || t('These files cannot be used.')];
        const foundHtml = filesListHtml(s, flow);
        const badBodyHtml = `${errors.map((m) => `<p class="problem-body selectable">${esc(m)}</p>`).join('')}${flow.typing ? pathFormHtml(flow) : ''}${detailsHtml(flow)}`;
        const badActions = [
          button(t('Choose a folder'), { variant: 'primary', icon: 'folder-open', attrs: { 'data-setup-act': 'folder', 'data-focus': '' } }),
          button(t('Choose a .nup or .nx file'), { icon: 'file-archive', attrs: { 'data-setup-act': 'package' } }),
          flow.typing ? '' : button(t('Enter a path'), { attrs: { 'data-setup-act': 'type' } }),
          s.app?.dump ? button(t('Cancel'), { variant: 'quiet', attrs: { 'data-setup-act': 'cancel-change' } }) : '',
        ].join('');
        return `${problem({
          tone: 'danger',
          icon: 'triangle-alert',
          title: t('These game files will not work'),
          bodyHtml: badBodyHtml,
          actions: badActions,
        })}
        ${flow.report?.path || foundHtml ? `<section>
          <h2>${esc(t('What was found'))}</h2>
          ${flow.report?.path ? `<p class="dim mono cut selectable setup-path-line" title="${esc(flow.report.path)}">${esc(flow.report.path)}</p>` : ''}
          ${foundHtml}
        </section>` : ''}`;
      }

      case 'unpack':
        return `<section class="setup-progress">
          <h2>${esc(t('Unpacking your game files'))}</h2>
          <div class="setup-pc-row">
            <p class="setup-pc num" id="setup-pct"></p>
            <div class="acts">
              ${button(t('Cancel'), { icon: 'x', attrs: { 'data-setup-act': 'cancel-unpack', 'data-focus': '' } })}
            </div>
          </div>
          ${progress(null, { label: t('Unpacking progress'), id: 'setup-bar' })}
          <p class="mono dim cut setup-msg" id="setup-unpack-file"></p>
        </section>`;

      case 'noexe':
        return problem({
          tone: 'danger',
          icon: 'triangle-alert',
          title: t('The game is missing'),
          body: t('The game program was not found in the current game folder. Choose the folder where the game is installed, or check again.'),
          details: fromBackend(s.app?.readiness?.detail),
          actions: [
            canOpenSettings() ? button(t('Choose game folder'), { variant: 'primary', icon: 'folder-open', attrs: { 'data-setup-act': 'open-settings', 'data-focus': '' } }) : '',
            button(t('Open folder'), { variant: canOpenSettings() ? '' : 'primary', icon: 'folder-open', attrs: { 'data-setup-act': 'open-game-dir' } }),
            button(t('Check again'), { variant: 'quiet', icon: 'refresh-cw', attrs: { 'data-setup-act': 'refresh' } }),
          ].join(''),
        });

      case 'mixed':
        return problem({
          tone: 'danger',
          icon: 'triangle-alert',
          title: t('Not ready'),
          body: t('Only part of an update is installed, so the game files do not match. Extract the full release zip over this folder, then check again.'),
          details: fromBackend(s.app?.readiness?.detail),
          actions: [
            button(t('Check again'), { variant: 'primary', icon: 'refresh-cw', attrs: { 'data-setup-act': 'refresh', 'data-focus': '' } }),
            button(t('Open folder'), { icon: 'folder-open', attrs: { 'data-setup-act': 'open-game-dir' } }),
          ].join(''),
        });

      case 'running':
        return `<div id="setup-stuck-slot"></div>
        <section class="setup-progress">
          <h2>${esc(t('Setting up'))}</h2>
          <div class="setup-pc-row">
            <p class="setup-pc num" id="setup-pct"></p>
            <div class="acts">
              ${playWhenDoneSwitchHtml('recompia:setup', 'setup-pwd-sw')}
              ${button(t('Pause'), { icon: 'pause', id: 'setup-pause-btn', attrs: { 'data-setup-act': 'pause', 'data-focus': '' } })}
              ${button(t('Open setup log'), { icon: 'file-text', attrs: { 'data-setup-act': 'log' } })}
            </div>
          </div>
          ${progress(null, { label: t('Setup progress'), id: 'setup-bar' })}
          <p class="setup-msg dim num" id="setup-msg"></p>
          <p class="setup-eta dim num" id="setup-eta" hidden></p>
          ${steps(setupStepLabels(s.setup?.progress?.phase), 0, { id: 'setup-steps' })}
          <details class="tech-details" id="setup-raw-details" hidden>
            <summary>${icon('chevron-right')}<span>${esc(t('Show details'))}</span></summary>
            <pre class="tech-details-pre selectable" id="setup-raw-msg"></pre>
          </details>
          <p class="dim setup-note">${esc(t('You can go back or start another game. This goes on.'))} ${esc(t('Finished work is kept.'))}</p>
        </section>`;

      case 'error': {
        const err = plainSetupError(s.setup?.progress?.message);
        const diskFix = err.kind === 'disk'
          ? preflightFixFor({ id: 'disk', level: 'fail' }, { canOpenSettings: canOpenSettings() })
          : null;
        const errActions = [
          `<span id="setup-primary-slot">${primaryButtonHtml(s, view, flow)}</span>`,
          diskFix ? button(diskFix.label, { icon: diskFix.icon, attrs: { 'data-setup-act': diskFix.action } }) : '',
          button(t('Change game files'), { icon: 'folder-open', attrs: { 'data-setup-act': 'change' } }),
          button(t('Open setup log'), { icon: 'file-text', attrs: { 'data-setup-act': 'log' } }),
          s.app?.readiness?.kind === 'ready' ? button(t('Play'), { variant: 'quiet', icon: 'play', disabled: !!s.starting, reason: s.starting ? t('One moment') : '', attrs: { 'data-setup-act': 'play' } }) : '',
        ].join('');
        return `${problem({
          tone: 'danger',
          icon: 'triangle-alert',
          title: t('Setup stopped'),
          bodyHtml: `<p class="problem-body">${esc(err.summary)}</p><p class="problem-meta">${esc(t('Finished work is kept.'))}</p>`,
          details: err.raw,
          actions: errActions,
        })}
        ${optionsSectionHtml(s, flow, { showSmall: false })}`;
      }

      case 'paused':
        return `<div id="setup-preflight-banner"></div>
        <div id="setup-preflight-top"></div>
        <section>
          <h2>${esc(t('Setup paused'))}</h2>
          <p class="setup-lead dim">${esc(t('Finished work is kept.'))}</p>
          ${savedPath ? `<p class="dim mono cut selectable setup-path-line" title="${esc(savedPath)}">${esc(savedPath)}</p>` : ''}
          <div class="acts">
            <span id="setup-primary-slot">${primaryButtonHtml(s, view, flow)}</span>
            ${button(t('Change'), { icon: 'folder-open', attrs: { 'data-setup-act': 'change' } })}
            ${button(t('Add DLC'), { icon: 'plus', attrs: { 'data-setup-act': 'dlc' } })}
            ${button(t('Open setup log'), { variant: 'quiet', icon: 'file-text', attrs: { 'data-setup-act': 'log' } })}
          </div>
          <p class="dim num setup-fact" id="setup-fact"></p>
          <small class="disabled-why" id="setup-disabled-why" hidden></small>
          ${filesListHtml(s, flow)}
        </section>
        <div id="setup-preflight-warn"></div>
        ${optionsSectionHtml(s, flow, { showSmall: false })}
        ${detailsHtml(flow)}`;

      case 'setup': {
        const finish = needsFinish(kind);
        const showDetail = finish || !['setup', 'resume', 'ready'].includes(kind);
        return `<div id="setup-preflight-banner"></div>
        <div id="setup-preflight-top"></div>
        <section>
          <h2>${esc(setupHeading(s, flow))}</h2>
          ${showDetail && s.app?.readiness?.detail ? `<p class="setup-lead selectable">${esc(fromBackend(s.app.readiness.detail))}</p>` : ''}
          ${savedPath ? `<p class="dim mono cut selectable setup-path-line" title="${esc(savedPath)}">${esc(savedPath)}</p>` : ''}
          <div class="acts">
            <span id="setup-primary-slot">${primaryButtonHtml(s, view, flow)}</span>
            ${button(t('Change'), { icon: 'folder-open', attrs: { 'data-setup-act': 'change' } })}
            ${button(t('Add DLC'), { icon: 'plus', attrs: { 'data-setup-act': 'dlc' } })}
            ${flow.again ? button(t('Cancel'), { variant: 'quiet', attrs: { 'data-setup-act': 'not-again' } }) : ''}
          </div>
          <p class="dim num setup-fact" id="setup-fact"></p>
          <small class="disabled-why" id="setup-disabled-why" hidden></small>
          ${filesListHtml(s, flow)}
        </section>
        <div id="setup-preflight-warn"></div>
        ${optionsSectionHtml(s, flow, { showSmall: kind === 'setup' })}
        ${detailsHtml(flow)}`;
      }

      case 'done': {
        const note = playTestNoteText(flow.playTestNote);
        return `<section>
          <h2>${esc(s.setup?.progress?.state === 'done' ? t('Setup finished') : t('Ready to play'))}</h2>
          ${savedPath ? `<p class="dim mono cut selectable setup-path-line" title="${esc(savedPath)}">${esc(savedPath)}</p>` : ''}
          ${note ? `<p class="setup-playtest-note">${esc(note)}</p>` : ''}
          <div class="acts">
            ${button(t('Set up again'), { icon: 'wrench', attrs: { 'data-setup-act': 'again', 'data-focus': '' } })}
            ${button(t('Change'), { icon: 'folder-open', attrs: { 'data-setup-act': 'change' } })}
            ${button(t('Add DLC'), { icon: 'plus', attrs: { 'data-setup-act': 'dlc' } })}
            ${button(t('Open setup log'), { variant: 'quiet', icon: 'file-text', attrs: { 'data-setup-act': 'log' } })}
          </div>
          ${filesListHtml(s, flow)}
          ${detailsHtml(flow)}
        </section>
        ${coopSectionHtml(flow)}`;
      }

      default:
        return '';
    }
  }

  /** Computes a coarse key for structural changes so live ticks never rewrite mounted markup. */
  function structureKey(s, view, flow) {
    if (view === 'running' || view === 'unpack') return view;
    const kind = s.app?.readiness?.kind ?? '';
    const path = flow.report?.path || s.app?.dump?.path || flow.saved;
    const cands = (flow.report?.candidates ?? []).map((c) => `${c.path}:${c.ok}`).join('|');
    const aoc = (flow.report?.aoc ?? []).join(',');
    const coop = flow.coop ? `${flow.coop.state}:${flow.coop.error}` : '';
    return JSON.stringify([
      view, kind, path, cands, aoc,
      flow.typing, flow.changing, flow.again, flow.error, flow.canOptimize, flow.playTestNote,
      s.loadError, s.app?.readiness?.detail, view === 'error' ? s.setup?.progress?.message : '',
      coop,
    ]);
  }

  function patchLive(s, view, flow) {
    root.classList.toggle('setup-dropping', !!s.dragging && !['running', 'unpack', 'checking'].includes(view));

    if (view === 'choose') {
      const chooseFact = root.querySelector('#setup-choose-fact');
      if (chooseFact) {
        const txt = firstSetupInfoText(flow.preflight?.need_bytes);
        if (chooseFact.textContent !== txt) chooseFact.textContent = txt;
      }
    }

    // Patch build option switches in place
    for (const [id, on] of [
      ['setup-opt-small', flow.small],
      ['setup-opt-gentle', flow.gentle],
      ['setup-opt-optimize', flow.optimize],
      ['setup-opt-tune', flow.tune],
    ]) {
      const sw = root.querySelector(`#${id}`);
      if (sw) sw.setAttribute('aria-checked', on ? 'true' : 'false');
    }

    // Patch primary button & preflight regions in place
    if (view === 'setup' || view === 'paused' || view === 'error') {
      const priSlot = root.querySelector('#setup-primary-slot');
      if (priSlot) {
        const a = setupActionOf(s, view, flow.preflight);
        const btn = priSlot.querySelector('#setup-primary-btn');
        if (btn) {
          btn.disabled = !!a.disabled;
          btn.toggleAttribute('aria-busy', !!a.busy);
          if (a.disabled && a.reason) {
            btn.title = a.reason;
            btn.setAttribute('aria-description', a.reason);
          } else {
            btn.removeAttribute('title');
            btn.removeAttribute('aria-description');
          }
          const span = btn.querySelector('span');
          if (span && span.textContent !== a.label) span.textContent = a.label;
        }
        const whyEl = root.querySelector('#setup-disabled-why');
        if (whyEl) {
          const showWhy = !!a.disabled && !!a.reason && !flow.preflight?.blocked;
          whyEl.textContent = showWhy ? a.reason : '';
          whyEl.hidden = !showWhy;
        }
      }

      const factEl = root.querySelector('#setup-fact');
      if (factEl) {
        const needBytes = flow.preflight?.need_bytes ?? null;
        const txt = estimateText(s, view, { gentle: flow.gentle, needBytes });
        if (factEl.textContent !== txt) factEl.textContent = txt;
      }

      const pre = flow.preflight;
      const bannerSlot = root.querySelector('#setup-preflight-banner');
      const topChecksSlot = root.querySelector('#setup-preflight-top');
      const warnChecksSlot = root.querySelector('#setup-preflight-warn');
      if (bannerSlot && topChecksSlot && warnChecksSlot) {
        const optsFix = { canOpenSettings: canOpenSettings() };
        const hasBlocks = !!pre?.blocked;
        const hasWarns = !!(pre?.warnings > 0 || (pre?.checks ?? []).some((c) => c.level === 'warn'));
        patchHtml(bannerSlot, hasBlocks ? preflightBlockBannerHtml(pre, flow, optsFix) : '');
        patchHtml(topChecksSlot, hasWarns ? preflightWarnBannerHtml(pre, flow, optsFix) : '');
        patchHtml(warnChecksSlot, (hasBlocks || hasWarns) ? preflightChecksHtml(pre, flow, optsFix) : '');
        if (hasWarns) {
          scanVisibleWarnings();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scanVisibleWarnings);
        }
      }
    }

    // Patch running progress in place
    if (view === 'running') {
      const p = s.setup?.progress ?? {};
      const { step } = setupStepOf(p);
      const pct = setupOverallPct(p);
      const pctEl = root.querySelector('#setup-pct');
      if (pctEl) pctEl.textContent = pct === null ? setupStepText(p) : `${pct}%`;

      const barEl = root.querySelector('#setup-bar');
      if (barEl) {
        const fill = barEl.querySelector('i');
        if (pct === null) {
          barEl.setAttribute('data-indeterminate', '');
          barEl.removeAttribute('aria-valuenow');
        } else {
          barEl.removeAttribute('data-indeterminate');
          barEl.setAttribute('aria-valuenow', String(pct));
          if (fill) fill.style.width = `${pct}%`;
        }
      }

      const labels = setupStepLabels(p.phase);

      const etaEl = root.querySelector('#setup-eta');
      if (etaEl) {
        const etaTxt = eta.update(p);
        etaEl.textContent = etaTxt;
        etaEl.hidden = !etaTxt;
      }

      const prog = plainSetupProgress(p);
      const msgEl = root.querySelector('#setup-msg');
      if (msgEl) {
        msgEl.textContent = prog.text;
        msgEl.title = prog.text;
      }
      const rawDetails = root.querySelector('#setup-raw-details');
      const rawMsgEl = root.querySelector('#setup-raw-msg');
      if (rawDetails && rawMsgEl) {
        rawDetails.hidden = !prog.raw;
        if (rawMsgEl.textContent !== prog.raw) rawMsgEl.textContent = prog.raw;
      }

      const stepList = root.querySelectorAll('#setup-steps li');
      for (const [i, li] of stepList.entries()) {
        const st = i < step ? 'done' : i === step ? 'now' : '';
        const lblText = labels[i] || '';
        if (li.dataset.state !== st || li.dataset.label !== lblText) {
          li.dataset.state = st;
          li.dataset.label = lblText;
          if (st === 'now') li.setAttribute('aria-current', 'step');
          else li.removeAttribute('aria-current');
          const markHtml = i < step ? icon('check') : `<span class="num">${i + 1}</span>`;
          li.innerHTML = `${markHtml}<span>${esc(lblText)}</span>`;
        }
      }

      const pauseBtn = root.querySelector('#setup-pause-btn');
      if (pauseBtn) {
        pauseBtn.disabled = !!flow.pausing || !!flow.restartingStep;
        const sp = pauseBtn.querySelector('span');
        if (sp) sp.textContent = flow.pausing ? t('Pausing') : t('Pause');
      }

      const pwdSw = root.querySelector('#setup-pwd-sw');
      if (pwdSw) {
        pwdSw.setAttribute('aria-checked', isPlayWhenDone('recompia:setup') ? 'true' : 'false');
      }

      const stuckSlot = root.querySelector('#setup-stuck-slot');
      if (stuckSlot) {
        const verdict = stuck.evaluate(p, {
          lastChangeMs: s.setup?.last_change_ms ?? null,
          cpuActive: s.setup?.cpu_active ?? null,
          gentle: flow.gentle,
        });
        const stuckHtml = verdict.stuck
          ? problem({
            tone: 'warn',
            icon: 'clock',
            title: verdict.title,
            body: verdict.body,
            actions: button(flow.restartingStep ? t('Restarting step…') : t('Start this step again'), {
              variant: 'sm',
              icon: 'rotate-ccw',
              busy: !!flow.restartingStep,
              disabled: !!flow.restartingStep,
              reason: flow.restartingStep ? t('One moment') : '',
              attrs: { 'data-setup-act': 'restart-step', 'data-focus-key': 'setup-restart-step' },
            }),
          })
          : '';
        patchHtml(stuckSlot, stuckHtml);
      }
    }

    // Patch unpack progress in place
    if (view === 'unpack') {
      const n = s.unpack;
      const pct = n?.total ? Math.min(100, Math.floor((100 * n.done) / n.total)) : null;
      const pctEl = root.querySelector('#setup-pct');
      if (pctEl) pctEl.textContent = pct === null ? t('Reading') : `${pct}%`;
      const barEl = root.querySelector('#setup-bar');
      if (barEl) {
        const fill = barEl.querySelector('i');
        if (pct === null) {
          barEl.setAttribute('data-indeterminate', '');
          barEl.removeAttribute('aria-valuenow');
        } else {
          barEl.removeAttribute('data-indeterminate');
          barEl.setAttribute('aria-valuenow', String(pct));
          if (fill) fill.style.width = `${pct}%`;
        }
      }
      const fileEl = root.querySelector('#setup-unpack-file');
      if (fileEl) {
        fileEl.textContent = n?.file || '';
        fileEl.title = n?.file || '';
      }
    }
  }

  function scanVisibleWarnings() {
    if (!alive) return;
    const top = root.querySelector('#setup-preflight-top');
    if (!top) return;
    const items = top.querySelectorAll('[data-warn-id]');
    if (!items.length) return;
    const scroller = root.closest?.('#view') || null;
    const viewRect = typeof scroller?.getBoundingClientRect === 'function' ? scroller.getBoundingClientRect() : null;
    const winH = typeof window !== 'undefined' && typeof window.innerHeight === 'number' ? window.innerHeight : 0;
    const viewTop = viewRect && viewRect.height > 0 ? Math.max(0, viewRect.top) : 0;
    const viewBottom = viewRect && viewRect.height > 0
      ? (winH > 0 ? Math.min(viewRect.bottom, winH) : viewRect.bottom)
      : winH;
    const visible = [];
    for (const el of items) {
      if (typeof el.getBoundingClientRect !== 'function') {
        if (!el.hidden) visible.push(el.dataset.warnId);
        continue;
      }
      if (typeof getComputedStyle === 'function' && getComputedStyle(el).display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) continue;
      if (viewBottom > 0) {
        const visTop = Math.max(r.top, viewTop);
        const visBottom = Math.min(r.bottom, viewBottom);
        if (visBottom - visTop >= Math.min(r.height * 0.5, 24)) {
          visible.push(el.dataset.warnId);
        }
      } else {
        visible.push(el.dataset.warnId);
      }
    }
    if (visible.length) markWarningsSeen(visible);
  }

  function draw() {
    if (!alive) return;
    const s = store.state;
    const flow = getFlow();
    const view = viewOf(s, flow);

    if (view === 'running') {
      if (flow.again) setFlowFlags({ again: false });
      if (!stuckTimer) {
        stuckTimer = setInterval(() => {
          if (!alive) return;
          pollSetupActivity();
          draw();
        }, 10_000);
      }
    } else {
      if (flow.pausing) flow.pausing = false;
      if (stuckTimer) {
        clearInterval(stuckTimer);
        stuckTimer = null;
      }
      eta.reset();
      stuck.reset();
    }

    if (view === 'setup' || view === 'paused' || view === 'choose') {
      refreshPreflight(false);
    }
    if (view === 'done' && shownView && shownView !== 'done') {
      refreshOverviewMeta();
      refreshCoopMeta();
    }

    const key = structureKey(s, view, flow);
    const moved = shownView !== '' && shownView !== 'loading' && shownView !== view;
    if (key !== shownKey) {
      shownKey = key;
      const html = renderViewMarkup(s, view, flow);
      if (root.dataset.html !== html) {
        root.innerHTML = html;
        root.dataset.html = html;
      }
    }
    shownView = view;
    patchLive(s, view, flow);

    if (moved) {
      root.querySelector('[data-focus]:not(:disabled)')?.focus({ preventScroll: true });
    }
  }

  const onSubmit = (e) => {
    const form = e.target.closest('[data-setup-form="path"]');
    if (!form) return;
    e.preventDefault();
    const input = form.querySelector('#setup-path-input');
    if (input) takePath(input.value);
  };

  const onClick = (e) => {
    const pwdBtn = e.target.closest('[data-pwd-job]');
    if (pwdBtn && !pwdBtn.disabled) {
      e.stopPropagation();
      const next = pwdBtn.getAttribute('aria-checked') !== 'true';
      setPlayWhenDone(pwdBtn.dataset.pwdJob, next);
      return;
    }

    const optBtn = e.target.closest('[data-setup-opt]');
    if (optBtn && !optBtn.disabled) {
      const next = optBtn.getAttribute('aria-checked') !== 'true';
      switch (optBtn.dataset.setupOpt) {
        case 'small': saveSmall(next); return;
        case 'gentle': saveGentle(next); return;
        case 'optimize': saveOption('optimized_build', next); return;
        case 'tune': saveOption('tune_cpu', next); return;
      }
    }

    const actBtn = e.target.closest('[data-setup-act]');
    if (!actBtn || actBtn.disabled) return;
    switch (actBtn.dataset.setupAct) {
      case 'folder': pickFolder(); return;
      case 'package': pickPackage(); return;
      case 'dlc': pickDlc(); return;
      case 'type':
        setFlowFlags({ typing: true });
        root.querySelector('#setup-path-input')?.focus();
        return;
      case 'cancel-type':
        setFlowFlags({ typing: false });
        return;
      case 'change':
        setFlowFlags({ changing: true, typing: false });
        return;
      case 'cancel-change':
        cancelChange();
        return;
      case 'again':
        setFlowFlags({ again: true });
        refreshPreflight(true);
        return;
      case 'not-again':
        setFlowFlags({ again: false });
        return;
      case 'home':
        ctx?.openTab?.('overview');
        return;
      case 'play':
        Promise.resolve(ctx?.runBeforePlay?.()).then((ok) => {
          if (ok !== false) store.play();
        });
        return;
      case 'open-settings':
        ctx?.openTab?.('settings', { row: 'game_dir' });
        return;
      case 'open-game-dir':
        runOpenGameDir();
        return;
      case 'enable-gentle':
        saveGentle(true);
        toast(t('Slower, keeps the PC usable'), 'ok');
        return;
      case 'recheck-preflight':
        refreshPreflight(true);
        return;
      case 'toggle-warns':
        setFlowFlags({ warnsExpanded: !getFlow().warnsExpanded });
        scanVisibleWarnings();
        return;
      case 'refresh':
        store.refresh();
        return;
      case 'cancel-unpack':
        runCancelUnpack();
        return;
      case 'pause':
        runPauseSetup();
        return;
      case 'restart-step':
        runRestartSetupStep();
        return;
      case 'log':
        runOpenSetupLog();
        return;
      case 'setup-coop':
        runStartSetup({ coop: true });
        return;
      case 'primary': {
        const a = setupActionOf(store.state, shownView, getFlow().preflight);
        if (a.disabled) return;
        if (a.run === 'setup') runStartSetup();
        else if (a.run === 'refresh') store.refresh();
        else if (a.run === 'game-folder') ctx?.openTab?.('settings', { row: 'game_dir' });
        else if (a.run === 'choose') setFlowFlags({ changing: true });
      }
    }
  };

  root.addEventListener('submit', onSubmit);
  root.addEventListener('click', onClick);
  const scrollerEl = root.closest?.('#view') || null;
  scrollerEl?.addEventListener?.('scroll', scanVisibleWarnings, { passive: true });
  if (typeof window !== 'undefined') window.addEventListener?.('resize', scanVisibleWarnings);

  const offFlow = subscribeFlow(() => draw());
  const offStore = store.subscribe((s, why) => {
    if (why === 'drop' && s.dropped?.length) takePaths(s.dropped);
    if (why === 'app' && SETUP_KINDS.has(s.app?.readiness?.kind)) refreshPreflight(false);
    draw();
  });

  loadSaved();
  draw();

  return () => {
    alive = false;
    if (stuckTimer) {
      clearInterval(stuckTimer);
      stuckTimer = null;
    }
    root.removeEventListener('submit', onSubmit);
    root.removeEventListener('click', onClick);
    scrollerEl?.removeEventListener?.('scroll', scanVisibleWarnings);
    if (typeof window !== 'undefined') window.removeEventListener?.('resize', scanVisibleWarnings);
    offFlow();
    offStore();
  };
}
