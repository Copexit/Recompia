// Dittobyte launcher entry point (Marquee interface).
import '@fontsource-variable/instrument-sans/wdth.css';
import './style/tokens.css';
import './style/controls.css';
import './style/shell.css';
import './style/find-activity.css';
import './style/library.css';
import './style/overview.css';

// Dev in a plain browser only: load the mock before starting the shell so Vite strips it from production.
if (import.meta.env.DEV && !window.__TAURI_INTERNALS__) {
  await import('./dev/mock.js');
}

// After a one-shot stale-page cache clear (?fresh=1), restore localStorage before shell/i18n.js reads language or co-op mode.
if (new URLSearchParams(location.search).get('fresh') === '1') {
  try {
    const { api } = await import('./api.js');
    const saved = await api.takePreservedStorage();
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        try { localStorage.setItem(k, String(v)); } catch { /* ignore */ }
      }
    }
  } catch (e) {
    console.warn('take_preserved_storage', e);
  }
}

const { startShell } = await import('./shell/index.js');
startShell().catch((e) => console.error(e));
