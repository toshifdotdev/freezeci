// Supervised one-time lock return. The operator verifies the run and artifact,
// the private parent ACL and the downloaded bytes' provenance separately.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { crc32 } from 'node:zlib';

// Pin the approved inventory independently of the producer and its resolver.
const locks = [
  {
    name: 'ui.yaml',
    size: 111308,
    digest: 'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d',
  },
] as const;
type Lock = (typeof locks)[number];
const archiveSize = 111420;
const hash = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');

function verifyLock(lock: Lock, raw: Buffer) {
  assert(raw.length === lock.size && hash(raw) === lock.digest);
  const text = raw.toString('utf8');
  assert(raw.equals(Buffer.from(text)));
  assert.deepEqual(
    text.split('\n').filter((line) => line.includes('link:')),
    ['        version: link:../../packages/contracts', '        version: link:../../packages/ui'],
  );
  assert.equal(text.match(/resolution: \{integrity: sha512-[a-zA-Z0-9+/]{86}==\}/g)?.length, 320);
  assert(
    !text.includes(String.fromCharCode(0)) &&
      !/\r|\b(?:https?|file|git|ssh|tarball|directory):/.test(text),
  );
}

// Accept one canonical, stored-only ZIP. Never seek, allocate, decompress or
// choose a pathname from input fields. Every byte must be accounted for.
export function verifyArchive(archive: Buffer, digest: string): Buffer[] {
  assert(Buffer.isBuffer(archive) && archive.length === archiveSize && hash(archive) === digest);
  let cursor = 0;
  function word() {
    cursor += 2;
    return archive.readUInt16LE(cursor - 2);
  }
  function dword() {
    cursor += 4;
    return archive.readUInt32LE(cursor - 4);
  }
  function header(lock: Lock, localOffset?: number) {
    if (localOffset === undefined) assert.equal(dword(), 0x04034b50);
    else {
      assert.equal(dword(), 0x02014b50);
      assert.equal(word(), 0x0314); // Unix, version 2.0
    }
    assert.equal(word(), 20);
    assert.equal(word(), 0); // No flags, encryption or descriptor
    assert.equal(word(), 0); // Stored
    assert.equal(word(), 0);
    assert.equal(word(), 0x0021); // 1980-01-01 at midnight
    const crc = dword();
    assert.equal(dword(), lock.size);
    assert.equal(dword(), lock.size);
    assert.equal(word(), lock.name.length);
    assert.equal(word(), 0); // No extra fields
    if (localOffset !== undefined) {
      assert.equal(word(), 0); // No comment
      assert.equal(word(), 0); // Disk zero
      assert.equal(word(), 0); // No internal attributes
      assert.equal(dword(), 0o100400 * 65536); // Regular file, owner read only
      assert.equal(dword(), localOffset);
    }
    const end = cursor + lock.name.length;
    assert(archive.subarray(cursor, end).equals(Buffer.from(lock.name)));
    cursor = end;
    return crc;
  }
  const files = locks.map((lock) => {
    const offset = cursor;
    const crc = header(lock);
    const data = archive.subarray(cursor, cursor + lock.size);
    cursor += lock.size;
    verifyLock(lock, data);
    assert.equal(crc32(data), crc);
    return { lock, offset, crc, data };
  });
  const central = cursor;
  for (const file of files) assert.equal(header(file.lock, file.offset), file.crc);
  const length = cursor - central;
  assert.equal(dword(), 0x06054b50);
  assert.equal(word(), 0);
  assert.equal(word(), 0);
  assert.equal(word(), locks.length);
  assert.equal(word(), locks.length);
  assert.equal(dword(), length);
  assert.equal(dword(), central);
  assert.equal(word(), 0);
  assert.equal(cursor, archive.length);
  return files.map((file) => file.data);
}

