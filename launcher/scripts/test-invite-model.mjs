// Unit tests for src/invite-model.js: encoding, decoding, chat wrapping, password opt-in,
// foreign-input security limits, newer versions, Link Play invites, and version mismatch detection.
// Run: node scripts/test-invite-model.mjs   (from launcher/)
import {
  INVITE_VERSION,
  MAX_PASTE_CHARS,
  encodeLinkPlayInvite,
  encodeWorldInvite,
  hasInviteToken,
  inviteErrorText,
  inviteSummaryItems,
  inviteVersionMismatch,
  parseInviteText,
} from '../src/invite-model.js';
import { PUBLIC_WORLD_RELAY } from '../src/world-server-model.js';

let bad = 0;
const check = (ok, what) => {
  if (!ok) { console.error(`FAIL ${what}`); bad++; }
};

// 1. Relay world invite round-trip (password excluded by default!)
{
  const enc = encodeWorldInvite({
    name: 'Moss Hollow',
    mode: 'relay',
    server_id: 'moss-hollow-4a9c',
    relay: PUBLIC_WORLD_RELAY,
    game: '3.0.0',
    password: 'super-secret-password',
  });
  check(enc.ok === true, 'relay invite encodes');
  check(enc.includesPassword === false, 'password is NOT included unless includePassword is true');
  check(!enc.text.includes('super-secret-password'), 'encoded text does not leak password');
  check(enc.payload.relay === undefined, 'default relay is omitted from payload');
  check(enc.token.startsWith(`DITTO${INVITE_VERSION}:`), 'token is versioned DITTO1:');
  check(enc.text.includes('Moss Hollow') && enc.text.includes('moss-hollow-4a9c') && enc.text.includes('3.0.0'), 'chat text is readable');

  const dec = parseInviteText(enc.text, { expect: 'world' });
  check(dec.ok === true && dec.format === 'ditto1', 'relay invite decodes');
  check(dec.invite.name === 'Moss Hollow', 'world name round-trips');
  check(dec.invite.mode === 'relay', 'mode round-trips');
  check(dec.invite.server_id === 'moss-hollow-4a9c', 'server_id round-trips');
  check(dec.invite.relay === '', 'default relay decodes as empty');
  check(dec.invite.password === '' && dec.invite.hasPassword === false, 'password absent when not opted in');
  check(dec.invite.game === '3.0.0', 'game version round-trips');
}

// 2. Relay world invite WITH password opt-in and custom relay
{
  const enc = encodeWorldInvite({
    name: 'Pine Cove',
    mode: 'relay',
    server_id: 'pine-cove-99',
    relay: 'relay.example.org:47621',
    game: '2.0.1a',
    password: 'birch',
    includePassword: true,
  });
  check(enc.ok && enc.includesPassword === true, 'password included when opted in');
  const dec = parseInviteText(enc.text, { expect: 'world' });
  check(dec.ok && dec.invite.password === 'birch' && dec.invite.hasPassword === true, 'password round-trips when included');
  check(dec.invite.relay === 'relay.example.org:47621', 'custom relay round-trips');
  const summary = inviteSummaryItems(dec.invite);
  check(summary.some((s) => s.label === 'Password' && s.value === 'Included'), 'summary notes password included');
  check(summary.some((s) => s.value === 'relay.example.org:47621'), 'summary includes custom relay');
}

// 3. Direct world invite round-trip
{
  const enc = encodeWorldInvite({
    name: 'LAN Island',
    mode: 'direct',
    address: '198.51.100.23',
    port: 47700,
    game: '3.0.0',
  });
  check(enc.ok && enc.text.includes('198.51.100.23:47700'), 'direct invite encodes');
  const dec = parseInviteText(enc.text, { expect: 'world' });
  check(dec.ok && dec.invite.mode === 'direct' && dec.invite.address === '198.51.100.23' && dec.invite.port === 47700, 'direct invite decodes');
}

// 4. Whole chat messages, extra spaces, quotes, markdown backticks, unicode world name
{
  const enc = encodeWorldInvite({
    name: 'Café 島 #1',
    mode: 'relay',
    server_id: 'cafe-island_1',
    game: '3.0.0',
  });
  check(enc.ok, 'UTF-8 world name encodes');
  const chatMsg = `  Alex [19:42]: hey come join!!  \n> "${enc.token}"  \nsee you there!  `;
  check(hasInviteToken(chatMsg), 'hasInviteToken spots token inside chat message');
  const dec = parseInviteText(chatMsg, { expect: 'world' });
  check(dec.ok && dec.invite.name === 'Café 島 #1' && dec.invite.server_id === 'cafe-island_1', 'parses invite wrapped in chat message and quotes');

  const backtickMsg = `\`${enc.token}\`.`;
  check(parseInviteText(backtickMsg).ok === true, 'parses invite wrapped in backticks with trailing period');
}

// 5. Legacy Copy details and bare Server ID still work
{
  const leg = parseInviteText('Server ID: cedar-bay-42\nRelay: relay.test:47621\nPassword: oak');
  check(leg.ok && leg.format === 'legacy' && leg.invite.server_id === 'cedar-bay-42' && leg.invite.relay === 'relay.test:47621' && leg.invite.password === 'oak', 'legacy Copy details parses');

  const bare = parseInviteText('  "demo-world-7f3k"  ');
  check(bare.ok && bare.format === 'bare_id' && bare.invite.server_id === 'demo-world-7f3k', 'quoted bare Server ID parses');
}

