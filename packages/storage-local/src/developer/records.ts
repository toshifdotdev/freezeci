import { fstatSync } from 'node:fs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  Id,
  canonical,
  type Envelope,
  type Confirm,
  type Notice,
  type Response,
} from '@freezeci/contracts/v1';
import { transaction } from '../database.js';
import { sha, authenticated, signature, descriptor } from '../keys.js';
import { protect, type Session } from '../ledger.js';
import { fail } from '../errors.js';

export type Activity = {
  kind: 'operation';
  id: string;
  digest: string;
  command: string;
  scope: string;
  created: number;
  expires: number;
  cancel: boolean;
  events: Notice[];
  result: Response | null;
};
type Grant = {
  kind: 'grant';
  id: string;
  digest: string;
  command: string;
  project: string;
  principal: string;
  scope: string;
  created: number;
  expires: number;
  proof: string;
  state: 'active' | 'revoked' | 'spent';
};
type RecordValue = Activity | Grant;
function bytes(s: Session, data: string) {
  return Buffer.from('freezeci.activity/1/' + s.id + '/' + s.principal + '/' + data);
}
function table(s: Session) {
  return !!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='activity'").get();
}
function decode(s: Session, id: string, row: Record<string, unknown>): RecordValue {
  if (
    typeof row.data !== 'string' ||
    row.data.length > 524288 ||
    !authenticated(s.ring.ledger.pub, bytes(s, row.data), String(row.proof))
  )
    fail('untrusted');
  const value = JSON.parse(row.data) as RecordValue;
  if (value.id !== id) fail('untrusted');
  return value;
}
export function get(s: Session, id: string) {
  if (!Id.safeParse(id).success) fail('denied');
  if (!table(s)) return;
  const row = s.db.prepare('SELECT data,proof FROM activity WHERE id=?').get(id);
  return row ? decode(s, id, row) : undefined;
}
function put(s: Session, row: RecordValue) {
  const seal = protect(s);
  s.db.exec(
    'CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY,data TEXT NOT NULL,proof TEXT NOT NULL) STRICT',
  );
  const data = JSON.stringify(row);
  if (Buffer.byteLength(data) > 524288) fail('quota');
  s.db
    .prepare(
      'INSERT INTO activity VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, proof=excluded.proof',
    )
    .run(row.id, data, signature(s.ring.ledger.private, bytes(s, data)));
  seal();
}
export function history(s: Session) {
  if (!table(s)) return [];
  return s.db
    .prepare('SELECT id,data,proof FROM activity ORDER BY rowid DESC LIMIT 4096')
    .all()
    .map((r) => decode(s, String(r.id), r));
}
export function brief(row: RecordValue) {
  if (row.kind === 'operation')
    return {
      kind: row.kind,
      id: row.id,
      command: row.command,
      scope: row.scope,
      created: row.created,
      status: row.result?.status ?? (Date.now() >= row.expires ? 'outcome-unknown' : 'pending'),
      sequence: row.events.length,
      cancelRequested: row.cancel,
    };
  return {
    kind: row.kind,
    id: row.id,
    command: row.command,
    scope: row.scope,
    project: row.project,
    digest: row.digest,
    expires: row.expires,
    status: row.state === 'active' && Date.now() >= row.expires ? 'expired' : row.state,
  };
}
function keyProof(s: Session, id: string, digest: string) {
  try {
    const file = fstatSync(5);
    if (
      !file.isFile() ||
      file.nlink > 1 ||
      file.uid !== process.getuid?.() ||
      file.mode & 0o077 ||
      file.size !== 32
    )
      fail('denied');
  } catch {
    fail('denied');
  }
  const key = descriptor(5);
  try {
    if (timingSafeEqual(key, s.master)) fail('denied');
    return createHash('sha256')
      .update('freezeci.grant/1/' + s.id + '/' + id + '/' + digest)
      .update(key)
      .digest('hex');
  } finally {
    key.fill(0);
  }
}
export function eligible(plan: Envelope) {
  if (!['restore', 'capture run', 'ci run'].includes(plan.action.command)) fail('denied');
}
export function valid(s: Session, p: Envelope) {
  if (
    p.head !== s.state.hash ||
    s.db.prepare('SELECT head FROM vault WHERE id=?').get(s.id)?.head !== p.head ||
    s.ring.epoch !== p.epoch ||
    s.principal !== p.principal ||
    s.id !== p.library
  )
    fail('conflict');
  if (Date.now() < p.created || Date.now() >= p.expires) fail('expired');
}
export function register(s: Session, p: Envelope, id: string) {
  eligible(p);
  valid(s, p);
  const g: Grant = {
    kind: 'grant',
    id,
    digest: p.digest,
    project: p.project,
    principal: p.principal,
    scope: p.scope,
    command: p.action.command,
    created: Date.now(),
    expires: p.expires,
    proof: keyProof(s, id, p.digest),
    state: 'active',
  };
  return transaction(s.db, () => {
    if (get(s, p.id) || get(s, id) || history(s).some((x) => x.digest === p.digest))
      fail('conflict');
    put(s, g);
    return brief(g);
  });
}
export function checkGrant(s: Session, p: Envelope, id: string) {
  eligible(p);
  const g = get(s, id);
  if (
    !g ||
    g.kind !== 'grant' ||
    g.command !== p.action.command ||
    g.scope !== p.scope ||
    g.project !== p.project ||
    g.principal !== p.principal ||
    g.digest !== p.digest
  )
    fail('denied');
  if (g.state === 'revoked') fail('revoked');
  if (g.state !== 'active') fail('conflict');
  if (g.expires !== p.expires || Date.now() >= g.expires || Date.now() < g.created) fail('expired');
  return g;
}
export function start(s: Session, p: Envelope, grant: string | undefined) {
  let proof: string | undefined;
  if (grant !== undefined) {
    checkGrant(s, p, grant);
    proof = keyProof(s, grant, p.digest);
  }
  transaction(s.db, () => {
    valid(s, p);
    if (get(s, p.id)) fail('conflict');
    if (grant !== undefined) {
      const g = checkGrant(s, p, grant);
      if (!proof || !timingSafeEqual(Buffer.from(proof), Buffer.from(g.proof))) fail('denied');
      g.state = 'spent';
      put(s, g);
    }
    put(s, {
      kind: 'operation',
      id: p.id,
      digest: p.digest,
      command: p.action.command,
      scope: p.scope,
      created: Date.now(),
      expires: p.expires,
      cancel: false,
      events: [],
      result: null,
    });
  });
}
export function push(s: Session, event: Notice) {
  return transaction(s.db, () => {
    const item = get(s, event.operation);
    if (item?.kind !== 'operation' || item.result || event.sequence !== item.events.length + 1)
      fail('conflict');
    // Never retain row contents or private finding text in watchable activity.
    const sensitive = [
      'db rows',
      'db query',
      'env compare',
      'checkpoint compare',
      'finding list',
      'finding record',
    ].includes(item.command);
    const retained =
      event.result && sensitive
        ? { ...event, result: { ...event.result, data: { redacted: true } } }
        : event;
    item.events.push(retained);
    item.result = retained.result;
    put(s, item);
    return item.cancel;
  });
}
export async function permission(
  confirm: Confirm | undefined,
  action: string,
  target: string,
  detail: object,
  signal: AbortSignal,
  deadline = Date.now() + 300000,
) {
  const expires = Math.min(Date.now() + 300000, deadline);
  const review = {
    operation: randomUUID(),
    action,
    target,
    summary: JSON.stringify(detail, null, 2),
    expires,
    digest: sha(canonical({ action, target, detail, expires })),
  };
  if (signal.aborted) fail('cancelled');
  const agreed = await confirm?.(review);
  if (signal.aborted) fail('cancelled');
  if (agreed !== true) fail('denied');
  if (Date.now() >= expires) fail('expired');
}
export function mark(s: Session, id: string, action: 'cancel' | 'revoke', digest: string) {
  return transaction(s.db, () => {
    const row = get(s, id);
    if (!row || row.digest !== digest) fail('conflict');
    if (action === 'cancel' && row.kind === 'operation' && !row.result && Date.now() < row.expires)
      row.cancel = true;
    else if (action === 'revoke' && row.kind === 'grant' && row.state === 'active')
      row.state = 'revoked';
    else fail('conflict');
    put(s, row);
    return brief(row);
  });
}