async function readArchive() {
  assert(!process.stdin.isTTY);
  const archive = Buffer.alloc(archiveSize);
  let used = 0;
  const timer = setTimeout(() => process.stdin.destroy(new Error('timeout')), 30000);
  try {
    for await (const chunk of process.stdin) {
      assert(Buffer.isBuffer(chunk) && chunk.length <= archiveSize - used);
      used += chunk.copy(archive, used);
    }
    assert.equal(used, archiveSize);
    return archive;
  } finally {
    clearTimeout(timer);
  }
}

function directory(path: string) {
  const stat = lstatSync(path, { bigint: true });
  assert(stat.isDirectory() && realpathSync.native(path) === path);
  return { dev: stat.dev, ino: stat.ino };
}

function file(path: string, fd: number, size: number) {
  const handle = fstatSync(fd, { bigint: true });
  const stat = lstatSync(path, { bigint: true });
  assert(handle.dev === stat.dev && handle.ino === stat.ino && realpathSync.native(path) === path);
  for (const entry of [handle, stat])
    assert(entry.isFile() && entry.nlink === 1n && entry.size === BigInt(size));
  return { dev: stat.dev, ino: stat.ino };
}

function quarantine(parent: string, dir: string, data: Buffer[]) {
  const home = directory(parent);
  mkdirSync(dir, { recursive: false, mode: 0o700 });
  const target = directory(dir);
  function check() {
    assert.deepEqual(directory(parent), home);
    assert.deepEqual(directory(dir), target);
  }
  check();
  assert.equal(readdirSync(dir).length, 0);
  const files = locks.map((lock, index) => {
    check();
    const path = join(dir, lock.name);
    const fd = openSync(path, 'wx', 0o600);
    try {
      const identity = file(path, fd, 0);
      writeFileSync(fd, data[index]!);
      fsyncSync(fd);
      assert.deepEqual(file(path, fd, lock.size), identity);
      return { lock, path, identity };
    } finally {
      closeSync(fd);
    }
  });
  for (const { lock, path, identity } of files) {
    check();
    const fd = openSync(path, 'r');
    try {
      assert.deepEqual(file(path, fd, lock.size), identity);
      const raw = Buffer.alloc(lock.size);
      let used = 0;
      while (used < raw.length) {
        const count = readSync(fd, raw, used, raw.length - used, null);
        assert(count > 0);
        used += count;
      }
      assert.equal(readSync(fd, raw, 0, 1, null), 0);
      verifyLock(lock, raw);
      assert.deepEqual(file(path, fd, lock.size), identity);
    } finally {
      closeSync(fd);
    }
  }
  check();
  assert.deepEqual(
    readdirSync(dir).sort(),
    locks.map((lock) => lock.name),
  );
}

if (import.meta.main) {
  let stage = 'arguments';
  try {
    assert(process.platform === 'win32' && process.version === 'v22.23.2');
    const [digest, dir] = process.argv.slice(2);
    assert(process.argv.length === 4 && digest && /^[a-f0-9]{64}$/.test(digest) && dir);
    const base = 'G:\\FreezeCI';
    const parent = join(base, '.m183-custody');
    const match = /^\.m183-review-([1-9]\d{0,15})-([1-9]\d{0,15})$/.exec(basename(dir));
    assert(match && dir === join(parent, match[0]));
    for (const id of match.slice(1)) assert(Number.isSafeInteger(Number(id)));
    stage = 'destination';
    directory(base);
    const home = directory(parent);
    assert(!lstatSync(dir, { throwIfNoEntry: false }));
    stage = 'archive';
    const data = verifyArchive(await readArchive(), digest);
    stage = 'quarantine';
    assert.deepEqual(directory(parent), home);
    quarantine(parent, dir, data);
    console.log('M183 locks quarantined=1 bytes=111308 deletion=pending');
  } catch {
    console.error('M183 blocked stage=' + stage + ' stop and reconcile custody by exact ID');
    process.exitCode = 1;
  }
}
