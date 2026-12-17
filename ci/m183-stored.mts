// Stored ZIP32 only. Each consumer supplies a bounded, validated inventory
// and checks the canonical encoding before opening any content.
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
export function stored(entries: { name: string; bytes: Buffer }[], limit: number) {
  assert(entries.length > 0 && entries.length <= 512 && limit <= 16000000);
  const headers: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const nameBytes = Buffer.from(name, 'ascii');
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
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  assert(offset + index.length + end.length <= limit);
  return Buffer.concat([...headers, index, end]);
}
