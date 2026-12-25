// Pure model for Co-op World Server and Link Play invites (DITTO1:<base64url JSON>).
// Treats every parsed invite as untrusted foreign input: strict size/character/schema limits,
// same validation rules as typed values, never includes passwords unless explicitly opted in.
// No DOM and no Tauri, so Node tests run it directly.
import { t } from './i18n.js';
import {
  DEFAULT_PORT, PUBLIC_WORLD_RELAY, isValidServerId, parsePort, parseShareText, worldFit,
} from './world-server-model.js';
import { HOST_PORT, RELAY_PORT, addrProblem, validAddr } from './linkplay-model.js';

export const INVITE_PREFIX = 'DITTO';
export const INVITE_VERSION = 1;

export const MAX_PASTE_CHARS = 8192;
export const MAX_TOKEN_CHARS = 1024;
export const MAX_PAYLOAD_BYTES = 768;
export const MAX_NAME_LEN = 64;
export const MAX_ADDR_LEN = 253;
export const MAX_PASSWORD_LEN = 128;
export const MAX_GAME_LEN = 24;

const CTRL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const B64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const TOKEN_RE = /\bDITTO(\d+):([^\s"'`<>)\],;.]*)/;
const HOST_RE = /^[A-Za-z0-9.:[\]-]+$/;
const GAME_RE = /^[A-Za-z0-9._-]+$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_WORLD_KEYS = new Set(['kind', 'name', 'mode', 'id', 'addr', 'port', 'relay', 'game', 'pw']);
const ALLOWED_LINKPLAY_KEYS = new Set(['kind', 'mode', 'addr', 'game']);

function hasControlChars(s) {
  return CTRL_RE.test(String(s ?? ''));
}

function isValidHost(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= MAX_ADDR_LEN && HOST_RE.test(s) && !hasControlChars(s);
}

/** Validates an optional custom relay address (`host` or `host:port`). Empty string is valid. */
export function isValidRelayAddress(value) {
  const s = String(value ?? '').trim();
  if (!s) return true;
  if (!isValidHost(s)) return false;
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close < 2) return false;
    const rest = s.slice(close + 1);
    if (!rest) return true;
    return rest.startsWith(':') && parsePort(rest.slice(1), null) !== null;
  }
  const firstColon = s.indexOf(':');
  const lastColon = s.lastIndexOf(':');
  if (firstColon !== -1 && firstColon === lastColon) {
    const host = s.slice(0, lastColon);
    const port = s.slice(lastColon + 1);
    return host.length >= 1 && parsePort(port, null) !== null;
  }
  return firstColon === -1;
}

function isValidGameVersion(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= MAX_GAME_LEN && GAME_RE.test(s);
}

function utf8ToBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64) {
  if (!b64 || b64.length > MAX_TOKEN_CHARS || !B64URL_RE.test(b64)) return null;
  const unpadded = b64.replace(/=+$/, '');
  if (!unpadded || unpadded.length % 4 === 1) return null;
  const padded = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (unpadded.length % 4)) % 4);
  let bin;
  try {
    bin = atob(padded);
  } catch {
    return null;
  }
  if (bin.length > MAX_PAYLOAD_BYTES) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Encodes a Co-op World Server invite into a short chat-readable message carrying one `DITTO1:...` line.
 * Never includes `password` unless `includePassword` is explicitly true.
 */
