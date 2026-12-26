// Zonith Release Notes sub-page (delegates to shared gh-game-notes.js).
import { t } from '../i18n.js';
import { store } from '../store.js';
import { busy } from '../zonith-model.js';
import { renderGameNotes } from './gh-game-notes.js';

export function render(host, ctx) {
  return renderGameNotes(host, ctx, {
    name: 'Zonith',
    status: (s) => s.zonith,
    busy,
    starting: (s) => s.zonithStarting,
    download: () => store.zonithDownload(),
    refresh: () => store.refreshZonith(true),
    notOut: t('Zonith is not out yet. Its patch notes show up here the day it is.'),
  });
}
