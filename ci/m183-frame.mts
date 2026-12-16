// Canonical, stored ZIP32. The only variable payload is a screened synthetic
// browser frame. The recipient supplies the expected identity independently.
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { dimensions, sha } from './review18/packet.mts';

export const scenes = Object.freeze([
  'start',
  'start.click-square',
  'start.click-circle',
  'start.tab',
  'start.click-square.click-circle',
  'start.click-square.click-square',
  'start.click-square.enter',
  'start.click-circle.click-circle',
  'start.click-circle.click-square',
  'start.click-circle.tab',
  'start.click-circle.enter',
  'start.tab.click-circle',
  'start.tab.click-square',
  'start.tab.tab',
  'start.tab.enter',
]);
export const limit = 65536;
function dimensionsOnly(frame: Buffer) {
  assert.deepEqual(dimensions(frame), { width: 640, height: 360 });
}
// Chromium may include an sRGB chunk. Validate before walking the chunks,
// then retain only the image header, pixels and end marker.
export function stripped(frame: Buffer) {
  dimensionsOnly(frame);
  const parts = [frame.subarray(0, 8)];
  for (let i = 8; i < frame.length;) {
    const end = i + 12 + frame.readUInt32BE(i);
    const tag = frame.toString('latin1', i + 4, i + 8);
    if (tag !== 'sRGB') {
      assert(['IHDR', 'IDAT', 'IEND'].includes(tag));
      parts.push(frame.subarray(i, end));
    }
    i = end;
  }
  const data = Buffer.concat(parts);
  dimensionsOnly(data);
  return data;
}
export type Request = { revision: string; run: string; path: string };
const name = 'frame.png';
const prefix = 30 + name.length;

function checked(input: Request, frame: Buffer) {
  const { revision, run, path } = input;
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.match(run, /^[1-9]\d{0,15}$/);
  assert(scenes.includes(path));
  assert(frame.length >= 45 && frame.length <= limit);
  assert(frame.equals(stripped(frame)));
  return Buffer.from(
    JSON.stringify({
      schema: 'synthetic-review/1',
      fixture: 'shapes',
      revision,
      run,
      attempt: 1,
      path,
      frames: [{ name, width: 640, height: 360, size: frame.length, sha256: sha(frame) }],
    }),
  );
}

export function packet(input: Request, frame: Buffer) {
  const manifest = checked(input, frame);
  assert(manifest.length <= 1024);
  const headers: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [leaf, bytes] of [
    [name, frame],
    ['index.json', manifest],
  ] as const) {
    const nameBytes = Buffer.from(leaf, 'ascii');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(0o100400 * 65536, 38);
    central.writeUInt32LE(offset, 42);
    headers.push(local, nameBytes, bytes);
    directory.push(central, nameBytes);
    offset += local.length + nameBytes.length + bytes.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...headers, index, end]);
}

// Never unpack input paths or trust directory offsets. Verify every byte,
// including both headers, flags, names, CRCs, index, ordering and end marker.
export function verifyPacket(input: Request, data: Buffer, expected: string) {
  assert(data.length >= prefix + 45 && data.length <= limit + 2048);
  assert.equal(sha(data), expected);
  const size = data.readUInt32LE(18);
  assert(size >= 45 && size <= limit && prefix + size < data.length);
  const frame = data.subarray(prefix, prefix + size);
  assert(data.equals(packet(input, frame)));
  return frame;
}