export function encodeWorldInvite(opts = {}) {
  const mode = opts.mode === 'direct' ? 'direct' : 'relay';
  const name = String(opts.name ?? '').trim();
  if (name.length > MAX_NAME_LEN || hasControlChars(name)) return { ok: false, error: 'bad_name' };

  const game = String(opts.game ?? '').trim();
  if (game && !isValidGameVersion(game)) return { ok: false, error: 'bad_game' };

  const rawPw = String(opts.password ?? '');
  const includePassword = opts.includePassword === true && rawPw.length > 0;
  if (includePassword && (rawPw.length > MAX_PASSWORD_LEN || hasControlChars(rawPw))) {
    return { ok: false, error: 'bad_password' };
  }

  const payload = { kind: 'world' };
  if (name) payload.name = name;
  payload.mode = mode;

  let summaryTarget = '';
  if (mode === 'relay') {
    const sid = String(opts.server_id ?? '').trim();
    if (!isValidServerId(sid)) return { ok: false, error: 'bad_server_id' };
    payload.id = sid;
    const relay = String(opts.relay ?? '').trim();
    if (relay && relay !== PUBLIC_WORLD_RELAY) {
      if (!isValidRelayAddress(relay)) return { ok: false, error: 'bad_relay' };
      payload.relay = relay;
    }
    summaryTarget = `Server ID: ${sid}`;
  } else {
    const addr = String(opts.address ?? '').trim();
    if (!isValidHost(addr)) return { ok: false, error: 'bad_address' };
    const port = parsePort(opts.port, null);
    if (port === null) return { ok: false, error: 'bad_port' };
    payload.addr = addr;
    payload.port = port;
    summaryTarget = `${addr}:${port}`;
  }

  if (game) payload.game = game;
  if (includePassword) payload.pw = rawPw;

  const json = JSON.stringify(payload);
  const b64 = utf8ToBase64Url(json);
  if (b64.length > MAX_TOKEN_CHARS) return { ok: false, error: 'too_long' };
  const token = `${INVITE_PREFIX}${INVITE_VERSION}:${b64}`;
  const label = name || (mode === 'relay' ? payload.id : payload.addr);
  const verPart = game ? ` (${game})` : '';
  const line1 = `Join "${label}" in Recompia${verPart} — ${summaryTarget}`;
  return {
    ok: true,
    token,
    text: `${line1}\n${token}`,
    payload,
    includesPassword: includePassword,
  };
}

/**
 * Encodes a Link Play invite using only real Link Play values (mode + IPv4:port, optional known game version).
 */
export function encodeLinkPlayInvite(opts = {}) {
  const mode = opts.mode;
  if (!['relay', 'direct', 'lan'].includes(mode)) return { ok: false, error: 'bad_mode' };
  const addr = String(opts.address ?? '').trim();
  const port = mode === 'relay' ? RELAY_PORT : HOST_PORT;
  if (!validAddr(addr) || addrProblem(addr, { lan: mode === 'lan', remote: true, port })) {
    return { ok: false, error: 'bad_address' };
  }
  const game = String(opts.game ?? '').trim();
  if (game && !isValidGameVersion(game)) return { ok: false, error: 'bad_game' };

  const payload = { kind: 'linkplay', mode, addr };
  if (game) payload.game = game;

  const token = `${INVITE_PREFIX}${INVITE_VERSION}:${utf8ToBase64Url(JSON.stringify(payload))}`;
  const modeTag = mode === 'relay' ? 'Relay' : mode === 'lan' ? 'Same network' : 'Direct';
  const verPart = game ? ` (${game})` : '';
  const line1 = `Link Play in Recompia${verPart} (${modeTag}) — ${addr}`;
  return { ok: true, token, text: `${line1}\n${token}`, payload };
}

/** True when `rawText` contains a versioned `DITTO<n>:` token or legacy `Server ID:` share block. */
export function hasInviteToken(rawText) {
  if (typeof rawText !== 'string' || !rawText) return false;
  return TOKEN_RE.test(rawText) || Boolean(parseShareText(rawText));
}

