import {
  constants,
  closeSync,
  openSync,
  statfsSync,
  lstatSync,
  readSync,
  writeSync,
  fstatSync,
  fsyncSync,
  realpathSync,
  unlinkSync,
  mkdirSync,
  opendirSync,
  renameSync,
} from 'node:fs';
import { dirname, resolve, isAbsolute, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fail } from './errors.js';

export const uid = () => process.getuid?.() ?? fail('unsupported');
const privateMode = (n: number) => !(n & 0o077);
function checkFile(st: ReturnType<typeof fstatSync>) {
  if (
    !st.isFile() ||
    Number(st.uid) !== uid() ||
    !privateMode(Number(st.mode)) ||
    Number(st.nlink) !== 1
  )
    fail('unsafe');
}
export function stat(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st) checkFile(st);
  return st;
}
export function openInput(path: string, max: number) {
  const before = stat(path);
  if (!before) fail('unavailable');
  if (before.size > max) fail('corrupt');
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const check = () => {
      const st = fstatSync(fd);
      checkFile(st);
      if (
        st.dev !== before.dev ||
        st.ino !== before.ino ||
        st.size !== before.size ||
        st.ctimeMs !== before.ctimeMs
      )
        fail('unsafe');
    };
    check();
    return { fd, size: before.size, check };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}
export function exact(fd: number, n: number) {
  const b = Buffer.alloc(n);
  readExactInto(fd, b);
  return b;
}
export function readExactInto(fd: number, b: Buffer) {
  const n = b.length;
  let at = 0;
  while (at < n) {
    const count = readSync(fd, b, at, n - at, null);
    if (!count) fail('corrupt');
    at += count;
  }
}
export function bytes(path: string, max = 1048576) {
  const h = openInput(path, max);
  try {
    const b = exact(h.fd, h.size);
    h.check();
    return b;
  } finally {
    closeSync(h.fd);
  }
}
export function write(fd: number, b: Uint8Array) {
  let at = 0;
  while (at < b.length) {
    const n = writeSync(fd, b, at, b.length - at);
    if (!n) fail('reserve');
    at += n;
  }
}
export function create(path: string) {
  return openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
}
export function sync(dir: string) {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function atomic(path: string, b: Buffer) {
  const tmp = join(dirname(path), randomUUID() + '.partial');
  const fd = create(tmp);
  try {
    write(fd, b);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (stat(path)) fail('conflict');
  closeSync(create(path));
  renameSync(tmp, path);
  sync(dirname(path));
}
export function snapshot(source: string, destination: string) {
  const h = openInput(source, 268435456);
  try {
    const tmp = join(dirname(destination), randomUUID() + '.partial');
    const fd = create(tmp);
    try {
      for (let left = h.size; left > 0; left -= 65536)
        write(fd, exact(h.fd, Math.min(left, 65536)));
      h.check();
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    closeSync(create(destination));
    renameSync(tmp, destination);
    sync(dirname(destination));
  } finally {
    closeSync(h.fd);
  }
}
export function sameVolume(dir: string) {
  const st = lstatSync(dir);
  const fs = statfsSync(dir, { bigint: true });
  // Linux ext family, XFS, btrfs. No network, overlay or in-memory mounts.
  if (![0xef53n, 0x58465342n, 0x9123683en].includes(BigInt.asUintN(32, fs.type)))
    fail('unsupported');
  if (!st.isDirectory() || st.uid !== uid() || !privateMode(st.mode)) fail('unsafe');
  return st.dev;
}
export function free(dir: string) {
  const fs = statfsSync(dir, { bigint: true });
  const n = Number(fs.bavail * fs.bsize);
  if (!Number.isSafeInteger(n) || n < 0) fail('reserve');
  return n;
}
export function homePath(root: string, init = false) {
  if (
    process.platform !== 'linux' ||
    !isAbsolute(root) ||
    resolve(root) !== root ||
    root === '/' ||
    root.length > 1024 ||
    !relative(process.cwd(), root).startsWith('../') ||
    !relative(root, process.cwd()).startsWith('../')
  )
    fail('unsafe');
  for (let p = dirname(root); ; p = dirname(p)) {
    const st = lstatSync(p);
    if (
      !st.isDirectory() ||
      ![0, uid()].includes(st.uid) ||
      (st.mode & 0o022 && !(st.uid === 0 && st.mode & 0o1000))
    )
      fail('unsafe');
    for (const marker of ['.git', 'freezeci.yaml']) {
      if (lstatSync(join(p, marker), { throwIfNoEntry: false })) fail('unsafe');
    }
    if (p === '/') break;
  }
  if (init) {
    mkdirSync(root, { mode: 0o700 });
    sync(dirname(root));
  }
  if (
    realpathSync(root) !== root ||
    lstatSync(join(root, '.git'), { throwIfNoEntry: false }) ||
    lstatSync(join(root, 'freezeci.yaml'), { throwIfNoEntry: false })
  )
    fail('unsafe');
  const dev = sameVolume(root);
  for (const name of ['objects', 'staging', 'recovery']) {
    const path = join(root, name);
    if (init) mkdirSync(path, { mode: 0o700 });
    if (sameVolume(path) !== dev) fail('unsafe');
  }
  if (init) sync(root);
  return root;
}
export function sqlitePath(path: string) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const f = stat(path + suffix);
    if (f && (suffix === '-wal' || suffix === '-shm' || f.size > 268435456)) fail('unsupported');
  }
  return path;
}
export function inventory(root: string) {
  const items = new Map<string, number>();
  for (const dir of ['', 'objects', 'staging', 'recovery']) {
    const fd = opendirSync(join(root, dir));
    try {
      for (let ent = fd.readSync(); ent; ent = fd.readSync()) {
        if (!dir && ['objects', 'staging', 'recovery'].includes(ent.name)) continue;
        const key = join(dir, ent.name);
        if (items.size >= 50000) fail('unsupported');
        const f = stat(join(root, key));
        if (f) items.set(key, f.size);
      }
    } finally {
      fd.closeSync();
    }
  }
  return items;
}
export function erase(path: string) {
  if (stat(path)) {
    unlinkSync(path);
    sync(dirname(path));
  }
}
