// Control handlers and action commands for Recompia's Settings page (presets, DLSS, shaders, files, clock, repair).
import { api } from '../api.js';
import { num, t } from '../i18n.js';
import { saveLogs } from '../log-bundle.js';
import { askCompact, store } from '../store.js';
import { confirm, errText, toast } from '../ui/index.js';
import {
  DLSS_DOWNLOAD, FIELDS, customStart, fitNumber, presetSideEffects, readField,
} from '../settings-schema.js';

const SLIDER_WAIT_MS = 250;
const TEXT_WAIT_MS = 600;
const OPEN_DIR = { save: () => api.openSaveDir(), game: () => api.openGameDir() };

function fieldOfTarget(el) {
  const raw = el.dataset?.toggle || el.dataset?.seg || el.id || '';
  const [id, part] = raw.split('--');
  return { f: FIELDS[id], part };
}

export function createSettingsHandlers(h) {
  const { host, ctx, st } = h;

  async function downloadDlss() {
    await store.fetchDlss();
    st.dlss = await api.dlssStatus().catch(() => st.dlss);
    h.saved();
    h.draw();
  }

  async function pickDlss(f, value) {
    const before = readField(f, st.src);
    if (!(await confirm(DLSS_DOWNLOAD))) return h.draw(true);
    h.commit(f, value);
    try {
      await downloadDlss();
    } catch (e) {
      toast(errText(e), 'error');
      h.commit(f, before);
    }
  }

  function commitNumber(f, el, part, final) {
    const bounds = f.custom ?? f;
    const fit = (n) => fitNumber(n.value, bounds.min, bounds.max);
    const parts = part === 'custom'
      ? [el]
      : [host.querySelector(`#${f.id}--w`), host.querySelector(`#${f.id}--h`)];
    if (parts.some((p) => !p)) return;
    const fitted = parts.map(fit);
    const exact = parts.every((n, i) => fitted[i] !== null && Number(n.value) === fitted[i]);
    el.setAttribute('aria-invalid', String(!exact && !final));
    if (!final && !exact) return;
    if (fitted.includes(null)) return h.draw(true);
    parts.forEach((n, i) => { n.value = fitted[i]; });
    h.commit(f, fitted.join('x'));
  }

  function commitControl(f, el, part, final) {
    if (part) return commitNumber(f, el, part, final);
    if (f.type === 'clock') {
      const picked = new Date(el.value);
      if (!el.value || !Number.isFinite(picked.getTime())) return h.draw(true);
      return h.commit(f, Math.round((picked.getTime() - Date.now()) / 60000));
    }
    if (f.type === 'slider') return h.commit(f, Number(el.value));
    return h.commit(f, el.value);
  }

  function onSelect(f, value) {
    if (f.type === 'choice' || f.type === 'size') {
      if (value === 'custom') {
        st.customOpen.add(f.id);
        const cur = readField(f, st.src);
        return h.commit(f, f.type === 'size' ? cur : customStart(f, cur));
      }
      st.customOpen.delete(f.id);
    }
    if ((f.guard === 'dlss' || f.id === 'upscale_mode') && ['dlss', 'dlaa'].includes(value) && st.dlss?.available && !st.dlss?.present) {
      return pickDlss(f, value);
    }
    if (f.replaces) st.customOpen.clear();
    if (f.id === 'quality_preset') st.presetNote = presetSideEffects(value, st.src);
    return h.commit(f, value);
  }

  const actions = {
    async browse(arg) {
      const f = FIELDS[arg];
      if (!f) return;
      const start = readField(f, st.src) || f.placeholder(h.env()) || null;
      const picked = await api.pickFolder({ title: f.pick, start });
      if (picked) {
        h.dropLater(f.id);
        const input = host.querySelector(`#${f.id}`);
        if (input) input.value = picked;
        h.commit(f, picked);
      }
    },
    async open(arg) {
      await h.flush();
      if (OPEN_DIR[arg]) await OPEN_DIR[arg]();
    },
    'preset-undo': () => {
      const { undo } = st.presetNote ?? {};
      st.presetNote = null;
      if (undo) return h.commit({ ...FIELDS.quality_preset, write: () => undo, writeSame: () => true }, '');
    },
    'clock-real': (id) => {
      const f = FIELDS[id];
      if (f) return h.commit(f, 0);
    },
    async 'dlss-get'() {
      if (await confirm(DLSS_DOWNLOAD)) await downloadDlss();
    },
    'change-files': () => ctx.openSubpage('setup'),
    async 'setup-again'() {
      const yes = await confirm({
        title: t('Set up again?'),
        body: t('This builds the game and prepares its shaders again, which takes a while. Your saves are kept.'),
        ok: t('Set up'),
      });
      if (yes && (await store.startSetup())) ctx.openTab('overview');
    },
    'setup-log': () => api.openSetupLog(),
    'save-logs': () => saveLogs(),
    'compact-shaders': () => askCompact(),
    async 'expand-shaders'() {
      const info = store.state.storage;
      const yes = await confirm({
        title: t('Use loose shader files?'),
        body: t(
          'This writes the {count} packed shaders back out as separate files, about {size} GB. The game runs the same either way, and a later update stops reading loose files.',
          { count: num(info?.archive_shaders ?? 0), size: Math.ceil((info?.archive_raw_bytes ?? 0) / 2 ** 30) },
        ),
        ok: t('Use loose files'),
      });
      if (yes) await store.expandShaders();
    },
    'stop-repack': () => store.cancelRepack(),
    async 'repair-open'() {
      await h.flush();
      ctx.openSubpage('repair');
    },
    async 'repair-undo'() {
      await h.flush();
      const files = (st.repairBackup?.files ?? []).join(', ');
      const yes = await confirm({
        title: t('Undo last repair'),
        body: (st.repairBackup?.files ?? []).length > 1
          ? t('This puts back {files} as they were before the repair.', { files })
          : t('This puts back {files} as it was before the repair.', { files: files || t('the files') }),
        ok: t('Undo'),
      });
      if (!yes) return;
      const report = await api.repairUndo();
      toast(report.done.length === 1 ? t('Put back: 1 file') : t('Put back: {count} files', { count: report.done.length }), 'ok');
      st.repairBackup = await api.repairLast().catch(() => null);
      await h.reload().catch((e) => console.error(e));
      toast(t('Reload the launcher (close and open it) to use the restored launcher settings'), 'ok');
      h.draw();
    },
    async 'play-without-mods'() {
      const ok = await h.flush();
      if (!ok) return;
      ctx.openTab('overview');
      await store.play({ withoutMods: true });
    },
  };

  return {
    onChange(el) {
      const { f, part } = fieldOfTarget(el);
      if (!f) return;
      h.dropLater(f.id);
      if (el.tagName === 'SELECT') onSelect(f, el.value);
      else commitControl(f, el, part, true);
    },
    onInput(el) {
      if (!el.matches?.('input[type="range"], input.field')) return;
      const { f, part } = fieldOfTarget(el);
      if (!f || f.commit === 'blur') return;
      h.later(f.id, el.type === 'range' ? SLIDER_WAIT_MS : TEXT_WAIT_MS, () => commitControl(f, el, part, false));
    },
    async onClick(e) {
      const savesBtn = e.target.closest('[data-open-saves]');
      if (savesBtn) {
        await h.flush();
        ctx.openTab('saves', { section: savesBtn.dataset.openSaves, row: savesBtn.dataset.openSavesRow || '' });
        return;
      }
      const extraBtn = e.target.closest('[data-open-extra]');
      if (extraBtn) {
        await h.flush();
        ctx.openTab('mods', { row: extraBtn.dataset.openExtra });
        return;
      }
      const toggleBtn = e.target.closest('button[data-toggle]');
      if (toggleBtn && !toggleBtn.disabled) {
        const f = FIELDS[toggleBtn.dataset.toggle];
        if (!f) return;
        const next = toggleBtn.getAttribute('aria-checked') !== 'true';
        if (f.replaces) st.customOpen.clear();
        h.commit(f, next);
        return;
      }
      const segBtn = e.target.closest('button[data-seg]');
      if (segBtn && !segBtn.disabled) {
        const f = FIELDS[segBtn.dataset.seg];
        if (!f) return;
        if (f.replaces) st.customOpen.clear();
        h.commit(f, segBtn.dataset.value);
        return;
      }
      const actBtn = e.target.closest('[data-act]');
      if (actBtn && !actBtn.disabled) {
        const fn = actions[actBtn.dataset.act];
        if (!fn) return;
        try {
          await fn(actBtn.dataset.arg, actBtn.dataset.name);
        } catch (err) {
          toast(errText(err), 'error');
        }
      }
    },
  };
}
