// Recompia Link Play sub-page: Off / Same network / Internet, public relay or own relay / direct address,
// Host and Visit, relay on this PC with live link count, LAN / overlay / public addresses with copy,
// recent join addresses, Visitors can build everywhere, gameplay mods notice, and old protocol notice.
import '../style/linkplay.css';
import { api } from '../api.js';
import { t } from '../i18n.js';
import { fromBackend } from '../backend-text.js';
import { store } from '../store.js';
import { gamePhase } from '../action.js';
import {
  HOST_PORT,
  PUBLIC_RELAY,
  RELAY_PORT,
  addrProblem,
  addressRows,
  applyEdits,
  editsFor,
  interactEdits,
  internetShare,
  localAddr,
  loopbackAddr,
  pathParts,
  protocolEdits,
  readIni,
  relayPort,
  uiFrom,
  validAddr,
} from '../linkplay-model.js';
import { encodeLinkPlayInvite, hasInviteToken, inviteErrorText, parseInviteText } from '../invite-model.js';
import { inviteFeedbackHtml, readClipboardText } from './world-shared.js';
import { button, errText, esc, icon, problem, row, segmented, textField, toast, toggleSwitch } from '../ui/index.js';

const LS = 'pkp.linkplay';
const POLL_MS = 3000;
const MAX_RECENT = 5;

const stored = () => {
  try {
    return JSON.parse(localStorage.getItem(LS)) || {};
  } catch {
    return {};
  }
};

const keep = (patch) => {
  try {
    localStorage.setItem(LS, JSON.stringify({ ...stored(), ...patch }));
  } catch {
    /* private window: fine */
  }
};

function addRecent(list, addr) {
  const clean = String(addr ?? '').trim();
  if (!clean || !validAddr(clean) || clean === PUBLIC_RELAY) return Array.isArray(list) ? list : [];
  const prev = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x !== clean && validAddr(x)) : [];
  return [clean, ...prev].slice(0, MAX_RECENT);
}

const gameActive = (s) => ['starting', 'running', 'finishing'].includes(gamePhase(s.game));

const FIELDS = {
  'lp-join': 'lanJoin',
  'lp-relay': 'relay',
  'lp-addr': 'visitAddr',
};

