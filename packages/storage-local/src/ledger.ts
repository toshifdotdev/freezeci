import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Id, Hash } from '@freezeci/contracts/v1';
import { sql, transaction, healthy } from './database.js';
import { bytes, uid, sync, atomic, stat } from './files.js';
import { fail } from './errors.js';
import {
  sha,
  fresh,
  signature,
  authenticated,
  verifier,
  encodeRing,
  decodeRing,
  descriptor,
  unlock,
  type Provider,
  type Ring,
} from './keys.js';
import { empty, type State, type Event } from './model.js';

function witness(
  id: string,
  principal: string,
  provider: Provider,
  expected: string,
  head: string,
  activity?: string,
) {
  return Buffer.from(
    'freezeci.head/1/' +
      JSON.stringify([
        id,
        principal,
        uid(),
        provider,
        expected,
        head,
        ...(activity ? [activity] : []),
      ]),
  );
}
function activityHead(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='activity'").get())
    return;
  // Preserve the legacy ordered JSON array byte for byte. Do not materialize
  // a second full copy of the activity index on each authenticated read.
  const digest = createHash('sha256').update('[');
  let count = 0;
  for (const row of db.prepare('SELECT id,proof FROM activity ORDER BY id LIMIT 4097').iterate()) {
    if (++count > 4096) fail('quota');
    if (count > 1) digest.update(',');
    digest.update(JSON.stringify(row));
  }
  return count ? digest.update(']').digest('hex') : undefined;
}
// Authenticate the mutable activity index independently of the plan's evidence revision.
export function protect(s: Session) {
  const { db, id, principal, provider, ring } = s;
  if (!db.isTransaction) fail('denied');
  const row = db.prepare('SELECT head,expected,proof FROM vault WHERE id=?').get(id);
  if (!row) fail('untrusted');
  const current = () =>
    witness(id, principal, provider, String(row.expected), String(row.head), activityHead(db));
  if (!authenticated(ring.ledger.pub, current(), String(row.proof))) fail('untrusted');
  return () => {
    if (
      db
        .prepare('UPDATE vault SET proof=? WHERE id=? AND proof=?')
        .run(signature(ring.ledger.private, current()), id, String(row.proof)).changes !== 1
    )
      fail('conflict');
  };
}
function receiptPrefix(id: string, seq: number, previous: string) {
  return 'freezeci.receipt/1/' + id + '/' + seq + '/' + previous + '/';
}

