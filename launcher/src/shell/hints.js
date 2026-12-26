// Controller hint bar: shown at the bottom only while a controller is in use (body.pad-nav).
import { t } from '../i18n.js';
import { esc } from '../ui/index.js';
import { padGlyph } from '../gamepad-nav.js';

export function mountHints(host) {
  const hint = (key, buttons, label) =>
    `<span class="hint-item" data-hint="${key}">${buttons.map(([b, cls]) => padGlyph(b, cls)).join('')}<span>${esc(label)}</span></span>`;

  host.innerHTML = [
    hint('select', [['A', 'round a']], t('Select')),
    hint('back', [['B', 'round b']], t('Back')),
    hint('find', [['Y', 'round y']], t('Find')),
    hint('page', [['LB'], ['RB']], t('Page')),
    hint('game', [['LT'], ['RT']], t('Game')),
    hint('play', [['Start']], t('Play')),
  ].join('');

  function update(route) {
    const inGame = route.view === 'game';
    const pageHint = host.querySelector('[data-hint="page"]');
    const playHint = host.querySelector('[data-hint="play"]');
    const backHint = host.querySelector('[data-hint="back"]');
    if (pageHint) pageHint.hidden = !inGame;
    if (playHint) playHint.hidden = !inGame;
    if (backHint) backHint.hidden = route.view === 'library';
  }

  return { update };
}
