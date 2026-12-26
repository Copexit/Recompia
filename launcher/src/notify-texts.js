// The system notifications' texts (src-tauri/src/notify.rs) in the player's language. Rust shows them by itself, also when the page is
// asleep behind another window, so it gets them all once when the window opens. Keep them equal to the English texts in Rust.
import { msg, t } from './i18n.js';

const TEXTS = [
  msg('Setup finished. Ready to play.'),
  msg('Setup stopped with an error.'),
  msg('Download finished.'),
  msg('The {name} download did not finish.'),
  msg('The update did not finish.'),
  msg('Updated to {name}.'),
];

export const notifyTexts = () => Object.fromEntries(TEXTS.map((text) => [text, t(text)]));