// Each authenticated traversal owns its scratch space. Encode the exact original
// UTF-8 bytes without building a second row-sized string on every renewal.
export function journalBytes() {
  let buffer = Buffer.alloc(0);
  return function use<T extends boolean | string>(
    prefix: string,
    data: string,
    consume: (record: Buffer) => T,
  ): T {
    const size = Buffer.byteLength(prefix) + Buffer.byteLength(data);
    if (size > buffer.length) buffer = Buffer.alloc(2 ** Math.ceil(Math.log2(size)));
    const record = buffer.subarray(0, size);
    try {
      const offset = record.write(prefix);
      if (offset + record.write(data, offset) !== size) fail('untrusted');
      return consume(record);
    } finally {
      record.fill(0);
    }
  };
}
import { reduceStudy } from './lab/state.js';
function advance(state: State, e: Event, validate = false) {
  if (
    e.type === 'publish' ||
    e.type === 'retain' ||
    e.type === 'forget' ||
    e.type === 'build' ||
    e.type === 'note'
  )
    return reduceStudy(state, e, validate);
  if (e.type === 'exchange') {
    if (e.closed && !state.transfers.has(e.closed)) fail('conflict');
    if (validate) return;
    if (e.directory) state.directory = e.directory;
    if (e.trust) {
      if (e.trust.allowed) state.trusted.add(e.trust.scope);
      else state.trusted.delete(e.trust.scope);
    }
    if (e.transfer) state.transfers.set(e.transfer.id, e.transfer);
    if (e.adopt) state.captures.set(e.adopt.id, e.adopt);
    if (e.closed) {
      state.transfers.delete(e.closed);
      state.settled.set(e.closed, e.adopt?.manifest ?? e.published ?? 'aborted');
    }
    return;
  }
  if (e.type === 'work') {
    const w = e.value,
      old = state.work.get(w.slot ?? w.copy);
    if (
      !state.captures.has(w.capture) ||
      (old &&
        (old.copy !== w.copy ||
          old.slot !== w.slot ||
          old.side !== w.side ||
          (old.revision ?? 0) > (w.revision ?? 0) ||
          old.generation !== w.generation ||
          old.owner !== w.owner ||
          old.capture !== w.capture ||
          old.mode !== w.mode ||
          old.machine !== w.machine ||
          old.phase === 'removed'))
    )
      fail('conflict');
    if (!validate) state.work.set(w.slot ?? w.copy, w);
    return;
  }
  if (e.type === 'claim') {
    if (
      state.ops.has(e.claim.nonce) ||
      [...state.ops.values()].some((o) => o.scope === e.claim.scope)
    )
      fail('conflict');
    if (validate) return;
    state.ops.set(e.claim.nonce, { ...e.claim, status: 'claimed', fence: state.seq + 1 });
    return;
  }
  const op = state.ops.get(e.nonce);
  if (!op || op.status !== (e.type === 'released' ? 'deleting' : 'claimed')) fail('conflict');
  if (validate) return;
  if (e.type === 'commit') state.captures.set(e.capture.id, e.capture);
  if (e.type === 'tombstone') state.dead.add(e.id);
  if (e.type === 'finish') {
    if (op.action === 'pin') state.pins.add(op.request.target);
    if (op.action === 'unpin') state.pins.delete(op.request.target);
    if (e.limits) state.limits = e.limits;
    for (const b of e.rewrapped ?? []) {
      for (const c of state.captures.values())
        for (const p of c.parts)
          if (p.file === b.file) {
            p.epoch = b.epoch;
            p.wrapped = b.wrapped;
          }
    }
  }
  op.status = e.type === 'abort' ? 'aborted' : e.type === 'tombstone' ? 'deleting' : 'committed';
}
export interface Session {
  root: string;
  db: DatabaseSync;
  id: string;
  principal: string;
  ring: Ring;
  master: Buffer;
  state: State;
  provider: Provider;
}
export function bootstrap(root: string, provider: Provider) {
  const id = randomUUID(),
    principal = randomUUID();
  const master = unlock(provider, id, true);
  const ring = fresh();
  const vault = encodeRing(master, ring, id);
  decodeRing(master, vault, id);
  master.fill(0);
  const db = sql(join(root, 'receipts.sqlite'), 'create');
  try {
    transaction(db, () => {
      db.exec(
        'CREATE TABLE vault(id TEXT PRIMARY KEY, principal TEXT, owner INTEGER, provider TEXT, sealed BLOB, expected TEXT, head TEXT, proof TEXT) STRICT; CREATE TABLE ledger(seq INTEGER PRIMARY KEY, data TEXT, sig TEXT) STRICT; PRAGMA user_version=1',
      );
      db.prepare('INSERT INTO vault VALUES(?,?,?,?,?,?,?,?)').run(
        id,
        principal,
        uid(),
        provider,
        vault,
        sha(JSON.stringify(ring)),
        empty().hash,
        signature(
          ring.ledger.private,
          witness(id, principal, provider, sha(JSON.stringify(ring)), empty().hash),
        ),
      );
    });
  } finally {
    db.close();
  }
  sync(root);
}
export function append(s: Session, event: Event, keysChanged = false, atomicChange?: () => void) {
  const { db, state, ring, id, master } = s;
  if (state.seq >= 20000) fail('quota');
  const data = JSON.stringify(event);
  if (Buffer.byteLength(data) > 1048576) fail('quota');
  const seq = state.seq + 1;
  const record = Buffer.from(receiptPrefix(id, seq, state.hash) + data);
  const sig = signature(ring.ledger.private, record);
  const head = sha(record);
  advance(state, event, true);
  transaction(db, () => {
    protect(s);
    atomicChange?.();
    if (keysChanged) {
      const vault = encodeRing(master, ring, id);
      decodeRing(master, vault, id);
      db.prepare('UPDATE vault SET sealed=?, expected=? WHERE id=?').run(
        vault,
        sha(JSON.stringify(ring)),
        id,
      );
    }
    const proof = signature(
      ring.ledger.private,
      witness(id, s.principal, s.provider, sha(JSON.stringify(ring)), head, activityHead(db)),
    );
    if (
      db
        .prepare('UPDATE vault SET head=?,proof=? WHERE head=? AND id=?')
        .run(head, proof, state.hash, id).changes !== 1
    )
      fail('conflict');
    db.prepare('INSERT INTO ledger VALUES(?,?,?)').run(seq, data, sig);
  });
  advance(state, event);
  state.seq = seq;
  state.hash = head;
}
function replay(db: DatabaseSync, ring: Ring, id: string, head: string) {
  const state = empty();
  const check = verifier(ring.ledger.pub);
  const use = journalBytes();
  for (const row of db.prepare('SELECT seq, data, sig FROM ledger ORDER BY seq').iterate()) {
    if (
      row.seq !== state.seq + 1 ||
      state.seq >= 20000 ||
      typeof row.data !== 'string' ||
      row.data.length > 1048576
    )
      fail('corrupt');
    const next = use(receiptPrefix(id, row.seq, state.hash), row.data, (record) => {
      if (!check(record, String(row.sig))) fail('untrusted');
      return sha(record);
    });
    const e: Event = JSON.parse(row.data);
    advance(state, e);
    state.seq++;
    state.hash = next;
  }
  if (head !== state.hash) fail('corrupt');
  return state;
}
export async function session<T>(
  root: string,
  provider: Provider,
  write: boolean,
  fn: (s: Session) => Promise<T>,
  getMaster: (id: string) => Buffer,
  restore?: string,
) {
  return authenticatedView(root, provider, write, { work: fn }, getMaster, restore);
}

