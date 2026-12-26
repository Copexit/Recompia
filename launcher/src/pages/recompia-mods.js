// Recompia Mods tab: Installed Modtopia mods and Built-in extras (Marquee layout).
// Follows the Solo / Co-op mode switch in the game bar, and supports openTab('mods', { row: '<schema row id>' })
// to scroll to and focus a specific built-in extra row from Settings search.
import '../style/mods.css';
import { mountInstalled } from './mods-installed.js';
import { mountBuiltin } from './mods-builtin.js';

export function render(host, ctx) {
  const coop = ctx?.mode === 'coop';
  const focusRowId = ctx?.params?.row || '';
  const focusModId = ctx?.params?.mod || '';
  const initialScope = ctx?.params?.scope ?? null;

  host.innerHTML = `<div class="one mods-page">
    <div id="mods-installed-host"></div>
    <div id="mods-builtin-host"></div>
  </div>`;

  const installed = mountInstalled(host.querySelector('#mods-installed-host'), ctx, { coop, initialScope, focusModId });
  const builtin = mountBuiltin(host.querySelector('#mods-builtin-host'), ctx, { coop, focusRowId });

  return () => {
    installed.dispose();
    builtin.dispose();
  };
}
