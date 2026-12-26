// Shell-level start countdown banner: visible on every page whenever "Play when it's done" or
// "Update and play" counts down to launch. Patches the countdown text in place so focus on Cancel stays intact.
import { getGame } from '../games/index.js';
import { t } from '../i18n.js';
import { countdownText } from '../play-when-done-model.js';
import { cancelPlayCountdown, getAutoPlayState } from '../play-when-done.js';
import { button, esc, icon } from '../ui/index.js';

export function mountCountdown(screenHost) {
  const bar = document.createElement('div');
  bar.id = 'shell-countdown';
  bar.className = 'shell-countdown';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  bar.hidden = true;

  const parent = screenHost?.parentElement;
  if (parent) parent.insertBefore(bar, screenHost);

  let built = false;

  function ensureMarkup() {
    if (built) return;
    built = true;
    bar.innerHTML = `<div class="shell-countdown-inner">
      <span class="shell-countdown-ic" aria-hidden="true">${icon('play')}</span>
      <span class="shell-countdown-tx">
        <strong id="shell-countdown-title" aria-live="off"></strong>
        <span class="dim">${esc(t('The game will start automatically unless you cancel.'))}</span>
      </span>
      ${button(t('Cancel'), {
        variant: 'sm',
        icon: 'x',
        attrs: { 'data-pwd-cancel': '', 'data-focus-key': 'pwd-cancel' },
      })}
    </div>`;
  }

  function update(state) {
    const cd = state?.autoPlay?.countdown ?? getAutoPlayState().countdown;
    if (!cd) {
      if (!bar.hidden) {
        bar.hidden = true;
        if (built) {
          bar.innerHTML = '';
          built = false;
        }
      }
      return;
    }
    ensureMarkup();
    const gameName = cd.targetName || getGame(cd.gameId)?.name || cd.gameId;
    const titleEl = bar.querySelector('#shell-countdown-title');
    const txt = countdownText(gameName, cd.secondsLeft);
    if (titleEl && titleEl.textContent !== txt) titleEl.textContent = txt;
    bar.hidden = false;
  }

  const onClick = (e) => {
    if (e.target.closest('[data-pwd-cancel]')) {
      cancelPlayCountdown();
    }
  };
  bar.addEventListener('click', onClick);

  return {
    el: bar,
    update,
    dispose() {
      bar.removeEventListener('click', onClick);
      bar.remove();
    },
  };
}
