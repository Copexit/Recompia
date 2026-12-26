// Queued settings writer: applies edits optimistically in order, debounces rapid slider/text input,
// reverts from disk on write failure, and merges external changes made by the game without clobbering in-flight edits.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { errText, esc, icon, toast } from '../ui/index.js';
import { store } from '../store.js';
import { applyEdits, makeSource, splitEdits, writeField } from '../settings-schema.js';

const SAVED_SHOW_MS = 1400;

export function createSettingsWriter(host, st, draw) {
  const pending = new Map();   // field id -> { timer, run }
  const inFlight = new Set();  // Set<Promise<boolean>>
  let queue = Promise.resolve();
  let savedTimer = null;

  function saved() {
    const tick = host.querySelector('#set-saved');
    if (!tick) return;
    tick.innerHTML = `${icon('check')}<span>${esc(t('Saved'))}</span>`;
    tick.classList.add('show');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => tick.classList.remove('show'), SAVED_SHOW_MS);
  }

  /** Reads the latest files from disk inside the queue, keeping any still-queued edits overlaid on top. */
  async function readBack(force = false) {
    const [d, c, dlss, overview] = await Promise.all([
      api.readSettings(),
      api.getConfig(),
      api.dlssStatus().catch(() => st.dlss),
      api.getOverview().catch(() => st.overview),
    ]);
    st.src = st.unsaved.reduce(applyEdits, makeSource(d, c));
    st.gameDir = d.game_dir ?? st.gameDir;
    st.dlss = dlss;
    st.overview = overview;
    draw(force);
  }

  const reload = () => (queue = queue.then(() => readBack()));

  async function persist(edits, reloads) {
    const { ini, config } = splitEdits(edits);
    if (ini.length) await api.writeSettings({ edits: ini });
    if (config) await api.saveConfig({ config: { ...(await api.getConfig()), ...config } });
    if (reloads) await store.refresh();
    st.writeError = '';
    saved();
  }

  /** Optimistically updates st.src and queues the write; reverts from disk and surfaces the error on failure. */
  function commit(f, value) {
    const edits = writeField(f, value, st.src);
    if (edits.length) {
      st.src = applyEdits(st.src, edits);
      st.unsaved.push(edits);
      const drop = () => { st.unsaved = st.unsaved.filter((x) => x !== edits); };
      const task = queue.then(async () => {
        try {
          await persist(edits, f.reloads);
          drop();
          if (f.reloads) await readBack();
          else draw();
          return true;
        } catch (e) {
          drop();
          const msg = errText(e);
          st.writeError = msg;
          toast(msg, 'error');
          await readBack(true).catch((err) => console.error(err));
          return false;
        }
      });
      queue = task.then(() => {});
      inFlight.add(task);
      task.finally(() => inFlight.delete(task));
    }
    draw();
    return queue;
  }

  const later = (id, ms, run) => {
    clearTimeout(pending.get(id)?.timer);
    const entry = { run, timer: setTimeout(() => { pending.delete(id); run(); }, ms) };
    pending.set(id, entry);
  };

  const dropLater = (id) => {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  };

  /** Flushes all debounced edits and resolves to true iff every pending/in-flight write succeeded. */
  async function flush() {
    for (const [id, entry] of [...pending]) {
      dropLater(id);
      entry.run();
    }
    if (!inFlight.size) {
      await queue;
      return true;
    }
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  }

  return {
    saved,
    reload,
    commit,
    later,
    dropLater,
    flush,
    dispose() {
      clearTimeout(savedTimer);
      flush();
    },
  };
}
