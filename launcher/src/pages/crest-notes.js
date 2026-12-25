// Crest Release Notes sub-page (delegates to shared gh-game-notes.js).
import { t } from '../i18n.js';
import { busy } from '../crest-model.js';
import { crestStore } from '../crest-store.js';
import { renderGameNotes } from './gh-game-notes.js';

export function render(host, ctx) {
  return renderGameNotes(host, ctx, {
    name: 'Crest',
    status: (s) => s.crest,
    busy,
    starting: (s) => s.crestStarting,
    download: () => crestStore.download(),
    refresh: () => crestStore.refresh({ refresh: true }),
    notOut: t('Crest is not out yet. Its patch notes show up here the day it is.'),
  });
}