// Dispatch status is a synchronous projection of the same authenticated
// snapshot. Never hold the reader across a secret service call or a promise.
export function projectSnapshot<T>(root: string, provider: Provider, project: (s: Session) => T) {
  return authenticatedView(root, provider, false, { project }, (id) => unlock(provider, id));
}
async function authenticatedView<T>(
  root: string,
  provider: Provider,
  write: boolean,
  action: { work: (s: Session) => Promise<T> } | { project: (s: Session) => T },
  getMaster: (id: string) => Buffer,
  restore?: string,
) {
  const path = join(root, 'receipts.sqlite');
  // Opening a hot journal permits only SQLite's own rollback before a read.
  const db = sql(path, write || stat(path + '-journal') ? 'write' : 'read');
  let master: Buffer | undefined;
  try {
    // Only identity discovery precedes unlocking. Re-read and verify the
    // vault inside the transaction, including the identity we just used.
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 1) fail('unsupported');
    const prior = db.prepare('SELECT id,owner,provider,expected FROM vault').get();
    if (!prior || prior.owner !== uid() || prior.provider !== provider) fail('denied');
    const expectedId = Id.parse(prior.id);
    let restored: Ring | undefined;
    if (restore) {
      if (!write || provider === 'disposable') fail('denied');
      const secret = descriptor(4);
      try {
        restored = recoverRing(root, expectedId, Hash.parse(prior.expected), restore, secret);
        if (provider !== 'secret-service') {
          master = getMaster(expectedId);
          if (timingSafeEqual(secret, master)) fail('denied');
        }
      } finally {
        secret.fill(0);
      }
    } else master = getMaster(expectedId);
    if ('project' in action) db.exec('PRAGMA query_only=ON');
    db.exec('BEGIN DEFERRED');
    healthy(db);
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 1) fail('unsupported');
    const v = db.prepare('SELECT * FROM vault').get();
    const id = Id.parse(v?.id),
      principal = Id.parse(v?.principal);
    if (
      !v ||
      id !== expectedId ||
      v.owner !== uid() ||
      v.provider !== provider ||
      !(v.sealed instanceof Uint8Array)
    )
      fail('denied');
    const expected = Hash.parse(v.expected);
    const ring = restored ?? decodeRing(master!, Buffer.from(v.sealed), id);
    if (sha(JSON.stringify(ring)) !== expected) fail('backup-stale');
    if (
      !authenticated(
        ring.ledger.pub,
        witness(id, principal, provider, expected, Hash.parse(v.head), activityHead(db)),
        String(v.proof),
      )
    )
      fail('untrusted');
    const state = replay(db, ring, id, Hash.parse(v.head));
    if ('project' in action) {
      if (!master || write || restore) fail('denied');
      const value = action.project({ root, db, id, principal, provider, master, ring, state });
      if (value instanceof Promise) fail('denied');
      db.exec('COMMIT');
      return value;
    }
    db.exec('COMMIT');
    if (restore) {
      if (provider === 'secret-service') master = unlock(provider, id, true);
      if (!master) fail('locked');
      const sealed = encodeRing(master, ring, id);
      decodeRing(master, sealed, id);
      transaction(db, () => db.prepare('UPDATE vault SET sealed=? WHERE id=?').run(sealed, id));
    }
    if (!master) fail('locked');
    return await action.work({ root, db, id, principal, provider, master, ring, state });
  } finally {
    master?.fill(0);
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  }
}
function backupFile(root: string, name: string) {
  if (!Id.safeParse(name).success) fail('unsafe');
  return join(root, 'recovery', name + '.sealed');
}
function recoverRing(
  root: string,
  id: string,
  expected: string,
  backup: string,
  provided?: Buffer,
) {
  const key = provided ?? descriptor(4);
  try {
    const ring = decodeRing(key, bytes(backupFile(root, backup)), id, true);
    if (sha(JSON.stringify(ring)) !== expected) fail('backup-stale');
    return ring;
  } finally {
    if (!provided) key.fill(0);
  }
}
export function backup(s: Session, nonce: string) {
  if (s.provider === 'disposable') fail('denied');
  const key = descriptor(4);
  try {
    if (timingSafeEqual(key, s.master)) fail('denied');
    const path = backupFile(s.root, nonce);
    const b = encodeRing(key, s.ring, s.id, true);
    atomic(path, b);
    const restored = decodeRing(key, bytes(path), s.id, true);
    if (sha(JSON.stringify(restored)) !== sha(JSON.stringify(s.ring))) fail('backup-stale');
  } finally {
    key.fill(0);
  }
}
export function verifyBackup(s: Session, id: string) {
  if (!stat(backupFile(s.root, id))) fail('missing-key');
  recoverRing(s.root, s.id, sha(JSON.stringify(s.ring)), id);
  return { backup: id, matched: true, offsiteCopyVerified: false };
}