// 6. Newer version & broken / malicious foreign input
{
  const newer = parseInviteText('DITTO2:eyJraW5kIjoid29ybGQifQ');
  check(!newer.ok && newer.error === 'newer_version' && newer.version === 2, 'newer version detected');
  check(inviteErrorText(newer).includes('newer launcher'), 'newer version error is clear');

  const v0 = parseInviteText('DITTO0:eyJraW5kIjoid29ybGQifQ');
  check(!v0.ok && v0.error === 'invalid', 'version 0 rejected');

  const badB64 = parseInviteText('DITTO1:!!!not-base64!!!');
  check(!badB64.ok && badB64.error === 'invalid', 'corrupt base64 rejected');

  const badJson = parseInviteText('DITTO1:' + Buffer.from('{bad').toString('base64url'));
  check(!badJson.ok && badJson.error === 'invalid', 'corrupt JSON rejected');

  const oversized = parseInviteText('x'.repeat(MAX_PASTE_CHARS + 1));
  check(!oversized.ok && oversized.error === 'too_long', 'oversized paste rejected');

  const badSid = parseInviteText('DITTO1:' + Buffer.from(JSON.stringify({ kind: 'world', mode: 'relay', id: 'bad id with spaces!' })).toString('base64url'));
  check(!badSid.ok && badSid.error === 'invalid', 'invalid server_id rejected');

  const badPort = parseInviteText('DITTO1:' + Buffer.from(JSON.stringify({ kind: 'world', mode: 'direct', addr: '198.51.100.1', port: 99999 })).toString('base64url'));
  check(!badPort.ok && badPort.error === 'invalid', 'out-of-range port rejected');

  const ctrlName = parseInviteText('DITTO1:' + Buffer.from(JSON.stringify({ kind: 'world', mode: 'relay', id: 'ok-1', name: 'bad\nname' })).toString('base64url'));
  check(!ctrlName.ok && ctrlName.error === 'invalid', 'control characters in name rejected');

  const longName = parseInviteText('DITTO1:' + Buffer.from(JSON.stringify({ kind: 'world', mode: 'relay', id: 'ok-1', name: 'A'.repeat(100) })).toString('base64url'));
  check(!longName.ok && longName.error === 'invalid', 'overlong name rejected');

  const unknownKey = parseInviteText('DITTO1:' + Buffer.from(JSON.stringify({ kind: 'world', mode: 'relay', id: 'ok-1', extra: 1 })).toString('base64url'));
  check(!unknownKey.ok && unknownKey.error === 'invalid', 'unknown keys rejected');

  const protoKey = parseInviteText('DITTO1:' + Buffer.from('{"kind":"world","mode":"relay","id":"ok-1","__proto__":{"polluted":true}}').toString('base64url'));
  check(!protoKey.ok && protoKey.error === 'invalid', 'prototype pollution key rejected');

  const xssName = encodeWorldInvite({ name: '<img src=x onerror=alert(1)>', mode: 'relay', server_id: 'xss-1' });
  check(xssName.ok, 'punctuation in world name stays data (escaped on render)');

  const empty = parseInviteText('   ');
  check(!empty.ok && empty.error === 'empty', 'empty clipboard rejected');

  const plainChat = parseInviteText('hello world how are you');
  check(!plainChat.ok && plainChat.error === 'no_invite', 'plain chat without invite gives no_invite');
}

// 7. Link Play invites & wrong-kind detection
{
  const lp = encodeLinkPlayInvite({ mode: 'relay', address: '198.51.100.23:47610' });
  check(lp.ok && lp.token.startsWith('DITTO1:') && lp.payload.game === undefined, 'Link Play relay invite encodes without inventing game version');
  const dec = parseInviteText(lp.text, { expect: 'linkplay' });
  check(dec.ok && dec.invite.kind === 'linkplay' && dec.invite.mode === 'relay' && dec.invite.address === '198.51.100.23:47610', 'Link Play invite decodes');

  const wrong1 = parseInviteText(lp.text, { expect: 'world' });
  check(!wrong1.ok && wrong1.error === 'wrong_kind' && wrong1.kind === 'linkplay', 'Link Play invite rejected on Join a world with wrong_kind');
  check(inviteErrorText(wrong1).includes('Link Play'), 'wrong_kind message directs to Link Play');

  const worldEnc = encodeWorldInvite({ name: 'Island', mode: 'relay', server_id: 'island-1' });
  const wrong2 = parseInviteText(worldEnc.text, { expect: 'linkplay' });
  check(!wrong2.ok && wrong2.error === 'wrong_kind' && wrong2.kind === 'world', 'World invite rejected on Link Play with wrong_kind');

  const loopbackLp = encodeLinkPlayInvite({ mode: 'relay', address: '127.0.0.1:47610' });
  check(!loopbackLp.ok, 'Link Play invite refuses 127.0.0.1');

  const lanBad = encodeLinkPlayInvite({ mode: 'lan', address: '198.51.100.23:47600' });
  check(!lanBad.ok, 'Link Play LAN invite refuses non-LAN IP');

  const lanOk = encodeLinkPlayInvite({ mode: 'lan', address: '192.168.1.50:47600' });
  check(lanOk.ok && parseInviteText(lanOk.text, { expect: 'linkplay' }).ok, 'Link Play LAN invite accepts LAN IP');
}

// 8. Game version mismatch detection
{
  check(inviteVersionMismatch('3.0.0', '3.0.0') === null, 'matching versions return null');
  check(inviteVersionMismatch('', '3.0.0') === null, 'unknown invite version returns null');
  check(inviteVersionMismatch('3.0.0', null) === null, 'unknown local version returns null');
  const mm = inviteVersionMismatch('2.0.1a', '3.0.0');
  check(mm && mm.world === '2.0.1a' && mm.own === '3.0.0' && mm.fit === 'copy', 'mismatched versions return mismatch details');
}

console.log(bad ? `INVITE MODEL TESTS FAILED (${bad})` : 'invite model tests passed');
process.exit(bad ? 1 : 0);
