// The question asked when someone switches the launcher to the Experimental channel: what it means, what is expected of a tester, and
// how to report. Resolves true for "I understand, show the builds"; Cancel, Esc or a click outside give false and the channel stays as
// it was (pages/version-picker.js asks it before the list of Experimental builds).
import { t } from '../i18n.js';
import { confirm, esc } from '../ui.js';

function experimentalNoticeHtml() {
  return `
    <p>${esc(t('Experimental builds test new features before they reach a stable release. Each one tests its own features, so you pick the one you want to try. They are less tested than the stable releases and can have bugs, crashes or things that stop working.'))}</p>
    <p><strong>${esc(t('By joining you are helping us test, so please tell us what you find.'))}</strong> ${esc(t('Use Launcher settings > About to report a problem, say which Experimental build you have, and attach pkp.log from the game folder, plus setup.log if Set up ran.'))} ${esc(t('Quick questions and reports are also welcome on Discord (Launcher settings > About).'))}</p>
    <p>${esc(t('Each Experimental build lists what to test and its known problems in its notes under Versions. Nothing updates by itself on Experimental: you pick every build yourself. Your saves, profiles and settings are kept; if you want to be safe, copy your save folder first.'))}</p>
    <p>${esc(t('To leave, switch back to Stable and pick Latest or a version.'))}</p>`;
}

export const askExperimental = () => confirm({
  title: t('Try Experimental builds?'),
  html: experimentalNoticeHtml(),
  ok: t('I understand, show the builds'),
  cancel: t('Cancel'),
});
