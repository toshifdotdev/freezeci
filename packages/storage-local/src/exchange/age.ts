import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, fsyncSync, fstatSync, readSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { archiveLimits as limits } from '@freezeci/contracts/v1';
import { fail, StorageError } from '../errors.js';
import { create, openInput, write, stat } from '../files.js';
import { block } from '../objects.js';
import { pair, type Ring } from '../keys.js';

const env = { PATH: '/usr/bin:/bin', LANG: 'C' };
const timeout = limits.seconds * 1000;
const header = 168;
export const wireSize = (n: number) => header + 16 + n + 16 * Math.ceil(n / block);
export type Guard = (boundary?: boolean) => void;
function keygen(input?: string) {
  const p = spawnSync('/usr/bin/age-keygen', input ? ['-y'] : [], {
    encoding: 'utf8',
    input: input ? input + '\n' : '',
    env,
    timeout: 5000,
    maxBuffer: 4096,
    killSignal: 'SIGKILL',
  });
  if (p.error || p.status !== 0) fail('age-required');
  return p.stdout.trim().split('\n').at(-1)!;
}
export function initialize() {
  const identity = keygen();
  if (!/^AGE-SECRET-KEY-1[A-Z0-9]{58}$/.test(identity)) fail('age-required');
  const recipient = keygen(identity);
  if (!/^age1[a-z0-9]{58}$/.test(recipient)) fail('age-required');
  return { identity, recipient, exporter: pair() };
}
export function identity(r: Ring) {
  const x = r.exchange;
  if (!x?.identity) fail('missing-key');
  if (keygen(x.identity) !== x.recipient) fail('recipient');
  return x;
}
// Single native X25519 stanza only. Never invoke a plugin, passphrase prompt or identity search.
export function inspectWire(path: string, guard: Guard, handle?: ReturnType<typeof openInput>) {
  const info = stat(path);
  if (!info) fail('unavailable');
  if (info.size > limits.wire) fail('archive-limit');
  if (info.size < wireSize(1)) fail('archive-truncated');
  const h = handle ?? openInput(path, limits.wire);
  try {
    const opened = fstatSync(h.fd);
    if (opened.dev !== info.dev || opened.ino !== info.ino) fail('ownership');
    const digest = createHash('sha256'),
      buf = Buffer.alloc(block);
    for (let offset = 0; offset < h.size;) {
      guard();
      const n = readSync(h.fd, buf, 0, Math.min(h.size - offset, block), offset);
      if (!n) fail('archive-truncated');
      if (
        !offset &&
        (n < header ||
          !/^age-encryption\.org\/v1\n-> X25519 [A-Za-z0-9+/]{43}\n[A-Za-z0-9+/]{43}\n--- [A-Za-z0-9+/]{43}\n$/.test(
            buf.subarray(0, header).toString('latin1'),
          ))
      )
        fail('archive-format');
      digest.update(buf.subarray(0, n));
      offset += n;
    }
    h.check();
    return {
      wire: digest.digest('hex'),
      bytes: h.size,
      device: String(info.dev),
      inode: String(info.ino),
    };
  } finally {
    if (!handle) closeSync(h.fd);
  }
}
function start(args: string[], fd?: number) {
  const p = spawn('/usr/bin/age', args, {
    env,
    stdio: ['pipe', 'pipe', 'ignore', ...(fd === undefined ? [] : [fd])],
  });
  const deadline = Date.now() + timeout;
  const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
  const done = new Promise<number | null>((resolve) => {
    p.once('error', () => resolve(-1));
    p.once('close', resolve);
  });
  p.stdin!.on('error', () => {});
  return {
    p,
    done,
    check() {
      if (Date.now() >= deadline) fail('archive-limit');
    },
    async close() {
      clearTimeout(timer);
      if (p.exitCode === null) p.kill('SIGKILL');
      p.stdout!.destroy();
      p.stdin!.destroy();
      await done;
    },
  };
}
export async function encrypt(
  path: string,
  to: string,
  source: AsyncIterable<Buffer>,
  expected: number,
  guard: Guard,
  opened: (fd: number) => void,
) {
  const fd = create(path);
  try {
    opened(fd);
    const child = start(['-e', '-r', to]);
    let failed: unknown;
    const input = pipeline(Readable.from(source), child.p.stdin!).catch((e) => {
      failed = e;
      child.p.kill('SIGKILL');
    });
    try {
      const digest = createHash('sha256');
      let count = 0;
      for await (const chunk of child.p.stdout!) {
        guard();
        child.check();
        if ((count += chunk.length) > limits.wire || count > expected) fail('archive-limit');
        write(fd, chunk);
        digest.update(chunk);
      }
      await input;
      const status = await child.done;
      child.check();
      guard();
      if (status === -1) fail('age-required');
      if (failed instanceof StorageError) throw failed;
      if (status !== 0 || failed) fail('recipient');
      if (count !== expected) fail('archive-truncated');
      fsyncSync(fd);
      const check = inspectWire(path, guard),
        openedFile = fstatSync(fd);
      if (
        check.bytes !== count ||
        check.wire !== digest.digest('hex') ||
        check.device !== String(openedFile.dev) ||
        check.inode !== String(openedFile.ino)
      )
        fail('ownership');
      return check;
    } finally {
      await child.close();
      await input;
    }
  } finally {
    closeSync(fd);
  }
}
export async function decrypt<T>(
  path: string,
  r: Ring,
  guard: Guard,
  read: (input: AsyncIterable<Buffer>) => Promise<T>,
  approved?: (file: ReturnType<typeof inspectWire>) => void,
) {
  const x = identity(r);
  if ((stat(path)?.size ?? 0) > limits.wire) fail('archive-limit');
  const h = openInput(path, limits.wire);
  try {
    const before = inspectWire(path, guard, h);
    approved?.(before);
    const child = start(['-d', '-i', '-', '/proc/self/fd/3'], h.fd);
    try {
      child.p.stdin!.end(x.identity + '\n');
      async function* authenticated() {
        let n = 0;
        for await (const bytes of child.p.stdout!) {
          child.check();
          guard();
          if ((n += bytes.length) > limits.plain) fail('archive-limit');
          yield bytes as Buffer;
        }
        const code = await child.done;
        child.check();
        guard();
        if (code === -1) fail('age-required');
        if (code !== 0) fail('authentication');
        if (wireSize(n) !== before.bytes) fail('authentication');
      }
      const answer = await read(authenticated());
      h.check();
      const after = inspectWire(path, guard);
      if (
        before.wire !== after.wire ||
        before.device !== after.device ||
        before.inode !== after.inode
      )
        fail('ownership');
      return { answer, file: before };
    } finally {
      await child.close();
    }
  } finally {
    closeSync(h.fd);
  }
}