function validateWorldPayload(obj) {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k) || !ALLOWED_WORLD_KEYS.has(k)) return { ok: false, error: 'invalid' };
  }
  const mode = obj.mode;
  if (mode !== 'relay' && mode !== 'direct') return { ok: false, error: 'invalid' };

  let name = '';
  if (obj.name !== undefined) {
    if (typeof obj.name !== 'string') return { ok: false, error: 'invalid' };
    name = obj.name.trim();
    if (name.length > MAX_NAME_LEN || hasControlChars(name)) return { ok: false, error: 'invalid' };
  }

  let game = '';
  if (obj.game !== undefined) {
    if (typeof obj.game !== 'string' || !isValidGameVersion(obj.game.trim())) return { ok: false, error: 'invalid' };
    game = obj.game.trim();
  }

  let password = '';
  if (obj.pw !== undefined) {
    if (typeof obj.pw !== 'string' || obj.pw.length > MAX_PASSWORD_LEN || hasControlChars(obj.pw)) {
      return { ok: false, error: 'invalid' };
    }
    password = obj.pw;
  }

  if (mode === 'relay') {
    if (obj.addr !== undefined || obj.port !== undefined) return { ok: false, error: 'invalid' };
    if (typeof obj.id !== 'string' || !isValidServerId(obj.id)) return { ok: false, error: 'invalid' };
    let relay = '';
    if (obj.relay !== undefined) {
      if (typeof obj.relay !== 'string' || !isValidRelayAddress(obj.relay)) return { ok: false, error: 'invalid' };
      const trimmed = obj.relay.trim();
      relay = trimmed === PUBLIC_WORLD_RELAY ? '' : trimmed;
    }
    return {
      ok: true,
      format: 'ditto1',
      invite: {
        kind: 'world',
        mode: 'relay',
        name,
        server_id: obj.id.trim(),
        address: '',
        port: DEFAULT_PORT,
        relay,
        password,
        hasPassword: password.length > 0,
        game,
      },
    };
  }

  // Direct mode
  if (obj.id !== undefined || obj.relay !== undefined) return { ok: false, error: 'invalid' };
  if (typeof obj.addr !== 'string' || !isValidHost(obj.addr.trim())) return { ok: false, error: 'invalid' };
  const port = obj.port === undefined ? DEFAULT_PORT : parsePort(obj.port, null);
  if (port === null || (obj.port !== undefined && typeof obj.port !== 'number' && typeof obj.port !== 'string')) {
    return { ok: false, error: 'invalid' };
  }
  return {
    ok: true,
    format: 'ditto1',
    invite: {
      kind: 'world',
      mode: 'direct',
      name,
      server_id: '',
      address: obj.addr.trim(),
      port,
      relay: '',
      password,
      hasPassword: password.length > 0,
      game,
    },
  };
}

function validateLinkPlayPayload(obj) {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k) || !ALLOWED_LINKPLAY_KEYS.has(k)) return { ok: false, error: 'invalid' };
  }
  const mode = obj.mode;
  if (!['relay', 'direct', 'lan'].includes(mode)) return { ok: false, error: 'invalid' };
  if (typeof obj.addr !== 'string') return { ok: false, error: 'invalid' };
  const address = obj.addr.trim();
  const port = mode === 'relay' ? RELAY_PORT : HOST_PORT;
  if (!validAddr(address) || addrProblem(address, { lan: mode === 'lan', remote: true, port })) {
    return { ok: false, error: 'invalid' };
  }
  let game = '';
  if (obj.game !== undefined) {
    if (typeof obj.game !== 'string' || !isValidGameVersion(obj.game.trim())) return { ok: false, error: 'invalid' };
    game = obj.game.trim();
  }
  return {
    ok: true,
    format: 'ditto1',
    invite: { kind: 'linkplay', mode, address, game },
  };
}

