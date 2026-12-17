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
import { sha, verifier, signature, descriptor } from '../keys.js';
import { protect, type Session } from '../ledger.js';
import { fail } from '../errors.js';

export type OwnerStamp = {
  principal: string;
  library: string;
  project: string;
  machine: string;
  home: string;
  target: string;
  epoch: number;
  generation: number;
  revision: string;
};
export type Dispatch = {
  schema: 'freezeci.dispatch/1';
  action: 'pin' | 'cancel' | 'reconcile' | 'organize';
  delta?: string;
  subject: string | null;
  plan: string;
  submission: string;
  binding: string;
  reference: string;
  session: string;
  scope: string;
  digest: string;
  claim: string | null;
  native: string | null;
  process: number;
  birth: string;
  actor: string;
  instant: number;
  phase: 'denied' | 'expired' | 'queued' | 'started' | 'cancelled' | 'abandoned' | 'settled';
};
export function stamp(p: Envelope): OwnerStamp {
  const { principal, library, project, machine, home, epoch, head: revision } = p;
  return {
    principal,
    library,
    project,
    machine,
    home,
    epoch,
    revision,
    target: 'target' in p.action ? p.action.target : p.scope,
    generation: 'generation' in p.action ? p.action.generation : epoch,
  };
}
export type Permit = {
  digest: string;
  start: (s: Session, item: Activity) => void;
  effect: (s: Session) => void;
};

