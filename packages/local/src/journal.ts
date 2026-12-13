import { homedir } from 'node:os';
import { relative, resolve } from 'node:path';
import { open, link, rename, mkdir, realpath, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ContractError, Id, Hash } from '@freezeci/contracts/v1';
import { conflict, info, unsafe, snapshot, withRoot, fileName } from './workspace.js';

export interface Version {
  id: string;
  digest: string;
  stamp: string;
}
export interface Target {
  root: string;
  directory: string;
  file: string;
}
type RecordFile = Target & { before: Version | null; next: Version };
const version = (v: Version): Version => ({ id: v.id, digest: v.digest, stamp: v.stamp });
const same = (a: Version | null, b: Version | null) => a?.id === b?.id && a?.digest === b?.digest;
function valid(v: Version) {
  return v && /^\d+-\d+$/.test(v.id) && Hash.safeParse(v.digest).success && /^\d+$/.test(v.stamp);
}
async function flush(dir: string) {
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function save(path: string, content: string) {
  const f = await open(path, 'wx', 0o600);
  try {
    await f.writeFile(content);
    await f.sync();
  } finally {
    await f.close();
  }
}
async function directory(operation: string, create: boolean) {
  if (!Id.safeParse(operation).success) throw unsafe();
  const home = homedir();
  if ((await realpath(home)) !== home || !(relative(process.cwd(), home) + '/').startsWith('../'))
    throw unsafe();
  const base = resolve(home, '.freezeci-setup');
  if (
    !(relative(process.cwd(), base) + '/').startsWith('../') ||
    !(relative(base, process.cwd()) + '/').startsWith('../')
  )
    throw unsafe();
  const slot = resolve(base, operation);
  for (const path of [home, base, slot]) {
    if (create && path !== home) {
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (e) {
        if (path === slot || (e as NodeJS.ErrnoException).code !== 'EEXIST') throw conflict();
      }
    }
    const st = await info(path);
    if (
      !st?.isDirectory() ||
      Number(st.uid) !== process.getuid!() ||
      Number(st.mode) & (path === home ? 0o022 : 0o077)
    )
      throw unsafe();
  }
  if (create) {
    await flush(home);
    await flush(base);
  }
  return slot;
}
// Move into a fresh private slot, then verify what actually moved. Restore a
// racing writer exclusively if possible, never overwrite its replacement.
async function take(path: string, dest: string, expected: Version) {
  if (await info(dest)) throw conflict();
  await rename(path, dest);
  try {
    if (!same(await snapshot(dest), expected)) throw conflict();
  } catch {
    await link(dest, path);
    await unlink(dest);
    throw conflict();
  }
}
async function install(source: string, target: string) {
  await link(source, target);
  await unlink(source);
}
export async function apply(
  target: Target,
  operation: string,
  before: Version | null,
  yaml: string,
  confirm: () => void,
  recheck: () => void,
) {
  return withRoot(target.root, async (dir, id, handle) => {
    const path = dir + '/' + fileName(target.file);
    confirm();
    const slot = await directory(operation, true);
    const staged = slot + '/new';
    await save(staged, yaml);
    const next = await snapshot(staged);
    if (!next) throw conflict();
    const record: RecordFile = {
      ...target,
      before: before && version(before),
      next: version(next),
    };
    await save(slot + '/intent', JSON.stringify(record));
    await flush(slot);
    const observed = await snapshot(path);
    if (
      id !== target.directory ||
      !same(observed, before) ||
      before?.stamp !== observed?.stamp ||
      (observed && observed.owner !== process.getuid!())
    )
      throw conflict();
    recheck();
    if (before) {
      await take(path, slot + '/original', before);
      await flush(slot);
      await handle.sync();
    }
    await install(staged, path);
    await handle.sync();
    const written = await snapshot(path);
    if (!written || !same(written, next)) throw conflict();
    await save(slot + '/stamp', written.stamp);
    await rename(slot + '/stamp', slot + '/installed');
    await flush(slot);
  });
}
async function load(target: Target, operation: string) {
  const slot = await directory(operation, false);
  const raw = await snapshot(slot + '/intent');
  if (!raw) throw new ContractError('unavailable-input');
  let record: RecordFile;
  try {
    record = JSON.parse(raw.text);
  } catch {
    throw conflict();
  }
  if (
    !record ||
    record.root !== target.root ||
    record.directory !== target.directory ||
    record.file !== fileName(target.file) ||
    !valid(record.next) ||
    (record.before !== null && !valid(record.before))
  )
    throw conflict();
  return { slot, record };
}
async function current(path: string, source: string) {
  const st = await info(path);
  if (st?.nlink === 2n) {
    const peer = await info(source);
    if (!peer || st.ino !== peer.ino || st.dev !== peer.dev) throw conflict();
    return snapshot(path, 2);
  }
  return snapshot(path);
}
export async function recovery(
  target: Target,
  operation: string,
  confirm?: (plan: object) => Promise<void>,
) {
  return withRoot(target.root, async (dir, id, h) => {
    if (id !== target.directory) throw conflict();
    const { slot, record } = await load(target, operation);
    const path = dir + '/' + target.file,
      original = slot + '/original',
      staged = slot + '/new';
    const { before, next } = record;
    const peer =
      before && (await info(path))?.ino.toString() === before.id.split('-')[1] ? original : staged;
    const actual = await current(path, peer);
    const installed = await snapshot(slot + '/installed');
    const rolling = await info(slot + '/rollback');
    const prior = same(actual, before);
    if (!prior) {
      if (actual && (!same(actual, next) || (installed && actual.stamp !== installed.text)))
        throw conflict();
      if (!actual && installed && !rolling) throw conflict();
      if (before && !same(before, await snapshot(original))) throw conflict();
    }
    const linked = actual && (await info(path))?.nlink === 2n;
    const state = prior && !linked ? 'unchanged' : 'rollback';
    const plan = { state, operation, from: actual?.digest ?? null, to: before?.digest ?? null };
    if (confirm && state === 'rollback') {
      await confirm(plan);
      if (linked) await unlink(peer);
      if (!prior) {
        if (!rolling) await save(slot + '/rollback', 'started');
        await flush(slot);
        if (actual) await take(path, slot + '/removed-' + randomUUID(), next);
        await h.sync();
        await flush(slot);
        if (before) await install(original, path);
      }
      await h.sync();
      await flush(slot);
      if (!same(await snapshot(path), before)) throw conflict();
    }
    return plan;
  });
}
