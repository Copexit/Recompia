// Dev only: synthetic PokoHex Version 3.0.0 common save (G00/CMNDAT.BIN) for testing the Save Editor in the dev mock.
// Built on the fly with zero game data; kept in memory so Save Editor writes persist across reloads during a dev session.

const HEADER_SIZE = 0x130;
const DATA_SIZE = 0x47BAA5;
const PLAYER_NAME_OFFSET = 0x478A9A;
const LIFE_COINS_OFFSET = 0x477A35;
const MAGIC = 0x31227687;
const VERSION_300 = 0x02000258;
const FLAGS = 0x00040001;

let files = null;
let mockChangedOnce = false;

function fingerprintOf(list) {
  const sorted = [...(list ?? [])].sort((a, b) => String(a.path).localeCompare(String(b.path)));
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (const f of sorted) {
    const s = `${f.path}\0${f.data}\0`;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function setMockSaveChanged(on = true) {
  mockChangedOnce = Boolean(on);
}

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function zlibCompress(raw) {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildInitialFiles() {
  const raw = new Uint8Array(DATA_SIZE);
  const name = new TextEncoder().encode('Player');
  raw.set(name, PLAYER_NAME_OFFSET);
  new DataView(raw.buffer).setInt32(LIFE_COINS_OFFSET, 1250, true);
  const body = await zlibCompress(raw);
  const out = new Uint8Array(HEADER_SIZE + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0x00, MAGIC, true);
  view.setUint32(0x04, VERSION_300, true);
  view.setUint32(0x08, FLAGS, true);
  view.setInt32(0x10, out.length, true);
  out.set(body, HEADER_SIZE);
  return [
    { path: 'G00/CMNDAT.BIN', data: toBase64(out) },
    { path: 'S00/SYDAT.BIN', data: '' },
  ];
}

export async function readMockSave() {
  if (!files) files = await buildInitialFiles();
  return { files: files.map((f) => ({ ...f })), bags: [], fingerprint: fingerprintOf(files) };
}

export function writeMockSave(nextFiles, expectedFingerprint) {
  const current = files ? fingerprintOf(files) : '';
  if (mockChangedOnce || (expectedFingerprint && current && expectedFingerprint !== current)) {
    mockChangedOnce = false;
    throw {
      code: 'save_changed',
      message: 'The save on disk changed since you opened it in the editor. Nothing was written. Reload the save to edit the latest version.',
    };
  }
  files = (nextFiles ?? []).map((f) => ({ path: String(f.path), data: String(f.data) }));
  const fingerprint = fingerprintOf(files);
  console.info('[mock] save_edit_write', files.length, files.map((f) => `${f.path}:${f.data.length}`).join(','));
  return { files: files.length, safety: null, fingerprint };
}