export async function render(host, ctx) {
  let alive = true;
  let pkp = {};
  try {
    pkp = { ...(await api.readSettings()).pkp };
  } catch (e) {
    toast(errText(e), 'error');
  }
  if (!alive) return;

  const mem = stored();
  const ui = uiFrom(pkp, mem);
  let recentJoin = Array.isArray(mem.recentJoin) ? mem.recentJoin.filter(validAddr) : [];
  if (ui.lastJoin && !recentJoin.includes(ui.lastJoin)) recentJoin = addRecent(recentJoin, ui.lastJoin);
  let recentRelay = Array.isArray(mem.recentRelay) ? mem.recentRelay.filter((a) => validAddr(a) && a !== PUBLIC_RELAY) : [];
  if (mem.relayAddr && validAddr(mem.relayAddr) && mem.relayAddr !== PUBLIC_RELAY && !recentRelay.includes(mem.relayAddr)) {
    recentRelay = addRecent(recentRelay, mem.relayAddr);
  }

  let relay = await api.relayStatus().catch(() => null);
  if (!alive) return;
  if (!relay && /^127\./.test(ui.relay.trim())) ui.relay = '';

  let lan = null;
  let publicIp; // undefined = not asked yet, null = lookup failed
  let asking = false;
  let problems = {};
  let gameplayMods = [];
  let inviteFeedback = null;

  let tail = Promise.resolve();
  const inFlight = new Set();
  let dirtyField = false;
  const inOrder = (fn) => {
    const task = tail.then(async () => {
      try {
        await fn();
        return true;
      } catch (e) {
        toast(errText(e), 'error');
        return false;
      }
    });
    tail = task.then(() => {});
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    return task;
  };

  const remember = (patch) => {
    Object.assign(mem, patch);
    keep(patch);
  };

  const isOwn = () => ui.view === 'internet' && ui.server === 'own';
  const isHost = () => isOwn() && ui.role === 'host';
  const isVisit = () => isOwn() && ui.role === 'visit';
  const live = () => ui.view !== 'off' || ui.legacy;

  async function save(edits) {
    await api.writeSettings({ edits });
    pkp = applyEdits(pkp, edits);
    ui.legacy = readIni(pkp).legacy;
  }

  async function loadLan() {
    lan = await api.lanReport().catch(() => null);
    if (alive) drawLan();
  }

  async function loadPublicIp() {
    if (publicIp || asking) return;
    asking = true;
    publicIp = (await api.publicIp().catch(() => null)) ?? null;
    asking = false;
    if (alive) patch(part('lp-share'), shareHtml());
  }

  const copyBtn = (addr, label = t('Copy')) =>
    button(label, {
      variant: 'sm',
      icon: 'copy',
      attrs: {
        'data-copy': addr,
        'aria-label': t('Copy {text}', { text: addr }),
      },
    });

  const addressRowHtml = (r) =>
    row(r.label, `<code class="lp-addr-code">${esc(r.addr)}</code>${copyBtn(r.addr)}`);

  const visitPlaceholder = () => (ui.through ? `203.0.113.5:${RELAY_PORT}` : '192.0.2.10');

  function recentListFor(id) {
    if (id === 'lp-join') {
      return recentJoin.filter((a) => localAddr(a) && !loopbackAddr(a));
    }
    if (id === 'lp-addr') {
      const src = ui.through ? recentRelay : recentJoin;
      return src.filter((a) => !loopbackAddr(a));
    }
    if (id === 'lp-relay') {
      return recentRelay;
    }
    return [];
  }

  function fieldBlock(id, placeholder, label) {
    const recents = recentListFor(id);
    const listId = recents.length ? `${id}-list` : '';
    const recentHtml = recents.length
      ? `<div class="lp-recent"><span class="lp-recent-label">${esc(t('Last used'))}</span>${recents
        .map((a) => `<button type="button" class="lp-recent-btn" data-fill-field="${esc(id)}" data-fill-val="${esc(a)}">${esc(a)}</button>`)
        .join('')}</div>`
      : '';
    const datalist = recents.length
      ? `<datalist id="${esc(listId)}">${recents.map((a) => `<option value="${esc(a)}"></option>`).join('')}</datalist>`
      : '';
    return `<div class="lp-field-wrap">
      ${textField(id, ui[FIELDS[id]], placeholder, { mono: true, label, attrs: listId ? { list: listId } : {} })}
      <small class="lp-msg" id="${esc(id)}-msg" hidden></small>
      ${recentHtml}
      ${datalist}
    </div>`;
  }

  function bannersHtml() {
    let html = '';
    if (ui.legacy) {
      html += problem({
        tone: 'warn',
        title: t('This install uses the old Link Play protocol'),
        actions: button(t('Switch to current'), { variant: 'sm', attrs: { 'data-act': 'switch' } }),
      });
    }
    if (gameActive(store.state)) {
      html += problem({ tone: 'info', body: t('Changes apply next time the game starts') });
    }
    return html;
  }

  function pathHtml() {
    if (!live()) return '';
    return `<span class="lp-path-lead">${icon('gamepad-2')}${esc(t('In game'))}</span>`
      + pathParts(ui).map((p) => `<span class="lp-path-chip">${esc(p)}</span>`).join(icon('chevron-right'));
  }

  function lanHtml() {
    if (!lan) return '';
    const notice = [lan.warning, lan.firewall_hint].filter(Boolean);
    const note = notice.length
      ? problem({
          tone: 'warn',
          title: fromBackend(notice[0]),
          body: notice[1] ? fromBackend(notice[1]) : '',
        })
      : '';
    const rows = addressRows(lan, HOST_PORT).map(addressRowHtml);
    return `${note}<section>
      <h2>${esc(t('This PC'))}</h2>
      <div class="rows">${rows.length ? rows.join('') : row(t('No address found'), '')}</div>
    </section>`;
  }

  function shareHtml() {
    if (!isHost()) return '';
    const share = internetShare(ui, { publicIp, relayOn: relay ? relayPort(relay) : 0 });
    if (!share) {
      return problem({
        tone: 'warn',
        body: t('The relay on this PC is off, so visitors cannot join. Turn on Run a relay on this PC.'),
      });
    }

    const internetPrimary = share.addr
      ? `<div class="lp-share-box">
          <div>
            <span class="lp-share-label">${esc(t('Over the internet'))}</span>
            <span class="lp-share-code num">${esc(share.addr)}</span>
          </div>
          <div class="acts">
            ${button(t('Copy invite'), { variant: 'sm', icon: 'copy', attrs: { 'data-lp-act': 'copy-invite' } })}
            ${button(t('Copy'), { variant: 'quiet sm', icon: 'copy', attrs: { 'data-copy': share.addr, 'aria-label': t('Copy {text}', { text: share.addr }) } })}
          </div>
        </div>`
      : `<div class="rows">${row(
        t('Over the internet'),
        `<span class="dim">${esc(publicIp === null ? t('Could not find this PC\'s public address. Search "what is my IP" in a browser.') : t('Looking it up…'))}</span>`,
      )}</div>`;

    const extraRows = [];
    if (share.own && relay && lan) {
      for (const a of lan.lan) {
        extraRows.push(addressRowHtml({ addr: `${a.ip}:${share.port}`, label: t('Same network ({adapter})', { adapter: a.adapter }) }));
      }
      for (const r of addressRows({ lan: [], overlay: lan.overlay }, share.port)) {
        extraRows.push(addressRowHtml(r));
      }
    }
    if (relay) {
      extraRows.push(row(t('Connected players'), `<span class="num" id="lp-links">${esc(relay.clients)}</span>`));
    }

    const how = share.through
      ? t('Visitors pick Visit and type this address, with Through a relay on.')
      : t('Visitors pick Visit and type this address, with Through a relay off.');
    const router = share.own ? ` ${t('Your router must forward port {port} (TCP and UDP) to this PC.', { port: share.port })}` : '';

    return `<section>
      <h2>${esc(t('Share with visitors'))}</h2>
      ${internetPrimary}
      ${extraRows.length ? `<div class="rows">${extraRows.join('')}</div>` : ''}
      <p class="dim" style="margin-top:10px;max-width:68ch">${esc(how)}${esc(router)} ${esc(t("Never give out 127.0.0.1: on a visitor's PC it means their own PC."))}</p>
    </section>`;
  }

  function bodyHtml() {
    if (ui.view === 'off') return '';

    if (ui.view === 'lan') {
      return `<div class="lp-part" id="lp-lan"></div>
        <section>
          <div class="rows">
            ${row(t('Join directly'), fieldBlock('lp-join', '192.0.2.10', t('Join directly')))}
          </div>
        </section>`;
    }

    // Internet
    const ownRow = row(
      t('Use my own relay or address'),
      toggleSwitch('lp-own', isOwn(), { label: t('Use my own relay or address') }),
    );

    if (!isOwn()) {
      return `${problem({
        tone: 'info',
        body: t('Every room on the public relay shows up in Visit a Friend, so you can meet other players. To keep your room private, set a Link Code when the game asks.'),
      })}
        <section>
          <h2>${esc(t('Advanced'))}</h2>
          <div class="rows">${ownRow}</div>
        </section>`;
    }

    const roleSeg = `<div class="lp-role-bar">${segmented('role', [['host', t('Host')], ['visit', t('Visit')]], ui.role, { label: t('Host or visit') })}</div>`;

    if (ui.role === 'host') {
      return `<section>
          <div class="rows">${ownRow}</div>
          ${roleSeg}
          <div class="rows">
            ${row(t('Relay address'), fieldBlock('lp-relay', t('No relay'), t('Relay address')))}
            ${row(
              t('Run a relay on this PC'),
              toggleSwitch('lp-run-relay', !!relay, { label: t('Run a relay on this PC') }),
              { detail: t('Your router must forward port {port} (TCP and UDP) to this PC.', { port: RELAY_PORT }) },
            )}
          </div>
        </section>
        <div class="lp-part" id="lp-share"></div>`;
    }

    return `<section>
      <div class="rows">${ownRow}</div>
      ${roleSeg}
      <div class="rows">
        ${row(t('Address'), fieldBlock('lp-addr', visitPlaceholder(), t('Address')))}
        ${row(t('Through a relay'), toggleSwitch('lp-through', ui.through, { label: t('Through a relay') }))}
      </div>
    </section>`;
  }

  function sharedHtml() {
    if (!live()) return '';
    const interactRow = `<div class="row">
      <div class="row-text">
        <span class="row-label">${esc(t('Visitors can build everywhere'))}<span class="lp-tag">${esc(t('Experimental'))}</span></span>
      </div>
      <div class="row-control">
        ${toggleSwitch('lp-interact', ui.interact, { label: t('Visitors can build everywhere') })}
      </div>
    </div>`;

    const modsRow = gameplayMods.length
      ? `<div class="row">
          <div class="row-text">
            <span class="row-label">${esc(t('Mods that change the game'))}</span>
            <small class="row-detail">${esc(t('Your mods that change gameplay: {mods}. Everyone in the session needs the same ones.', { mods: gameplayMods.join(', ') }))}</small>
          </div>
        </div>`
      : '';

    return `<section>
      <h2>${esc(t('Same for everyone'))}</h2>
      <div class="rows">${interactRow}${modsRow}</div>
    </section>`;
  }

  function patch(node, html) {
    if (!node || node.dataset.html === html) return false;
    const active = document.activeElement;
    let key = null;
    if (node.contains(active)) {
      if (active.id) key = `#${CSS.escape(active.id)}`;
      else if (active.dataset?.seg) key = `[data-seg="${CSS.escape(active.dataset.seg)}"][data-value="${CSS.escape(active.dataset.value)}"]`;
    }
    node.innerHTML = html;
    node.dataset.html = html;
    if (key) node.querySelector(key)?.focus({ preventScroll: true });
    return true;
  }

  const part = (id) => host.querySelector(`#${id}`);

  function drawViewSeg() {
    patch(
      part('lp-view-slot'),
      segmented('view', [['off', t('Off')], ['lan', t('Same network')], ['internet', t('Internet')]], ui.view, { label: t('Who can visit') }),
    );
  }

  function drawLan() {
    patch(part('lp-lan'), lanHtml());
    patch(part('lp-share'), shareHtml());
  }

  function drawProblems() {
    for (const id of Object.keys(FIELDS)) {
      const input = part(id);
      if (!input) continue;
      const text = problems[id] || '';
      const msg = part(`${id}-msg`);
      if (msg) {
        msg.textContent = text;
        msg.hidden = !text;
      }
      if (text) {
        input.setAttribute('aria-invalid', 'true');
        if (msg) input.setAttribute('aria-describedby', msg.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }
  }

  function drawChrome() {
    patch(part('lp-banners'), bannersHtml());
    patch(part('lp-path'), pathHtml());
  }

  function draw() {
    drawViewSeg();
    drawChrome();
    patch(part('lp-invite-status'), inviteFeedbackHtml(inviteFeedback));
    patch(part('lp-shared'), sharedHtml());
    if (patch(part('lp-body'), bodyHtml())) {
      drawLan();
    }
    drawProblems();
  }

  function checkFormat() {
    problems = {};
    if (ui.view === 'lan') problems['lp-join'] = addrProblem(ui.lanJoin, { lan: true, remote: true });
    if (!isOwn()) return;
    if (isHost()) problems['lp-relay'] = addrProblem(ui.relay, { port: RELAY_PORT });
    if (isVisit()) problems['lp-addr'] = addrProblem(ui.visitAddr, { port: ui.through ? RELAY_PORT : HOST_PORT, remote: true });
  }

  async function commit() {
    checkFormat();
    drawProblems();
    if (Object.values(problems).some(Boolean)) return;

    const edits = editsFor(ui, pkp);
    if (!edits?.length) return;
    await save(edits);
    if (ui.view === 'lan' && ui.lanJoin.trim()) {
      recentJoin = addRecent(recentJoin, ui.lanJoin.trim());
      remember({ joinAddr: ui.lanJoin.trim(), recentJoin });
    }
    if (isHost()) {
      const addr = ui.relay.trim();
      if (addr && !loopbackAddr(addr)) recentRelay = addRecent(recentRelay, addr);
      remember({ relayAddr: addr, recentRelay });
    } else if (isVisit()) {
      const addr = ui.visitAddr.trim();
      if (ui.through) {
        recentRelay = addRecent(recentRelay, addr);
        remember({ relayAddr: addr, recentRelay });
        ui.relay = addr;
      } else {
        recentJoin = addRecent(recentJoin, addr);
        remember({ joinAddr: addr, recentJoin });
      }
    }
    drawChrome();
    patch(part('lp-share'), shareHtml());
  }

  function enter() {
    if (ui.view === 'lan' && !lan) loadLan();
    if (isHost()) {
      loadPublicIp();
      if (relay && !lan) loadLan();
    }
  }

  const changeView = (view) => inOrder(async () => {
    if (view === ui.view) return;
    const was = ui.view;
    ui.view = view;
    problems = {};
    draw();
    enter();
    try {
      await commit();
    } catch (e) {
      ui.view = was;
      draw();
      throw e;
    }
  });

  const changeRole = (role) => inOrder(async () => {
    if (role === ui.role) return;
    ui.role = role;
    remember({ role });
    if (role === 'visit' && ui.through && ui.relay.trim()) ui.visitAddr = ui.relay.trim();
    problems = {};
    draw();
    enter();
    await commit();
  });

  const setOwn = (on) => inOrder(async () => {
    ui.server = on ? 'own' : 'public';
    remember({ server: ui.server });
    if (on && isVisit() && ui.through && ui.relay.trim()) ui.visitAddr = ui.relay.trim();
    problems = {};
    part('lp-body').dataset.html = '';
    draw();
    enter();
    await commit();
  });

  const setRelay = (on) => inOrder(async () => {
    try {
      if (on) {
        relay = await api.relayStart({ port: RELAY_PORT });
        await loadLan();
        if (!ui.relay.trim()) ui.relay = `127.0.0.1:${relayPort(relay)}`;
        await commit();
      } else {
        const own = `127.0.0.1:${relayPort(relay)}`;
        await api.relayStop();
        relay = null;
        if (ui.relay.trim() === own) {
          ui.relay = '';
          await commit();
        }
      }
    } finally {
      if (alive) {
        part('lp-body').dataset.html = '';
        draw();
      }
    }
  });

  const setInteract = (on) => inOrder(async () => {
    const prev = ui.interact;
    ui.interact = on;
    patch(part('lp-shared'), sharedHtml());
    try {
      await save(interactEdits(on));
      ui.interact = readIni(pkp).interact;
    } catch (e) {
      ui.interact = prev;
      patch(part('lp-shared'), sharedHtml());
      throw e;
    }
    patch(part('lp-shared'), sharedHtml());
  });

  const setThrough = (on) => inOrder(async () => {
    ui.through = on;
    remember({ through: on });
    const body = part('lp-body');
    if (body) body.dataset.html = '';
    draw();
    await commit();
  });

  const applyLinkPlayInvite = (text) => inOrder(async () => {
    const res = parseInviteText(text, { expect: 'linkplay' });
    if (!res.ok) {
      inviteFeedback = { ok: false, error: inviteErrorText(res) };
      patch(part('lp-invite-status'), inviteFeedbackHtml(inviteFeedback));
      return;
    }
    const inv = res.invite;
    if (inv.mode === 'lan') {
      ui.view = 'lan';
      ui.lanJoin = inv.address;
    } else {
      ui.view = 'internet';
      ui.server = 'own';
      ui.role = 'visit';
      ui.through = inv.mode === 'relay';
      ui.visitAddr = inv.address;
      remember({ server: 'own', role: 'visit', through: ui.through });
    }
    problems = {};
    inviteFeedback = { ok: true, invite: inv };
    const body = part('lp-body');
    if (body) body.dataset.html = '';
    draw();
    enter();
    await commit();
  });

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('Copied.'), 'ok');
    } catch {
      toast(t('Cannot copy here. Select the text and press Ctrl+C.'), 'error');
    }
  }

  host.innerHTML = `<div class="one lp-page">
    <p class="lp-lead">${esc(t("Visit a friend's town, or let them visit yours. Both play their own solo game."))}</p>
    <div class="lp-part" id="lp-banners"></div>
    <div class="lp-path" id="lp-path"></div>
    <section>
      <div class="rows">
        <div class="row">
          <div class="row-text"><span class="row-label">${esc(t('Who can visit'))}</span></div>
          <div class="row-control" id="lp-view-slot"></div>
        </div>
      </div>
      <div class="lp-invite-bar">
        ${button(t('Paste invite'), { variant: 'sm', icon: 'file-text', attrs: { 'data-lp-act': 'paste-invite' } })}
        <span class="lp-invite-hint">${esc(t('Or paste a Link Play invite anywhere on this page.'))}</span>
      </div>
      <div class="lp-part" id="lp-invite-status"></div>
    </section>
    <div class="lp-part" id="lp-body"></div>
    <div class="lp-part" id="lp-shared"></div>
    <p class="lp-foot">${esc(t('Changes apply next time the game starts'))}</p>
  </div>`;

  const onInput = (e) => {
    const key = FIELDS[e.target.id];
    if (!key) return;
    dirtyField = true;
    ui[key] = e.target.value;
    if (problems[e.target.id]) {
      problems[e.target.id] = '';
      drawProblems();
    }
  };

  const onFocusout = (e) => {
    if (FIELDS[e.target.id]) {
      dirtyField = false;
      inOrder(() => commit());
    }
  };

  const onKeydown = (e) => {
    if (e.key === 'Enter' && FIELDS[e.target.id]) {
      dirtyField = false;
      inOrder(() => commit());
    }
  };

  const onClick = (e) => {
    const seg = e.target.closest('[data-seg]');
    if (seg && !seg.disabled) {
      if (seg.dataset.seg === 'view') return changeView(seg.dataset.value);
      if (seg.dataset.seg === 'role') return changeRole(seg.dataset.value);
    }

    const sw = e.target.closest('[role="switch"]');
    if (sw && !sw.disabled) {
      const next = sw.getAttribute('aria-checked') !== 'true';
      if (sw.id === 'lp-own') return setOwn(next);
      if (sw.id === 'lp-run-relay') return setRelay(next);
      if (sw.id === 'lp-interact') return setInteract(next);
      if (sw.id === 'lp-through') return setThrough(next);
    }

    const fill = e.target.closest('[data-fill-field]');
    if (fill) {
      const id = fill.dataset.fillField;
      const val = fill.dataset.fillVal;
      const key = FIELDS[id];
      const input = part(id);
      if (key && input) {
        ui[key] = val;
        input.value = val;
        input.focus();
        inOrder(() => commit());
      }
      return;
    }

    const lpAct = e.target.closest('[data-lp-act]');
    if (lpAct && !lpAct.disabled) {
      if (lpAct.dataset.lpAct === 'copy-invite') {
        const share = internetShare(ui, { publicIp, relayOn: relay ? relayPort(relay) : 0 });
        const enc = share?.addr ? encodeLinkPlayInvite({ mode: share.through ? 'relay' : 'direct', address: share.addr }) : { ok: false };
        if (!enc.ok) {
          toast(t('Could not create invite.'), 'error');
          return;
        }
        return copy(enc.text);
      }
      if (lpAct.dataset.lpAct === 'paste-invite') {
        readClipboardText().then((clip) => {
          if (!alive) return;
          if (!clip.ok) {
            inviteFeedback = { ok: false, error: clip.error };
            patch(part('lp-invite-status'), inviteFeedbackHtml(inviteFeedback));
            return;
          }
          applyLinkPlayInvite(clip.text);
        });
        return;
      }
    }

    const hit = e.target.closest('[data-copy], [data-act]');
    if (!hit) return;
    if (hit.dataset.copy) return copy(hit.dataset.copy);
    if (hit.dataset.act === 'switch') {
      inOrder(async () => {
        await save(protocolEdits());
        draw();
      });
    }
  };

  const onPaste = (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!hasInviteToken(text)) return;
    e.preventDefault();
    applyLinkPlayInvite(text);
  };

  host.addEventListener('input', onInput);
  host.addEventListener('focusout', onFocusout);
  host.addEventListener('keydown', onKeydown);
  host.addEventListener('click', onClick);
  host.addEventListener('paste', onPaste);
  ctx?.beforePlay?.(async () => {
    if (dirtyField) {
      dirtyField = false;
      inOrder(() => commit());
    }
    if (!inFlight.size) {
      await tail;
      return true;
    }
    const results = await Promise.all([...inFlight]);
    return results.every(Boolean);
  });

  const offStore = ctx?.on?.(() => drawChrome());

  const timer = setInterval(async () => {
    if (!alive || document.hidden || !isHost()) return;
    const now = await api.relayStatus().catch(() => relay);
    if (!alive) return;
    const flipped = !!now !== !!relay;
    relay = now;
    if (flipped) {
      const body = part('lp-body');
      if (body) body.dataset.html = '';
      draw();
    } else if (relay) {
      const links = part('lp-links');
      if (links) links.textContent = String(relay.clients);
    }
  }, POLL_MS);

  checkFormat();
  draw();
  enter();
  api.modsList({ active: true })
    .then((v) => {
      if (!alive) return;
      gameplayMods = v?.gameplay ?? [];
      patch(part('lp-shared'), sharedHtml());
    })
    .catch(() => {});

  return () => {
    alive = false;
    clearInterval(timer);
    host.removeEventListener('input', onInput);
    host.removeEventListener('focusout', onFocusout);
    host.removeEventListener('keydown', onKeydown);
    host.removeEventListener('click', onClick);
    host.removeEventListener('paste', onPaste);
    offStore?.();
  };
}