function stripWrappingQuotes(s) {
  let out = String(s ?? '').trim();
  while (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'") || (first === '`' && last === '`') || (first === '<' && last === '>')) {
      out = out.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return out;
}

/**
 * Parses foreign text (a whole chat message, quoted line, `DITTO1:...` token, legacy `Copy details`, or a bare Server ID).
 * `expect`: `'world' | 'linkplay' | null`. Never mutates state or joins.
 */
export function parseInviteText(rawText, { expect = 'world' } = {}) {
  if (typeof rawText !== 'string') return { ok: false, error: 'empty' };
  if (rawText.length > MAX_PASTE_CHARS) return { ok: false, error: 'too_long' };
  if (!rawText.trim()) return { ok: false, error: 'empty' };

  const match = TOKEN_RE.exec(rawText);
  if (match) {
    const ver = Number(match[1]);
    if (!Number.isInteger(ver) || ver < 1) return { ok: false, error: 'invalid' };
    if (ver > INVITE_VERSION) return { ok: false, error: 'newer_version', version: ver };
    const decoded = base64UrlToUtf8(match[2]);
    if (!decoded) return { ok: false, error: 'invalid' };
    let obj;
    try {
      obj = JSON.parse(decoded);
    } catch {
      return { ok: false, error: 'invalid' };
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'invalid' };
    if (obj.kind !== 'world' && obj.kind !== 'linkplay') return { ok: false, error: 'invalid' };
    if (expect && obj.kind !== expect) return { ok: false, error: 'wrong_kind', kind: obj.kind };
    return obj.kind === 'world' ? validateWorldPayload(obj) : validateLinkPlayPayload(obj);
  }

  if (expect === 'world' || expect === null) {
    const share = parseShareText(rawText);
    if (share) {
      if (!isValidServerId(share.server_id)) return { ok: false, error: 'invalid' };
      const relay = String(share.relay ?? '').trim();
      if (relay && !isValidRelayAddress(relay)) return { ok: false, error: 'invalid' };
      const password = String(share.password ?? '');
      if (password.length > MAX_PASSWORD_LEN || hasControlChars(password)) return { ok: false, error: 'invalid' };
      return {
        ok: true,
        format: 'legacy',
        invite: {
          kind: 'world',
          mode: 'relay',
          name: '',
          server_id: share.server_id.trim(),
          address: '',
          port: DEFAULT_PORT,
          relay: relay === PUBLIC_WORLD_RELAY ? '' : relay,
          password,
          hasPassword: password.length > 0,
          game: '',
        },
      };
    }

    const bare = stripWrappingQuotes(rawText);
    if (isValidServerId(bare)) {
      return {
        ok: true,
        format: 'bare_id',
        invite: {
          kind: 'world',
          mode: 'relay',
          name: '',
          server_id: bare,
          address: '',
          port: DEFAULT_PORT,
          relay: '',
          password: '',
          hasPassword: false,
          game: '',
        },
      };
    }
  }

  return { ok: false, error: 'no_invite' };
}

/** Plain-language message explaining why an invite could not be read. */
export function inviteErrorText(res) {
  switch (res?.error) {
    case 'empty':
      return t('The clipboard is empty.');
    case 'too_long':
      return t('That text is too long to be an invite.');
    case 'newer_version':
      return t('This invite is from a newer launcher. Update Recompia to use it.');
    case 'wrong_kind':
      return res.kind === 'linkplay'
        ? t('This is a Link Play invite. Paste it on the Link Play page instead.')
        : t('This is a Co-op world invite. Paste it on Join a world instead.');
    case 'invalid':
      return t('This invite is broken or incomplete. Ask your friend to copy it again.');
    case 'no_invite':
    default:
      return t('No invite or Server ID was found in that text.');
  }
}

/** Structured summary items (`{ label, value, mono? }`) of what was understood from a parsed invite. */
export function inviteSummaryItems(invite) {
  if (!invite) return [];
  if (invite.kind === 'linkplay') {
    const modeLabel = invite.mode === 'relay'
      ? t('Internet through a relay')
      : invite.mode === 'lan'
        ? t('Same network')
        : t('Direct connect');
    const items = [
      { label: t('Connection type'), value: modeLabel },
      { label: t('Address'), value: invite.address, mono: true },
    ];
    if (invite.game) items.push({ label: t('Version'), value: invite.game, mono: true });
    return items;
  }

  const items = [];
  if (invite.name) items.push({ label: t('World name'), value: invite.name });
  items.push({
    label: t('Connection type'),
    value: invite.mode === 'direct' ? t('Direct connect') : t('Relay'),
  });
  if (invite.mode === 'direct') {
    items.push({ label: t('Server address'), value: `${invite.address}:${invite.port}`, mono: true });
  } else {
    items.push({ label: t('Server ID'), value: invite.server_id, mono: true });
    if (invite.relay) items.push({ label: t('Custom relay address'), value: invite.relay, mono: true });
  }
  if (invite.hasPassword) {
    items.push({ label: t('Password'), value: t('Included') });
  }
  if (invite.game) {
    items.push({ label: t('Version'), value: invite.game, mono: true });
  }
  return items;
}

/**
 * Checks whether an invite's game version differs from this PC's co-op programs version.
 * Returns null when compatible or either version is unknown, else `{ world, own, fit }`.
 */
export function inviteVersionMismatch(inviteGame, localGame) {
  const w = String(inviteGame ?? '').trim();
  const l = String(localGame ?? '').trim();
  if (!w || !l || w === l) return null;
  return { world: w, own: l, fit: worldFit(w, l) };
}
