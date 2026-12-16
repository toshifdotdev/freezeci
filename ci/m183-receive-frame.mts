// The primary operator checks the private Windows ACL, current workflow,
// public artifact ID, job receipt, exact sizes and digests separately.
import assert from 'node:assert/strict';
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
import { join } from 'node:path';
import { limit, verifyPacket } from './m183-frame.mts';
import { sha } from './review18/packet.mts';

async function readArchive(archiveSize: number) {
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

async function receive() {
  assert(process.platform === 'win32' && process.version === 'v22.23.2');
  const [revision, run, artifact, path, digest, length, frameDigest] = process.argv.slice(2);
  assert(revision && run && artifact && path && digest && length && frameDigest);
  assert.match(artifact, /^[1-9]\d{0,15}$/);
  assert.match(run, /^[1-9]\d{0,15}$/);
  assert.match(length, /^[1-9]\d{0,6}$/);
  const size = Number(length);
  assert(size <= limit + 2048);
  const base = 'G:\\FreezeCI';
  const parent = join(base, '.m183-frames');
  const dir = join(parent, run + '-' + artifact);
  directory(base);
  const root = directory(parent);
  assert(!lstatSync(dir, { throwIfNoEntry: false }));
  const frame = verifyPacket({ revision, run, path }, await readArchive(size), digest);
  assert.equal(sha(frame), frameDigest);
  assert.deepEqual(directory(parent), root);
  mkdirSync(dir, { mode: 0o700 });
  const identity = directory(dir);
  const target = join(dir, 'frame.png');
  const fd = openSync(target, 'wx', 0o600);
  let inode: ReturnType<typeof file>;
  try {
    inode = file(target, fd, 0);
    writeFileSync(fd, frame);
    fsyncSync(fd);
    assert.deepEqual(file(target, fd, frame.length), inode);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual(directory(parent), root);
  assert.deepEqual(directory(dir), identity);
  assert.deepEqual(readdirSync(dir), ['frame.png']);
  const handle = openSync(target, 'r');
  try {
    assert.deepEqual(file(target, handle, frame.length), inode);
    const raw = Buffer.alloc(frame.length);
    let used = 0;
    while (used < raw.length) {
      const n = readSync(handle, raw, used, raw.length - used, null);
      assert(n > 0);
      used += n;
    }
    assert(raw.equals(frame));
    assert.equal(readSync(handle, raw, 0, 1, null), 0);
    assert.deepEqual(file(target, handle, frame.length), inode);
  } finally {
    closeSync(handle);
  }
  assert.deepEqual(directory(parent), root);
  assert.deepEqual(directory(dir), identity);
  assert.deepEqual(readdirSync(dir), ['frame.png']);
  console.log('M183 frame verified');
}
try {
  await receive();
} catch {
  console.error('M183 frame rejected');
  process.exitCode = 1;
}
