// Operator checks the private Windows ACL, workflow, first attempt, artifact
// identity, independent digest and length, and owns cleanup on every outcome.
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
  readFileSync,
  rmdirSync,
  unlinkSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { checkedPlan, limit, verifyPacket } from './m183-product-packet.mts';
import { sha } from './review18/packet.mts';

async function readArchive(size: number) {
  assert(!process.stdin.isTTY);
  const archive = Buffer.alloc(size);
  let used = 0;
  // A progressing transfer can outlast a single idle interval. Keep a hard
  // wall-clock bound as well, so a slow trickle cannot retain the archive.
  const expire = () => {
    console.error('M183 product input timed out');
    process.stdin.destroy(new Error('timeout'));
  };
  const deadline = setTimeout(expire, 60000);
  const idle = setTimeout(expire, 30000);
  try {
    for await (const chunk of process.stdin) {
      assert(Buffer.isBuffer(chunk) && chunk.length <= size - used);
      used += chunk.copy(archive, used);
      if (chunk.length) idle.refresh();
    }
    assert.equal(used, size);
    return archive;
  } finally {
    clearTimeout(idle);
    clearTimeout(deadline);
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
  assert(process.argv.length === 8);
  const [revision, run, artifact, path, digest, length] = process.argv.slice(2);
  assert(revision && run && artifact && path && digest && length);
  assert.match(artifact, /^[1-9]\d{0,15}$/);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.match(length, /^[1-9]\d{0,7}$/);
  const size = Number(length);
  assert(size <= limit);
  const input = { revision, run, path };
  const plan = checkedPlan(input);
  const base = 'G:\\FreezeCI';
  const parent = join(base, '.m183-frames');
  const dir = join(parent, run + '-' + artifact);
  const workspace = directory(base);
  const root = directory(parent);
  assert(!lstatSync(dir, { throwIfNoEntry: false }));
  const frames = verifyPacket(input, await readArchive(size), digest);
  assert.deepEqual(directory(base), workspace);
  assert.deepEqual(directory(parent), root);
  mkdirSync(dir, { mode: 0o700 });
  const identity = directory(dir);
  function checkDirectory() {
    assert.deepEqual(directory(base), workspace);
    assert.deepEqual(directory(parent), root);
    assert.deepEqual(directory(dir), identity);
  }

  checkDirectory();
  assert.deepEqual(readdirSync(dir), []);
  const written: { name: string; target: string; frame: Buffer; inode: ReturnType<typeof file> }[] =
    [];
  try {
    plan.forEach(({ name }, i) => {
      const frame = frames[i]!;
      const target = join(dir, name);
      checkDirectory();
      const fd = openSync(target, 'wx', 0o600);
      try {
        const inode = file(target, fd, 0);
        written.push({ name, target, frame, inode });
        checkDirectory();
        writeFileSync(fd, frame);
        fsyncSync(fd);
        assert.deepEqual(file(target, fd, frame.length), inode);
      } finally {
        closeSync(fd);
      }
    });
    const names = plan.map(({ name }) => name).sort();
    checkDirectory();
    assert.deepEqual(readdirSync(dir).sort(), names);
    for (const { target, frame, inode } of written) {
      checkDirectory();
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
    }
    checkDirectory();
    assert.deepEqual(readdirSync(dir).sort(), names);
    const receipt = written.map(({ name, frame }) => ({
      name,
      size: frame.length,
      sha256: sha(frame),
    }));
    console.log(JSON.stringify(receipt));
  } catch (error) {
    // Keep identity records across partial writes. Never remove an unknown
    // directory entry or a replacement, even at an expected name.
    try {
      for (const { target, frame, inode } of written) {
        checkDirectory();
        const fd = openSync(target, 'r');
        try {
          const size = fstatSync(fd).size;
          assert(size <= frame.length);
          assert.deepEqual(file(target, fd, size), inode);
          assert(readFileSync(fd).equals(frame.subarray(0, size)));
          assert.deepEqual(file(target, fd, size), inode);
        } finally {
          closeSync(fd);
        }
        checkDirectory();
        unlinkSync(target);
      }
      checkDirectory();
      assert.deepEqual(readdirSync(dir), []);
      rmdirSync(dir);
      assert(!lstatSync(dir, { throwIfNoEntry: false }));
    } catch {
      console.error(
        JSON.stringify(
          { identity, owned: written.map(({ name, inode }) => ({ name, inode })) },
          (_, v) => (typeof v === 'bigint' ? String(v) : v),
        ),
      );
    }
    throw error;
  }
}

try {
  await receive();
} catch {
  console.error('M183 product archive rejected');
  process.exitCode = 1;
}