export type Activity = {
  kind: 'operation';
  owner?: OwnerStamp;
  dispatch?: Dispatch;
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
function bytes(s: Session, data: string, dispatch = false) {
  const domain = dispatch ? 'freezeci.dispatch-activity/1/' : 'freezeci.activity/1/';
  return Buffer.from(domain + s.id + '/' + s.principal + '/' + data);
}
function table(s: Session) {
  return !!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='activity'").get();
}
function decode(
  s: Session,
  id: string,
  row: Record<string, unknown>,
  check = verifier(s.ring.ledger.pub),
): RecordValue {
  if (typeof row.data !== 'string' || Buffer.byteLength(row.data) > 524288) fail('untrusted');
  // Untrusted text can only choose verification order. No field is parsed
  // until a signature verifies. Bind the verified domain to the decoded row.
  const proof = String(row.proof);
  let paired = row.data.includes('"dispatch":');
  if (!check(bytes(s, row.data, paired), proof)) {
    paired = !paired;
    if (!check(bytes(s, row.data, paired), proof)) fail('untrusted');
  }
  const value = JSON.parse(row.data) as RecordValue;
  if (
    paired !== (value.kind === 'operation' && !!value.dispatch) ||
    (paired &&
      (value.kind !== 'operation' ||
        value.dispatch?.schema !== 'freezeci.dispatch/1' ||
        !value.owner))
  )
    fail('untrusted');
  if (value.id !== id) fail('untrusted');
  return value;
}
export function get(s: Session, id: string) {
  if (!Id.safeParse(id).success) fail('denied');
  if (!table(s)) return;
  const row = s.db.prepare('SELECT data,proof FROM activity WHERE id=?').get(id);
  return row ? decode(s, id, row) : undefined;
}
export function* scan(s: Session) {
  if (!table(s)) return;
  let count = 0;
  const pub = s.ring.ledger.pub;
  const check = verifier(pub);
  for (const row of s.db
    .prepare('SELECT id,data,proof FROM activity ORDER BY rowid DESC LIMIT 4097')
    .iterate()) {
    if (++count > 4096) fail('quota');
    if (s.ring.ledger.pub !== pub) fail('untrusted');
    yield decode(s, String(row.id), row, check);
  }
}
function active(r: RecordValue) {
  return (
    r.kind === 'operation' &&
    r.dispatch?.action === 'pin' &&
    (r.dispatch.phase === 'queued' || r.dispatch.phase === 'started') &&
    !r.result
  );
}
export function capacity(s: Session, unique?: Pick<Dispatch, 'plan' | 'submission'>) {
  let entries = 0,
    outstanding = 0;
  for (const row of scan(s)) {
    entries++;
    if (active(row)) outstanding++;
    if (
      unique &&
      row.kind === 'operation' &&
      row.dispatch &&
      (row.dispatch.plan === unique.plan || row.dispatch.submission === unique.submission)
    )
      fail('conflict');
  }
  return { entries, outstanding };
}
export function reserveRows(entries: number, pending: number, newPin: boolean) {
  if (entries + pending + 1 + Number(newPin) > 4096) fail('quota');
}
export function put(s: Session, row: RecordValue) {
  const seal = protect(s);
  if (!get(s, row.id)) {
    // Every open authorization needs a slot for an independent recovery
    // decision. Enforce this for *all* native writers inside BEGIN IMMEDIATE.
    const { entries, outstanding } = capacity(s);
    reserveRows(entries, outstanding, active(row));
  }
  s.db.exec(
    'CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY,data TEXT NOT NULL,proof TEXT NOT NULL) STRICT',
  );
  const data = JSON.stringify(row);
  if (Buffer.byteLength(data) > 524288) fail('quota');
  s.db
    .prepare(
      'INSERT INTO activity VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, proof=excluded.proof',
    )
    .run(
      row.id,
      data,
      signature(s.ring.ledger.private, bytes(s, data, row.kind === 'operation' && !!row.dispatch)),
    );
  seal();
}
export function history(s: Session) {
  return [...scan(s)];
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
export function start(s: Session, p: Envelope, grant: string | undefined, permit?: Permit) {
  let proof: string | undefined;
  if (grant !== undefined) {
    checkGrant(s, p, grant);
    proof = keyProof(s, grant, p.digest);
  }
  transaction(s.db, () => {
    valid(s, p);
    const pending = get(s, p.id);
    if (permit) {
      if (
        grant !== undefined ||
        p.action.command !== 'pin' ||
        pending?.kind !== 'operation' ||
        pending.dispatch?.phase !== 'queued' ||
        pending.dispatch.digest !== permit.digest ||
        pending.digest !== p.digest ||
        pending.command !== 'pin' ||
        pending.result ||
        pending.cancel ||
        pending.events.length ||
        !pending.owner ||
        canonical(pending.owner) !== canonical(stamp(p))
      )
        fail('conflict');
      // Last synchronous fence inside the same SQLite transaction as start.
      permit.start(s, pending);
      pending.dispatch.phase = 'started';
      put(s, pending);
      return;
    }
    if (pending) fail('conflict');
    if (grant !== undefined) {
      const g = checkGrant(s, p, grant);
      if (!proof || !timingSafeEqual(Buffer.from(proof), Buffer.from(g.proof))) fail('denied');
      g.state = 'spent';
      put(s, g);
    }
    put(s, {
      kind: 'operation',
      owner: stamp(p),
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
    if (item.dispatch && retained.terminal) item.dispatch.phase = 'settled';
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
  const issued = Date.now();
  const expires = Math.min(issued + 300000, deadline);
  const operation = randomUUID();
  const review = {
    operation,
    action,
    target,
    summary: JSON.stringify(detail, null, 2),
    expires,
    digest: sha(canonical({ operation, action, target, detail, expires })),
  };
  if (signal.aborted) fail('cancelled');
  const agreed = await confirm?.(structuredClone(review));
  if (signal.aborted) fail('cancelled');
  if (agreed !== true) fail('denied');
  if (Date.now() >= expires) fail('expired');
  let consumed = false;
  return (current: object) => {
    if (
      consumed ||
      sha(canonical({ operation, action, target, detail: current, expires })) !== review.digest
    )
      fail('conflict');
    if (signal.aborted) fail('cancelled');
    if (Date.now() >= expires || Date.now() < issued) fail('expired');
    consumed = true;
  };
}
export function mark(
  s: Session,
  id: string,
  action: 'cancel' | 'revoke',
  digest: string,
  consume: (row: RecordValue) => void,
) {
  return transaction(s.db, () => {
    const row = get(s, id);
    if (!row || row.digest !== digest) fail('conflict');
    const vault = s.db.prepare('SELECT head,expected FROM vault WHERE id=?').get(s.id);
    if (!vault || vault.head !== s.state.hash || vault.expected !== sha(JSON.stringify(s.ring)))
      fail('conflict');
    consume(row);
    if (
      action === 'cancel' &&
      row.kind === 'operation' &&
      !row.dispatch &&
      !row.cancel &&
      !row.result &&
      Date.now() < row.expires
    )
      row.cancel = true;
    else if (action === 'revoke' && row.kind === 'grant' && row.state === 'active')
      row.state = 'revoked';
    else fail('conflict');
    put(s, row);
    return brief(row);
  });
}
