// Launcher settings page: General, Account (with inline Sign in sub-view), Steam, About.
import '../style/launcher.css';
import { t } from '../i18n.js';
import { LAUNCHER_SECTIONS, resolveSection } from '../launcher-settings-model.js';
import { mountGeneral } from './launcher-general.js';
import { mountAccount } from './launcher-account.js';
import { mountSteam } from './launcher-steam.js';
import { mountAbout } from './launcher-about.js';
import { esc } from '../ui/index.js';

export function render(host, ctx) {
  let activeSection = resolveSection(ctx?.section);
  let activeCleanup = null;
  let accountCtrl = null;

  host.innerHTML = `
    <div class="ls-layout" id="ls-layout">
      <nav class="ls-nav" id="ls-nav" aria-label="${esc(t('Launcher settings'))}">
        ${LAUNCHER_SECTIONS.map((s) => `<button type="button" data-ls-sec="${esc(s.id)}" data-focus-key="ls-sec:${esc(s.id)}" aria-current="${s.id === activeSection ? 'true' : 'false'}">${esc(s.label())}</button>`).join('')}
      </nav>
      <div class="ls-panel" id="ls-panel"></div>
    </div>
    <div id="ls-sub-host" hidden></div>`;

  const layoutEl = host.querySelector('#ls-layout');
  const navEl = host.querySelector('#ls-nav');
  const panelEl = host.querySelector('#ls-panel');
  const subHost = host.querySelector('#ls-sub-host');

  function setSigninMode(open) {
    layoutEl.hidden = open;
    subHost.hidden = !open;
    const scroller = host.closest('.scroll');
    if (scroller) scroller.scrollTop = 0;
  }

  function teardownSection() {
    if (typeof activeCleanup === 'function') {
      try { activeCleanup(); } catch (e) { console.error(e); }
    }
    activeCleanup = null;
    accountCtrl = null;
    panelEl.replaceChildren();
    subHost.replaceChildren();
    setSigninMode(false);
  }

  function mountSection(secId) {
    teardownSection();
    activeSection = resolveSection(secId);

    for (const btn of navEl.querySelectorAll('[data-ls-sec]')) {
      btn.setAttribute('aria-current', btn.dataset.lsSec === activeSection ? 'true' : 'false');
    }

    const scroller = host.closest('.scroll');
    if (scroller) scroller.scrollTop = 0;

    if (activeSection === 'general') {
      activeCleanup = mountGeneral(panelEl, ctx);
    } else if (activeSection === 'account') {
      accountCtrl = mountAccount(panelEl, subHost, { onSigninMode: setSigninMode });
      activeCleanup = () => accountCtrl?.dispose();
    } else if (activeSection === 'steam') {
      activeCleanup = mountSteam(panelEl, ctx);
    } else if (activeSection === 'about') {
      activeCleanup = mountAbout(panelEl, ctx);
    }
  }

  const onNavClick = (e) => {
    const btn = e.target.closest('[data-ls-sec]');
    if (!btn || btn.dataset.lsSec === activeSection) return;
    mountSection(btn.dataset.lsSec);
  };

  const onNavKeydown = (e) => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const items = [...navEl.querySelectorAll('button')];
    const idx = items.indexOf(document.activeElement);
    if (idx < 0 || items.length < 2) return;
    e.preventDefault();
    const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = items[(idx + delta + items.length) % items.length];
    next.focus();
  };

  // While the Sign in sub-view is open inside Account, Escape returns to Account instead of leaving Launcher settings.
  const onDocKeydown = (e) => {
    if (e.key !== 'Escape' || !accountCtrl?.isSigninOpen?.()) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    accountCtrl.closeSignin();
  };

  navEl.addEventListener('click', onNavClick);
  navEl.addEventListener('keydown', onNavKeydown);
  document.addEventListener('keydown', onDocKeydown, true);

  mountSection(activeSection);

  if (ctx?.params?.focus) {
    const sel = ctx.params.focus;
    setTimeout(() => {
      const target = panelEl.querySelector(sel);
      if (target) {
        target.closest?.('.row')?.scrollIntoView?.({ block: 'nearest' });
        if (!target.disabled) target.focus?.({ preventScroll: true });
      }
    }, 0);
  }

  return () => {
    teardownSection();
    navEl.removeEventListener('click', onNavClick);
    navEl.removeEventListener('keydown', onNavKeydown);
    document.removeEventListener('keydown', onDocKeydown, true);
  };
}
