// Profiles section of the Recompia Saves tab: list, play time, switch, add, rename, remove, and Edit save entry.
import { api } from '../api.js';
import { t } from '../i18n.js';
import { profileDetailParts } from '../saves-model.js';
import { askText, button, confirm, errText, esc, metaJoin, problem, toast } from '../ui/index.js';

function errorHtml(msg) {
  if (!msg) return '';
  return problem({ tone: 'danger', icon: 'circle-x', title: t('Profiles'), body: msg, cls: 'saves-banner' });
}

/** Renders the profiles rows and New profile action. */
export function renderProfilesHtml(st) {
  const list = st.profiles?.profiles ?? [];
  const active = st.profiles?.active ?? 'default';
  const busy = st.gameBusy || st.profileBusy;
  const reason = st.gameBusy ? t('The game must be closed.') : st.profileBusy ? t('One moment') : '';

  const rowsHtml = list.length
    ? `<div class="rows saves-wrap-rows">${list.map((p) => {
        const on = p.id === active;
        const detailHtml = metaJoin(profileDetailParts(p, active, st.playTimes));
        const actions = [];
        if (on) {
          actions.push(button(t('Save Editor'), {
            variant: 'sm',
            icon: 'sliders-horizontal',
            attrs: { 'data-subpage': 'save-editor', 'data-focus-key': 'saves-open-editor' },
          }));
        } else {
          actions.push(button(t('Use'), {
            variant: 'sm',
            icon: 'user-check',
            disabled: busy,
            reason,
            attrs: { 'data-act': 'profile-use', 'data-arg': p.id, 'data-name': p.name },
          }));
        }
        actions.push(button(t('Rename'), {
          variant: 'sm',
          icon: 'pencil',
          disabled: busy,
          reason,
          attrs: { 'data-act': 'profile-rename', 'data-arg': p.id, 'data-name': p.name },
        }));
        if (p.id !== 'default') {
          actions.push(button(t('Remove'), {
            variant: 'danger sm',
            icon: 'trash-2',
            disabled: busy || on,
            reason: on ? t('Switch to another profile before removing this one.') : reason,
            attrs: { 'data-act': 'profile-remove', 'data-arg': p.id, 'data-name': p.name },
          }));
        }
        const removeWhy = p.id !== 'default' && on ? t('Switch to another profile before removing this one.') : '';
        return `<div class="row" data-profile="${esc(p.id)}">
          <div class="row-text">
            <span class="row-label">${esc(p.name)}</span>
            ${detailHtml ? `<small class="row-detail num">${detailHtml}</small>` : ''}
            ${removeWhy ? `<small class="disabled-why">${esc(removeWhy)}</small>` : ''}
          </div>
          <div class="row-control saves-row-actions">${actions.join('')}</div>
        </div>`;
      }).join('')}</div>`
    : `<p class="saves-empty">${esc(t('Loading'))}</p>`;

  const addBtn = button(t('New profile'), {
    variant: 'sm',
    icon: 'plus',
    disabled: busy,
    reason,
    attrs: { 'data-act': 'profile-new' },
  });

  const busyLine = st.gameBusy
    ? `<p class="disabled-why">${esc(t('Close the game to change profiles.'))}</p>`
    : '';

  return `${errorHtml(st.profileError)}${busyLine}${rowsHtml}
    <div class="saves-profiles-foot">
      ${addBtn}
      <p class="saves-note">${esc(t('Each profile has its own save, so two people can share one install. They share the game files and the shaders. Switch profiles with the game closed.'))}</p>
    </div>`;
}

/** Creates click action handlers for profile management, keeping Rust command order intact. */
export function createProfileHandlers(h) {
  const { st } = h;

  async function runChange(command, args, doneMsg) {
    st.profileBusy = true;
    st.profileError = '';
    h.draw();
    try {
      await h.flush();
      st.profiles = await command(args);
      await h.reloadAfterProfileChange();
      toast(doneMsg, 'ok');
    } catch (e) {
      const msg = errText(e);
      st.profileError = msg;
      toast(msg, 'error');
    } finally {
      st.profileBusy = false;
      h.draw();
    }
  }

  return {
    async 'profile-new'() {
      const name = await askText({
        title: t('New profile'),
        body: t('It starts with an empty save. Your other saves are not touched.'),
        label: t('Profile name'),
        ok: t('Add'),
        required: true,
        requiredReason: t('Type a name for the profile'),
      });
      if (name) await runChange(api.profileAdd, { name }, t('Profile {name} added', { name }));
    },

    'profile-use'(id, name) {
      return runChange(api.profileSelect, { id }, t('Playing as {name}', { name }));
    },

    async 'profile-rename'(id, name) {
      const next = await askText({
        title: t('Rename profile'),
        label: t('Profile name'),
        value: name,
        ok: t('Rename'),
        required: true,
        requiredReason: t('Type a name for the profile'),
      });
      if (next && next !== name) await runChange(api.profileRename, { id, name: next }, t('Profile renamed'));
    },

    async 'profile-remove'(id, name) {
      const yes = await confirm({
        title: t('Remove {name}?', { name }),
        body: t('This only removes the profile from the list. Its save stays in the save folder, so nothing is lost.'),
        ok: t('Remove'),
        danger: true,
        focusCancel: true,
      });
      if (yes) await runChange(api.profileRemove, { id }, t('Profile removed'));
    },
  };
}
