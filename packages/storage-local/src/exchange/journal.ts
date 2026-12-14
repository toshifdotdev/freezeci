import { fstatSync, lstatSync, unlinkSync, linkSync, type BigIntStats } from 'node:fs';
import { join, dirname } from 'node:path';
import { append, type Session } from '../ledger.js';
import { live, type State, type Transfer } from '../model.js';
import { stat, sameVolume, uid, sync } from '../files.js';
import { update } from '../catalog.js';
import { fail } from '../errors.js';
import { sha } from '../keys.js';
import { inspectWire, type Guard } from './age.js';

// Including birth time prevents an unrelated file that reuses a released inode matching our journal.
function stamp(v: BigIntStats) {
  if (!v.birthtimeNs || v.uid !== BigInt(uid())) fail('ownership');
  return sha([v.dev, v.ino, v.birthtimeNs].join('/'));
}
export function directory(root: string) {
  const dir = root + '.exchange';
  if (sameVolume(dir) !== sameVolume(root)) fail('destination');
  return stamp(lstatSync(dir, { bigint: true }));
}
export function outbox(s: Session) {
  if (!s.state.directory || directory(s.root) !== s.state.directory) fail('destination');
  return s.root + '.exchange';
}
export function destination(s: Session, file: string) {
  const path = join(outbox(s), file);
  if (lstatSync(path, { throwIfNoEntry: false })) fail('destination');
  return path;
}
export const partial = (s: Session, id: string) => join(outbox(s), id + '.partial');
export function record(s: Session, t: Transfer) {
  append(s, { type: 'exchange', transfer: t });
  update(s.root, s.state);
  return t;
}
export function track(s: Session, id: string, fd: number, file: string) {
  const t = s.state.transfers.get(id) ?? fail('ownership');
  if (t.files[file] !== 'pending') fail('ownership');
  const v = fstatSync(fd, { bigint: true });
  if (!v.isFile() || v.nlink !== 1n || v.mode & 0o077n) fail('ownership');
  record(s, { ...t, files: { ...t.files, [file]: stamp(v) } });
}
function locations(s: Session, t: Transfer, file: string) {
  return t.out
    ? ([partial(s, t.id), join(outbox(s), t.out)] as const)
    : ([join(s.root, 'staging', t.id + '-' + file), join(s.root, 'objects', file)] as const);
}
function owned(path: string, proof: string) {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile() || st.mode & 0o077n || stamp(st) !== proof) fail('ownership');
  return st;
}
export function install(s: Session, id: string, file: string) {
  const t = s.state.transfers.get(id) ?? fail('ownership');
  const proof = t.files[file] ?? fail('ownership');
  const [from, to] = locations(s, t, file);
  if (owned(from, proof)?.nlink !== 1n || lstatSync(to, { throwIfNoEntry: false }))
    fail('ownership');
  linkSync(from, to);
  sync(dirname(to));
  if (owned(to, proof)?.nlink !== 2n || owned(from, proof)?.nlink !== 2n) fail('ownership');
  unlinkSync(from);
  sync(dirname(from));
  if (owned(to, proof)?.nlink !== 1n) fail('ownership');
}
export function externalStage(root: string, state: State, t: Transfer) {
  if (!t.out) return 0;
  if (state.directory !== directory(root)) fail('destination');
  const proof = t.files.archive ?? fail('ownership');
  const source = owned(join(root + '.exchange', t.id + '.partial'), proof);
  if (source) return Number(source.size);
  const final = lstatSync(join(root + '.exchange', t.out), { throwIfNoEntry: false, bigint: true });
  return final && final.isFile() && final.uid === BigInt(uid()) && stamp(final) === proof
    ? Number(final.size)
    : 0;
}
export function recovery(s: Session, id: string, apply = false, guard: Guard = () => {}) {
  const t = s.state.transfers.get(id);
  const settled = s.state.settled.get(id);
  if (!t) {
    if (!settled) fail('unavailable');
    return {
      operation: id,
      state: 'settled',
      receipt: settled,
      temporary: [],
      reclaimable: 0,
      reclaimed: 0,
    };
  }
  const temporary: { file: string; bytes: number; location: string }[] = [];
  let collision = false;
  let reclaimed = 0,
    published = '';
  for (const [file, proof] of Object.entries(t.files)) {
    if (live(s.state).some((c) => c.parts.some((p) => p.file === file))) fail('protected');
    const [source, final] = locations(s, t, file);
    const a = owned(source, proof);
    const named = lstatSync(final, { throwIfNoEntry: false, bigint: true });
    // A refused no-replace publication cannot confer ownership over another file.
    collision = !!(
      t.out &&
      a?.nlink === 1n &&
      named &&
      (named.dev !== a.dev || named.ino !== a.ino)
    );
    const b = collision ? undefined : owned(final, proof);
    const links = a && b ? 2n : 1n;
    if ((a && a.nlink !== links) || (b && b.nlink !== links)) fail('ownership');
    if (t.out && b && !t.published) fail('ownership');
    for (const path of collision ? [source] : [source, final]) {
      const x = owned(path, proof);
      if (!x) continue;
      if (t.out && path === final) {
        if (x.nlink === 1n && inspectWire(path, guard).wire !== t.published) fail('ownership');
        published = t.published!;
        continue;
      }
      const bytes = x.nlink === 1n || (!t.out && path === final) ? Number(x.size) : 0;
      temporary.push({ file, bytes, location: path === source ? 'staged' : 'unadopted' });
      if (apply) {
        guard(true);
        if (!owned(path, proof)) fail('ownership');
        unlinkSync(path);
        sync(dirname(path));
        if (stat(path)) fail('ownership');
        reclaimed += bytes;
      }
    }
  }
  if (apply) {
    append(s, { type: 'exchange', closed: id, ...(published ? { published } : {}) });
    update(s.root, s.state);
  }
  return {
    operation: id,
    state: published
      ? apply
        ? 'published'
        : 'verify-publication'
      : apply
        ? 'aborted'
        : 'unfinished',
    receipt: published || null,
    externalCollisionPreserved: collision,
    temporary,
    reclaimable: temporary.reduce((n, x) => n + x.bytes, 0),
    reclaimed,
  };
}
