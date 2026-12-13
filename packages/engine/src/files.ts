import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { Policy } from '@freezeci/contracts';
import type { ZodType } from 'zod';
import { fail } from './errors.js';

export function sha256(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex');
}
export function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}
export function validated<T>(schema: ZodType<T>, data: unknown, label: string): T {
  const result = schema.safeParse(data);
  if (!result.success)
    fail('CFG', 'Invalid ' + label, 'Use the pinned M0 versions and check the approved fields.');
  return result.data;
}
export function json(data: Buffer | string): unknown {
  try {
    return JSON.parse(data.toString());
  } catch {
    fail('CFG', 'Malformed JSON', 'Obtain a fresh copy from the approved source.');
  }
}
// Reject network and device paths before filesystem calls. A mapped drive
// and its policy are part of the operator's trusted local setup.
export function localPath(path: string) {
  const full = resolve(path);
  if (
    /^[\\/]{2}/.test(path) ||
    /^[\\/]{2}/.test(full) ||
    path.includes('\0') ||
    (process.platform === 'win32' && full.slice(2).includes(':'))
  )
    fail('PERM', 'Nonlocal or special path denied', 'Use a regular private path on a local disk.');
  return full;
}
export async function safeDir(dir: string) {
  localPath(dir);
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(await realpath(dir)) !== resolve(dir))
    fail('PERM', 'Unsafe directory', 'Use a private directory without symlinks or junctions.');
  return dir;
}
export async function privateDir(dir: string, exclusive = false) {
  localPath(dir);
  if (exclusive) await mkdir(dir, { mode: 0o700 });
  else await mkdir(dir, { recursive: true, mode: 0o700 });
  return safeDir(dir);
}

export async function readBounded(path: string, max: number) {
  localPath(path);
  const before = await lstat(path);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    resolve(await realpath(path)) !== resolve(path)
  )
    fail('PERM', 'Unexpected file type', 'Use regular, unlinked evidence files.');
  if (before.size > max) fail('STO', 'Byte limit exceeded', 'Check the declared evidence sizes.');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const after = await handle.stat();
    if (
      !after.isFile() ||
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.nlink !== 1 ||
      after.size !== before.size
    )
      fail('PERM', 'File changed during inspection', 'Repeat with an immutable private copy.');
    const data = Buffer.alloc(after.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== after.size)
      fail('STO', 'Evidence length changed', 'Fetch a fresh private copy.');
    return data.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
export async function writeNew(path: string, bytes: string | Buffer) {
  localPath(path);
  await writeFile(path, bytes, { mode: 0o600, flag: 'wx', flush: true });
}
export async function atomicState(path: string, data: unknown) {
  const tmp = join(dirname(path), randomUUID() + '.partial');
  await writeNew(tmp, encode(data));
  await rename(tmp, path);
}
export async function ensureDisk(dir: string, bytes: number) {
  const info = await statfs(dir);
  if (info.bavail * info.bsize < bytes)
    fail('ENV', 'Insufficient staging space', 'Free space on the evidence disk and retry.');
}
export async function withScratch<T>(root: string, fn: (dir: string) => Promise<T>): Promise<T> {
  await privateDir(root);
  const dir = await privateDir(join(root, randomUUID()), true);
  try {
    return await fn(dir);
  } finally {
    // Generated UUID, exclusively created inside a checked workspace. Never delete a caller's path.
    if (dirname(dir) === resolve(root) && (await safeDir(dir)))
      await rm(dir, { recursive: true, force: true });
  }
}
export function parsePolicy(source: string) {
  if (Buffer.byteLength(source) > 8192)
    fail('CFG', 'Oversized configuration', 'Review freezeci.yaml.');
  const doc = parseDocument(source, { schema: 'core', strict: true, uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length)
    fail('CFG', 'Malformed policy', 'Use the documented YAML without aliases.');
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 0 });
  } catch {
    fail('CFG', 'Unsupported YAML', 'Remove aliases.');
  }
  return validated(Policy, data, 'M0 policy');
}
export async function loadPolicy(root: string) {
  return parsePolicy((await readBounded(join(root, 'freezeci.yaml'), 8192)).toString());
}
export async function hashInputs(root: string, inputs: string[]) {
  const h = createHash('sha256');
  for (const name of [...inputs].sort()) {
    h.update(name + '\0' + sha256(await readFile(join(root, name))) + '\0');
  }
  return h.digest('hex');
}
