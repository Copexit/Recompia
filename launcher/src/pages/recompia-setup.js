// Recompia setup sub-page: choose/change game files, add DLC, build options, preflight checks, Set up again, co-op setup.
import '../style/setup.css';
import { mountSetupView } from './setup-view.js';

export function render(host, ctx) {
  host.innerHTML = '<div class="one" id="recompia-setup-host"></div>';
  const slot = host.querySelector('#recompia-setup-host');
  return mountSetupView(slot, ctx, {
    mode: 'subpage',
    change: !!(ctx?.params?.change || ctx?.change),
    again: !!(ctx?.params?.again || ctx?.again),
    coop: !!(ctx?.params?.coop || ctx?.coop),
  });
}
