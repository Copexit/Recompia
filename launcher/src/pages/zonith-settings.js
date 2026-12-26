// Zonith Settings tab: explains where Zonith's own settings live, and shows its folder, game files and Set up again.
import '../style/games.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { store } from '../store.js';
import { busy, playable, versionOf } from '../zonith-model.js';
import { button, errText, esc, patchHtml, row, toast } from '../ui/index.js';

export function render(host, ctx) {
  host.innerHTML = `<div class="one">
    <section>
      <h2 class="page-title">${esc(t('Settings'))}</h2>
      <div class="set-info-copy">
        <p>${esc(t("Picture, sound and controls are in the game's own menu."))}</p>
        <p>${esc(t("Language and build choices are in Zonith's setup window."))}</p>
      </div>
    </section>
    <section>
      <h3 class="set-subhead">${esc(t('Files'))}</h3>
      <div id="z-set-why"></div>
      <div class="rows game-settings-rows" id="z-set-rows"></div>
    </section>
    <section>
      <div class="rows game-settings-rows">
        ${row(
          t('Launcher settings'),
          button(t('Launcher settings'), { variant: 'sm', icon: 'settings', attrs: { 'data-open-launcher': '' } }),
          { detail: t('Language, account, Steam and updates for the launcher.') },
        )}
      </div>
    </section>
  </div>`;

  const whyEl = host.querySelector('#z-set-why');
  const rowsEl = host.querySelector('#z-set-rows');

  function draw(s) {
    const z = s.zonith;
    const isBusy = busy(z);
    const running = !!z?.running;
    const starting = !!s.zonithStarting;
    const canOpen = !!(z?.game?.path || z?.installed?.path) && !isBusy;
    const canSetup = !!z?.installed && !isBusy && !running && !starting;

    const setupReason = !z?.installed
      ? t('Zonith is not downloaded yet.')
      : isBusy
        ? t('Zonith is downloading. Let it finish first.')
        : running
          ? t('The game is running.')
          : starting
            ? t('One moment')
            : '';

    const openReason = !canOpen
      ? (isBusy ? t('Zonith is downloading. Let it finish first.') : t('Zonith is not downloaded yet.'))
      : '';

    const hasPath = Boolean(z?.game?.path || z?.installed?.path);
    const folderPath = z?.game?.path || z?.installed?.path || t('Not installed');
    const builtVer = z?.game?.ready && z.game.release ? versionOf(z.game.release) : '';
    const setupVer = z?.installed?.tag ? versionOf(z.installed.tag) : '';

    const dot = '<span class="meta-dot" aria-hidden="true">·</span>';
    const folderDetailHtml = hasPath
      ? `<span class="mono selectable">${esc(folderPath)}</span>${builtVer ? `${dot}<span>${esc(t('Version {version}', { version: builtVer }))}</span>` : ''}`
      : esc(folderPath);
    const filesDetailHtml = z?.installed?.path && z.installed.path !== z?.game?.path
      ? `${esc(t("Chosen in Zonith's setup window."))} ${setupVer ? `<span>${esc(t('Version {version}', { version: setupVer }))}</span>${dot}` : ''}<span class="mono selectable">${esc(z.installed.path)}</span>`
      : esc(t("Chosen in Zonith's setup window."));

    const stale = !!(z?.installed && z?.game?.ready && z.game.stale);
    const setupLabel = stale ? t('Finish update') : t('Set up again');
    const setupDetail = stale
      ? t('A newer setup is downloaded. Run Set up again to update the game. Your saves are kept.')
      : t("Opens Zonith's setup window to choose game files, change language, or rebuild. Your saves are kept.");

    const rows = [
      row(
        z?.game?.path ? t('Install folder') : t('Setup folder'),
        button(t('Open folder'), {
          variant: 'sm',
          icon: 'folder-open',
          disabled: !canOpen,
          reason: openReason,
          attrs: { 'data-zset': 'open-dir' },
        }),
        { detailHtml: folderDetailHtml },
      ),
      row(
        t('Game files'),
        button(t('Set up'), {
          variant: 'sm',
          icon: 'wrench',
          disabled: !canSetup,
          reason: setupReason,
          attrs: { 'data-zset': 'setup-files' },
        }),
        { detailHtml: filesDetailHtml },
      ),
      row(
        t('Set up again'),
        button(setupLabel, {
          variant: 'sm',
          icon: 'wrench',
          disabled: !canSetup,
          reason: setupReason,
          attrs: { 'data-zset': 'setup' },
        }),
        { detail: setupDetail, reason: !canSetup && !z?.installed && playable(z) ? t('Install the setup app from Overview to set up again.') : '' },
      ),
    ];

    const sectionWhy = setupReason || openReason;
    patchHtml(whyEl, sectionWhy ? `<p class="disabled-why">${esc(sectionWhy)}</p>` : '');
    patchHtml(rowsEl, rows.join(''));
  }

  const onClick = (e) => {
    if (e.target.closest('[data-open-launcher]')) {
      ctx?.openLauncher?.();
      return;
    }
    const btn = e.target.closest('[data-zset]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.zset === 'open-dir') {
      api.zonithOpenDir().catch((err) => toast(errText(err), 'error'));
    } else if (btn.dataset.zset === 'setup' || btn.dataset.zset === 'setup-files') {
      store.zonithSetup();
    }
  };

  host.addEventListener('click', onClick);
  ctx?.on?.(draw);
  draw(store.state);

  return () => {
    host.removeEventListener('click', onClick);
  };
}
