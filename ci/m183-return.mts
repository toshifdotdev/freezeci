// Hosted, offline creation of the reviewed single-entry archive.
// ZIP32, stored without compression or optional fields. Never archive a directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
const splitPins = {
  ui: { size: 111308, digest: 'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d' },
};
import { verifyArchive } from './m183-receive.mts';

const hash = (v: Buffer) => createHash('sha256').update(v).digest('hex');
function createArchive() {
  const headers: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const side of ['ui'] as const) {
    const candidates = readdirSync('.').filter((name) => /^candidate-[A-Za-z0-9]{6}$/.test(name));
    assert.equal(candidates.length, 1);
    const path = join(process.cwd(), candidates[0]!, 'pnpm-lock.yaml');
    const stat = lstatSync(path);
    assert(stat.isFile() && stat.nlink === 1 && stat.size === splitPins[side].size);
    assert.equal(realpathSync(path), path);
    const bytes = readFileSync(path);
    assert.equal(hash(bytes), splitPins[side].digest);

    const name = Buffer.from(side + '.yaml', 'ascii');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(0o100400 * 65536, 38);
    central.writeUInt32LE(offset, 42);
    headers.push(local, name, bytes);
    directory.push(central, name);
    offset += local.length + name.length + bytes.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...headers, index, end]);
}

function seal() {
  assert.equal(process.version, 'v22.23.2');
  assert.match(process.cwd(), /^\/tmp\/freezeci-182-[1-9]\d+$/);
  const stage = process.argv[2]!;
  const run = process.cwd().slice('/tmp/freezeci-182-'.length);
  assert.equal(stage, '/home/runner/work/_temp/m183-' + run + '-1');
  const archive = createArchive();
  const digest = hash(archive);
  assert.equal(archive.length, 111420);
  assert.equal(verifyArchive(archive, digest).length, 1);
  // Recompute the external digest for corrupt fixtures to exercise inner checks.
  const index = archive.readUInt32LE(archive.length - 6);
  const offsets = [
    6,
    8,
    28,
    30,
    39,
    36 + splitPins.ui.size,
    index + 38,
    index + 42,
    index + 46,
    archive.length - 12,
  ];
  for (const offset of offsets) {
    const changed = Buffer.from(archive);
    changed[offset] = changed[offset]! ^ 1;
    assert.throws(() => verifyArchive(changed, hash(changed)));
  }
  assert.throws(() => verifyArchive(archive, '0'.repeat(64)));
  for (const changed of [archive.subarray(1), Buffer.concat([archive, Buffer.alloc(1)])]) {
    assert.throws(() => verifyArchive(changed, hash(changed)));
  }
  assert.deepEqual(readdirSync(stage), []);
  assert.equal(realpathSync(stage), stage);
  const out = join(stage, 'frontend-lock.zip');
  writeFileSync(out, archive, { flag: 'wx', mode: 0o400 });
  assert.deepEqual(readdirSync(stage), ['frontend-lock.zip']);
  assert.equal(hash(readFileSync(out)), digest);
  console.log(digest);
}
try {
  seal();
} catch {
  console.error('M183 locks sealing failed');
  process.exitCode = 1;
}
