import { verifySupport } from '../../packages/storage-local/src/exchange/outgoing.ts';
import * as exchange from '../../packages/storage-local/src/exchange/operations.ts';
import { canonical } from '@freezeci/contracts/v1';
import {
  matchesContrast,
  seedContrast,
  type Note,
} from '../../packages/storage-local/src/lab/state.ts';
import * as space from '../../packages/storage-local/src/files.ts';
import * as lab from '../../packages/storage-local/src/lab/operations.ts';
import * as records from '../../packages/storage-local/src/developer/records.ts';
import { organization } from '../../packages/storage-local/src/developer/organization.ts';
import { StorageError as PackagedError } from '@freezeci/storage-local';
import { success, failure, outcomeOf } from '../../packages/local/src/outcomes.ts';
import { RestoreFault } from '../../packages/storage-local/src/restore/types.ts';
import * as consent from '../../packages/storage-local/src/authorization.ts';
import { update } from '../../packages/storage-local/src/catalog.ts';
import * as eligibility from '../../packages/storage-local/src/restore/eligibility.ts';
import * as engine from '../../packages/storage-local/src/restore/execute.ts';
import type * as Profiles from '../../packages/storage-local/src/restore/profiles.ts';
import * as Evidence from '../../packages/storage-local/src/evidence.ts';
import { afterEach, it, expect, vi } from 'vitest';
import {
  mkdtempSync,
  existsSync,
  rmSync,
  readFileSync as readRecord,
  writeFileSync as writeRecord,
  linkSync,
  unlinkSync as unlinkRecord,
  symlinkSync,
  chmodSync,
  readdirSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { activity, events, recovery } from '../../packages/storage-local/src/developer/views.ts';
import { initialize } from '../../packages/storage-local/src/index.ts';
import {
  comparisonTotals,
  exportField,
  openDispatch,
  projectFacts,
  projectPage,
  projectRuns,
  serviceEvents,
} from '../../packages/storage-local/src/developer/dispatch.ts';
import * as ledger from '../../packages/storage-local/src/ledger.ts';
import { sha, signature } from '../../packages/storage-local/src/keys.ts';
import { presentation } from '../../packages/storage-local/src/developer/presentation.ts';
import { sql, transaction } from '../../packages/storage-local/src/database.ts';
import {
  get,
  put,
  push,
  type Activity,
} from '../../packages/storage-local/src/developer/records.ts';
import { access, control } from '../../packages/storage-local/src/developer/plans.ts';
import * as plans from '../../packages/storage-local/src/developer/plans.ts';
import { append, protect, type Session } from '../../packages/storage-local/src/ledger.ts';
import { projects } from '../../packages/storage-local/src/restore/profiles.ts';

// Test-only capture metadata. No import, producer, browser grant or real pin.
// The installed journeys separately use authenticated evidence with no doubles.
// Exercise the real plan, SQLite journal, owner checks, locks and cancellation.
const input = vi.hoisted(() => ({
  fixture: false,
  imported: false,
  unknownSigner: false,
  project: 'checkout' as 'checkout' | 'reservation',
  source: 'local',
  definition: 'checkout' as 'checkout' | 'reservation',
  manifest: 'a'.repeat(64),
}));
vi.mock('../../packages/storage-local/src/evidence.ts', async (original) => ({
  ...(await original<typeof Evidence>()),
  find: (s: Session, id: string) => ({
    id,
    investigation: sha('synthetic investigation'),
    attempt: sha('synthetic attempt'),
    fixture: input.fixture,
    imported: input.imported,
    project: projects.checkout.definition.projectId,
    signer: input.unknownSigner ? '0'.repeat(64) : s.ring.signer.id,
    manifest: input.manifest,
    policy: 'b'.repeat(64),
    parts: [],
  }),
  verifyCapture: async () => ({
    attempt: { origin: { kind: input.source } },
    policy: { project: input.project },
  }),
}));
vi.mock('../../packages/storage-local/src/restore/profiles.ts', async (original) => {
  const real = await original<typeof Profiles>();
  return { ...real, profile: async () => real.projects[input.definition] };
});

const dirs: string[] = [];
const original = { ...input };
afterEach(() => {
  vi.useRealTimers();
  Object.assign(input, original);
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
});
const idle = () => {
  throw Error('No native execution expected');
};
const outcome = { success: idle, failure: idle };
const create = async (capture = randomUUID()) => {
  const dir = mkdtempSync(join(tmpdir(), 'm182-dispatch-'));
  dirs.push(dir);
  const store = { home: join(dir, 'vault'), provider: 'disposable' as const };
  await initialize(store, async () => true);
  const pick = { project: 'checkout' as const, capture };
  const open = () => openDispatch(store, pick, outcome);
  const native = await open();
  const session = randomUUID();
  const pin = { action: 'pin' as const, subject: null, sequence: 0, session };
  const audit = () =>
    access(store, false, async (s) => ({
      head: s.state.hash,
      pins: s.state.pins.size,
      original: s.state.captures.size,
      claims: s.state.ops.size,
      epoch: s.ring.epoch,
    }));
  const before = await audit();
  expect(before).toMatchObject({ pins: 0, original: 0, claims: 0 });
  return { store, pick, open, native, pin, audit, before };
};
it('Q4 denies foreign metadata at open, invalidates changed trust at read, and retains the original fence', async () => {
  const { pick, store, native, open, audit, before } = await create();
  const checked = await native.check();
  expect(checked).toMatchObject({ project: 'checkout', reason: 'ready' });
  for (const override of [
    { fixture: true },
    { imported: true },
    { unknownSigner: true },
    { source: 'github-actions' },
    { project: 'reservation' },
    { definition: 'reservation' },
  ]) {
    Object.assign(input, override);
    await expect(open()).rejects.toMatchObject({ reason: 'denied' });
    Object.assign(input, original);
  }
  await expect(openDispatch(store, { ...pick, capture: 'bad' }, outcome)).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(
    openDispatch(store, { ...pick, project: 'reservation' }, outcome),
  ).rejects.toMatchObject({ reason: 'denied' });
  input.manifest = 'f'.repeat(64);
  for (const query of [native.check, native.list, () => native.read(randomUUID())]) {
    await expect(query()).rejects.toMatchObject({ reason: 'revoked' });
  }
  Object.assign(input, original);
  expect(await native.check()).toEqual(checked);
  expect(await native.list()).toEqual([]);
  expect(await audit()).toEqual(before);
});
it('Q4 and Q6 isolate identical names and targets in two libraries, reject substituted keys and consume only one queue position', async () => {
  const { native, pick, store, pin, audit, before } = await create();
  const other = await create(pick.capture);
  const sibling = await openDispatch(store, { ...pick, capture: randomUUID() }, outcome);
  const ticket = await native.prepare(pin);
  const { request } = ticket;
  const guard = vi.fn();
  expect(await native.lookup(request, pin.session)).toBeUndefined();
  await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'denied' });
  const queued = await ticket.claim(true, guard);
  expect(queued).toMatchObject({
    state: 'queued',
    receipt: null,
    cancellable: true,
    operation: request.operation,
  });
  await expect(ticket.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
  expect(guard).toHaveBeenCalledOnce();
  expect(await native.lookup(request, pin.session)).toEqual(queued);
  for (const key of ['plan', 'submission', 'reference'] as const) {
    const changed = { ...request, [key]: key === 'reference' ? 'not-matching' : randomUUID() };
    await expect(native.lookup(changed, pin.session)).rejects.toMatchObject({ reason: 'conflict' });
  }
  await expect(native.lookup(request, randomUUID())).rejects.toMatchObject({ reason: 'conflict' });
  for (const outsider of [other.native, sibling]) {
    expect(await outsider.list()).toEqual([]);
    expect(await outsider.lookup(request, pin.session)).toBeUndefined();
    for (const id of [request.operation, randomUUID()])
      await expect(outsider.read(id)).rejects.toMatchObject({ reason: 'unavailable' });
  }
  expect(await native.list()).toEqual([queued]);
  expect((await native.check()).reason).toBe('pending');
  await expect(native.prepare(pin)).rejects.toMatchObject({ reason: 'conflict' });
  await ticket.withdraw();
  await ticket.withdraw();
  const row = await native.read(request.operation);
  expect(row.status).toMatchObject({
    state: 'abandoned',
    receipt: { id: request.operation, result: 'cancelled', exit: 130 },
  });
  expect(row.events).toHaveLength(1);
  expect(await native.list()).toEqual([row.status]);
  expect(await other.audit()).toEqual(other.before);
  expect(await audit()).toEqual(before);
});
it('Q5 retains distinct signed negative decisions without allowing either to authorize a native start', async () => {
  const { native, pin, audit, before } = await create();
  const guard = vi.fn();
  await expect(native.prepare({ ...pin, session: 'invalid' })).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(native.prepare({ ...pin, subject: randomUUID() })).rejects.toMatchObject({
    reason: 'conflict',
  });
  await expect(native.prepare({ ...pin, sequence: 1 })).rejects.toMatchObject({
    reason: 'conflict',
  });
  for (const answer of [false, 'expired'] as const) {
    const ticket = await native.prepare(pin);
    const id = ticket.request.operation;
    const phase = answer === 'expired' ? 'expired' : 'denied';
    const status = await ticket.claim(answer, guard);
    expect(status).toMatchObject({
      state: phase,
      receipt: { id, reason: phase, result: 'failed', exit: answer === 'expired' ? 6 : 3 },
    });
    expect((await native.read(id)).status).toEqual(status);
    await expect(native.lookup(ticket.request, pin.session)).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'denied' });
    await expect(ticket.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
  }
  expect(guard).not.toHaveBeenCalled();
  expect(await native.list()).toHaveLength(2);
  expect(await audit()).toEqual(before);
});
it('Q8 requires a separate cancellation, rejects stale and delayed claims, and preserves both receipts', async () => {
  const { native, pin, open, audit, before } = await create();
  const queued = await native.prepare(pin);
  const guard = vi.fn();
  const subject = queued.request.operation;
  await queued.claim(true, guard);
  const cancel = { ...pin, action: 'cancel' as const, subject };
  await expect(native.prepare({ ...cancel, subject: null })).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(native.prepare({ ...cancel, subject: randomUUID() })).rejects.toMatchObject({
    reason: 'unavailable',
  });
  await expect(native.prepare({ ...cancel, sequence: 1 })).rejects.toMatchObject({
    reason: 'conflict',
  });
  await expect(native.prepare({ ...cancel, action: 'reconcile' })).rejects.toMatchObject({
    reason: 'conflict',
  });
  const first = await native.prepare(cancel);
  const late = await native.prepare(cancel);
  const abort = vi.fn(() => {
    throw new Error('stale-terminal');
  });
  await expect(first.claim(true, abort)).rejects.toThrow(/^stale-terminal$/);
  expect(abort).toHaveBeenCalledOnce();
  expect((await native.read(subject)).status.state).toBe('queued');
  expect(await native.list()).toHaveLength(1);
  const decision = await late.claim(true, guard);
  expect(decision).toMatchObject({
    state: 'complete',
    action: 'cancel',
    subject,
    receipt: { id: late.request.operation, exit: 0 },
  });
  expect(guard).toHaveBeenCalledTimes(3);
  await expect(first.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
  await expect(queued.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
  const after = await open();
  const { status, events } = await after.read(subject);
  expect(status).toMatchObject({
    state: 'cancelled',
    receipt: { id: subject, result: 'cancelled', exit: 130 },
    cancellable: false,
  });
  expect(events).toEqual([
    expect.objectContaining({ stage: 'finished', terminal: true, sequence: 1 }),
  ]);
  expect((await after.read(late.request.operation)).status).toEqual(decision);
  expect(await after.list()).toEqual([decision, status]);
  expect(guard).toHaveBeenCalledTimes(3);
  expect(await audit()).toEqual(before);
});
it('Q6 expires a waiting claim and recovers an abandoned queue without executing a pin', async () => {
  const { native, pin, audit, before } = await create();
  const guard = vi.fn();
  const waiting = await native.prepare(pin);
  const queued = await native.prepare(pin);
  await queued.claim(true, guard);
  const subject = queued.request.operation;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Math.max(queued.challenge.expires, waiting.challenge.expires));
  await expect(waiting.claim(true, guard)).rejects.toMatchObject({ reason: 'expired' });
  expect((await native.check()).reason).toBe('hold');
  expect((await native.read(subject)).status).toMatchObject({
    state: 'uncertain',
    recoverable: true,
    receipt: null,
    cancellable: false,
  });
  await expect(native.prepare({ ...pin, action: 'cancel', subject })).rejects.toMatchObject({
    reason: 'conflict',
  });
  const reconcile = await native.prepare({ ...pin, action: 'reconcile', subject });
  expect(reconcile.challenge.subject).toMatchObject({ id: subject, disposition: 'absent' });
  const done = await reconcile.claim(true, guard);
  expect(done).toMatchObject({
    action: 'reconcile',
    subject,
    state: 'complete',
    receipt: { result: 'complete', exit: 0 },
  });
  expect((await native.read(subject)).status).toMatchObject({
    state: 'abandoned',
    receipt: { exit: 130, reason: 'cancelled' },
  });
  await expect(reconcile.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
  expect(await native.list()).toHaveLength(2);
  expect(guard).toHaveBeenCalledTimes(2);
  expect((await native.check()).reason).toBe('ready');
  expect(await audit()).toEqual(before);
});
it('Q4 rejects changed filters, operation, principal and expired cursors before returning another record', async () => {
  const { native, store, pin, pick, audit, before } = await create();
  const independent = await create(pick.capture);
  const guard = vi.fn();
  for (let i = 0; i < 3; i++) await (await native.prepare(pin)).claim(false, guard);
  const project = projects.checkout.definition.projectId;
  const scoped = (cursor?: string) =>
    activity(store, 'operation', {
      project,
      limit: 1,
      ...(cursor === undefined ? {} : { cursor }),
    });
  const first = await scoped();
  const token = first.next!;
  expect(first.total).toBe(3);
  expect(first.items).toHaveLength(1);
  expect(typeof token).toBe('string');
  const second = await scoped(token);
  expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
  expect((await scoped(second.next!)).next).toBeNull();
  expect(await activity(store, 'grant')).toEqual({ items: [], next: null, total: 0 });
  expect(
    await activity(store, 'operation', { project: projects.reservation.definition.projectId }),
  ).toEqual({ items: [], next: null, total: 0 });
  for (const limit of [0, 51, 1.5])
    await expect(activity(store, 'operation', { limit })).rejects.toMatchObject({
      reason: 'unsupported',
    });
  for (const cursor of [
    'bad',
    'x'.repeat(513),
    token.slice(0, -1) + (token.endsWith('f') ? 'a' : 'f'),
  ]) {
    await expect(scoped(cursor)).rejects.toThrow(/^cursor$/);
  }
  await expect(activity(store, 'grant', { project, limit: 1, cursor: token })).rejects.toThrow(
    /^cursor$/,
  );
  await expect(activity(store, 'operation', { project, limit: 2, cursor: token })).rejects.toThrow(
    /^cursor$/,
  );
  await expect(activity(store, 'operation', { limit: 1, cursor: token })).rejects.toThrow(
    /^cursor$/,
  );
  await expect(
    activity(independent.store, 'operation', { project, limit: 1, cursor: token }),
  ).rejects.toThrow(/^cursor$/);
  const id = first.items[0]!.id;
  const one = await events(store, id);
  expect(one.events).toHaveLength(1);
  expect(one.events[0]).toMatchObject({ terminal: true, operation: id, stream: id });
  expect((await events(store, id, one.cursor)).events).toEqual([]);
  await expect(events(store, second.items[0]!.id, one.cursor)).rejects.toThrow(/^cursor$/);
  await expect(events(independent.store, id)).rejects.toMatchObject({ reason: 'unavailable' });
  await expect(recovery(store, id)).rejects.toThrow(/^already-finished$/);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 300001);
  await expect(scoped(token)).rejects.toThrow(/^expired-cursor$/);
  await expect(events(store, id, one.cursor)).rejects.toThrow(/^expired-cursor$/);
  expect(guard).not.toHaveBeenCalled();
  expect((await native.list()).length).toBe(3);
  expect(await audit()).toEqual(before);
  expect(await independent.audit()).toEqual(independent.before);
});
it('Q4 invalidates signed list cursors after a journal change without advancing the evidence head', async () => {
  const { store, native, pin, audit, before } = await create();
  const guard = vi.fn();
  for (let i = 0; i < 2; i++) await (await native.prepare(pin)).claim(false, guard);
  const load = () => activity(store, 'operation', { limit: 1 });
  const page = await load();
  const ticket = await native.prepare(pin);
  await ticket.claim(true, guard);
  await expect(activity(store, 'operation', { limit: 1, cursor: page.next! })).rejects.toThrow(
    /^cursor$/,
  );
  await expect(recovery(store, ticket.request.operation)).rejects.toThrow(/^outcome-unknown$/);
  const fresh = await load();
  expect(fresh.total).toBe(3);
  expect(fresh.items[0]).toMatchObject({ status: 'pending', id: ticket.request.operation });
  await ticket.withdraw();
  await expect(activity(store, 'operation', { limit: 1, cursor: fresh.next! })).rejects.toThrow(
    /^cursor$/,
  );
  const ended = await load();
  expect(ended.items[0]).toMatchObject({ status: 'cancelled', id: ticket.request.operation });
  expect(guard).toHaveBeenCalledOnce();
  expect(await audit()).toEqual(before);
});

it('Q4 refuses a corrupt older foreign row even after a visible queue has already established pending status', async () => {
  const { store, pick, native, pin, before, audit } = await create();
  const foreign = await openDispatch(store, { ...pick, capture: randomUUID() }, outcome);
  const denied = await foreign.prepare(pin);
  const hidden = await denied.claim(false, idle);
  const queued = await native.prepare(pin);
  const visible = await queued.claim(true, () => {});
  expect((await native.check()).reason).toBe('pending');
  expect(await native.list()).toEqual([visible]);
  const replace = (data?: string) =>
    access(store, true, async (s) => {
      const id = denied.request.operation;
      const existing = s.db.prepare('SELECT data FROM activity WHERE id=?').get(id);
      const prior = String(existing!.data);
      expect(
        s.db.prepare('UPDATE activity SET data=? WHERE id=?').run(data ?? prior + ' ', id).changes,
      ).toBe(1);
      return prior;
    });
  const original = await replace();
  try {
    for (const read of [native.check, native.list, foreign.check, foreign.list])
      await expect(read()).rejects.toMatchObject({ reason: 'untrusted' });
  } finally {
    expect(await replace(original)).toBe(original + ' ');
  }
  expect(await foreign.list()).toEqual([hidden]);
  expect(await native.list()).toEqual([visible]);
  await queued.withdraw();
  expect((await native.check()).reason).toBe('ready');
  expect(await audit()).toEqual(before);
});

it('Q6 rejects contradictory signed terminal receipts on the read, projection and status paths', async () => {
  const { native, pin, store, before, audit } = await create();
  const ticket = await native.prepare(pin);
  const id = ticket.request.operation;
  const denied = await ticket.claim(false, idle);
  const rewrite = (change: (row: Activity) => void) =>
    access(store, true, async (s) => {
      const row = get(s, id);
      if (row?.kind !== 'operation') throw Error('missing activity');
      change(row);
      transaction(s.db, () => put(s, row));
    });
  const original = await access(store, false, async (s) => get(s, id));
  for (const fault of [
    'result',
    'sequence',
    'stream',
    'operation',
    'terminal',
    'request',
  ] as const) {
    await rewrite((row) => {
      const last = row.events.at(-1)!;
      if (fault === 'result')
        row.result = { ...row.result!, exit: 0, status: 'complete', ok: true, problem: null };
      else if (fault === 'request') {
        const requestId = randomUUID();
        last.result!.requestId = requestId;
        row.result!.requestId = requestId;
      } else if (fault === 'terminal') last.terminal = false;
      else if (fault === 'sequence') last.sequence++;
      else last[fault] = randomUUID();
    });
    try {
      for (const query of [() => native.read(id), native.check, native.list]) {
        const observed = await query().then(
          () => null,
          (e: unknown) => e,
        );
        expect(observed, 'm182-terminal-denial').toMatchObject({ reason: 'untrusted' });
      }
    } finally {
      await rewrite((row) => Object.assign(row, original));
    }
    expect((await native.read(id)).status).toEqual(denied);
    expect((await native.check()).reason).toBe('ready');
  }
  expect(await audit()).toEqual(before);
});

it('Q4 treats foreign signed owners as invisible and rejects inconsistent dispatch domains', async () => {
  const { native, store, pin, before, audit } = await create();
  const ticket = await native.prepare(pin);
  const queued = await ticket.claim(true, () => {});
  const { operation } = ticket.request;
  const saved = await access(store, false, async (s) => {
    const item = get(s, operation);
    if (item?.kind !== 'operation' || !item.dispatch || !item.owner)
      throw Error('missing queue record');
    const raw = s.db.prepare('SELECT data,proof FROM activity WHERE id=?').get(operation);
    return { item, data: String(raw!.data), proof: String(raw!.proof) };
  });
  const inject = async (change: (record: Activity) => void, check: () => Promise<void>) => {
    const row = structuredClone(saved.item);
    change(row);
    await access(store, true, async (s) => transaction(s.db, () => put(s, row)));
    try {
      await check();
    } finally {
      await access(store, true, async (s) => {
        transaction(s.db, () => {
          // Restore even undecodable rows and rebind the authenticated activity index.
          const seal = protect(s);
          expect(
            s.db
              .prepare('UPDATE activity SET data=?,proof=? WHERE id=?')
              .run(saved.data, saved.proof, operation).changes,
          ).toBe(1);
          seal();
        });
        expect(get(s, operation)).toEqual(saved.item);
      });
    }
    expect(await native.lookup(ticket.request, pin.session)).toEqual(queued);
    expect(await audit()).toEqual(before);
  };
  const hidden = async () => {
    expect(await native.list()).toEqual([]);
    expect(await native.lookup(ticket.request, pin.session)).toBeUndefined();
    await expect(native.read(operation)).rejects.toMatchObject({ reason: 'unavailable' });
    expect((await native.check()).reason).toBe('ready');
  };
  for (const key of ['principal', 'library', 'project', 'machine', 'home', 'target'] as const)
    await inject((row) => {
      row.owner![key] = key === 'home' || key === 'machine' ? 'f'.repeat(64) : randomUUID();
    }, hidden);
  for (const key of ['scope', 'actor'] as const)
    await inject((row) => {
      row.dispatch![key] = 'f'.repeat(64);
    }, hidden);
  const untrusted = async () => {
    for (const read of [
      native.list,
      native.check,
      () => native.read(operation),
      () => native.lookup(ticket.request, pin.session),
    ])
      await expect(read()).rejects.toMatchObject({ reason: 'untrusted' });
  };
  await inject((row) => {
    delete row.owner;
  }, untrusted);
  await inject((row) => {
    Object.assign(row.dispatch!, { schema: 'freezeci.dispatch/2' });
  }, untrusted);
  await ticket.withdraw();
  expect((await native.read(operation)).status.state).toBe('abandoned');
  expect(await audit()).toEqual(before);
});

// Inject faults into the disposable ledger only. Observe the
// real plan behind a queued ticket, retain its exact claim and model process
// loss at specific receipt boundaries. The installed pin remains independent.
async function interrupted(writer: 'running' | 'absent' = 'absent') {
  const c = await create();
  const { store, native, pin, pick } = c;
  const observe = vi.spyOn(consent, 'propose');
  const prepare = async () => {
    try {
      const ticket = await native.prepare(pin);
      expect(observe.mock.calls.length).toBe(1);
      const result = observe.mock.results[0]!;
      if (result.type !== 'return') throw Error('proposal failed');
      const review = await result.value;
      return { ticket, review };
    } finally {
      observe.mockRestore();
    }
  };
  const { ticket, review } = await prepare();
  await ticket.withdraw();
  expect(await native.list()).toEqual([]);
  const operation = ticket.request.operation;
  const entered = await ticket.claim(true, () => {});
  expect(entered.state).toBe('queued');
  const approve = await consent.claimFor(
    review,
    async (v) =>
      v.details.action === 'pin' &&
      v.details.target === pick.capture &&
      v.request === operation &&
      v.digest === review.digest,
    new AbortController().signal,
  );
  const claim = approve();
  const change = (edit: (row: Activity) => void) =>
    access(store, true, async (s) => {
      const row = get(s, operation);
      if (row?.kind !== 'operation' || !row.dispatch) throw Error('missing dispatch');
      expect(row.dispatch.claim).toBe(claim.nonce);
      expect(row.dispatch.native).toBe(claim.digest);
      edit(row);
      transaction(s.db, () => put(s, row));
    });
  await change((row) => {
    row.dispatch!.phase = 'started';
  });
  await access(store, true, async (s) => {
    expect(
      push(s, {
        schema: 'freezeci.progress/1',
        stream: operation,
        operation,
        stage: 'authorized',
        sequence: 1,
        elapsedMs: 1,
        terminal: false,
        result: null,
      }),
    ).toBe(false);
  });
  const running = await native.read(operation);
  expect(running.status).toMatchObject({
    state: 'started',
    recoverable: false,
    receipt: null,
    cancellable: false,
    sequence: 1,
  });
  if (writer === 'absent')
    await change((row) => {
      row.dispatch!.birth = '0'.repeat(64);
    });
  const event = (entry: Parameters<typeof append>[1]) =>
    access(store, true, async (s) => {
      append(s, entry);
      update(s.root, s.state);
    });
  const recover = () =>
    native.prepare({ ...pin, action: 'reconcile', subject: operation, sequence: 1 });
  return { ...c, claim, event, ticket, operation, change, recover };
}
it('Q6 holds uncertain starts through an open claim and reconciles only its authenticated commit or abort without repeating the effect', async () => {
  for (const decision of ['finish', 'abort'] as const) {
    const { native, event, claim, operation, recover, ticket, audit, store, pin } =
      await interrupted();
    await event({ type: 'claim', claim });
    const blocked = await audit();
    expect(blocked).toMatchObject({ claims: 1, pins: 0 });
    expect((await native.read(operation)).status).toMatchObject({
      state: 'uncertain',
      receipt: null,
      recoverable: false,
    });
    await expect(recover()).rejects.toMatchObject({ reason: 'conflict' });
    expect(await audit()).toEqual(blocked);
    await event({ type: decision, nonce: claim.nonce });
    const before = await audit();
    const ok = decision === 'finish';
    expect(before).toMatchObject({ claims: 1, pins: Number(ok) });
    const uncertain = await native.read(operation);
    expect(uncertain.status).toMatchObject({
      state: 'uncertain',
      receipt: null,
      recoverable: true,
    });
    expect(uncertain.events.map((e) => e.stage)).toEqual(['authorized']);
    expect((await native.check()).reason).toBe('hold');
    const repair = await recover();
    expect(repair.challenge.subject).toMatchObject({
      id: operation,
      phase: 'started',
      sequence: 1,
      disposition: ok ? 'committed' : 'absent',
    });
    const guard = vi.fn();
    const result = await repair.claim(true, guard);
    expect(guard).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ action: 'reconcile', state: 'complete', subject: operation });
    const read = await native.read(operation);
    expect(read.status).toMatchObject({
      state: ok ? 'complete' : 'abandoned',
      receipt: { id: operation, result: ok ? 'complete' : 'cancelled', exit: ok ? 0 : 130 },
      recoverable: false,
      cancellable: false,
    });
    expect(read.events.map((e) => e.stage)).toEqual(['authorized', 'finished']);
    expect((await events(store, operation)).result?.data).toMatchObject({ recovered: true });
    expect(await native.lookup(ticket.request, pin.session)).toEqual(read.status);
    await expect(repair.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    await expect(recover()).rejects.toMatchObject({ reason: 'conflict' });
    expect((await native.check()).reason).toBe(ok ? 'pinned' : 'ready');
    expect(await audit()).toEqual(before);
    expect(guard).toHaveBeenCalledOnce();
  }
});

it('Q4 blocks signed claims with a crossed action, digest, operation, owner, target or project before repairing an absent writer', async () => {
  for (const field of [
    'action',
    'digest',
    'requestId',
    'principal',
    'target',
    'projectId',
  ] as const) {
    const { claim, event, audit, native, operation, recover, ticket, pin } = await interrupted();
    if (field === 'action') claim.action = 'unpin';
    else if (field === 'digest') claim.digest = 'f'.repeat(64);
    else claim.request[field] = randomUUID();
    await event({ type: 'claim', claim });
    const before = await audit();
    for (const query of [
      native.list,
      native.check,
      () => native.read(operation),
      () => native.lookup(ticket.request, pin.session),
      recover,
    ]) {
      await expect(query(), field).rejects.toMatchObject({ reason: 'untrusted' });
    }
    expect(before).toMatchObject({ claims: 1, pins: 0 });
    expect(await audit()).toEqual(before);
  }
});

it('Q4 rejects each changed queue binding before the native start guard and preserves the signed queue', async () => {
  const { native, store, pin, before, audit } = await create();
  const ticket = await native.prepare(pin);
  const id = ticket.request.operation;
  const expected = await ticket.claim(true, () => {});
  const queued = await access(store, false, async (s) => get(s, id));
  if (queued?.kind !== 'operation' || !queued.dispatch) throw Error('queue');
  const write = (row: Activity) =>
    access(store, true, async (s) => transaction(s.db, () => put(s, row)));
  const guard = vi.fn(() => {
    throw Error('stop before effect');
  });
  for (const field of [
    'binding',
    'scope',
    'actor',
    'session',
    'digest',
    'command',
    'cancel',
    'envelopeDigest',
  ] as const) {
    const row = structuredClone(queued);
    if (field === 'command') row.command = 'unpin';
    else if (field === 'cancel') row.cancel = true;
    else if (field === 'envelopeDigest') row.digest = '1'.repeat(64);
    else row.dispatch![field] = field === 'session' ? randomUUID() : '0'.repeat(64);
    await write(row);
    await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard.mock.calls.length).toBe(0);
    const retained = await access(store, false, async (s) => get(s, id));
    expect(retained).toEqual(row);
    expect(await audit()).toEqual(before);
    await write(queued);
    expect(await native.lookup(ticket.request, pin.session)).toEqual(expected);
  }
  await expect(ticket.start(guard)).rejects.toThrow(/^stop before effect$/);
  expect(guard).toHaveBeenCalledOnce();
  expect((await native.read(id)).status).toEqual(expected);
  await ticket.withdraw();
  expect((await native.read(id)).status).toMatchObject({
    state: 'abandoned',
    receipt: { result: 'cancelled' },
  });
  expect(await audit()).toEqual(before);
});
it('Q4 refuses changed stream, operation and stage on authenticated activity rows without publishing the invalid event', async () => {
  const { store, native, before, audit, operation: id } = await interrupted();
  const original = await native.read(id);
  const row = await access(store, false, async (s) => get(s, id));
  if (
    row?.kind !== 'operation' ||
    !row.dispatch ||
    row.events.length !== 1 ||
    row.events[0]!.stage !== 'authorized' ||
    row.result
  )
    throw Error('start missing');
  const write = (next: Activity) =>
    access(store, true, async (s) => transaction(s.db, () => put(s, next)));
  for (const patch of [
    { stream: randomUUID() },
    { operation: randomUUID() },
    { stage: 'planning' },
  ]) {
    const damaged = structuredClone(row);
    Object.assign(damaged.events[0]!, patch);
    await write(damaged);
    try {
      await expect(native.read(id)).rejects.toMatchObject({ reason: 'untrusted' });
    } finally {
      await write(row);
    }
    expect(await native.read(id)).toEqual(original);
  }
  expect(await audit()).toEqual(before);
});
it('discloses only progress stages appropriate to the signed command and never the native result', async () => {
  const { native, store, before, audit, operation } = await interrupted('running');
  const original = await access(store, false, async (s) => get(s, operation));
  if (original?.kind !== 'operation' || !original.dispatch) throw Error('Missing operation');
  const write = (item: Activity) =>
    access(store, true, async (s) => transaction(s.db, () => put(s, item)));
  const stages: [
    records.Dispatch['action'],
    Activity['events'][number]['stage'][],
    Activity['events'][number]['stage'],
  ][] = [
    ['exchange export', ['encrypt', 'commit'], 'editing'],
    ['env stop', ['readiness', 'stop', 'safe-stop'], 'encrypt'],
    ['rerun', ['browser', 'rerun'], 'witness'],
    ['app preview', ['browser'], 'rerun'],
    ['db edit', ['editing', 'witness'], 'browser'],
    ['facts', ['authentication', 'decryption'], 'commit'],
  ];
  try {
    for (const [action, valid, disallowed] of stages) {
      const record = structuredClone(original);
      record.command = action === 'facts' ? 'db rows' : action;
      Object.assign(record.dispatch!, { action, claim: null, native: null });
      if (action === 'exchange export') record.dispatch!.exportBinding = sha('selected');
      const event = record.events[0]!;
      record.events = valid.map((stage, index) => ({ ...event, sequence: index + 1, stage }));
      await write(record);
      const current = await native.read(operation);
      expect(current.status).toMatchObject({ action, receipt: null, cancellable: false });
      expect(current.events).toEqual(
        valid.map((stage, index) => ({
          stage,
          sequence: index + 1,
          terminal: false,
          elapsedMs: event.elapsedMs,
        })),
      );
      record.events[0]!.stage = disallowed;
      await write(record);
      await expect(native.read(operation)).rejects.toMatchObject({ reason: 'untrusted' });
    }
  } finally {
    await write(original);
  }
  expect((await native.read(operation)).events[0]?.stage).toBe('authorized');
  expect(await audit()).toEqual(before);
});

it('Q4 rechecks signed state at the final pin boundary and refuses ordinary cancellation of a dispatched operation', async () => {
  const { store, native, pin, before, audit } = await create();
  const ticket = await native.prepare(pin);
  const id = ticket.request.operation;
  const queued = await ticket.claim(true, () => {});
  const decide = vi.fn(async () => true);
  await expect(
    control(store, 'cancel', id, decide, new AbortController().signal),
  ).rejects.toMatchObject({ reason: 'denied' });
  expect(decide.mock.calls.length).toBe(0);
  // Retain the real effect fence from a rolled-back start. Exercise it in
  // isolation, never entering the mutation or granting a new pin.
  const spy = vi.spyOn(records, 'start');
  const permit = await (async () => {
    try {
      await expect(
        ticket.start(() => {
          throw Error('abort start');
        }),
      ).rejects.toThrow(/^abort start$/);
      expect(spy.mock.calls.length).toBe(1);
      return spy.mock.calls[0]![3]!;
    } finally {
      spy.mockRestore();
    }
  })();
  expect((await native.read(id)).status).toEqual(queued);
  await access(store, true, async (s) => {
    const initial = get(s, id);
    if (initial?.kind !== 'operation' || !initial.dispatch) throw Error('queue missing');
    const write = (item: Activity) => transaction(s.db, () => put(s, item));
    const check = () => permit.effect(s);
    expect(check).toThrow(/^conflict$/);
    const started = structuredClone(initial);
    started.dispatch!.phase = 'started';
    try {
      write(started);
      expect(check()).toBeUndefined();
      for (const patch of [
        { scope: randomUUID() },
        { command: 'restore' },
        { digest: sha('another envelope') },
        ...[
          { action: 'cancel' },
          { claim: randomUUID() },
          { native: sha('different pin') },
          { binding: sha('different approval') },
        ].map((fields) => ({ dispatch: { ...started.dispatch!, ...fields } })),
      ]) {
        const crossed = Object.assign(structuredClone(started), patch);
        write(crossed);
        expect(check).toThrow(/^denied$/);
        expect(get(s, id)).toEqual(crossed);
        write(started);
      }
      expect(check()).toBeUndefined();
      for (const field of ['cancel', 'session', 'digest'] as const) {
        const row = structuredClone(started);
        if (field === 'cancel') row.cancel = true;
        else row.dispatch![field] = field === 'session' ? randomUUID() : '0'.repeat(64);
        write(row);
        expect(check, field).toThrow(/^conflict$/);
        expect(get(s, id)).toEqual(row);
        write(started);
        expect(check()).toBeUndefined();
      }
      const clock = vi.spyOn(Date, 'now');
      try {
        for (const time of [started.dispatch!.instant - 1, ticket.challenge.expires]) {
          clock.mockReturnValue(time);
          expect(check).toThrow(/^conflict$/);
        }
      } finally {
        clock.mockRestore();
      }
      expect(check()).toBeUndefined();
    } finally {
      write(initial);
    }
  });
  expect(await audit()).toEqual(before);
  expect((await native.read(id)).status).toEqual(queued);
  await ticket.withdraw();
  expect((await native.read(id)).status.state).toBe('abandoned');
  expect(await audit()).toEqual(before);
});
it('Q6 withholds pin success without a native commit and distinguishes a failed receipt from an uncertain writer', async () => {
  for (const state of ['absent', 'claimed', 'aborted', 'committed'] as const) {
    const { native, operation: id, claim, event, change, store, audit } = await interrupted();
    if (state !== 'absent') await event({ type: 'claim', claim });
    if (state === 'aborted') await event({ type: 'abort', nonce: claim.nonce });
    if (state === 'committed') await event({ type: 'finish', nonce: claim.nonce });
    const before = await audit();
    const original = await access(store, false, async (s) => get(s, id));
    if (original?.kind !== 'operation') throw Error('missing start');
    const baseline = await native.read(id);
    for (const status of ['complete', 'conflict', 'cancelled'] as const) {
      const ok = status === 'complete';
      const result = ok
        ? success('pin', id, {}, 'complete')
        : failure('pin', id, new PackagedError(status), true);
      expect(result.status).toBe(status);
      await change((row) => {
        row.dispatch!.phase = 'settled';
        row.result = result;
        row.events.push({
          schema: 'freezeci.progress/1',
          operation: id,
          stream: id,
          sequence: 2,
          elapsedMs: 2,
          stage: 'finished',
          terminal: true,
          result,
        });
      });
      try {
        const read = await native.read(id);
        const held = ok ? state !== 'committed' : state === 'claimed' || state === 'committed';
        expect(read.events.map((e) => e.stage)).toEqual(
          held ? ['authorized'] : ['authorized', 'finished'],
        );
        const expected = held
          ? { state: 'uncertain', receipt: null, cancellable: false, recoverable: false }
          : ok
            ? { state: 'complete', receipt: { id, result: 'complete', reason: 'none', exit: 0 } }
            : {
                state: status === 'cancelled' ? 'cancelled' : 'failed',
                receipt: {
                  id,
                  result: status === 'cancelled' ? 'cancelled' : 'failed',
                  reason: status,
                  exit: status === 'cancelled' ? 130 : 6,
                },
              };
        expect(read.status).toMatchObject(expected);
        expect((await native.list()).find((v) => v.operation === id)).toMatchObject(expected);
        expect(await audit()).toEqual(before);
      } finally {
        await change((row) => Object.assign(row, original));
      }
      expect(await native.read(id)).toEqual(baseline);
    }
  }
});
it('Q4 discards the dispatch view if its vault identity, head or key ring drifts while checking metadata', async () => {
  const { store, pick, native, open, audit, before } = await create();
  await expect(
    openDispatch(store, { ...pick, project: 'foreign' as typeof pick.project }, outcome),
  ).rejects.toMatchObject({ reason: 'denied' });
  const verify = Evidence.verifyCapture;
  for (const fault of ['library', 'head', 'epoch']) {
    // Only the read session changes. A new authenticated read must be clean.
    const inspect = vi.spyOn(Evidence, 'verifyCapture').mockImplementationOnce(async (s, c) => {
      const doc = await verify(s, c);
      if (fault === 'library') Object.assign(s, { id: randomUUID() });
      if (fault === 'head')
        s.state.hash = (s.state.hash.startsWith('0') ? '1' : '0') + s.state.hash.slice(1);
      if (fault === 'epoch') s.ring.epoch++;
      return doc;
    });
    try {
      await expect(open()).rejects.toMatchObject({ reason: 'conflict' });
      expect(inspect.mock.calls.length).toBe(1);
    } finally {
      inspect.mockRestore();
    }
    expect(await audit()).toEqual(before);
    expect(await native.list()).toEqual([]);
    expect((await (await open()).check()).reason).toBe('ready');
  }
});
it('Q5 checks the clock and queue identity again after planning, before cancellation and at withdrawal', async () => {
  const { native, pin, audit, before, store } = await create();
  const guard = vi.fn();
  vi.useFakeTimers({ toFake: ['Date'] });
  const instant = Date.now();
  const waiting = await native.prepare(pin);
  vi.setSystemTime(instant - 1);
  await expect(waiting.claim(true, guard)).rejects.toMatchObject({ reason: 'expired' });
  expect(guard.mock.calls.length).toBe(0);
  vi.setSystemTime(instant);
  expect(await native.list()).toEqual([]);
  const ticket = await native.prepare(pin);
  const queued = await ticket.claim(true, guard);
  const subject = ticket.request.operation;
  const cancel = await native.prepare({ ...pin, action: 'cancel', subject });
  const row = await access(store, false, async (s) => get(s, subject));
  if (row?.kind !== 'operation' || !row.dispatch) throw Error('missing row');
  const write = (v: Activity) =>
    access(store, true, async (s) => transaction(s.db, () => put(s, v)));
  await write({ ...row, expires: row.expires - 1 });
  try {
    await expect(cancel.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard.mock.calls.length).toBe(1);
    expect(await native.list()).toEqual([queued]);
  } finally {
    await write(row);
  }
  const crossed = { ...row, dispatch: { ...row.dispatch, digest: '0'.repeat(64) } };
  await write(crossed);
  try {
    await ticket.withdraw();
    expect(await access(store, false, async (s) => get(s, subject))).toEqual(crossed);
  } finally {
    await write(row);
  }
  await expect(
    cancel.claim(true, () => {
      vi.setSystemTime(cancel.challenge.expires);
    }),
  ).rejects.toMatchObject({ reason: 'expired' });
  expect(await native.list()).toMatchObject([
    { operation: subject, state: 'uncertain', receipt: null, recoverable: true },
  ]);
  expect(await audit()).toEqual(before);
  await ticket.withdraw();
  expect((await native.read(subject)).status).toMatchObject({
    state: 'abandoned',
    receipt: { exit: 130 },
  });
  expect(await audit()).toEqual(before);
});
it('Q6 refuses an out-of-date recovery decision when an absent writer is followed by its committed claim', async () => {
  const { operation, native, recover, event, claim, audit } = await interrupted();
  const repair = await recover();
  expect(repair.challenge.subject).toMatchObject({ id: operation, disposition: 'absent' });
  await event({ type: 'claim', claim });
  await event({ type: 'finish', nonce: claim.nonce });
  const after = await audit();
  expect(after).toMatchObject({ pins: 1, claims: 1 });
  const guard = vi.fn();
  await expect(repair.claim(true, guard)).rejects.toMatchObject({ reason: 'expired' });
  expect(guard.mock.calls.length).toBe(0);
  expect(await native.list()).toMatchObject([{ operation, state: 'uncertain', recoverable: true }]);
  const fresh = await recover();
  expect(fresh.challenge.subject).toMatchObject({ id: operation, disposition: 'committed' });
  expect(await fresh.claim(true, guard)).toMatchObject({ state: 'complete', action: 'reconcile' });
  expect((await native.read(operation)).status).toMatchObject({
    state: 'complete',
    receipt: { exit: 0 },
  });
  expect(await audit()).toEqual(after);
  expect(guard.mock.calls.length).toBe(1);
});

it('Q5 rechecks the pin deadline before starting and after measuring available space', async () => {
  const { native, store, pin, pick, audit, before } = await create();
  const ticket = await native.prepare(pin);
  const queued = await ticket.claim(true, () => {});
  const id = ticket.request.operation;
  const guard = vi.fn(() => {
    throw Error('hold for review');
  });
  const start = vi.spyOn(records, 'start');
  const permit = await (async () => {
    try {
      await expect(ticket.start(guard)).rejects.toThrow(/^hold for review$/);
      expect(start.mock.calls.length).toBe(1);
      return start.mock.calls[0]![3]!;
    } finally {
      start.mockRestore();
    }
  })();
  guard.mockClear();
  await access(store, true, async (s) => {
    const initial = get(s, id);
    if (initial?.kind !== 'operation' || !initial.dispatch) throw Error('queue missing');
    const early = initial.dispatch.instant - 1;
    const late = ticket.challenge.expires;
    const begin = () => permit.start(s, initial);
    const clock = vi.spyOn(Date, 'now');
    try {
      for (const boundary of [early, late]) {
        clock.mockReturnValue(boundary);
        expect(begin).toThrow(/^conflict$/);
      }
    } finally {
      clock.mockRestore();
    }
    s.state.pins.add(pick.capture);
    try {
      expect(begin).toThrow(/^conflict$/);
    } finally {
      s.state.pins.delete(pick.capture);
    }
    expect(guard).not.toHaveBeenCalled();
    expect(get(s, id)).toEqual(initial);
    const write = (item: Activity) => transaction(s.db, () => put(s, item));
    const running = structuredClone(initial);
    running.dispatch!.phase = 'started';
    write(running);
    try {
      const effect = () => permit.effect(s);
      const capacity = records.capacity;
      for (const boundary of [early, late]) {
        const now = vi.spyOn(Date, 'now');
        const space = vi.spyOn(records, 'capacity').mockImplementationOnce((...args) => {
          const measured = capacity(...args);
          now.mockReturnValue(boundary);
          return measured;
        });
        try {
          expect(effect).toThrow(/^expired$/);
          expect(space.mock.calls.length).toBe(1);
        } finally {
          space.mockRestore();
          now.mockRestore();
        }
        expect(get(s, id)).toEqual(running);
      }
      expect(effect()).toBeUndefined();
    } finally {
      write(initial);
    }
  });
  expect(await audit()).toEqual(before);
  expect((await native.read(id)).status).toEqual(queued);
  await ticket.withdraw();
  expect((await native.read(id)).status.state).toBe('abandoned');
  expect(await audit()).toEqual(before);
});

it('E0 authenticates durable actor-specific display bytes and fences concurrent updates without evidence writes', async () => {
  const { store, native, audit, open, before } = await create();
  const { revision } = await native.check();
  const path = join(store.home, 'presentation.v1');
  const yes = () => true;
  const get = () => native.preferences(revision, yes);
  const prefs = await get();
  expect(prefs.source).toBe('defaults');
  expect(existsSync(path)).toBe(false);
  const draft = {
    revision: prefs.revision,
    values: { ...prefs.values, theme: 'Frost' as const, text: '112.5' as const },
  };
  const other = await open();
  const both = await Promise.allSettled([
    native.preferences(revision, yes, draft),
    other.preferences(revision, yes, draft),
  ]);
  expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(both.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { reason: 'conflict' },
  });
  const saved = await get();
  expect(saved).toMatchObject({ source: 'saved', values: draft.values });
  expect(await (await open()).preferences(revision, yes)).toEqual(saved);
  const original = readRecord(path);
  const second = await create();
  writeRecord(join(second.store.home, 'presentation.v1'), original, { mode: 0o600 });
  await expect(second.native.preferences(second.before.head, yes)).rejects.toMatchObject({
    reason: 'corrupt',
  });
  const next = { revision: saved.revision, values: prefs.values };
  const capacity = vi.spyOn(space, 'free').mockReturnValue(0);
  try {
    await expect(native.preferences(revision, yes, next)).rejects.toMatchObject({
      reason: 'reserve',
    });
    expect(readRecord(path)).toEqual(original);
  } finally {
    capacity.mockRestore();
  }
  const read = space.bytes;
  let corrupted = false;
  const stage = vi.spyOn(space, 'bytes').mockImplementation((file, limit) => {
    const bytes = read(file, limit);
    if (!file.endsWith('.presentation-partial')) return bytes;
    corrupted = true;
    return bytes.subarray(1);
  });
  try {
    await expect(native.preferences(revision, yes, next)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(corrupted).toBe(true);
    expect(readRecord(path)).toEqual(original);
    expect(readdirSync(store.home).filter((n) => n.endsWith('.presentation-partial'))).toEqual([]);
  } finally {
    stage.mockRestore();
  }
  const lock = sql(join(store.home, 'gate.sqlite'), 'write');
  try {
    lock.exec('BEGIN EXCLUSIVE');
    await expect(native.preferences(revision, yes, next)).rejects.toMatchObject({ reason: 'busy' });
  } finally {
    lock.close();
  }
  await expect(native.preferences('a'.repeat(64), yes, next)).rejects.toMatchObject({
    reason: 'conflict',
  });
  let times = 0;
  await expect(native.preferences(revision, () => ++times < 2, next)).rejects.toMatchObject({
    reason: 'revoked',
  });
  expect(times).toBe(2);
  expect(readdirSync(store.home).filter((n) => n.endsWith('presentation-partial'))).toEqual([]);
  expect(readRecord(path)).toEqual(original);
  expect((await native.preferences(revision, yes, next)).values).toEqual(prefs.values);
  expect(await audit()).toEqual(before);
  const latest = readRecord(path);
  const invalid = sql(join(store.home, 'gate.sqlite'), 'write');
  try {
    invalid.exec('UPDATE gate SET id=2');
    await expect(get()).rejects.toMatchObject({ reason: 'catalog' });
    expect(readRecord(path)).toEqual(latest);
  } finally {
    invalid.exec('UPDATE gate SET id=1');
    invalid.close();
  }
});
it('E0 preserves damaged, linked and incompatible display records, never silently resetting a revision', async () => {
  const { store, native, before } = await create();
  const path = join(store.home, 'presentation.v1'),
    link = path + '.link';
  const get = () => native.preferences(before.head, () => true);
  const initial = await get();
  const save = () =>
    native.preferences(before.head, () => true, {
      values: initial.values,
      revision: initial.revision,
    });
  await save();
  const original = readRecord(path);
  for (const raw of [
    original.subarray(0, 59),
    Buffer.concat([original, Buffer.from(' ')]),
    Buffer.alloc(8193),
  ]) {
    writeRecord(path, raw);
    await expect(get()).rejects.toMatchObject({ reason: 'corrupt' });
    await expect(save()).rejects.toMatchObject({ reason: 'corrupt' });
    expect(readRecord(path)).toEqual(raw);
  }
  writeRecord(path, original);
  chmodSync(path, 0o644);
  await expect(get()).rejects.toMatchObject({ reason: 'unsafe' });
  chmodSync(path, 0o600);
  linkSync(path, link);
  await expect(save()).rejects.toMatchObject({ reason: 'unsafe' });
  unlinkRecord(path);
  symlinkSync(link, path);
  await expect(get()).rejects.toMatchObject({ reason: 'unsafe' });
  expect(readRecord(link)).toEqual(original);
});

it('E0 denies a second actor and preserves a correctly signed future schema in place', async () => {
  const { store } = await create();
  const path = join(store.home, 'presentation.v1');
  await ledger.projectSnapshot(store.home, store.provider, (s) => {
    const actor = 'a'.repeat(64),
      ok = () => true;
    const prior = presentation(s, actor, ok);
    const saved = presentation(s, actor, ok, { revision: prior.revision, values: prior.values });
    expect(() => presentation(s, 'b'.repeat(64), ok)).toThrow(
      expect.objectContaining({ reason: 'corrupt' }),
    );
    for (const future of [
      Buffer.from(JSON.stringify({ ...saved, schema: 'freezeci.presentation/2' })),
      Buffer.from(JSON.stringify({ ...saved, source: 'defaults' })),
      Buffer.from(JSON.stringify(saved) + ' '),
    ]) {
      const proof = signature(
        s.ring.ledger.private,
        Buffer.concat([Buffer.from('freezeci.presentation/1\0' + actor + '\0'), future]),
      );
      const record = Buffer.concat([Buffer.from(proof, 'hex'), future]);
      writeRecord(path, record);
      expect(() =>
        presentation(s, actor, ok, { revision: saved.revision, values: prior.values }),
      ).toThrow(expect.objectContaining({ reason: 'conflict' }));
      expect(readRecord(path)).toEqual(record);
    }
  });
});

it('E0 observes whole records across abrupt termination on either side of publication', () => {
  for (const cut of ['before', 'after']) {
    const dir = mkdtempSync(join(tmpdir(), 'm182-boundary-'));
    dirs.push(dir);
    const home = join(dir, 'vault');
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
 import {initialize} from './packages/storage-local/dist/index.js';
 import {presentation} from './packages/storage-local/dist/developer/presentation.js';
 import {projectSnapshot} from './packages/storage-local/dist/ledger.js';
 import {writeSync} from 'node:fs';
 const [root,cut]=process.argv.slice(1);
 await initialize({home:root,provider:'disposable'},async()=>true);
 await projectSnapshot(root,'disposable',s=>{
 const actor='a'.repeat(64),ok=()=>true;
 const prefs=presentation(s,actor,ok);
 const old=presentation(s,actor,ok,{revision:prefs.revision,values:prefs.values});
 let i=0;
 const stop=()=>{writeSync(1,cut);process.kill(process.pid,'SIGKILL')};
 const guard=()=>{if(++i===2&&cut==='before')stop()};
 presentation(s,actor,guard,{revision:old.revision,values:{...old.values,theme:'Frost'}});
 if(cut==='after'&&presentation(s,actor,ok).values.theme==='Frost')stop()
 })
 `,
        home,
        cut,
      ],
      { timeout: 10000, encoding: 'utf8' },
    );
    expect(child.signal).toBe('SIGKILL');
    expect(child.stdout).toBe(cut);
    const persisted = readRecord(join(home, 'presentation.v1'));
    const result = JSON.parse(persisted.subarray(64).toString());
    expect(result.values.theme).toBe(cut === 'before' ? 'System' : 'Frost');
    expect(readdirSync(home).filter((n) => n.endsWith('.presentation-partial'))).toHaveLength(
      cut === 'before' ? 1 : 0,
    );
  }
});

it('expands read scope only on terminal opt-in and fences in-flight revocation', async () => {
  const { native, store, pick, before, audit } = await create();
  expect(native.history).toBeUndefined();
  const required = {
    history: true,
    workingCopies: true,
    reviewDatabase: true,
    editDatabase: true,
    reviewApplication: true,
    reviewLogs: true,
    reviewRuns: true,
    reviewCheckpoints: true,
    manageCopies: true,
    reviewFacts: true,
    reviewRestore: true,
    storageSummary: true,
    machineSummary: true,
    organize: true,
  } as const;
  for (const key of Object.keys(required)) {
    // An untyped caller must not be able to activate a grant with a truthy string.
    const malformed = { ...pick, ...required, [key]: 'false' };
    await expect(openDispatch(store, malformed, outcome)).rejects.toMatchObject({
      reason: 'denied',
    });
  }
  for (const partial of [{ editDatabase: true }, { reviewLogs: true }] as const) {
    await expect(
      openDispatch(store, { ...pick, history: true, workingCopies: true, ...partial }, outcome),
    ).rejects.toMatchObject({ reason: 'denied' });
  }
  const scoped = await openDispatch(store, { ...pick, history: true }, outcome);
  const history = scoped.history!;
  expect(scoped.environments).toBeUndefined();
  expect(scoped.checkpoints).toBeUndefined();
  const enabled = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true },
    outcome,
  );
  const factsIntent = {
    session: randomUUID(),
    action: 'facts' as const,
    subject: null,
    sequence: 0,
    facts: { copy: randomUUID(), generation: 1, revision: 0 },
  };
  for (const action of ['restore-full', 'restore-database'] as const) {
    await expect(
      enabled.prepare({ session: randomUUID(), action, sequence: 0, subject: null }),
    ).rejects.toMatchObject({ reason: 'denied' });
  }
  await expect(enabled.prepare(factsIntent)).rejects.toMatchObject({ reason: 'denied' });
  // A restricted terminal must reject the request before it can disclose
  // whether the target exists. A fully enrolled one reaches the missing copy.
  const environment = factsIntent.facts;
  const base = { environment, session: randomUUID(), subject: null, sequence: 0 };
  const query = {
    ...base,
    action: 'db query' as const,
    database: {
      table: 'orders',
      fields: ['status'],
      direction: 'asc' as const,
      limit: 1,
      filter: null,
      offset: 0,
    },
  };
  const edit = {
    ...base,
    action: 'db edit' as const,
    edit: { kind: 'update' as const, before: 1, after: 2 },
  };
  const logs = { ...base, action: 'app logs' as const };
  const requests: Parameters<typeof enabled.prepare>[0][] = [
    query,
    edit,
    { ...base, action: 'db reconcile' },
    logs,
    { ...base, action: 'app preview' },
    { ...base, action: 'app replace', build: randomUUID() },
    { ...base, action: 'rerun', from: 'captured' },
    { ...base, action: 'finding list' },
    { ...base, action: 'env inspect' },
    { ...base, action: 'checkpoint create', checkpoint: { label: 'Before' } },
  ];
  const readOnly = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewDatabase: true, reviewApplication: true },
    outcome,
  );
  const full = await openDispatch(store, { ...pick, ...required }, outcome);
  try {
    for (const request of requests) {
      await expect(enabled.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
      await expect(full.prepare(request)).rejects.toMatchObject({ reason: 'unavailable' });
    }
    await expect(readOnly.prepare(query)).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(readOnly.prepare(edit)).rejects.toMatchObject({ reason: 'denied' });
    await expect(readOnly.prepare(logs)).rejects.toMatchObject({ reason: 'denied' });
    for (const change of [
      { copy: 'foreign' },
      { generation: 0 },
      { revision: -1 },
      { revision: 0.5 },
      { other: randomUUID() },
    ])
      await expect(
        full.prepare({ ...query, environment: { ...environment, ...change } }),
      ).rejects.toMatchObject({ reason: 'denied' });
    await expect(full.prepare({ ...edit, database: query.database })).rejects.toMatchObject({
      reason: 'denied',
    });
    await expect(full.prepare({ ...logs, edit: edit.edit })).rejects.toMatchObject({
      reason: 'denied',
    });
    expect(await full.list()).toEqual([]);
    expect(await audit()).toEqual(before);
  } finally {
    full.history!.close();
    readOnly.history!.close();
  }
  const study = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewFacts: true },
    outcome,
  );
  await expect(study.prepare(factsIntent)).rejects.toMatchObject({ reason: 'unavailable' });
  await expect(
    study.prepare({ ...factsIntent, facts: { ...factsIntent.facts, revision: -1 } }),
  ).rejects.toMatchObject({ reason: 'denied' });
  await expect(study.prepare({ ...factsIntent, action: 'pin' })).rejects.toMatchObject({
    reason: 'denied',
  });
  study.history!.close();
  const rev = (await enabled.check()).revision;
  expect(enabled.checkpoints).toBeUndefined();
  const copies = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewCheckpoints: true },
    outcome,
  );
  expect(await copies.checkpoints!(rev, () => true)).toEqual({
    items: [],
    more: false,
    compareRows: false,
  });
  await expect(copies.checkpoints!(rev, () => false)).rejects.toMatchObject({ reason: 'conflict' });
  const verify = {
    session: randomUUID(),
    action: 'checkpoint verify' as const,
    subject: null,
    sequence: 0,
    checkpoint: { id: randomUUID() },
  };
  await expect(enabled.prepare(verify)).rejects.toMatchObject({ reason: 'denied' });
  await expect(copies.prepare(verify)).rejects.toMatchObject({ reason: 'unavailable' });
  copies.history!.close();
  expect(await enabled.environments!(rev, () => true)).toEqual({
    items: [],
    more: false,
    checkpoints: false,
  });
  await expect(enabled.environments!('wrong', () => true)).rejects.toMatchObject({
    reason: 'conflict',
  });
  await expect(enabled.environments!(rev, () => false)).rejects.toMatchObject({
    reason: 'conflict',
  });
  enabled.history!.close();
  expect(await native.check(true)).not.toHaveProperty('observation');
  expect(await scoped.check(true)).not.toHaveProperty('observation');
  const chosen = await openDispatch(
    store,
    { ...pick, history: true, machineSummary: true },
    outcome,
  );
  expect(await chosen.check()).not.toHaveProperty('observation');
  expect((await chosen.check(true)).observation).toEqual({
    availableMiB: expect.any(Number),
    retained: 0,
    lastRunning: 0,
    attention: 0,
  });
  // Inject synthetic receipts into just this in-memory read. No writes or Docker.
  const scan = records.scan;
  const sample = vi.spyOn(records, 'scan').mockImplementationOnce((s) => {
    const project = projects.checkout.definition.projectId;
    for (const [index, phase] of (
      [
        'running',
        'attention',
        'stopped',
        'removed',
        'running',
        'running',
        'running',
        'running',
        'running',
      ] as const
    ).entries()) {
      const id = randomUUID();
      const capture = {
        id,
        signer: s.ring.signer.id,
        manifest: input.manifest,
        fixture: index === 4,
        project: index === 5 ? randomUUID() : project,
      };
      s.state.captures.set(id, capture as Parameters<typeof s.state.captures.set>[1]);
      if (index === 6) s.state.dead.add(id);
      const work = {
        capture: id,
        manifest: index === 7 ? 'b'.repeat(64) : capture.manifest,
        phase,
        ...(index === 8 ? { slot: 'candidate' } : {}),
      };
      s.state.work.set(id, work as Parameters<typeof s.state.work.set>[1]);
    }
    return scan(s);
  });
  try {
    expect((await chosen.check(true)).observation).toMatchObject({
      retained: 3,
      lastRunning: 1,
      attention: 1,
    });
  } finally {
    sample.mockRestore();
  }
  const quota = vi.spyOn(space, 'free').mockImplementationOnce(() => {
    throw Error('unavailable');
  });
  try {
    expect((await chosen.check(true)).observation?.availableMiB).toBeNull();
  } finally {
    quota.mockRestore();
    chosen.history?.close();
  }
  const search = {
    session: randomUUID(),
    epoch: 'e'.repeat(64),
    limit: 25,
    terms: {},
    cursor: null,
    valid: () => true,
  };
  const result = await history.search(search);
  expect(result).toMatchObject({ items: [], next: null, revision: before.head });
  const readers = Array.from({ length: 3 }, () => randomUUID());
  for (const session of readers) await history.search({ ...search, session });
  const extra = { ...search, session: randomUUID() };
  await expect(history.search(extra)).rejects.toMatchObject({ reason: 'quota' });
  for (const session of readers) history.revoke(session);
  await expect(history.search(extra)).resolves.toMatchObject({ items: [] });
  await expect(
    history.search({ ...extra, collection: { name: 'Private', revision: sha('revision') } }),
  ).rejects.toMatchObject({ reason: 'unavailable' });
  await expect(history.search({ ...search, connected: () => false })).rejects.toMatchObject({
    reason: 'conflict',
  });
  await expect(history.search(search)).resolves.toMatchObject({ items: [] });
  const pending = history.search(search);
  history.revoke(search.session);
  await expect(pending).rejects.toMatchObject({ reason: 'revoked' });
  await expect(history.search({ ...search, valid: () => false })).rejects.toMatchObject({
    reason: 'revoked',
  });
  history.close();
  await expect(history.search(search)).rejects.toMatchObject({ reason: 'revoked' });
  expect(await audit()).toEqual(before);
});

it('requires project consent, exact review and one atomic encrypted receipt per change', async () => {
  const { pick, store, native, audit, before } = await create();
  const open = () => openDispatch(store, { ...pick, history: true, organize: true }, outcome);
  const enabled = await open();
  const list = () => enabled.saved(before.head, () => true);
  const session = randomUUID(),
    name = 'Saved retry group';
  const initial = await list();
  const action = { session, action: 'organize' as const, subject: null, sequence: 0 };
  const input = {
    ...action,
    change: { kind: 'add' as const, name, revision: initial.revision, attempt: pick.capture },
  };
  await expect(native.saved(before.head, () => true)).rejects.toMatchObject({
    reason: 'unavailable',
  });
  await expect(native.prepare(input)).rejects.toMatchObject({ reason: 'denied' });
  const denied = await enabled.prepare(input);
  expect(denied.challenge.change).toEqual(input.change);
  expect((await denied.claim(false, idle)).state).toBe('denied');
  expect(await list()).toEqual(initial);
  const lost = await enabled.prepare(input);
  await expect(lost.claim(true, idle)).rejects.toThrow('No native execution');
  expect(await list()).toEqual(initial);
  const a = await enabled.prepare(input),
    b = await enabled.prepare(input);
  const accepted = await a.claim(true, () => {});
  expect(accepted.state).toBe('complete');
  expect(await enabled.lookup(a.request, session)).toEqual(accepted);
  await expect(a.claim(true, () => {})).rejects.toMatchObject({ reason: 'conflict' });
  const stale = await b.claim(true, () => {});
  expect(stale).toMatchObject({ state: 'expired', receipt: { reason: 'expired', exit: 6 } });
  await expect(enabled.lookup(b.request, session)).rejects.toMatchObject({ reason: 'conflict' });
  expect((await enabled.read(stale.operation)).status).toEqual(stale);
  const current = await (await open()).saved(before.head, () => true);
  expect(current.collections).toEqual([{ name, size: 1 }]);
  expect(current.revision).not.toBe(initial.revision);
  await expect(enabled.prepare(input)).rejects.toMatchObject({ reason: 'conflict' });
  await expect(
    enabled.prepare({
      ...action,
      change: { ...input.change, revision: current.revision },
    }),
  ).rejects.toMatchObject({ reason: 'conflict' });
  await expect(enabled.saved(initial.revision, () => true)).rejects.toMatchObject({
    reason: 'conflict',
  });
  let allowed = true;
  await expect(
    enabled.saved(before.head, () => {
      const now = allowed;
      allowed = false;
      return now;
    }),
  ).rejects.toMatchObject({ reason: 'revoked' });
  expect(await list()).toEqual(current);
  expect(JSON.stringify(await enabled.list())).not.toContain(name);
  await access(store, false, async (s) => {
    const receipt = get(s, accepted.operation);
    expect(JSON.stringify(receipt)).not.toContain(name);
    expect(receipt).toMatchObject({ dispatch: { delta: expect.any(String), phase: 'settled' } });
  });
  const remove = await enabled.prepare({
    ...action,
    change: { ...input.change, kind: 'remove', revision: current.revision },
  });
  await remove.claim(true, () => {});
  expect((await list()).collections).toEqual([]);
  const criteria = {
    term: 'retry',
    repository: null,
    branch: null,
    revision: null,
    run: null,
    pullRequest: null,
    test: null,
    trust: null,
    availability: null,
    completeness: null,
    status: null,
    pinned: null,
    retention: null,
    from: null,
    through: null,
  };
  const save = await enabled.prepare({
    ...action,
    change: { name, kind: 'save-view', revision: (await list()).revision, criteria },
  });
  await save.claim(true, () => {});
  const saved = await list();
  expect(saved.views).toEqual([{ name, criteria }]);
  // Exercise admission in an isolated projection. No quota probe is persisted.
  await access(store, false, async (s) => {
    const receipt = get(s, accepted.operation);
    if (receipt?.kind !== 'operation' || !receipt.owner || !receipt.dispatch)
      throw Error('missing organization context');
    const projected = organization(s, { actor: receipt.dispatch.actor, owner: receipt.owner });
    const { revision } = saved;
    expect(projected.list()).toEqual(saved);
    const key = { name, revision };
    const add = (attempt: string, label = name) =>
      projected.prepare({
        kind: 'add',
        name: label,
        revision,
        attempt,
      });
    expect(() => projected.members(key)).toThrow(/^conflict$/);
    const first = randomUUID();
    add(first);
    expect(() => projected.members({ ...key, revision: initial.revision })).toThrow(/^conflict$/);
    const members = projected.members(key);
    members.clear();
    expect(projected.members(key)).toEqual(new Set([first]));
    for (let i = 1; i < 50; i++) add(randomUUID());
    expect(() => add(randomUUID())).toThrow(/^quota$/);
    expect(() => projected.prepare({ ...key, kind: 'remove', attempt: randomUUID() })).toThrow(
      /^conflict$/,
    );
    projected.prepare({ ...key, kind: 'remove', attempt: first });
    expect(projected.members(key).size).toBe(49);
    add(first);
    for (let i = 1; i < 12; i++) {
      const label = 'Group ' + i;
      add(first, label);
      projected.prepare({ kind: 'save-view', name: label, revision, criteria });
    }
    expect(() => add(first, 'Extra group')).toThrow(/^quota$/);
    expect(() =>
      projected.prepare({ kind: 'save-view', name: 'Extra view', revision, criteria }),
    ).toThrow(/^quota$/);
    const full = projected.list();
    expect(full.views).toHaveLength(12);
    expect(full.collections).toHaveLength(12);
    expect(full.collections[0]).toEqual({ name, size: 50 });
  });
  expect(await list()).toEqual(saved);
  for (const change of [
    { name, kind: 'save-view', revision: saved.revision, criteria },
    {
      name: 'Invalid dates',
      kind: 'save-view',
      revision: saved.revision,
      criteria: { ...criteria, from: 3000, through: 2000 },
    },
    { name, kind: 'delete-collection', revision: saved.revision },
    { name: 'Other view', kind: 'delete-view', revision: saved.revision },
    { name, kind: 'remove', revision: saved.revision, attempt: pick.capture },
  ] as const) {
    await expect(enabled.prepare({ ...action, change })).rejects.toMatchObject({
      reason: 'conflict',
    });
  }
  // Model repeated and missing authenticated rows during a read. The actual
  // journal is untouched and remains usable on the next read.
  const scan = records.scan;
  for (const fault of [
    'duplicate',
    'gap',
    'wrong receipt',
    'missing delta',
    'missing result',
  ] as const) {
    const read = vi.spyOn(records, 'scan').mockImplementation(function* (s) {
      for (const row of scan(s)) {
        if (row.kind === 'operation' && row.id === accepted.operation) {
          if (fault === 'gap') continue;
          if (fault === 'duplicate') yield row;
          if (fault === 'wrong receipt' && row.result) row.result.requestId = randomUUID();
          if (fault === 'missing delta') delete row.dispatch!.delta;
          if (fault === 'missing result') row.result = null;
        }
        yield row;
      }
    });
    try {
      await expect(list()).rejects.toMatchObject({ reason: 'untrusted' });
    } finally {
      read.mockRestore();
    }
    expect(await list()).toEqual(saved);
  }
  const deletion = await enabled.prepare({
    ...action,
    change: { name, kind: 'delete-view', revision: saved.revision },
  });
  await deletion.claim(true, () => {});
  expect((await list()).views).toEqual([]);
  const regroup = await enabled.prepare({
    ...action,
    change: { ...input.change, revision: (await list()).revision },
  });
  expect((await regroup.claim(true, () => {})).state).toBe('complete');
  const drop = await enabled.prepare({
    ...action,
    change: { name, kind: 'delete-collection', revision: (await list()).revision },
  });
  expect((await drop.claim(true, () => {})).state).toBe('complete');
  expect((await list()).collections).toEqual([]);
  expect(await audit()).toEqual(before);
});

// Use a real interrupted activity, authenticated journal and claim. Model
// only the independent working-copy observation in memory. No database,
// restore or edit is run by a reconciliation.
// The importer owns the final receipt. A cancellation during import only
// sets a request bit after rechecking every observed destination field.
async function cancelImport(mode: 'database-only' | 'full') {
  const { native, store, pick, operation, pin, change, audit, before } =
    await interrupted('running');
  const dest = {
    copy: randomUUID(),
    generation: 1,
    mode,
    manifest: input.manifest,
    plan: sha(operation),
  };
  const action = mode === 'full' ? 'restore-full' : 'restore-database';
  await change((row) => {
    row.command = 'restore';
    row.events[0]!.stage = 'import';
    Object.assign(row.dispatch!, { action, destination: dest, claim: null, native: null });
  });
  const reviewer = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewRestore: true },
    outcome,
  );
  const request = { ...pin, action: 'cancel' as const, subject: operation, sequence: 1 };
  const original = records.get;
  let patch: object = {};
  const observe = vi.spyOn(records, 'get').mockImplementation((s, id) => {
    const observed = original(s, id);
    if (id === operation)
      s.state.work.set(dest.copy, {
        ...dest,
        operation,
        capture: pick.capture,
        intent: 'import',
        action: 'restore',
        result: null,
        ...patch,
      } as Parameters<typeof s.state.work.set>[1]);
    return observed;
  });
  try {
    const active = await reviewer.read(operation);
    expect(active.status).toMatchObject({
      action,
      state: 'started',
      sequence: 1,
      cancellable: true,
      receipt: null,
    });
    expect(active.events).toMatchObject([{ stage: 'import', terminal: false }]);
    await expect(native.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
    const stale = await reviewer.prepare(request);
    const guard = vi.fn();
    for (patch of [
      { copy: randomUUID() },
      { slot: randomUUID() },
      { operation: randomUUID() },
      { intent: 'receipt' },
      { result: 'complete' },
      { action: 'recover' },
      { mode: mode === 'full' ? 'database-only' : 'full' },
      { generation: 2 },
      { capture: randomUUID() },
      { plan: sha('different') },
      { manifest: sha('changed') },
    ]) {
      expect((await reviewer.read(operation)).status.cancellable).toBe(false);
      await expect(reviewer.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
    }
    await expect(stale.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard).not.toHaveBeenCalled();
    patch = {};
    const cancel = await reviewer.prepare(request);
    expect(cancel.challenge).toMatchObject({
      effect: 'cancel',
      subject: { id: operation, phase: 'started', restore: { ...dest, command: 'restore' } },
    });
    const receipt = await cancel.claim(true, guard);
    expect(receipt).toMatchObject({ state: 'complete', subject: operation, receipt: { exit: 0 } });
    expect(guard).toHaveBeenCalled();
    expect(await reviewer.read(operation)).toEqual({
      ...active,
      status: { ...active.status, cancellable: false },
    });
    await expect(reviewer.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
    await access(store, false, async (s) => {
      expect(get(s, operation)).toMatchObject({
        cancel: true,
        result: null,
        dispatch: { phase: 'started' },
      });
    });
    expect(await audit()).toEqual(before);
  } finally {
    observe.mockRestore();
    reviewer.history?.close();
  }
}
it('requests cancellation of the exact importing database without declaring rollback', async () =>
  cancelImport('database-only'));
it('does not mistake cancellation of a full restore for its final operation receipt', async () =>
  cancelImport('full'));

// Only host eligibility and the authenticated evidence view are synthetic.
// Generate the native plan, sign it, and persist cancellation through the real port.
async function restoreQueue(mode: 'full' | 'database-only') {
  const { pick, store, pin, native, audit, before } = await create();
  const port = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewRestore: true },
    outcome,
  );
  const full = mode === 'full';
  const action = full ? ('restore-full' as const) : ('restore-database' as const);
  const peakBytes = full ? 1073741824 : 536870912;
  const host = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('disposable host'));
  const check = vi.spyOn(eligibility, 'preflight').mockResolvedValue({
    doc: { policy: { project: pick.project }, attempt: { retry: 0 } },
    image: full ? 'sha256:' + sha('image') : '',
  } as eligibility.Evidence);
  const execute = vi.spyOn(engine, 'execute').mockRejectedValue(new Error('Unexpected restore'));
  try {
    const ticket = await port.prepare({ ...pin, action });
    expect(host).toHaveBeenCalledWith(true, peakBytes);
    expect(check).toHaveBeenCalledWith(expect.anything(), pick.capture, mode, peakBytes);
    expect(ticket.challenge).toMatchObject({
      recipient: 'new-local-working-copy',
      effect: action,
      resources: [pick.capture],
      restore: {
        mode,
        generation: 1,
        peakBytes,
        manifest: input.manifest,
        effect: 'persist-until-explicit-removal',
        storage: 'dedicated-plaintext-docker-volume',
        network: 'loopback-only-private-namespace',
        original: 'immutable',
        idleMinutes: 0,
        services: full ? ['postgres', 'application'] : ['postgres'],
        resources: { application: full ? { memoryBytes: 201326592 } : null },
      },
    });
    const guard = vi.fn();
    const queued = await ticket.claim(true, guard);
    expect(queued).toMatchObject({
      action,
      state: 'queued',
      sequence: 0,
      cancellable: true,
      receipt: null,
    });
    const request = { ...pin, action: 'cancel' as const, subject: queued.operation };
    await expect(native.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
    expect(await port.list()).toEqual([queued]);
    const cancel = await port.prepare(request);
    expect(cancel.challenge).toMatchObject({
      subject: {
        id: queued.operation,
        phase: 'queued',
        restore: {
          copy: ticket.challenge.restore!.copy,
          command: 'restore',
          generation: 1,
          manifest: input.manifest,
          mode,
        },
      },
    });
    const receipt = await cancel.claim(true, guard);
    expect(receipt).toMatchObject({
      state: 'complete',
      subject: queued.operation,
      receipt: { exit: 0 },
    });
    await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
    await ticket.withdraw();
    const { status } = await port.read(queued.operation);
    expect(status).toMatchObject({
      state: 'cancelled',
      cancellable: false,
      receipt: { exit: 130, reason: 'cancelled' },
    });
    expect(await port.list()).toEqual([receipt, status]);
    expect(execute).not.toHaveBeenCalled();
    expect(await audit()).toEqual(before);
  } finally {
    execute.mockRestore();
    check.mockRestore();
    host.mockRestore();
    port.history?.close();
  }
}
it('cancels the signed full restore before either service can start', async () =>
  restoreQueue('full'));
it('binds database-only cancellation to the reviewed destination without authorizing an app', async () =>
  restoreQueue('database-only'));

// Cross the native handoff boundary without touching a daemon. A changed
// machine must fail before the first event. A cancellation at execution must
// survive as a terminal receipt even if the tab subsequently withdraws.
async function restoreHandoff(changedHost: boolean) {
  const { store, pick, pin, audit, before } = await create();
  const port = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewRestore: true },
    {
      success: (id, data, command) => {
        if (command !== 'restore') throw Error('Unexpected action');
        return outcomeOf(command, id, data);
      },
      failure: idle,
    },
  );
  const host = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('reserved'));
  const check = vi.spyOn(eligibility, 'preflight').mockResolvedValue({
    doc: {
      profileDigest: sha('profile'),
      policy: { project: pick.project },
      attempt: { retry: 0 },
    },
    db: sha('database'),
    image: '',
    decrypt: 1,
  } as eligibility.Evidence);
  const execute = vi.spyOn(engine, 'execute').mockRejectedValue(new RestoreFault('cancelled'));
  try {
    const ticket = await port.prepare({ ...pin, action: 'restore-database' });
    const queued = await ticket.claim(true, () => {});
    const guard = vi.fn();
    if (changedHost) {
      host.mockResolvedValue(sha('different'));
      await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
      expect(guard).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect((await port.read(queued.operation)).events).toEqual([]);
    } else {
      await checkDispatchFences(store, ticket, 'restore-database');
      await ticket.start(guard);
      expect(guard).toHaveBeenCalled();
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0]![1]).toMatchObject({
        operation: queued.operation,
        capture: pick.capture,
        copy: ticket.challenge.restore!.copy,
        generation: 1,
        phase: 'creating',
        mode: 'database-only',
        manifest: input.manifest,
      });
      expect((await port.read(queued.operation)).events.map((e) => e.stage)).toEqual([
        'authorized',
        'finished',
      ]);
    }
    await ticket.withdraw();
    const settled = await port.read(queued.operation);
    expect(settled.status).toMatchObject({
      state: changedHost ? 'abandoned' : 'cancelled',
      cancellable: false,
      receipt: { id: queued.operation, result: 'cancelled', exit: 130 },
    });
    await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(execute).toHaveBeenCalledTimes(changedHost ? 0 : 1);
    expect(await port.read(queued.operation)).toEqual(settled);
    expect(await audit()).toEqual(before);
  } finally {
    execute.mockRestore();
    check.mockRestore();
    host.mockRestore();
    port.history?.close();
  }
}
it('requires the originally approved host before starting a queued restore', async () =>
  restoreHandoff(true));
it('records a cancelled engine handoff without starting it again on withdrawal', async () =>
  restoreHandoff(false));

it('refuses mismatched signed restore plans and limits preflight errors before creating a queue entry', async () => {
  const { store, pick, pin, audit, before } = await create();
  const port = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewRestore: true },
    outcome,
  );
  const propose = plans.proposeChange;
  const proposal = vi.spyOn(plans, 'proposeChange');
  const host = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('disposable host'));
  const check = vi.spyOn(eligibility, 'preflight').mockResolvedValue({
    doc: { policy: { project: pick.project }, attempt: { retry: 0 } },
    image: '',
  } as eligibility.Evidence);
  const request = { ...pin, action: 'restore-database' as const };
  try {
    for (const [reason, expected] of [
      ['capacity', 'reserve'],
      ['busy', 'busy'],
      ['authority', 'denied'],
      ['ownership', 'denied'],
      ['untrusted', 'denied'],
      ['revoked', 'denied'],
      ['image', 'unavailable'],
    ] as const) {
      proposal.mockRejectedValueOnce(new plans.Rejection(reason));
      await expect(port.prepare(request)).rejects.toMatchObject({ reason: expected });
    }
    for (const mismatch of ['operation', 'capture', 'mode', 'idle'] as const) {
      proposal.mockImplementationOnce((o, a, id) => {
        if (a.command !== 'restore') throw Error('unexpected command');
        return propose(
          o,
          {
            ...a,
            target: mismatch === 'capture' ? randomUUID() : a.target,
            mode: mismatch === 'mode' ? 'full' : a.mode,
            idleMinutes: mismatch === 'idle' ? 5 : a.idleMinutes,
          },
          mismatch === 'operation' ? randomUUID() : id,
        );
      });
      await expect(port.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
    }
    proposal.mockImplementationOnce((o, _, id) =>
      propose(
        o,
        { command: 'restore', target: pick.capture, mode: 'database-only', idleMinutes: 0 },
        id,
      ),
    );
    await expect(port.prepare(pin)).rejects.toMatchObject({ reason: 'denied' });
    expect(check).toHaveBeenCalledTimes(5);
    expect(await port.list()).toEqual([]);
    expect(await audit()).toEqual(before);
  } finally {
    proposal.mockRestore();
    check.mockRestore();
    host.mockRestore();
    port.history?.close();
  }
});

async function reconcileObserved(
  scenario: 'committed' | 'rolled-back' | 'retained' | 'removed' | 'stopped',
) {
  const { native, change, store, pick, operation, pin, audit, before, recover } =
    await interrupted();
  const copy = randomUUID();
  const edit = scenario === 'committed' || scenario === 'rolled-back';
  const action =
    scenario === 'committed'
      ? 'db edit'
      : scenario === 'rolled-back'
        ? 'db reconcile'
        : scenario === 'stopped'
          ? 'env stop'
          : 'restore-database';
  const generation = 1,
    revision = 3;
  const ticket = action === 'db edit' ? operation : randomUUID();
  const destination = {
    copy,
    generation,
    manifest: input.manifest,
    mode: 'database-only',
    plan: sha(operation),
  };
  await change((row) => {
    row.command = action === 'restore-database' ? 'restore' : action;
    Object.assign(row.dispatch!, {
      action,
      claim: null,
      native: null,
      ...(edit ? { mutation: { copy, generation, revision, ticket } } : { destination }),
    });
  });
  const work = {
    ...destination,
    operation: edit ? randomUUID() : operation,
    revision: edit ? revision : 0,
    capture: pick.capture,
    phase: scenario === 'removed' ? 'removed' : scenario === 'stopped' ? 'stopped' : 'running',
    action: scenario === 'stopped' ? 'stop' : 'restore',
    intent: edit ? 'mutation-' + scenario : 'receipt',
    edits: edit ? [{ id: ticket, revision, outcome: scenario, kind: 'update', at: 43 }] : [],
    sealed: true,
    dirty: edit,
    verified: scenario === 'retained',
    verifiedAt: edit || scenario === 'removed' ? null : 42,
    deleting: scenario === 'removed',
    volumeCleared: scenario === 'removed',
    result: scenario === 'removed' ? 'cancelled' : 'complete',
  };
  const granted = await openDispatch(
    store,
    {
      ...pick,
      history: true,
      workingCopies: true,
      reviewRestore: true,
      manageCopies: true,
      reviewDatabase: true,
      editDatabase: true,
    },
    outcome,
  );
  const getRecord = records.get;
  let observation: object | null = null;
  let substitute: { id: string; alter: (row: Activity) => void } | undefined;
  const snapshot = vi.spyOn(records, 'get').mockImplementation((s, id) => {
    const record = getRecord(s, id);
    if (record?.kind === 'operation' && substitute?.id === id) substitute.alter(record);
    if (id === operation && observation)
      s.state.work.set(copy, { ...work, ...observation } as Parameters<typeof s.state.work.set>[1]);
    return record;
  });
  const request = { ...pin, action: 'reconcile' as const, subject: operation, sequence: 1 };
  const read = async () => (await native.read(operation)).status;
  try {
    const refused = async () => {
      expect(await read()).toMatchObject({ state: 'uncertain', recoverable: false, receipt: null });
      await expect(granted.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
    };
    await refused();
    const conflicts: object[] = [
      { copy: randomUUID() },
      { generation: 2 },
      { capture: randomUUID() },
      { slot: randomUUID() },
      ...(edit
        ? [
            { revision: 4 },
            { pending: {} },
            { deleting: true },
            { phase: 'stopped' },
            { sealed: false },
            { detach: 'db' },
            { result: 'failed' },
            { edits: [] },
            { edits: [{ id: randomUUID(), revision, outcome: scenario }] },
            { edits: [{ id: ticket, revision: 2, outcome: scenario }] },
            { intent: 'mutation-unknown' },
          ]
        : [
            { manifest: sha('unrelated') },
            { mode: 'full' },
            { intent: 'import' },
            { plan: sha('other') },
            { action: 'duplicate' },
            ...(scenario === 'removed'
              ? [{ volumeCleared: false }, { result: 'complete' }]
              : scenario === 'stopped'
                ? [{ deleting: true }, { sealed: false }]
                : [
                    { dirty: true },
                    { verifiedAt: null },
                    { verified: false },
                    { sealed: false },
                    { pending: {} },
                    { deleting: true },
                    { detach: 'db' },
                  ]),
          ]),
    ];
    for (const patch of conflicts) {
      observation = patch;
      await refused();
    }
    observation = {};
    expect(await read()).toMatchObject({ state: 'uncertain', recoverable: true, receipt: null });
    await expect(recover()).rejects.toMatchObject({ reason: 'denied' });
    const stale = await granted.prepare(request);
    observation = { generation: 2 };
    const guard = vi.fn();
    await expect(stale.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard).not.toHaveBeenCalled();
    if (edit) {
      observation = {};
      const superseded = await granted.prepare(request);
      const opposite = scenario === 'committed' ? 'rolled-back' : 'committed';
      observation = {
        intent: 'mutation-' + opposite,
        edits: [{ ...work.edits[0]!, outcome: opposite }],
      };
      expect((await read()).recoverable).toBe(true);
      await expect(superseded.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
      expect(guard).not.toHaveBeenCalled();
    }
    expect(await native.list()).toHaveLength(1);
    observation = {};
    const current = await granted.prepare(request);
    const disposition = edit ? scenario + '-edit' : scenario === 'removed' ? 'removed' : 'restored';
    expect(current.challenge.subject?.disposition).toBe(disposition);
    const decision = await current.claim(true, () => {});
    expect(decision.state).toBe('complete');
    expect(decision.operation).not.toBe(operation);
    observation = null;
    if (scenario === 'committed' || scenario === 'removed') {
      // The original and the confirmation are different signed rows. Even a decoded
      // confirmation must agree with its own final event and the requested repair.
      const substitutions: ((row: Activity) => void)[] = [
        (r) => {
          r.command = 'operation cancel';
        },
        (r) => {
          r.dispatch!.action = 'pin';
        },
        (r) => {
          r.dispatch!.subject = randomUUID();
        },
        (r) => {
          r.dispatch!.phase = 'started';
        },
        (r) => {
          r.result = null;
        },
        (r) => {
          r.result!.command = 'pin';
        },
        (r) => {
          r.result!.status = 'degraded';
        },
        (r) => {
          r.result!.exit = 1;
        },
        (r) => {
          r.result!.requestId = randomUUID();
        },
        (r) => {
          r.events = [];
        },
        (r) => {
          r.events.at(-1)!.stage = 'authorized';
        },
        (r) => {
          r.events.at(-1)!.stream = randomUUID();
        },
        (r) => {
          r.events.at(-1)!.operation = randomUUID();
        },
        (r) => {
          r.events.at(-1)!.sequence++;
        },
        (r) => {
          r.events.at(-1)!.result = null;
        },
      ];
      for (const alter of substitutions) {
        substitute = { id: decision.operation, alter };
        await expect(read()).rejects.toMatchObject({ reason: 'untrusted' });
      }
      substitute = undefined;
    }
    expect(await read()).toMatchObject({
      state: 'reconciled-' + (scenario === 'stopped' ? 'retained' : scenario),
      recoverable: false,
      receipt: { id: decision.operation, result: 'complete', reason: 'none', exit: 0 },
    });
    await expect(granted.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
    expect(await native.list()).toHaveLength(2);
    expect(await audit()).toEqual(before);
  } finally {
    snapshot.mockRestore();
    granted.history?.close();
  }
}

it('reconciles only the observed transaction ticket and refuses changed edit receipts before signing', async () => {
  await reconcileObserved('committed');
  await reconcileObserved('rolled-back');
}, 20000);

it('requires the same restore plan and verified generation before acknowledging retention or removal', async () => {
  await reconcileObserved('retained');
  await reconcileObserved('removed');
  await reconcileObserved('stopped');
}, 30000);

async function repairedGeneration(lostReply: boolean) {
  const { native, store, pick, change, operation, audit, before } = await interrupted();
  const copy = randomUUID(),
    retry = randomUUID(),
    last = randomUUID();
  const dest = {
    copy,
    generation: 1,
    manifest: input.manifest,
    mode: 'database-only' as const,
    plan: sha(operation),
  };
  await change((row) => {
    row.command = 'restore';
    Object.assign(row.dispatch!, {
      action: 'restore-database',
      destination: dest,
      claim: null,
      native: null,
    });
  });
  await access(store, true, async (s) => {
    const original = get(s, operation);
    if (original?.kind !== 'operation' || !original.dispatch) throw Error('missing original');
    let previous = original;
    for (const id of [retry, last]) {
      const repair = structuredClone(original);
      repair.id = id;
      repair.command = 'env recover';
      repair.digest = sha(id);
      repair.events = [];
      repair.dispatch = {
        ...original.dispatch,
        action: 'env recover',
        plan: randomUUID(),
        submission: sha(randomUUID()),
        destination: { ...dest, plan: sha(id) },
        repairOf: {
          operation: previous.id,
          digest: previous.digest,
          plan: previous.dispatch!.destination!.plan,
        },
      };
      transaction(s.db, () => put(s, repair));
      if (id === last && !lostReply)
        push(s, {
          schema: 'freezeci.progress/1',
          stream: id,
          operation: id,
          sequence: 1,
          stage: 'finished',
          elapsedMs: 1,
          terminal: true,
          result: success('env recover', id, {}, 'complete'),
        });
      previous = repair;
    }
  });
  const scan = records.scan;
  const work = {
    ...dest,
    capture: pick.capture,
    intent: 'receipt',
    result: 'complete',
    operation: last,
    plan: sha(last),
    action: 'recover',
    phase: 'removed',
    volumeCleared: true,
    sealed: true,
    deleting: false,
  };
  const sample = vi.spyOn(records, 'scan').mockImplementation((s) => {
    s.state.work.set(copy, { ...work } as Parameters<typeof s.state.work.set>[1]);
    return scan(s);
  });
  try {
    const status = async () => (await native.list()).find((row) => row.operation === operation);
    if (lostReply) {
      // The last repair completed but did not write its terminal event.
      // Reconcile that operation first, then check the ancestor's disposition.
      expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
      const granted = await openDispatch(
        store,
        { ...pick, history: true, workingCopies: true, manageCopies: true, reviewRestore: true },
        outcome,
      );
      const originalGet = records.get;
      const observed = vi.spyOn(records, 'get').mockImplementation((s, id) => {
        if (id === last)
          s.state.work.set(copy, { ...work } as Parameters<typeof s.state.work.set>[1]);
        return originalGet(s, id);
      });
      try {
        const review = await granted.prepare({
          session: randomUUID(),
          action: 'reconcile',
          subject: last,
          sequence: 0,
        });
        expect(review.challenge.subject?.disposition).toBe('removed');
        const receipt = await review.claim(true, () => {});
        expect(receipt.state).toBe('complete');
        expect((await granted.read(last)).status).toMatchObject({
          state: 'reconciled-removed',
          receipt: { id: receipt.operation },
        });
        expect(await status()).toMatchObject({ state: 'uncertain', recoverable: true });
        work.phase = 'stopped';
        expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
        expect(await audit()).toEqual(before);
      } finally {
        observed.mockRestore();
        granted.history?.close();
      }
      return;
    }
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: true, receipt: null });
    work.phase = 'stopped';
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: true });
    work.sealed = false;
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
    work.sealed = true;
    work.deleting = true;
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
    work.deleting = false;
    work.phase = 'removed';
    work.generation++;
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
    work.generation--;
    work.plan = sha('foreign');
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
    work.plan = sha(last);
    work.volumeCleared = false;
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
    work.volumeCleared = true;
    for (const change of [
      { operation: randomUUID() },
      { action: 'restore' },
      { result: 'failed' },
    ]) {
      const saved = { ...work };
      Object.assign(work, change);
      expect(await status()).toMatchObject({ state: 'uncertain', recoverable: false });
      Object.assign(work, saved);
    }
    // Sign each inconsistent link in isolation. A valid signature cannot turn a
    // cycle, a crossed copy, or an unrelated action into a recovery witness.
    const middle = await access(store, false, async (s) => get(s, retry));
    if (middle?.kind !== 'operation' || !middle.dispatch?.repairOf) throw Error('missing repair');
    const replace = (record: Activity) =>
      access(store, true, async (s) => transaction(s.db, () => put(s, record)));
    for (const patch of [
      { digest: sha('unrelated') },
      { command: 'env stop' },
      { dispatch: { action: 'env stop' } },
      { missingDestination: true },
      { destination: { plan: sha('other plan') } },
      { destination: { copy: randomUUID() } },
      { destination: { mode: 'full' } },
      { destination: { manifest: sha('other manifest') } },
      { destination: { generation: 2 } },
      { dispatch: { repairOf: { operation: retry, digest: middle.digest, plan: sha(retry) } } },
    ]) {
      const crossed = structuredClone(middle);
      if (patch.digest) crossed.digest = patch.digest;
      if (patch.command) Object.assign(crossed, { command: patch.command });
      if (patch.dispatch) Object.assign(crossed.dispatch!, patch.dispatch);
      if (patch.missingDestination) delete crossed.dispatch!.destination;
      if (patch.destination) Object.assign(crossed.dispatch!.destination!, patch.destination);
      await replace(crossed);
      try {
        await expect(native.list()).rejects.toMatchObject({ reason: 'untrusted' });
      } finally {
        await replace(middle);
      }
    }
    expect(await status()).toMatchObject({ state: 'uncertain', recoverable: true });
    expect(await audit()).toEqual(before);
  } finally {
    sample.mockRestore();
  }
}
it('recognizes a repaired generation only through its matching signed recovery chain', async () =>
  repairedGeneration(false));
it('requires a separate reconciliation receipt when a repair loses its terminal response', async () =>
  repairedGeneration(true));

it('reserves cancellation, native repair and both reconciliation rows through a degraded restore', async () => {
  const { store, native, pin } = await create();
  const plan = await native.prepare(pin);
  const { operation } = await plan.claim(true, () => {});
  await access(store, true, async (s) => {
    const row = get(s, operation);
    if (row?.kind !== 'operation' || !row.dispatch) throw Error('missing reservation');
    const save = () => transaction(s.db, () => put(s, row));
    row.command = 'restore';
    row.dispatch.action = 'restore-full';
    row.dispatch.phase = 'started';
    row.dispatch.claim = null;
    row.dispatch.native = null;
    save();
    expect(records.capacity(s)).toEqual({ entries: 1, outstanding: 4 });
    expect(() => records.reserveRows(4092, 4, false)).toThrow('quota');
    expect(() => records.reserveRows(4091, 4, false)).not.toThrow();
    row.cancel = true;
    save();
    expect(records.capacity(s).outstanding).toBe(3);
    expect(() => records.reserveRows(4092, 3, false)).not.toThrow();
    const result = {
      ...failure('restore', operation, new Error('receipt loss'), true),
      status: 'degraded' as const,
    };
    push(s, {
      schema: 'freezeci.progress/1',
      stream: operation,
      operation,
      sequence: 1,
      stage: 'finished',
      elapsedMs: 1,
      terminal: true,
      result,
    });
    expect(records.capacity(s).outstanding).toBe(3);
    expect(() => records.reserveRows(4093, 3, false)).toThrow('quota');
  });
  expect((await native.read(operation)).status).toMatchObject({
    state: 'uncertain',
    receipt: null,
    recoverable: false,
  });
  expect((await native.check()).reason).toBe('hold');
});
it('keeps the last repair places for the exact pending edit or copy and both independent receipts', async () => {
  for (const action of ['db edit', 'env stop', 'restore-database'] as const) {
    const { store, operation, change } = await interrupted();
    const copy = randomUUID();
    const mutation = { copy, generation: 1, revision: 2, ticket: operation };
    const destination = {
      copy,
      generation: 1,
      mode: 'database-only' as const,
      manifest: input.manifest,
      plan: sha(operation),
    };
    const edit = action === 'db edit';
    await change((row) => {
      row.command = action === 'restore-database' ? 'restore' : action;
      row.cancel = action === 'restore-database';
      Object.assign(row.dispatch!, {
        action,
        claim: null,
        native: null,
        ...(edit ? { mutation } : { destination }),
      });
    });
    await access(store, true, async (s) => {
      const original = get(s, operation);
      if (original?.kind !== 'operation' || !original.dispatch) throw Error('missing hold');
      const held = records.capacity(s).outstanding;
      expect(held).toBe(3);
      expect(() => records.reserveRows(4094, held, false)).toThrow('quota');
      expect(() => records.reserveRows(4092, held, false)).not.toThrow();
      const id = randomUUID();
      const command = edit ? 'db reconcile' : 'env recover';
      const repair: Activity = {
        ...original,
        id,
        command,
        digest: sha(id),
        cancel: false,
        events: [],
        dispatch: {
          ...original.dispatch,
          action: command,
          phase: 'queued',
          plan: randomUUID(),
          submission: sha(id),
          ...(edit
            ? { mutation }
            : {
                destination: { ...destination, plan: sha(id) },
                repairOf: { operation, digest: original.digest, plan: destination.plan },
              }),
        },
      };
      const admit = (item: Activity) =>
        records.reserveRows(4093, records.capacity(s, undefined, item).outstanding, false);
      const crossed = structuredClone(repair);
      if (edit) crossed.dispatch!.mutation!.revision++;
      else crossed.dispatch!.repairOf!.digest = sha('different');
      expect(() => admit(crossed)).toThrow('quota');
      for (const phase of ['denied', 'expired', 'cancelled', 'abandoned'] as const) {
        const declined = structuredClone(repair);
        declined.dispatch!.phase = phase;
        expect(() => admit(declined)).toThrow('quota');
      }
      expect(() => admit(repair)).not.toThrow();
      transaction(s.db, () => put(s, repair));
      expect(records.capacity(s).outstanding).toBe(2);
      repair.dispatch!.phase = 'started';
      transaction(s.db, () => put(s, repair));
      push(s, {
        schema: 'freezeci.progress/1',
        stream: id,
        operation: id,
        sequence: 1,
        stage: 'finished',
        elapsedMs: 1,
        terminal: true,
        result: { ...failure(command, id, new Error('receipt loss'), true), status: 'degraded' },
      });
      const remaining = records.capacity(s).outstanding;
      expect(remaining).toBe(2);
      expect(() => records.reserveRows(4094, remaining, false)).toThrow('quota');
      expect(() => records.reserveRows(4094, remaining - 1, false)).not.toThrow();
      expect(() => records.reserveRows(4095, remaining - 2, false)).not.toThrow();
    });
  }
});
it('requires the original read grant to close an interrupted reader and never replays it', async () => {
  for (const action of [
    'facts',
    'db query',
    'app inspect',
    'app files',
    'app logs',
    'finding list',
    'checkpoint verify',
    'checkpoint compare',
  ] as const) {
    const { native, pin, operation, change, store, pick, audit, before } = await interrupted();
    await change((row) => {
      row.command = action === 'facts' ? 'db rows' : action;
      row.dispatch!.action = action;
      row.dispatch!.claim = null;
      row.dispatch!.native = null;
    });
    expect((await native.read(operation)).status).toMatchObject({
      state: 'uncertain',
      recoverable: true,
      receipt: null,
    });
    const follow = { ...pin, subject: operation, action: 'reconcile' as const, sequence: 1 };
    await expect(native.prepare(follow)).rejects.toMatchObject({ reason: 'denied' });
    const enabled = await openDispatch(
      store,
      {
        ...pick,
        history: true,
        workingCopies: true,
        reviewFacts: true,
        reviewDatabase: true,
        reviewApplication: true,
        reviewLogs: true,
        reviewRuns: true,
        reviewCheckpoints: true,
      },
      outcome,
    );
    try {
      const recovery = await enabled.prepare(follow);
      expect(recovery.challenge.subject?.disposition).toBe('absent');
      await recovery.claim(true, () => {});
      expect((await native.read(operation)).status).toMatchObject({
        state: 'abandoned',
        recoverable: false,
        receipt: { exit: 130, result: 'cancelled' },
      });
      expect((await native.check()).reason).toBe('ready');
      expect(await audit()).toEqual(before);
    } finally {
      enabled.history?.close();
    }
  }
});

it('keeps interrupted experiments and writers on hold without a durable outcome', async () => {
  for (const action of [
    'app preview',
    'app prepare',
    'app replace',
    'finding record',
    'rerun',
    'checkpoint create',
    'env reset',
  ] as const) {
    const { native, operation, change, audit, before } = await interrupted();
    await change((row) => {
      row.command = action;
      row.dispatch!.action = action;
      row.dispatch!.claim = null;
      row.dispatch!.native = null;
    });
    expect((await native.read(operation)).status).toMatchObject({
      state: 'uncertain',
      recoverable: false,
      receipt: null,
    });
    expect((await native.check()).reason).toBe('hold');
    expect(await audit()).toEqual(before);
  }
});

it('keeps a failed checkpoint switch on hold and requires its launch grant to cancel the queue', async () => {
  const { store, native, pin, pick } = await create();
  const plan = await native.prepare(pin);
  const { operation } = await plan.claim(true, () => {});
  await access(store, true, async (s) => {
    const item = get(s, operation);
    if (item?.kind !== 'operation' || !item.dispatch) throw Error('missing ticket');
    item.command = 'env reset';
    item.dispatch.action = 'env reset';
    item.dispatch.claim = null;
    item.dispatch.native = null;
    transaction(s.db, () => put(s, item));
  });
  const cancel = { ...pin, action: 'cancel' as const, subject: operation };
  await expect(native.prepare(cancel)).rejects.toMatchObject({ reason: 'denied' });
  const dashboard = await openDispatch(
    store,
    { ...pick, history: true, workingCopies: true, reviewCheckpoints: true },
    outcome,
  );
  const preview = await dashboard.prepare(cancel);
  expect(preview.challenge.subject?.checkpointAction).toBe('env reset');
  await access(store, true, async (s) => {
    const item = get(s, operation);
    if (item?.kind !== 'operation' || !item.dispatch) throw Error('missing ticket');
    item.dispatch.phase = 'started';
    transaction(s.db, () => put(s, item));
    push(s, {
      schema: 'freezeci.progress/1',
      stream: operation,
      operation,
      sequence: 1,
      stage: 'finished',
      elapsedMs: 2,
      terminal: true,
      result: {
        ...failure('env reset', operation, new Error('retirement interrupted'), true),
        status: 'degraded',
        data: { private: 'omitted' },
      },
    });
    expect(records.capacity(s).outstanding).toBe(1);
    const row = get(s, operation);
    expect(row?.kind === 'operation' && row.result?.data).toEqual({ redacted: true });
  });
  expect((await dashboard.read(operation)).status).toMatchObject({
    state: 'uncertain',
    recoverable: false,
    receipt: null,
  });
  expect((await dashboard.check()).reason).toBe('hold');
  await expect(preview.claim(true, () => {})).rejects.toMatchObject({ reason: 'conflict' });
  dashboard.history!.close();
});

function experiments(cleanPass: boolean): Note[] {
  return ['captured', 'clean', 'captured', 'clean'].map((from, i) => {
    const id = randomUUID(),
      pass = cleanPass && from === 'clean';
    return {
      id,
      kind: 'experiment',
      at: i,
      revision: 0,
      generation: 1,
      copy: 'copy',
      capture: 'capture',
      fields: {
        owner: id,
        sourceDirty: false,
        appChanged: false,
        mutableRevision: 0,
        profile: 'checkout',
        view: 'test',
        source: 'source',
        build: 'build',
        browser: 'pinned',
        initialEvidence: 'manifest',
        isolated: true,
        startedFrom: from,
        seed: from + '-digest',
        status: pass ? 'passed' : 'failed',
        classification: pass ? 'passed' : 'matching-failure',
        exit: { kind: 'exit', code: pass ? 0 : 1 },
        signature: {
          version: 1,
          test: 'test',
          baseline: 'main-text',
          observed: pass ? 'unknown' : 'main-text',
        },
      },
    };
  });
}
it('keeps seed assessments narrow and rejects unresolved comparisons', () => {
  const group = experiments;
  const score = (rows: Note[]) => seedContrast(rows, 'manifest');
  const rows = group(true);
  expect(score(rows)).toBe('supported');
  const link = { version: 1 as const, orderedRuns: rows.map((row) => row.id) };
  expect(matchesContrast(link, rows)).toBe(true);
  expect(matchesContrast(undefined, rows)).toBe(false);
  expect(matchesContrast(link, [rows[0]!, rows[2]!, rows[1]!, rows[3]!])).toBe(false);
  expect(
    matchesContrast(link, [rows[0]!, { ...rows[1]!, id: randomUUID() }, rows[2]!, rows[3]!]),
  ).toBe(false);
  expect(matchesContrast(link, rows.slice(0, 3))).toBe(false);
  expect(score(group(false))).toBe('contradicted');
  expect(score([])).toBeNull();
  expect(seedContrast(rows, '')).toBeNull();
  for (const patch of [
    { seed: null },
    { seed: 3 },
    { browser: '' },
    { source: null },
    { appChanged: null },
    { signature: null },
    { signature: { test: '' } },
  ]) {
    const changed = group(true);
    Object.assign(changed[0]!.fields, patch);
    expect(score(changed)).toBeNull();
  }
  for (const seed of [false, 42]) {
    const changed = group(true);
    changed[1]!.fields.seed = seed;
    expect(score(changed)).toBeNull();
  }
  const wrongKind = group(true);
  Object.assign(wrongKind[2]!, { kind: 'finding' });
  expect(score(wrongKind)).toBeNull();
  expect(score(rows.slice(2))).toBeNull();
  expect(score([rows[0]!, rows[1]!, rows[0]!, rows[3]!])).toBeNull();
  expect(seedContrast(rows, 'another')).toBeNull();
  expect(score([...rows.slice(0, 3), group(false)[3]!])).toBeNull();
  for (const patch of [
    { generation: 2 },
    { copy: 'other' },
    { capture: 'other' },
    { revision: 1 },
  ]) {
    expect(score([{ ...rows[0]!, ...patch }, ...rows.slice(1)])).toBeNull();
  }
  for (const patch of [
    { profile: 'other' },
    { source: 'different' },
    { build: 'other' },
    { appChanged: true },
    { browser: null },
    { seed: 'captured-digest' },
    { sourceDirty: true },
    { isolated: false },
    { startedFrom: 'captured' },
    { view: 'interact' },
    { status: 'skipped' },
    { signature: null },
    { exit: { kind: 'signal' } },
    { exit: { kind: 'exit', code: 1 } },
    { classification: 'interrupted' },
    { owner: rows[0]!.id },
  ]) {
    const other = group(true);
    Object.assign(other[1]!.fields, patch);
    expect(score(other)).toBeNull();
  }
});

it('requires a fixed terminal destination and denies target or option substitution', async () => {
  const { pick, store, native, pin, before, audit } = await create();
  const outgoing = {
    command: 'exchange export' as const,
    target: pick.capture,
    file: 'handoff.freezeci',
    selection: 'database-only' as const,
    recipient: 'age1' + 'q'.repeat(58),
  };
  const request = { ...pin, action: 'exchange export' as const };
  await expect(native.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
  await expect(openDispatch(store, { ...pick, outgoing }, outcome)).rejects.toMatchObject({
    reason: 'denied',
  });
  for (const patch of [
    { target: randomUUID() },
    { file: '../escape.freezeci' },
    { recipient: 'not-a-key' },
  ]) {
    await expect(
      openDispatch(store, { ...pick, history: true, outgoing: { ...outgoing, ...patch } }, outcome),
    ).rejects.toMatchObject({ reason: 'denied' });
  }
  const enrolled = await openDispatch(store, { ...pick, history: true, outgoing }, outcome);
  const substituted = { ...request, file: 'other.freezeci' };
  await expect(enrolled.prepare(substituted)).rejects.toMatchObject({ reason: 'denied' });
  const field = { recipient: outgoing.recipient, file: 'field.freezeci' };
  const support = { ...field, file: 'support.freezeci' };
  const read = { history: true, workingCopies: true, reviewDatabase: true } as const;
  for (const conflict of [
    { field },
    { history: true, field },
    { ...read, outgoing, field },
    { ...read, support, field },
    { ...read, field: { ...field, file: '../field.freezeci' } },
    { support },
    { history: true, outgoing, support },
    { history: true, support: { ...support, recipient: 'missing' } },
  ] as const) {
    await expect(openDispatch(store, { ...pick, ...conflict }, outcome)).rejects.toMatchObject({
      reason: 'denied',
    });
  }
  const details = {
    capture: pick.capture,
    restoration: outgoing.selection,
    format: 'freezeci.archive/1',
    recipient: sha(outgoing.recipient),
  };
  const inspect = vi.spyOn(exchange, 'inspectChange');
  try {
    for (const patch of [
      { capture: randomUUID() },
      { restoration: 'full' },
      { recipient: sha('unselected') },
      { format: 'freezeci.archive/2' },
    ]) {
      inspect.mockResolvedValueOnce({
        project: projects.checkout.definition.projectId,
        details: { ...details, ...patch },
      });
      await expect(enrolled.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
    }
    expect(inspect).toHaveBeenCalledTimes(4);
  } finally {
    inspect.mockRestore();
    enrolled.history?.close();
  }
  expect(await audit()).toEqual(before);
  expect(await native.list()).toEqual([]);
});

it('settles an interrupted export only from its authenticated close and the same terminal selection', async () => {
  for (const published of [false, true]) {
    const { store, pick, operation, event, change, pin, native } = await interrupted();
    const outgoing = {
      command: 'exchange export' as const,
      target: pick.capture,
      file: 'handoff.freezeci',
      selection: 'database-only' as const,
      recipient: 'age1' + 'q'.repeat(58),
    };
    // Inject a signed interrupted dispatch without creating an archive.
    await change((row) => {
      row.command = outgoing.command;
      Object.assign(row.dispatch!, {
        action: outgoing.command,
        claim: null,
        native: null,
        exportBinding: sha(canonical(outgoing)),
      });
    });
    const request = { ...pin, action: 'reconcile' as const, subject: operation, sequence: 1 };
    const open = (file: string) =>
      openDispatch(store, { ...pick, history: true, outgoing: { ...outgoing, file } }, outcome);
    const enrolled = await open(outgoing.file);
    expect((await enrolled.read(operation)).status).toMatchObject({
      state: 'uncertain',
      recoverable: false,
    });
    await event({
      type: 'exchange',
      transfer: {
        direction: 'export',
        id: operation,
        capture: pick.capture,
        peak: 2048,
        out: outgoing.file,
        files: { archive: 'pending' },
      },
    });
    await expect(enrolled.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
    await event({
      type: 'exchange',
      closed: operation,
      ...(published ? { published: 'b'.repeat(64) } : {}),
    });
    await expect(native.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
    await expect((await open('unrelated.freezeci')).prepare(request)).rejects.toMatchObject({
      reason: 'denied',
    });
    const ticket = await enrolled.prepare(request);
    expect(ticket.challenge.subject).toMatchObject({
      disposition: published ? 'committed' : 'absent',
    });
    const before = await enrolled.check();
    await ticket.claim(true, () => {});
    expect((await enrolled.read(operation)).status).toMatchObject({
      state: published ? 'complete' : 'abandoned',
      recoverable: false,
      receipt: { exit: published ? 0 : 130 },
    });
    expect((await enrolled.check()).revision).toBe(before.revision);
    await expect(enrolled.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
  }
});

it('keeps a journaled export error on hold and signs its exact disposition without rewriting or retrying it', async () => {
  for (const fault of ['before-journal', 'abort', 'publish', 'catalog'] as const) {
    const { store, pick, pin, native } = await create();
    const outgoing = {
      command: 'exchange export' as const,
      target: pick.capture,
      file: 'handoff.freezeci',
      selection: 'database-only' as const,
      recipient: 'age1' + 'q'.repeat(58),
    };
    const enrolled = await openDispatch(
      store,
      { ...pick, history: true, outgoing },
      {
        success: idle,
        failure: (id, error) => failure(outgoing.command, id, error, true),
      },
    );
    // Replace the archive boundary only. Exercise the real dispatch, native
    // failure path, signed transfer ledger, activity and catalog checks.
    const inspect = vi.spyOn(exchange, 'inspectChange').mockResolvedValue({
      project: projects.checkout.definition.projectId,
      details: {
        capture: pick.capture,
        recipient: sha(outgoing.recipient),
        restoration: outgoing.selection,
        format: 'freezeci.archive/1',
      },
    });
    const published = sha('encrypted bytes');
    const send = vi.spyOn(exchange, 'exchange').mockImplementation(async (s, _action, id) => {
      if (fault !== 'before-journal') {
        append(s, {
          type: 'exchange',
          transfer: {
            id,
            direction: 'export',
            capture: pick.capture,
            peak: 2048,
            out: outgoing.file,
            files: { archive: 'pending' },
          },
        });
        update(s.root, s.state);
        if (fault === 'catalog') append(s, { type: 'exchange', closed: id, published });
      }
      throw new PackagedError(fault === 'catalog' ? 'catalog' : 'ownership');
    });
    try {
      const ticket = await enrolled.prepare({ ...pin, action: outgoing.command });
      const { operation } = await ticket.claim(true, () => {});
      const count = () => access(store, false, async (s) => records.capacity(s).outstanding);
      expect(await count()).toBe(2);
      if (fault === 'before-journal') {
        await checkDispatchFences(store, ticket, 'exchange export');
        expect(send).not.toHaveBeenCalled();
        expect(await count()).toBe(2);
      }
      await ticket.start(() => {});
      expect(send).toHaveBeenCalledTimes(1);
      const original = await events(store, operation);
      expect(original.result).toMatchObject({
        ok: false,
        status: 'failed',
        data: { redacted: true },
        problem: { reason: fault === 'catalog' ? 'catalog' : 'ownership' },
      });
      const { status } = await enrolled.read(operation);
      if (fault === 'before-journal') {
        expect(status).toMatchObject({ state: 'failed', recoverable: false });
        expect(await count()).toBe(0);
        expect((await enrolled.check()).reason).toBe('ready');
        continue;
      }
      expect(status).toMatchObject({ state: 'uncertain', recoverable: false, receipt: null });
      expect((await enrolled.check()).reason).toBe('hold');
      const request = {
        ...pin,
        action: 'reconcile' as const,
        subject: operation,
        sequence: status.sequence,
      };
      await expect(enrolled.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
      await access(store, true, async (s) => {
        if (fault !== 'catalog') {
          expect(records.capacity(s).outstanding).toBe(2);
          const row = get(s, operation);
          if (row?.kind !== 'operation' || !row.owner) throw Error('missing export');
          const cleanup: Activity = {
            kind: 'operation',
            id: randomUUID(),
            digest: sha('cleanup'),
            command: 'storage recover',
            owner: { ...row.owner, target: operation },
            scope: operation,
            created: row.created,
            expires: row.expires,
            cancel: false,
            events: [],
            result: null,
          };
          expect(records.capacity(s, undefined, cleanup).outstanding).toBe(1);
          expect(
            records.capacity(s, undefined, { ...cleanup, scope: randomUUID() }).outstanding,
          ).toBe(2);
          append(s, {
            type: 'exchange',
            closed: operation,
            ...(fault === 'publish' ? { published } : {}),
          });
        }
        update(s.root, s.state);
      });
      expect(await count()).toBe(1);
      expect((await enrolled.read(operation)).status).toMatchObject({
        state: 'uncertain',
        recoverable: true,
        receipt: null,
      });
      await expect(native.prepare(request)).rejects.toMatchObject({ reason: 'denied' });
      const repair = await enrolled.prepare(request);
      expect(repair.challenge.subject).toMatchObject({
        disposition: fault === 'abort' ? 'absent' : 'committed',
      });
      const confirmation = await repair.claim(true, () => {});
      const resolved = await enrolled.read(operation);
      expect(resolved.status).toMatchObject({
        state: fault === 'abort' ? 'reconciled-aborted' : 'reconciled-published',
        recoverable: false,
        receipt: { id: confirmation.operation, exit: 0, result: 'complete', reason: 'none' },
      });
      expect(resolved.events.every((e) => !e.terminal)).toBe(true);
      const retained = await events(store, operation);
      expect(retained.result).toEqual(original.result);
      expect(retained.events).toEqual(original.events);
      expect(await count()).toBe(0);
      expect((await enrolled.check()).reason).toBe('ready');
      await expect(enrolled.prepare(request)).rejects.toMatchObject({ reason: 'conflict' });
      expect(send).toHaveBeenCalledTimes(1);
      const source = await access(store, false, async (s) => get(s, operation));
      if (source?.kind !== 'operation' || source.dispatch?.resolution?.state !== 'export')
        throw Error('missing resolution');
      const replace = (row: Activity) =>
        access(store, true, async (s) => transaction(s.db, () => put(s, row)));
      for (const field of ['closed', 'action', 'command', 'binding', 'phase', 'result', 'state']) {
        const row = structuredClone(source);
        const dispatch = row.dispatch!;
        if (field === 'closed')
          Object.assign(dispatch.resolution!, { closed: sha('another transfer') });
        if (field === 'state') Object.assign(dispatch.resolution!, { state: 'removed' });
        if (field === 'action') dispatch.action = 'env remove';
        if (field === 'command') row.command = 'restore';
        if (field === 'binding') delete dispatch.exportBinding;
        if (field === 'phase') dispatch.phase = 'started';
        if (field === 'result') row.result = null;
        await replace(row);
        try {
          await expect(enrolled.read(operation)).rejects.toMatchObject({ reason: 'untrusted' });
        } finally {
          await replace(source);
        }
      }
      expect((await enrolled.read(operation)).status).toEqual(resolved.status);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      send.mockRestore();
      inspect.mockRestore();
    }
  }
});

it('withholds project data when scope is absent, stale or withdrawn mid-read', async () => {
  const { store, pick, before, audit, native } = await create();
  const grants = {
    history: true,
    workingCopies: true,
    reviewCheckpoints: true,
    organize: true,
  } as const;
  const limited = await openDispatch(store, { ...pick, ...grants }, outcome);
  const summaryOnly = await openDispatch(store, { ...pick, storageSummary: true }, outcome);
  const allowed = await openDispatch(store, { ...pick, ...grants, storageSummary: true }, outcome);
  try {
    const yes = () => true;
    for (const port of [native, limited, summaryOnly]) {
      for (const read of [port.storage, port.dependencies]) {
        await expect(read(before.head, yes)).rejects.toMatchObject({ reason: 'denied' });
      }
    }
    const reads = [
      allowed.storage,
      allowed.dependencies,
      allowed.saved,
      allowed.environments!,
      allowed.checkpoints!,
    ];
    for (const read of reads) {
      await expect(read(sha('stale'), yes)).rejects.toMatchObject({ reason: 'conflict' });
      await expect(read(before.head, () => false)).rejects.toMatchObject({ reason: 'conflict' });
      let checks = 0;
      await expect(read(before.head, () => ++checks === 1)).rejects.toMatchObject({
        reason: 'revoked',
      });
      expect(checks).toBe(2);
    }
    expect(await allowed.storage(before.head, yes)).toMatchObject({
      images: 0,
      databases: 0,
      logical: 0,
      uniquePayload: 0,
      pendingDeletion: 0,
      staged: 0,
      residualFiles: 0,
    });
    expect(await allowed.check(true)).not.toHaveProperty('observation');
    expect(await allowed.list()).toEqual([]);
    expect(await audit()).toEqual(before);
  } finally {
    limited.history!.close();
    allowed.history!.close();
  }
});

it('requires separate machine consent and includes only selected counters in a support preview', async () => {
  const { store, pick, before, audit, pin } = await create();
  const support = { file: 'summary.freezeci', recipient: 'age1' + 'q'.repeat(58) };
  const settings = { ...pick, history: true, support } as const;
  const limited = await openDispatch(store, settings, outcome);
  const allowed = await openDispatch(store, { ...settings, machineSummary: true }, outcome);
  const counters = {
    health: false,
    operations: false,
    availableMiB: false,
    copiesNeedingAttention: true,
  };
  const yes = () => true;
  try {
    await expect(limited.prepareSupport(before.head, yes, counters)).rejects.toMatchObject({
      reason: 'denied',
    });
    await expect(allowed.prepareSupport(sha('stale'), yes, counters)).rejects.toMatchObject({
      reason: 'conflict',
    });
    let checks = 0;
    await expect(
      allowed.prepareSupport(before.head, () => ++checks === 1, counters),
    ).rejects.toMatchObject({ reason: 'denied' });
    expect(checks).toBe(2);
    const attention = await allowed.prepareSupport(before.head, yes, counters);
    expect(attention.fields).toEqual({
      health: null,
      operations: null,
      availableMiB: null,
      copiesNeedingAttention: 0,
    });
    const disk = await allowed.prepareSupport(before.head, yes, {
      ...counters,
      availableMiB: true,
      copiesNeedingAttention: false,
    });
    expect(disk.fields).toEqual({
      health: null,
      operations: null,
      availableMiB: expect.any(Number),
      copiesNeedingAttention: null,
    });
    expect(disk.request).not.toBe(attention.request);
    await access(store, false, async (s) => {
      verifySupport(s, attention, attention.request);
      verifySupport(s, disk, disk.request);
      expect(() => verifySupport(s, { ...disk, fields: attention.fields }, disk.request)).toThrow();
    });
    const queued = await allowed.prepare(pin);
    const approve = vi.fn();
    await queued.claim(true, approve);
    expect(approve).toHaveBeenCalledOnce();
    try {
      await expect(allowed.prepareSupport(before.head, yes, counters)).rejects.toMatchObject({
        reason: 'conflict',
      });
    } finally {
      await queued.withdraw();
    }
    expect((await allowed.check()).reason).toBe('ready');
    const summary = await allowed.prepareSupport(before.head, yes, {
      ...counters,
      health: true,
      operations: true,
      copiesNeedingAttention: false,
    });
    expect(summary.fields).toEqual({
      health: 'ready',
      operations: { unknown: 0, failed: 0, active: 0 },
      availableMiB: null,
      copiesNeedingAttention: null,
    });
    await expect(
      limited.prepareSupport(before.head, yes, { ...counters, availableMiB: true }),
    ).rejects.toMatchObject({ reason: 'denied' });
    expect(await audit()).toEqual(before);
  } finally {
    allowed.history!.close();
    limited.history!.close();
  }
});

it('signs only selected support counters for one local destination and refuses stale or substituted requests', async () => {
  const { store, pick, native, before, audit } = await create();
  const support = { file: 'check.freezeci', recipient: 'age1' + 'q'.repeat(58) };
  const report = await openDispatch(store, { ...pick, history: true, support }, outcome);
  const values = {
    health: true,
    operations: true,
    availableMiB: false,
    copiesNeedingAttention: false,
  };
  await expect(native.prepareSupport(before.head, () => true, values)).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(report.prepareSupport(before.head, () => false, values)).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(
    report.prepareSupport(before.head, () => true, { ...values, health: false, operations: false }),
  ).rejects.toMatchObject({ reason: 'denied' });
  const action = await report.prepareSupport(before.head, () => true, values);
  expect(action.fields).toEqual({
    health: 'ready',
    operations: { unknown: 0, active: 0, failed: 0 },
    availableMiB: null,
    copiesNeedingAttention: null,
  });
  await access(store, false, async (s) => {
    verifySupport(s, action, action.request);
    expect(() => verifySupport(s, action, randomUUID())).toThrow();
    for (const patch of [
      { file: 'changed.freezeci' },
      { target: randomUUID() },
      { recipient: 'age1' + 'r'.repeat(58) },
      { fields: { ...action.fields, availableMiB: 42 } },
    ])
      expect(() => verifySupport(s, { ...action, ...patch }, action.request)).toThrow();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(action.checkedAt + 60000);
    try {
      expect(() => verifySupport(s, action, action.request)).toThrow(/^expired$/);
    } finally {
      clock.mockRestore();
    }
  });
  expect(await audit()).toEqual(before);
});

it('offers only one eligible cell without keys, filters or adjacent fields', () => {
  const query = { table: 'orders', fields: ['status'], limit: 1 };
  expect(exportField(query, [['pending']])).toEqual({
    table: 'orders',
    field: 'status',
    value: 'pending',
  });
  expect(exportField({ ...query, table: 'adjustments', fields: ['delta'] }, [['-1']])).toEqual({
    table: 'adjustments',
    field: 'delta',
    value: '-1',
  });
  for (const [table, field, value] of [
    ['orders', 'amount_cents', '1299'],
    ['inventory', 'available', '0'],
    ['payments', 'status', 'paid'],
    ['reservations', 'status', 'held'],
    ['reservations', 'qty', '3'],
  ] as const)
    expect(exportField({ table, fields: [field], limit: 1 }, [[value]])).toStrictEqual({
      table,
      field,
      value,
    });
  for (const table of ['deliveries', 'inventory', 'adjustments'])
    expect(exportField({ ...query, table }, [['pending']])).toBeNull();
  for (const field of ['id', 'delivery', 'entry', 'sku', 'marker', 'qty', 'unknown'])
    expect(exportField({ ...query, fields: [field] }, [['42']])).toBeNull();
  for (const values of [[], [['pending', '42']], [['pending'], ['paid']], [['field with spaces']]])
    expect(exportField(query, values)).toBeNull();
  expect(exportField({ ...query, limit: 2 }, [['pending']])).toBeNull();
  expect(exportField({ ...query, fields: ['status', 'amount_cents'] }, [['pending']])).toBeNull();
});

it('rejects crossed intent fields and loses access when a list is revoked during projection', async () => {
  const { store, pick, pin, audit, before } = await create();
  const port = await openDispatch(
    store,
    {
      ...pick,
      workingCopies: true,
      history: true,
      manageCopies: true,
      reviewCheckpoints: true,
      reviewFacts: true,
      reviewApplication: true,
      reviewDatabase: true,
      reviewRuns: true,
      editDatabase: true,
      organize: true,
      reviewRestore: true,
    },
    outcome,
  );
  const environment = { copy: randomUUID(), generation: 1, revision: 0 };
  const scoped = { ...pin, environment };
  const checkpoint = { id: randomUUID() };
  const intents: Parameters<typeof port.prepare>[0][] = [
    { ...pin, session: 'invalid' },
    { ...pin, environment },
    { ...pin, checkpoint },
    { ...pin, from: 'captured' },
    { ...pin, build: randomUUID() },
    { ...scoped, action: 'app replace' },
    { ...scoped, action: 'app inspect', build: randomUUID() },
    { ...scoped, action: 'db query' },
    { ...pin, action: 'facts' },
    { ...pin, action: 'organize' },
    { ...pin, action: 'checkpoint verify' },
    {
      ...pin,
      action: 'checkpoint compare',
      checkpoint: { ...checkpoint, selection: null } as unknown as typeof checkpoint,
    },
    { ...pin, action: 'env stop' },
    { ...scoped, action: 'finding record' },
    { ...scoped, action: 'rerun' },
    {
      ...pin,
      action: 'checkpoint verify',
      checkpoint: { ...checkpoint, selection: { table: 'orders', page: 1, changesOnly: true } },
    },
  ];
  const invalid = [
    { ...environment, copy: 'invalid' },
    { ...environment, revision: -1 },
    { ...environment, generation: 0 },
    { ...environment, generation: 1.5 },
    { ...environment, extra: 0 },
  ];
  for (const item of invalid) {
    intents.push({ ...pin, action: 'facts', facts: item });
    intents.push({ ...pin, action: 'env inspect', environment: item });
    intents.push({ ...pin, action: 'app inspect', environment: item });
  }
  try {
    const state = await port.check();
    for (const action of intents)
      await expect(port.prepare(action)).rejects.toMatchObject({ reason: 'denied' });
    // An activity subject or cursor is meaningful only for an operation on an existing receipt.
    // Reject crossed fields before resolving the (well-formed but absent) copy.
    const fresh: RequestFields[] = [
      {
        action: 'db query',
        environment,
        database: {
          table: 'orders',
          fields: ['status'],
          direction: 'asc',
          offset: 0,
          limit: 1,
          filter: null,
        },
      },
      { action: 'db edit', environment, edit: { kind: 'update', before: 1, after: 2 } },
      { action: 'app inspect', environment },
      { action: 'rerun', environment, from: 'clean' },
      { action: 'checkpoint verify', checkpoint },
      {
        action: 'organize',
        change: { kind: 'add', name: 'example', revision: state.revision, attempt: pick.capture },
      },
      { action: 'env stop', environment },
      { action: 'restore-full' },
      { action: 'facts', facts: environment },
    ];
    for (const request of fresh) {
      const reason = ['env stop', 'restore-full', 'facts'].includes(request.action)
        ? 'conflict'
        : 'denied';
      for (const patch of [{ sequence: 1 }, { subject: randomUUID() }])
        await expect(port.prepare({ ...pin, ...request, ...patch })).rejects.toMatchObject({
          reason,
        });
    }
    for (const list of [port.checkpoints!, port.environments!]) {
      const valid = vi.fn(() => false).mockReturnValueOnce(true);
      await expect(list(state.revision, valid)).rejects.toMatchObject({ reason: 'revoked' });
      expect(valid).toHaveBeenCalledTimes(2);
    }
    expect(await port.check()).toEqual(state);
    expect(await port.list()).toEqual([]);
    expect(await audit()).toEqual(before);
  } finally {
    port.history?.close();
  }
});

// Exercise the dispatch boundary with synthetic state attached only to the
// authenticated session. Check request boundaries with a sentinel or sign a
// real proposal with disposable keys. Never start a native workload.
async function withStudy(
  run: (ctx: {
    store: Awaited<ReturnType<typeof create>>['store'];
    port: Awaited<ReturnType<typeof openDispatch>>;
    sign: (
      intent: RequestFields,
    ) => ReturnType<Awaited<ReturnType<typeof openDispatch>>['prepare']>;
    check: (intent: RequestFields, expected: object | string) => Promise<void>;
    environment: { copy: string; generation: number; revision: number };
    id: string;
    other: string;
    capture: string;
    overlay: (apply: (s: Session) => void) => void;
  }) => Promise<void>,
  recorded?: 'app logs' | 'db query' | 'finding list' | 'facts' | 'cancel' | 'held' | 'contrast',
  field?: { file: string; recipient: string },
) {
  const { store, pick, pin, audit, before } = await create();
  const port = await openDispatch(
    store,
    {
      ...pick,
      history: true,
      workingCopies: true,
      manageCopies: true,
      reviewFacts: true,
      reviewDatabase: true,
      editDatabase: true,
      reviewApplication: true,
      reviewLogs: true,
      reviewRuns: true,
      reviewCheckpoints: true,
      ...(field ? { field } : {}),
    },
    recorded && recorded !== 'cancel' && recorded !== 'held'
      ? {
          success: (id, data, command) => {
            if (
              recorded === 'contrast' &&
              (command === 'rerun' || command === 'finding record' || command === 'finding list')
            )
              return outcomeOf(command, id, data);
            const expected = recorded === 'facts' ? 'db rows' : recorded;
            if (command !== expected) throw Error('Unexpected result');
            return success(expected, id, data, 'complete');
          },
          failure: idle,
        }
      : outcome,
  );
  const copy = randomUUID(),
    id = randomUUID(),
    other = randomUUID();
  const environment = { copy, generation: 2, revision: 1 };
  let apply: (s: Session) => void = () => {};
  const populate = (s: Session) => {
    // Only metadata exists in these authenticated views. The bytes, resource
    // names and seals below cannot address a real checkpoint or container.
    const shared = {
      machine: sha('synthetic machine'),
      image: sha('image'),
      capture: pick.capture,
      manifest: input.manifest,
      facts: sha('facts'),
      mode: 'full' as const,
      profile: 'checkout',
    };
    s.state.work.set(copy, {
      ...shared,
      ...environment,
      owner: pin.session,
      operation: pin.session,
      plan: sha('plan'),
      action: 'inspect',
      expiry: 0,
      dbImage: sha('database'),
      phase: 'running',
      intent: 'inspect',
      volume: 'study-volume',
      volumeStamp: sha('volume'),
      sentinel: sha('sentinel'),
      db: 'study-db',
      app: 'study-app',
      dbCreated: 'synthetic',
      appCreated: 'synthetic',
      sealed: true,
      deleting: false,
      detach: null,
      version: 1,
      decryptMs: 0,
      volumeCleared: false,
      diskBytes: 4096,
      idleMinutes: 0,
      lastActive: 123,
      promoted: false,
      verified: true,
      schemaDigest: sha('configuration'),
      originalChecks: [],
      checks: [],
      result: 'complete',
      reason: null,
      cache: 'unused',
      elapsedMs: 0,
      verifiedAt: 123,
    });
    for (const key of [id, other])
      s.state.snapshots.set(key, {
        ...shared,
        schema: 'freezeci.checkpoint/1',
        id: key,
        label: 'sample',
        created: 123,
        bytes: 256,
        omissions: ['memory', 'uncommitted-transactions'],
        library: s.id,
        source: { ...environment, operation: pin.session, checkpoint: key === other ? id : null },
        build: null,
        configuration: sha('configuration'),
        digest: sha(key),
        epoch: s.ring.epoch,
        seal: 'not-a-stored-checkpoint',
      });
    apply(s);
  };
  const snapshot = ledger.projectSnapshot;
  const sample = vi.spyOn(ledger, 'projectSnapshot').mockImplementation((root, provider, project) =>
    snapshot(root, provider, (s) => {
      populate(s);
      return project(s);
    }),
  );
  const session = ledger.session;
  const nativeSession = vi
    .spyOn(ledger, 'session')
    .mockImplementation((root, provider, write, fn, master, restore) =>
      session(
        root,
        provider,
        write,
        (s) => {
          populate(s);
          return fn(s);
        },
        master,
        restore,
      ),
    );
  const propose = plans.proposeChange;
  const stopped = new Error('Reached proposal');
  const proposal = vi.spyOn(plans, 'proposeChange').mockRejectedValue(stopped);
  try {
    await run({
      store,
      port,
      id,
      other,
      capture: pick.capture,
      environment,
      overlay: (next) => {
        apply = next;
      },
      sign: (intent) => {
        proposal.mockImplementation(propose);
        return port.prepare({ ...pin, ...intent });
      },
      check: async (intent, expected) => {
        proposal.mockRejectedValue(stopped).mockClear();
        const result = port.prepare({ ...pin, ...intent });
        if (typeof expected === 'string') {
          await expect(result).rejects.toMatchObject({ reason: expected });
          expect(proposal).not.toHaveBeenCalled();
        } else {
          await expect(result).rejects.toBe(stopped);
          expect(proposal).toHaveBeenCalledOnce();
          expect(proposal.mock.calls[0]![1]).toStrictEqual(expected);
        }
      },
    });
  } finally {
    proposal.mockRestore();
    nativeSession.mockRestore();
    sample.mockRestore();
    port.history?.close();
  }
  expect(await audit()).toEqual(before);
  const items = await port.list();
  if (recorded === 'contrast') {
    expect(items).toHaveLength(6);
    expect(items.every((r) => r.state === 'complete')).toBe(true);
    for (const item of items) {
      const row = await access(store, false, async (s) => get(s, item.operation));
      if (row?.kind !== 'operation') throw Error('Missing contrast receipt');
      expect(row.result?.data).toStrictEqual({ redacted: true });
      expect(row.events.at(-1)?.result?.data).toStrictEqual({ redacted: true });
    }
  } else if (recorded === 'held') {
    expect(items).toMatchObject([
      { state: 'abandoned', cancellable: false },
      { state: 'uncertain', recoverable: false, cancellable: false, receipt: null },
    ]);
  } else if (recorded === 'cancel') {
    expect(items).toMatchObject([{ action: 'cancel', state: 'complete' }, { state: 'cancelled' }]);
    expect(items[0]!.subject).toBe(items[1]!.operation);
  } else if (recorded) {
    expect(items).toMatchObject([{ action: recorded, state: 'complete' }]);
    const row = await access(store, false, async (s) => get(s, items[0]!.operation));
    if (row?.kind !== 'operation') throw Error('Missing signed operation');
    expect(row.result?.data).toStrictEqual({ redacted: true });
    expect(row.events.at(-1)?.result?.data).toStrictEqual({ redacted: true });
  } else expect(items).toEqual([]);
}
type RequestFields = Omit<
  Parameters<Awaited<ReturnType<typeof openDispatch>>['prepare']>[0],
  'session' | 'subject' | 'sequence'
>;
it('rechecks the exact sealed copy for a one-row disclosure before signing and at consent', async () => {
  await withStudy(async ({ environment, overlay, sign, port }) => {
    const request = { action: 'facts' as const, facts: environment };
    const ticket = await sign(request);
    expect(ticket.challenge).toMatchObject({
      effect: 'facts',
      recipient: 'requesting-paired-tab',
      facts: { ...environment, table: 'orders', limit: 1, fields: ['status', 'amount_cents'] },
    });
    const guard = vi.fn();
    for (const patch of [
      { copy: randomUUID() },
      { slot: randomUUID() },
      { capture: randomUUID() },
      { manifest: sha('other') },
      { generation: 3 },
      { revision: 2 },
      { revision: undefined },
      { phase: 'stopped' },
      { result: 'failed' },
      { verified: false },
      { verifiedAt: null },
      { dirty: true },
      { pending: { id: randomUUID() } },
      { build: sha('changed') },
      { sealed: false },
      { deleting: true },
      { detach: randomUUID() },
    ]) {
      overlay((s) => Object.assign(s.state.work.get(environment.copy)!, patch));
      await expect(sign(request)).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(ticket.claim(true, guard)).rejects.toMatchObject({ reason: 'unavailable' });
    }
    overlay((s) => {
      const copy = s.state.work.get(environment.copy)!;
      const slot = randomUUID();
      s.state.work.set(slot, { ...copy, slot });
    });
    await expect(sign(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(guard).not.toHaveBeenCalled();
    expect(await port.list()).toEqual([]);
  });
});

it('returns the approved facts once and stores only redacted receipt data', async () => {
  const read = vi.spyOn(lab, 'investigate').mockImplementation(async (c) => {
    if (c.action.command !== 'db rows') throw Error('Unexpected read');
    expect(c.action.query).toMatchObject({ table: 'orders', limit: 1, direction: 'asc' });
    c.check();
    return {
      schema: 'freezeci.study/1',
      target: c.action.target,
      issue: null,
      payload: {
        table: 'orders',
        total: 1,
        next: null,
        asOf: 123,
        items: [{ values: { marker: '[masked]', amount_cents: '2400', status: 'pending' } }],
      },
    };
  });
  try {
    await withStudy(async ({ sign, port, environment, store }) => {
      const ticket = await sign({ action: 'facts', facts: environment });
      const guard = vi.fn(),
        deliver = vi.fn();
      const queued = await ticket.claim(true, guard);
      await checkDispatchFences(store, ticket, 'facts');
      expect(read).not.toHaveBeenCalled();
      await ticket.start(guard, undefined, deliver);
      expect(deliver).toHaveBeenCalledWith({
        table: 'orders',
        status: 'pending',
        amountCents: 2400,
        at: 123,
      });
      await expect(ticket.start(guard, undefined, deliver)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(read).toHaveBeenCalledOnce();
      expect(deliver).toHaveBeenCalledOnce();
      expect((await port.read(queued.operation)).status).toMatchObject({
        action: 'facts',
        state: 'complete',
      });
    }, 'facts');
  } finally {
    read.mockRestore();
  }
});

it('refuses a valid signed plan for a different command or operation before asking the owner', async () => {
  const propose = plans.proposeChange;
  const machine = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('synthetic machine'));
  try {
    await withStudy(async ({ sign, environment, port }) => {
      const proposal = vi.mocked(plans.proposeChange);
      for (const request of [
        { action: 'facts', facts: environment },
        { action: 'env stop', environment },
        { action: 'app logs', environment },
      ] as const) {
        proposal.mockImplementationOnce((store, _, id) =>
          propose(store, { command: 'app inspect', target: environment.copy }, id),
        );
        await expect(sign(request)).rejects.toMatchObject({ reason: 'denied' });
        proposal.mockImplementationOnce((store, action) => propose(store, action, randomUUID()));
        await expect(sign(request)).rejects.toMatchObject({ reason: 'denied' });
        if (request.action === 'facts') {
          for (const patch of [
            { limit: 2 },
            { direction: 'desc' },
            { table: 'payments' },
          ] as const) {
            proposal.mockImplementationOnce((store, action, id) => {
              if (action.command !== 'db rows') throw Error('Unexpected query');
              return propose(store, { ...action, query: { ...action.query, ...patch } }, id);
            });
            await expect(sign(request)).rejects.toMatchObject({ reason: 'denied' });
          }
        }
        const current = await sign(request);
        expect(current.challenge.effect).toBe(request.action);
      }
      expect(proposal).toHaveBeenCalledTimes(12);
      expect(await port.list()).toEqual([]);
    });
  } finally {
    machine.mockRestore();
  }
});
it('separates application inspection, build retention and one-tab log disclosure in signed decisions', async () => {
  await withStudy(async ({ sign, environment }) => {
    for (const action of [
      'app inspect',
      'app files',
      'app prepare',
      'app logs',
      'app preview',
    ] as const) {
      const { challenge, request } = await sign({ action, environment });
      expect(challenge).toMatchObject({
        operation: request.operation,
        reference: request.reference,
        effect: action,
        native: expect.stringMatching(/^[a-f0-9]{64}$/),
        recipient: action === 'app logs' ? 'requesting-paired-tab' : 'selected-local-library',
        application: {
          action,
          request: {
            command: action,
            target: environment.copy,
            ...(action === 'app preview' ? { browser: 'chromium' } : {}),
          },
          source: { ...environment, role: 'active', manifest: input.manifest },
          destination: null,
          disclosure: expect.stringContaining(
            action === 'app logs' ? 'No daemon output' : 'No application document',
          ),
          impact: expect.stringContaining(
            action === 'app prepare' ? 'separate replacement decision' : 'Read-only',
          ),
        },
      });
    }
  });
});
it('distinguishes temporary run copies from disclosure of local observations', async () => {
  await withStudy(async ({ sign, environment }) => {
    for (const from of ['clean', 'captured'] as const) {
      const { challenge, request } = await sign({ action: 'rerun', environment, from });
      expect(challenge).toMatchObject({
        recipient: 'new-local-working-copy',
        run: {
          request: { command: 'rerun', from, browser: 'chromium', target: environment.copy },
          source: environment,
          destination: { copy: request.operation, generation: 1 },
          scope: expect.stringContaining('Edited rows excluded'),
        },
      });
    }
    const history = await sign({ action: 'finding list', environment });
    expect(history.challenge).toMatchObject({
      recipient: 'requesting-paired-tab',
      run: {
        historySeal: expect.stringMatching(/^[0-9a-f]{64}$/),
        destination: null,
        scope: expect.stringContaining('No raw IDs'),
      },
    });
  });
});
it('separates checkpoint comparison, creation, duplication and same-copy replacement effects', async () => {
  await withStudy(async ({ sign, environment, id, other }) => {
    const created = await sign({
      action: 'checkpoint create',
      environment,
      checkpoint: { label: 'before-edit' },
    });
    expect(created.challenge).toMatchObject({
      recipient: 'selected-local-library',
      checkpoint: { source: environment, request: { label: 'before-edit' }, destination: null },
    });
    const comparison = await sign({ action: 'checkpoint compare', checkpoint: { id, other } });
    expect(comparison.challenge).toMatchObject({
      recipient: 'requesting-paired-tab',
      checkpoint: {
        source: { id },
        other: { id: other },
        notice: expect.stringContaining('Never send row values'),
      },
    });
    const duplicate = await sign({ action: 'env duplicate', environment, checkpoint: {} });
    expect(duplicate.challenge).toMatchObject({
      recipient: 'new-local-working-copy',
      checkpoint: { destination: { copy: duplicate.request.operation, generation: 1 } },
    });
    const reset = await sign({
      action: 'env reset',
      environment,
      checkpoint: { id, loss: 'safety' },
    });
    expect(reset.challenge).toMatchObject({
      recipient: 'existing-local-working-copy',
      checkpoint: {
        source: environment,
        other: { id },
        effects: expect.stringContaining('safety checkpoint'),
        destination: { copy: environment.copy, generation: environment.generation + 1 },
      },
    });
  });
});
it('binds the requested page to a cursor digest without returning the raw continuation in the challenge', async () => {
  await withStudy(async ({ sign, environment }) => {
    const cursor = 'opaque-second-page';
    const database = {
      table: 'orders',
      direction: 'asc' as const,
      fields: ['status'],
      limit: 1,
      filter: null,
      offset: 1,
      cursor,
    };
    const { challenge } = await sign({ action: 'db query', environment, database });
    expect(challenge).toMatchObject({
      recipient: 'requesting-paired-tab',
      database: {
        ...environment,
        fields: ['status'],
        offset: 1,
        continuation: sha(canonical(cursor)),
      },
    });
    expect(JSON.stringify(challenge)).not.toContain(cursor);
  });
});
it('withdraws a signed approval request when the working generation or observed history changes', async () => {
  await withStudy(async ({ sign, environment, overlay, capture }) => {
    const guard = vi.fn();
    const inspection = await sign({ action: 'app inspect', environment });
    const history = await sign({ action: 'finding list', environment });
    overlay((s) => {
      Object.assign(s.state.work.get(environment.copy)!, {
        generation: environment.generation + 1,
      });
    });
    await expect(inspection.claim(true, guard)).rejects.toMatchObject({ reason: 'unavailable' });
    const first = experiments(true)[0]!;
    overlay((s) => {
      s.state.notes.set(first.id, { ...first, ...environment, capture });
    });
    await expect(history.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard).not.toHaveBeenCalled();
  });
});
it('rejects missing, stale and inconsistent edit approval clocks without journaling a write', async () => {
  await withStudy(async ({ sign, environment }) => {
    const edit = { kind: 'update' as const, before: 1, after: 2 };
    const ticket = await sign({ action: 'db edit', environment, edit });
    expect(ticket.challenge).toMatchObject({
      recipient: 'existing-local-working-copy',
      mutation: {
        ...environment,
        action: 'db edit',
        edit: { field: 'amount_cents', current: 1, proposed: 2, expectedRows: 1 },
        window: expect.stringContaining('No automatic retry'),
      },
    });
    for (const stamp of [
      undefined,
      { approved: 0, monotonic: performance.now() },
      { approved: Date.now(), monotonic: Infinity },
      { approved: Date.now(), monotonic: performance.now() - 61000 },
      { approved: Date.now(), monotonic: performance.now() - 5000 },
    ]) {
      const guard = vi.fn();
      await expect(ticket.claim(true, guard, stamp)).rejects.toMatchObject({ reason: 'expired' });
      expect(guard).toHaveBeenCalledOnce();
    }
  });
});

// Cancellation is a distinct protected request. Sharing the same local
// identity, capture, and operation ID is insufficient without its read or
// write grant. Verify both signed receipts without starting a native task.
type CopyControl = 'env stop' | 'env remove' | 'env idle-stop' | 'env recover';
// Stop inside the start transaction. Capture the real approval checks and
// exercise them on detached reads without committing a start or any effect.
async function checkDispatchFences(
  store: Parameters<typeof access>[0],
  ticket: Awaited<ReturnType<Awaited<ReturnType<typeof openDispatch>>['prepare']>>,
  action: 'db edit' | 'env stop' | 'env recover' | 'restore-database' | 'facts' | 'exchange export',
) {
  const hold = new Error('Foreground tab withdrew');
  const guard = vi.fn().mockImplementationOnce(() => {
    throw hold;
  });
  const start = vi.spyOn(records, 'start');
  try {
    await expect(ticket.start(guard)).rejects.toBe(hold);
    expect(start).toHaveBeenCalledOnce();
    expect(guard).toHaveBeenCalledOnce();
    const permit = start.mock.calls[0]![3]!;
    const id = ticket.request.operation;
    await access(store, false, async (s) => {
      const queued = get(s, id);
      if (queued?.kind !== 'operation' || queued.dispatch?.phase !== 'queued')
        throw Error('Start did not roll back');
      expect(queued.dispatch.action).toBe(action);
      expect(queued.events).toEqual([]);
      const changed = (
        patch: Partial<Activity>,
        fields: Partial<records.Dispatch> = {},
      ): Activity => ({ ...queued, ...patch, dispatch: { ...queued.dispatch!, ...fields } });
      guard.mockClear();
      for (const fields of [
        { session: randomUUID() },
        { binding: sha('different plan') },
        { actor: sha('other actor') },
        { scope: sha('other library') },
      ]) {
        expect(() => permit.start(s, changed({}, fields))).toThrow(/^conflict$/);
      }
      if (action === 'db edit') {
        expect(permit.editDecision?.deadline).toBe(queued.expires);
        expect(() => permit.start(s, changed({ expires: queued.expires + 1 }))).toThrow(
          /^conflict$/,
        );
      }
      const read = records.get;
      const effect = (row: Activity) => {
        const snapshot = vi
          .spyOn(records, 'get')
          .mockImplementation((ctx, key) => (key === id ? row : read(ctx, key)));
        try {
          permit.effect(s);
        } finally {
          snapshot.mockRestore();
        }
      };
      expect(() => effect(queued)).toThrow(/^conflict$/);
      for (const stale of [
        changed({}, { phase: 'started', session: randomUUID() }),
        changed({}, { phase: 'started', digest: sha('superseded approval') }),
        changed({ cancel: true }, { phase: 'started' }),
        changed({ result: success('pin', id, {}, 'complete') }, { phase: 'started' }),
      ])
        expect(() => effect(stale)).toThrow(/^conflict$/);
      if (action === 'exchange export') {
        const redirected = changed({}, { exportBinding: sha('another recipient') });
        expect(() => permit.start(s, redirected)).toThrow(/^denied$/);
        redirected.dispatch!.phase = 'started';
        expect(() => effect(redirected)).toThrow(/^denied$/);
        const time = vi.spyOn(Date, 'now').mockReturnValue(ticket.challenge.expires);
        try {
          expect(() => permit.beforePublication!()).toThrow(/^expired$/);
          expect(guard).toHaveBeenCalledOnce();
        } finally {
          time.mockRestore();
          guard.mockClear();
        }
      }
      if (action === 'env recover') {
        const previous = queued.dispatch.repairOf;
        if (!previous) throw Error('Missing interrupted operation');
        for (const patch of [
          { operation: randomUUID() },
          { digest: sha('other') },
          { plan: sha('different') },
        ]) {
          const switched = changed({}, { repairOf: { ...previous, ...patch } });
          expect(() => permit.start(s, switched)).toThrow(/^conflict$/);
          switched.dispatch!.phase = 'started';
          expect(() => effect(switched)).toThrow(/^conflict$/);
        }
      }
      for (const row of [
        changed({ digest: sha('different request') }),
        changed({ command: 'pin' }),
        changed({}, { action: 'pin' }),
      ]) {
        if (action !== 'restore-database') expect(() => permit.start(s, row)).toThrow(/^denied$/);
        else if (row.command === queued.command)
          expect(() => permit.start(s, row)).toThrow(/^conflict$/);
        row.dispatch!.phase = 'started';
        expect(() => effect(row)).toThrow(/^denied$/);
      }
      expect(() =>
        effect(changed({}, { phase: 'started', binding: sha('other request') })),
      ).toThrow(/^denied$/);
      expect(guard).not.toHaveBeenCalled();
      permit.start(s, queued);
      effect(changed({}, { phase: 'started' }));
      expect(guard).toHaveBeenCalledTimes(
        action === 'db edit' || action === 'exchange export' ? 3 : 2,
      );
      expect(get(s, id)).toEqual(queued);
    });
  } finally {
    start.mockRestore();
  }
}

async function cancelStudy(
  action:
    | CopyControl
    | 'app logs'
    | 'app inspect'
    | 'db edit'
    | 'db query'
    | 'checkpoint create'
    | 'rerun',
) {
  await withStudy(async ({ port, sign, environment, store, capture, overlay }) => {
    if (action === 'env remove')
      overlay((s) => {
        s.state.work.get(environment.copy)!.phase = 'stopped';
      });
    if (action === 'env recover')
      overlay((s) => {
        s.state.work.get(environment.copy)!.phase = 'attention';
      });
    if (action === 'env idle-stop')
      overlay((s) => {
        s.state.work.get(environment.copy)!.idleMinutes = 5;
      });
    const intent: RequestFields = { action, environment };
    if (action === 'db edit') intent.edit = { kind: 'update', before: 1, after: 2 };
    if (action === 'db query')
      intent.database = {
        table: 'orders',
        fields: ['status'],
        direction: 'asc',
        limit: 1,
        offset: 0,
        filter: null,
      };
    if (action === 'checkpoint create') intent.checkpoint = { label: 'cancel-me' };
    if (action === 'rerun') intent.from = 'clean';
    const ticket = await sign(intent);
    if (action.startsWith('env '))
      expect(ticket.challenge).toMatchObject({
        effect: action,
        recipient: 'existing-local-working-copy',
        environment: {
          ...environment,
          action,
          original: 'immutable',
          manifest: input.manifest,
          mode: 'full',
          effect:
            action === 'env remove' || action === 'env recover'
              ? 'destroy-exact-working-generation'
              : 'scoped-' + action.slice(4),
          previous:
            action === 'env remove'
              ? 'stopped'
              : action === 'env recover'
                ? 'attention'
                : 'running',
        },
      });
    const guard = vi.fn();
    const queued = await ticket.claim(
      true,
      guard,
      action === 'db edit' ? { approved: Date.now(), monotonic: performance.now() } : undefined,
    );
    expect(queued).toMatchObject({
      action,
      state: 'queued',
      cancellable: true,
      sequence: 0,
      receipt: null,
    });
    if (action === 'db edit' || action === 'env stop') {
      const native = vi.spyOn(lab, 'investigate').mockRejectedValue(new Error('Unexpected write'));
      try {
        await checkDispatchFences(store, ticket, action);
        expect(native).not.toHaveBeenCalled();
      } finally {
        native.mockRestore();
      }
      expect((await port.read(queued.operation)).status).toEqual(queued);
    }
    const cancel = {
      action: 'cancel' as const,
      subject: queued.operation,
      sequence: 0,
      session: randomUUID(),
    };
    const limited = await openDispatch(
      store,
      {
        project: 'checkout',
        capture,
        history: true,
        workingCopies: true,
        ...(action === 'app logs' ? { reviewApplication: true as const } : {}),
        ...(action === 'db edit' ? { reviewDatabase: true as const } : {}),
      },
      outcome,
    );
    try {
      await expect(limited.prepare(cancel)).rejects.toMatchObject({ reason: 'denied' });
      expect(await port.list()).toEqual([queued]);
    } finally {
      limited.history?.close();
    }
    const request = await port.prepare(cancel);
    const receipt = await request.claim(true, guard);
    expect(receipt).toMatchObject({
      state: 'complete',
      action: 'cancel',
      subject: queued.operation,
      receipt: { exit: 0 },
    });
    const investigation = vi
      .spyOn(lab, 'investigate')
      .mockRejectedValue(new Error('Unexpected study'));
    try {
      await expect(ticket.start(guard)).rejects.toMatchObject({ reason: 'conflict' });
      expect(investigation).not.toHaveBeenCalled();
    } finally {
      investigation.mockRestore();
    }
    await ticket.withdraw();
    const row = await port.read(queued.operation);
    expect(row.status).toMatchObject({
      state: 'cancelled',
      cancellable: false,
      sequence: 1,
      receipt: { exit: 130, reason: 'cancelled' },
    });
    expect(row.events).toEqual([expect.objectContaining({ terminal: true, stage: 'finished' })]);
    expect(await port.list()).toEqual([receipt, row.status]);
  }, 'cancel');
}

it('requires log disclosure even when the cancelling session can inspect the app', async () =>
  cancelStudy('app logs'));
it('requires the application grant to cancel live service inspection', async () =>
  cancelStudy('app inspect'));
it('requires edit consent to cancel an approved write from a read-only session', async () =>
  cancelStudy('db edit'));
it('requires the database grant to cancel a one-tab page read', async () =>
  cancelStudy('db query'));
it('requires checkpoint consent to cancel a snapshot before creation', async () =>
  cancelStudy('checkpoint create'));
it('requires run consent to cancel a queued clean-seed investigation', async () =>
  cancelStudy('rerun'));

// Use the real environment planner with a synthetic host identity. Every
// command is history-only and must end before the execution boundary.
async function cancelControl(action: CopyControl) {
  const machine = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('synthetic machine'));
  const execution = vi.spyOn(engine, 'execute').mockRejectedValue(new Error('Unexpected effect'));
  try {
    await cancelStudy(action);
    expect(machine).toHaveBeenCalledWith(false, 0);
    expect(execution).not.toHaveBeenCalled();
  } finally {
    execution.mockRestore();
    machine.mockRestore();
  }
}
it('ties stop cancellation to the control grant and running copy', async () =>
  cancelControl('env stop'));
it('ties idle-stop cancellation to the reviewed generation', async () =>
  cancelControl('env idle-stop'));
it('keeps a stopped volume intact when the approved removal is cancelled', async () =>
  cancelControl('env remove'));
it('requires management consent to cancel a destructive recovery', async () =>
  cancelControl('env recover'));

// Simulate process loss *after* the real queue was signed. Only private
// metadata is overlaid. No Docker process or database can ever be started.
async function loseWriter(store: Parameters<typeof access>[0], operation: string) {
  return access(store, true, async (s) => {
    const row = get(s, operation);
    if (row?.kind !== 'operation' || row.dispatch?.phase !== 'queued')
      throw Error('missing writer');
    row.dispatch.phase = 'started';
    row.dispatch.birth = '0'.repeat(64);
    transaction(s.db, () => put(s, row));
    return row;
  });
}

it('binds recovery to the exact stranded working generation even if it changes during approval', async () => {
  const host = vi.spyOn(eligibility, 'machine').mockResolvedValue(sha('synthetic machine'));
  try {
    await withStudy(async ({ sign, environment, store, port, overlay }) => {
      const stop = await sign({ action: 'env stop', environment });
      const queued = await stop.claim(true, () => {});
      const repair = () => sign({ action: 'env recover', environment });
      const failed = (patch: object) =>
        overlay((s) => {
          Object.assign(s.state.work.get(environment.copy)!, {
            action: 'stop',
            phase: 'attention',
            operation: queued.operation,
            result: null,
            ...patch,
          });
        });
      failed({});
      await expect(repair()).rejects.toMatchObject({ reason: 'busy' });
      const row = await loseWriter(store, queued.operation);
      const dest = row.dispatch?.destination;
      if (!dest) throw Error('missing stop destination');
      await expect(sign({ action: 'env stop', environment })).rejects.toMatchObject({
        reason: 'conflict',
      });
      await expect(sign({ action: 'app inspect', environment })).rejects.toMatchObject({
        reason: 'conflict',
      });
      failed({ plan: dest.plan });
      const replace = (item: Activity) =>
        access(store, true, async (s) => transaction(s.db, () => put(s, item)));
      for (const patch of [
        { command: 'env remove' },
        { command: 'env recover' },
        { action: 'pin' },
        { action: 'app inspect' },
        { missing: true },
        { destination: { copy: randomUUID() } },
        { destination: { manifest: sha('foreign') } },
        { destination: { generation: dest.generation + 1 } },
      ]) {
        const item = structuredClone(row);
        if (patch.command) Object.assign(item, { command: patch.command });
        if (patch.action) Object.assign(item.dispatch!, { action: patch.action });
        if (patch.missing) delete item.dispatch!.destination;
        if (patch.destination) Object.assign(item.dispatch!.destination!, patch.destination);
        await replace(item);
        try {
          await expect(repair()).rejects.toMatchObject({ reason: 'conflict' });
        } finally {
          await replace(row);
        }
      }
      for (const patch of [
        { plan: sha('another plan') },
        { mode: 'database-only' },
        { action: 'recover' },
      ]) {
        failed({ plan: dest.plan, ...patch });
        await expect(repair()).rejects.toMatchObject({ reason: 'conflict' });
      }
      failed({ plan: dest.plan });
      const recovery = await repair();
      expect(recovery.challenge).toMatchObject({
        environment: {
          ...environment,
          action: 'env recover',
          previous: 'attention',
          repairOf: { operation: queued.operation, digest: row.digest, plan: dest.plan },
        },
      });
      const guard = vi.fn();
      failed({ plan: sha('superseded') });
      await expect(recovery.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
      expect(guard).not.toHaveBeenCalled();
      failed({ plan: dest.plan });
      expect((await port.read(queued.operation)).status).toMatchObject({
        state: 'uncertain',
        recoverable: false,
      });
      await recovery.withdraw();
      const current = await repair();
      expect(await current.claim(true, guard)).toMatchObject({
        action: 'env recover',
        state: 'queued',
      });
      expect(guard).toHaveBeenCalled();
      await checkDispatchFences(store, current, 'env recover');
      await current.withdraw();
    }, 'held');
  } finally {
    host.mockRestore();
  }
});

it('allows fencing only the original pending edit and never replays it when the ticket changes', async () => {
  await withStudy(async ({ sign, environment, store, port, overlay }) => {
    const edit = await sign({
      action: 'db edit',
      environment,
      edit: { kind: 'update', before: 1, after: 2 },
    });
    const queued = await edit.claim(true, () => {}, {
      approved: Date.now(),
      monotonic: performance.now(),
    });
    const target = { ...environment, revision: environment.revision + 1 };
    const reconcile = () => sign({ action: 'db reconcile', environment: target });
    const pending = (patch: object) =>
      overlay((s) => {
        const w = s.state.work.get(target.copy)!;
        w.revision = target.revision;
        w.pending = {
          id: queued.operation,
          kind: 'update',
          revision: target.revision,
          before: sha('before'),
          after: sha('after'),
          digest: sha('unknown'),
          ...patch,
        };
      });
    pending({});
    await expect(reconcile()).rejects.toMatchObject({ reason: 'busy' });
    const row = await loseWriter(store, queued.operation);
    for (const patch of [
      { digest: sha('other edit') },
      { id: randomUUID() },
      { revision: environment.revision },
    ]) {
      pending({ digest: row.digest, ...patch });
      await expect(reconcile()).rejects.toMatchObject({ reason: 'conflict' });
    }
    pending({ digest: row.digest });
    const replace = (item: Activity) =>
      access(store, true, async (s) => transaction(s.db, () => put(s, item)));
    for (const patch of [
      { missing: true },
      { binding: { copy: randomUUID() } },
      { binding: { generation: target.generation + 1 } },
      { binding: { ticket: randomUUID() } },
      { binding: { revision: target.revision + 1 } },
      { command: 'db query' },
    ]) {
      const item = structuredClone(row);
      if (patch.missing) delete item.dispatch!.mutation;
      if (patch.binding) Object.assign(item.dispatch!.mutation!, patch.binding);
      if (patch.command) Object.assign(item, { command: patch.command });
      await replace(item);
      try {
        await expect(reconcile()).rejects.toMatchObject({ reason: 'conflict' });
      } finally {
        await replace(row);
      }
    }
    const review = await reconcile();
    expect(review.challenge).toMatchObject({
      mutation: {
        ...target,
        action: 'db reconcile',
        pending: queued.operation,
        edit: null,
        window: 'Recovery only. No DML replay.',
      },
    });
    pending({ id: randomUUID(), digest: row.digest });
    const guard = vi.fn();
    await expect(review.claim(true, guard)).rejects.toMatchObject({ reason: 'conflict' });
    expect(guard).not.toHaveBeenCalled();
    expect((await port.read(queued.operation)).status).toMatchObject({
      state: 'uncertain',
      recoverable: false,
    });
    await review.withdraw();
    pending({ digest: row.digest });
    const current = await reconcile();
    expect(await current.claim(true, guard)).toMatchObject({
      action: 'db reconcile',
      state: 'queued',
    });
    expect(guard).toHaveBeenCalled();
    await current.withdraw();
  }, 'held');
});

// Exercise real plan signing, claim, final guard, recording and redaction. Only
// the in-process read result is synthetic. Never enter a database or browser.
async function discloseStudy(
  action: 'app logs' | 'db query' | 'finding list',
  mode:
    | 'once'
    | 'abort'
    | 'wrong-copy'
    | 'tab'
    | 'action'
    | 'binding'
    | 'seal'
    | 'command'
    | 'plan'
    | 'redaction',
  field?: { file: string; recipient: string },
) {
  const checks = [{ name: 'isolation', status: 'pass', ms: 3, reason: null }];
  const payload =
    action === 'app logs'
      ? { daemon: 'disabled', scope: 'sanitized service checks', observed: 123, events: checks }
      : action === 'db query'
        ? {
            table: 'orders',
            sort: 'stable-key-asc',
            items: [{ values: { status: 'pending', amount_cents: '2400' } }],
            next: null,
            total: 1,
            asOf: 123,
          }
        : { findings: [] };
  const abort = new AbortController();
  const read = vi.spyOn(lab, 'investigate').mockImplementation(async (c) => {
    if (c.action.command !== action) throw Error('Unexpected action');
    c.check();
    if (mode === 'abort') abort.abort();
    return {
      schema: 'freezeci.study/1',
      target: mode === 'wrong-copy' ? randomUUID() : c.action.target,
      issue: null,
      payload,
    };
  });
  try {
    await withStudy(
      async ({ port, sign, environment, overlay, capture, store }) => {
        overlay((s) => Object.assign(s.state.work.get(environment.copy)!, { checks }));
        const ticket = await sign({
          action,
          environment,
          ...(action === 'db query'
            ? {
                database: {
                  table: 'orders',
                  fields: ['status'],
                  direction: 'asc' as const,
                  limit: 1,
                  offset: 0,
                  filter: null,
                },
              }
            : {}),
        });
        const guard = vi.fn();
        const state = await ticket.claim(true, guard);
        expect(state.state).toBe('queued');
        const events = vi.fn(),
          page = vi.fn<NonNullable<Parameters<typeof ticket.start>[5]>>(),
          history = vi.fn();
        const start = () =>
          ticket.start(guard, abort.signal, undefined, undefined, events, page, history);
        if (mode === 'wrong-copy')
          await expect(start()).rejects.toMatchObject({ reason: 'untrusted' });
        else if (mode === 'once' || mode === 'abort') await start();
        else {
          // Substitute only the detached readback after the genuine terminal
          // event. The stored operation must remain complete and redacted.
          const getRecord = records.get;
          let changed = false;
          const receiptView = vi.spyOn(records, 'get').mockImplementation((s, id) => {
            const row = getRecord(s, id);
            if (id === state.operation && row?.kind === 'operation' && row.dispatch && row.result) {
              changed = true;
              if (mode === 'tab') row.dispatch.session = randomUUID();
              else if (mode === 'action') row.dispatch.action = 'facts';
              else if (mode === 'binding') row.dispatch.binding = sha('another request');
              else if (mode === 'seal') row.dispatch.digest = sha('another decision');
              else if (mode === 'command') row.command = 'pin';
              else if (mode === 'plan') row.digest = sha('another plan');
              else {
                row.result.data = { redacted: false };
                row.events.at(-1)!.result = row.result;
              }
            }
            return row;
          });
          try {
            await expect(start()).rejects.toMatchObject({ reason: 'conflict' });
            expect(changed).toBe(true);
          } finally {
            receiptView.mockRestore();
          }
        }
        const receipt = await port.read(state.operation);
        expect(receipt.status).toMatchObject({ action, state: 'complete', sequence: 2 });
        if (mode !== 'abort') await expect(start()).rejects.toMatchObject({ reason: 'conflict' });
        expect(read).toHaveBeenCalledOnce();
        const deliver = mode === 'once';
        expect(events).toHaveBeenCalledTimes(Number(deliver && action === 'app logs'));
        expect(page).toHaveBeenCalledTimes(Number(deliver && action === 'db query'));
        expect(history).toHaveBeenCalledTimes(Number(deliver && action === 'finding list'));
        if (deliver) {
          if (action === 'app logs')
            expect(events).toHaveBeenCalledWith({
              generation: 2,
              revision: 1,
              at: 123,
              events: [{ stage: 'isolation', state: 'pass', ms: 3 }],
            });
          else if (action === 'db query') {
            const result = { rows: [['pending']], at: 123, total: 1, next: null };
            if (!field) expect(page).toHaveBeenCalledWith(result);
            else {
              expect(ticket.challenge.database?.disclosure).toContain('No export is approved');
              expect(page).toHaveBeenCalledWith({
                ...result,
                offer: expect.objectContaining({
                  ...field,
                  command: 'exchange report',
                  kind: 'field',
                  target: capture,
                  fields: { table: 'orders', field: 'status', value: 'pending' },
                }),
              });
              const { offer } = page.mock.calls[0]![0];
              if (!offer) throw Error('Missing field review');
              expect(JSON.stringify(offer)).not.toContain('amount_cents');
              await access(store, false, async (s) => {
                verifySupport(s, offer, offer.request);
                expect(() =>
                  verifySupport(
                    s,
                    { ...offer, fields: { ...offer.fields, value: 'paid' } },
                    offer.request,
                  ),
                ).toThrow(/^denied$/);
                expect(JSON.stringify(get(s, state.operation))).not.toContain(offer.proof);
              });
            }
          } else
            expect(history).toHaveBeenCalledWith(
              expect.objectContaining({
                runs: [],
                findings: [],
                historySeal: expect.stringMatching(/^[a-f0-9]{64}$/),
              }),
            );
        }
      },
      action,
      field,
    );
  } finally {
    read.mockRestore();
  }
}
it('delivers one sanitized service summary and no second projection on replay', async () =>
  discloseStudy('app logs', 'once'));
it('withholds a completed disclosure if the tab, approval or receipt changes before delivery', async () => {
  for (const mode of ['tab', 'action', 'binding', 'seal', 'command', 'plan', 'redaction'] as const)
    await discloseStudy('app logs', mode);
}, 30000);
it('withholds a mismatched service summary without rewriting a completed operation', async () =>
  discloseStudy('app logs', 'wrong-copy'));
it('discloses only the requested database column and redacts the native receipt', async () =>
  discloseStudy('db query', 'once'));
it('binds a separate field review to exactly one signed cell without exporting it', async () =>
  discloseStudy('db query', 'once', {
    file: 'field.freezeci',
    recipient: 'age1' + 'q'.repeat(58),
  }));
it('discards the result if the requesting tab closes after the final read guard', async () =>
  discloseStudy('db query', 'abort'));
it('projects a sealed empty finding history only once', async () =>
  discloseStudy('finding list', 'once'));
// A matching copy is insufficient: findings must agree with its exact
// observed history. Unsigned conclusions cannot become adjudicated evidence.
async function readFindings(substituted: boolean) {
  await withStudy(async ({ sign, environment, capture, overlay, port }) => {
    const runs: Note[] = experiments(true).map((n) => ({
      ...n,
      ...environment,
      capture,
      fields: {
        ...n.fields,
        mutableRevision: environment.revision,
        initialEvidence: input.manifest,
      },
    }));
    const experiment = runs[0]!.id,
      other = runs[3]!.id;
    const findings: Note[] = [
      {},
      { counterevidence: other, review: 'inconclusive' },
      { experiment: randomUUID() },
      { counterevidence: randomUUID() },
      { counterevidence: experiment },
      { review: 'supported', counterevidence: other },
      { review: 'contradicted', observation: 'controlled-seed-v1', counterevidence: runs[2]!.id },
      {
        review: 'supported',
        observation: 'controlled-seed-v1',
        counterevidence: other,
        hypothesis: 'build-sensitive',
      },
      { review: 'supported', observation: 'controlled-seed-v1', counterevidence: other },
      { observation: 'passed' },
      { hypothesis: 'unknown' },
      { review: 'decided' },
    ].map((patch, index) => ({
      id: randomUUID(),
      kind: 'finding',
      at: 100 + index,
      capture,
      ...environment,
      fields: {
        experiment,
        counterevidence: null,
        hypothesis: 'seed-sensitive',
        review: 'open',
        observation: 'matching-failure',
        ...patch,
      },
    }));
    overlay((s) => {
      for (const note of [...runs, ...findings]) s.state.notes.set(note.id, note);
    });
    const ticket = await sign({ action: 'finding list', environment });
    const state = await ticket.claim(true, () => {});
    const deliver = vi.fn<NonNullable<Parameters<typeof ticket.start>[6]>>();
    const read = vi.spyOn(lab, 'investigate').mockImplementation(async (c) => {
      if (c.action.command !== 'finding list') throw Error('Unexpected action');
      c.check();
      return {
        schema: 'freezeci.study/1',
        target: c.action.target,
        issue: null,
        payload: { findings: substituted ? findings.slice(1) : findings },
      };
    });
    try {
      const start = () =>
        ticket.start(() => {}, undefined, undefined, undefined, undefined, undefined, deliver);
      if (substituted) {
        await expect(start()).rejects.toMatchObject({ reason: 'untrusted' });
        expect(deliver).not.toHaveBeenCalled();
      } else {
        await start();
        expect(deliver).toHaveBeenCalledOnce();
        const projection = deliver.mock.calls[0]![0];
        expect(projection).toMatchObject({ contrast: null, more: false, otherFindings: true });
        expect(projection.runs).toHaveLength(4);
        expect(projection.findings).toStrictEqual([
          { at: 100, run: 1, other: null, hypothesis: 'seed-sensitive', review: 'open' },
          { at: 101, run: 1, other: 4, hypothesis: 'seed-sensitive', review: 'inconclusive' },
        ]);
      }
      expect((await port.read(state.operation)).status).toMatchObject({
        state: 'complete',
        action: 'finding list',
      });
      expect(read).toHaveBeenCalledOnce();
    } finally {
      read.mockRestore();
    }
  }, 'finding list');
}
it('withholds findings with bad references, classifications and unverified conclusions', async () =>
  readFindings(false));
it('refuses a changed findings page even when the native operation completed', async () =>
  readFindings(true));

it('does not infer edit, application or control grants from the visible copy list', async () => {
  await withStudy(async ({ store, capture, environment, overlay }) => {
    const readOnly = await openDispatch(
      store,
      {
        project: 'checkout',
        capture,
        history: true,
        workingCopies: true,
      },
      outcome,
    );
    const second = randomUUID();
    const first = environment.copy;
    overlay((s) => {
      const current = s.state.work.get(first)!;
      Object.assign(current, {
        edits: [{ kind: 'update', revision: 1, at: 122, outcome: 'committed' }],
      });
      s.state.work.set(second, {
        ...current,
        copy: second,
        phase: 'stopped',
        mode: 'database-only',
      });
    });
    try {
      const { revision } = await readOnly.check();
      const view = await readOnly.environments!(revision, () => true);
      expect(view.items.map((item) => item.copy)).toEqual([first, second].sort());
      for (const item of view.items) {
        expect(item).toMatchObject({
          lastEdit: null,
          controls: [],
          editDatabase: false,
          prepared: null,
          reviewApplication: false,
          reviewLogs: false,
          reviewRuns: false,
        });
      }
    } finally {
      readOnly.history!.close();
    }
  });
});

it('keeps residual, pending and unhealthy generations separate and suppresses unsafe controls', async () => {
  await withStudy(async ({ port, environment, overlay }) => {
    const { revision } = await port.check();
    const list = () => port.environments!(revision, () => true);
    const copy = environment.copy;
    const edit = { kind: 'update', revision: 1, at: 122, outcome: 'committed' };
    overlay((s) => {
      const current = s.state.work.get(copy)!;
      Object.assign(current, {
        action: 'inspect',
        idleMinutes: 0,
        checks: [{ status: 'pass' }, { status: 'failed' }, { status: 'skipped' }],
        lastActive: 120,
        edits: [{ ...edit, privateValue: 'marker' }],
      });
      const add = (key: string, extra: object) =>
        s.state.work.set(key, Object.assign({ ...current, copy: key }, extra));
      add(randomUUID(), { phase: 'removed' });
      add(randomUUID(), { capture: randomUUID() });
      add(randomUUID(), { manifest: sha('other') });
      add(randomUUID(), {
        lastActive: 119,
        phase: 'stopped',
        parent: { generation: 1, checkpoint: null },
      });
      add(randomUUID(), {
        lastActive: 118,
        phase: 'attention',
        parent: { generation: 1, checkpoint: randomUUID() },
      });
      add(randomUUID(), { lastActive: 117, pending: { id: randomUUID() } });
      const stranded = randomUUID();
      add(stranded, { lastActive: 116 });
      add(randomUUID(), { copy: stranded, slot: randomUUID() });
    });
    const view = await list();
    expect(view.checkpoints).toBe(true);
    expect(view.more).toBe(false);
    expect(view.items.map((w) => [w.number, w.recovery, w.origin, w.verified, w.controls])).toEqual(
      [
        [1, 'none', 'original', true, ['env stop', 'env inspect']],
        [2, 'none', 'working-copy', false, ['env resume', 'env remove']],
        [3, 'attention', 'checkpoint', false, ['env recover']],
        [4, 'pending-edit', 'original', false, []],
        [5, 'residual', 'original', false, []],
      ],
    );
    expect(view.items[0]).toMatchObject({
      copy,
      lastEdit: edit,
      verification: { passed: 1, failed: 1, skipped: 1 },
      editDatabase: true,
      reviewApplication: true,
      reviewLogs: true,
      reviewRuns: true,
    });
    expect(JSON.stringify(view)).not.toContain('marker');
    for (const patch of [
      { copy: randomUUID() },
      { edits: [{ ...edit, outcome: 'unknown' }] },
      { edits: [{ ...edit, kind: 'unknown' }] },
    ]) {
      overlay((s) => {
        Object.assign(s.state.work.get(copy)!, patch);
      });
      await expect(list()).rejects.toMatchObject({ reason: 'untrusted' });
    }
  });
});

it('limits checkpoint navigation to the newest twenty and preserves off-page parent indicators', async () => {
  await withStudy(async ({ port, id, other, overlay }) => {
    const { revision } = await port.check();
    overlay((s) => {
      const parent = s.state.snapshots.get(id)!;
      const child = s.state.snapshots.get(other)!;
      Object.assign(parent, { created: 1 });
      Object.assign(child, { created: 2 });
      for (let index = 3; index <= 21; index++) {
        const key = randomUUID();
        s.state.snapshots.set(key, {
          ...child,
          id: key,
          created: index,
          source: { ...child.source, checkpoint: index === 21 ? other : id },
        });
      }
      const outside = randomUUID();
      s.state.snapshots.set(outside, {
        ...child,
        capture: randomUUID(),
        id: outside,
        created: 22,
        source: { ...child.source, checkpoint: null },
      });
    });
    const view = await port.checkpoints!(revision, () => true);
    expect(view.items).toHaveLength(20);
    expect(view.more).toBe(true);
    expect(view.compareRows).toBe(true);
    expect(view.items[0]).toMatchObject({
      number: 1,
      created: 21,
      ancestor: true,
      parent: 20,
      dependents: 0,
    });
    expect(view.items.at(-1)).toMatchObject({
      number: 20,
      id: other,
      created: 2,
      ancestor: true,
      parent: null,
      dependents: 1,
    });
    expect(JSON.stringify(view)).not.toContain(id);
  });
});

it('requires intact checkpoint ancestry and protects a checkpoint with dependents before proposing a change', async () => {
  await withStudy(async ({ check, environment, id, other, overlay }) => {
    const compare = { action: 'checkpoint compare', checkpoint: { id, other } } as const;
    await check(compare, { command: 'checkpoint compare', target: id, other });
    await check({ action: 'checkpoint remove', checkpoint: { id } }, 'protected');
    await check(
      { action: 'checkpoint remove', checkpoint: { id: other } },
      { command: 'checkpoint remove', target: other },
    );
    await check(
      { action: 'env reset', environment, checkpoint: { id, loss: 'safety' } },
      { command: 'env reset', target: environment.copy, source: id, loss: 'safety' },
    );
    await check(
      { action: 'checkpoint create', environment, checkpoint: { label: 'before-edit' } },
      { command: 'checkpoint create', target: environment.copy, label: 'before-edit' },
    );
    await check({ ...compare, checkpoint: { id, other: id } }, 'denied');
    await check({ ...compare, checkpoint: { id } }, 'denied');
    await check({ ...compare, checkpoint: { other } }, 'denied');
    await check({ ...compare, checkpoint: { id, other, loss: 'discard' } }, 'denied');
    await check({ ...compare, environment }, 'denied');
    await check({ ...compare, checkpoint: { id, other, label: 'ambiguous' } }, 'denied');
    await check({ action: 'env duplicate', environment, checkpoint: { id } }, 'denied');
    await check(
      { action: 'checkpoint create', environment, checkpoint: { id, label: 'foreign' } },
      'denied',
    );
    const verify = { action: 'checkpoint verify', checkpoint: { id: other } } as const;
    await check(
      { action: 'env reset', environment, checkpoint: { loss: 'safety' } },
      { command: 'env reset', target: environment.copy, source: 'original', loss: 'safety' },
    );
    for (const intent of [
      { action: 'env reset', checkpoint: { id, loss: 'discard' } },
      { action: 'env reset', environment, checkpoint: { id, loss: 'safety', label: 'ambiguous' } },
      { action: 'env duplicate', environment, checkpoint: { label: 'ambiguous' } },
      { action: 'env duplicate', environment, checkpoint: { loss: 'discard' } },
      { action: 'checkpoint create', environment, checkpoint: {} },
      { ...verify, environment },
      { ...verify, checkpoint: { id, other } },
      { ...verify, checkpoint: { id, label: 'unexpected' } },
      { ...verify, checkpoint: { id, loss: 'safety' } },
    ] satisfies RequestFields[])
      await check(intent, 'denied');
    overlay((s) => {
      s.state.snapshots.get(id)!.mode = 'database-only';
    });
    await check(
      { action: 'env reset', environment, checkpoint: { id, loss: 'discard' } },
      'denied',
    );
    overlay((s) => {
      s.state.snapshots.delete(id);
    });
    await check(verify, 'untrusted');
    for (const patch of [
      { id: randomUUID() },
      { library: randomUUID() },
      { capture: randomUUID() },
      { manifest: sha('foreign') },
      { mode: 'database-only' },
      { source: { checkpoint: other } },
    ]) {
      overlay((s) => {
        Object.assign(s.state.snapshots.get(id)!, patch);
      });
      await check(verify, 'untrusted');
    }
    overlay((s) => {
      Object.assign(s.state.snapshots.get(other)!, { profile: 'reservation' });
    });
    await check(compare, 'conflict');
    overlay((s) => {
      Object.assign(s.state.snapshots.get(other)!, { capture: randomUUID() });
    });
    await check(verify, 'unavailable');
  });
}, 15000);
it('rejects stale or ineligible working copies before runtime, rerun and database proposals', async () => {
  await withStudy(async ({ check, environment, overlay }) => {
    const target = environment.copy;
    for (const action of [
      'app inspect',
      'app files',
      'app logs',
      'app prepare',
      'finding list',
    ] as const)
      await check({ action, environment }, { command: action, target });
    await check(
      { action: 'app preview', environment },
      { command: 'app preview', target, browser: 'chromium' },
    );
    for (const from of ['clean', 'captured'] as const)
      await check(
        { action: 'rerun', environment, from },
        { command: 'rerun', target, browser: 'chromium', from },
      );
    const inspect = { action: 'app inspect', environment } as const;
    await check(
      { action: 'db edit', environment, edit: { kind: 'update', before: 11, after: 11 } },
      'denied',
    );
    for (const patch of [{ generation: 1 }, { revision: 0 }, { copy: randomUUID() }])
      await check({ ...inspect, environment: { ...environment, ...patch } }, 'unavailable');
    for (const patch of [
      { mode: 'database-only' },
      { deleting: true },
      { detach: 'db' },
      { pending: {} },
      { phase: 'stopped' },
      { phase: 'removed' },
      { result: 'failed' },
      { sealed: false },
      { capture: randomUUID() },
      { manifest: sha('other') },
    ]) {
      overlay((s) => {
        Object.assign(s.state.work.get(target)!, patch);
      });
      await check(inspect, 'unavailable');
    }
    overlay((s) => {
      const work = s.state.work.get(target)!;
      s.state.work.set(randomUUID(), { ...work, slot: randomUUID() });
    });
    await check(inspect, 'unavailable');
    await check(
      { action: 'db edit', environment, edit: { kind: 'insert', key: 4, value: 43 } },
      'unavailable',
    );
  });
}, 15000);
it('binds a finding to the current isolated experiments and refuses unsupported adjudication', async () => {
  await withStudy(async ({ check, environment, overlay, capture }) => {
    const target = environment.copy;
    const runs: Note[] = experiments(true).map((n) => ({
      ...n,
      ...environment,
      capture,
      fields: { ...n.fields, initialEvidence: input.manifest },
    }));
    overlay((s) => {
      for (const run of runs) s.state.notes.set(run.id, run);
    });
    const seal = () => sha(canonical({ runs, findings: [], older: false, more: false }));
    const experiment = runs[0]!.id,
      counterevidence = runs[3]!.id;
    const lead = {
      experiment,
      counterevidence,
      historySeal: seal(),
      hypothesis: 'seed-sensitive',
      review: 'open',
    } as const;
    const intent = { action: 'finding record', environment, lead } as const;
    const proposal = {
      command: 'finding record',
      target,
      observation: 'matching-failure',
      experiment,
      counterevidence,
      hypothesis: 'seed-sensitive',
      review: 'open',
    };
    await check(intent, proposal);
    await check(
      { ...intent, lead: { ...lead, review: 'inconclusive', counterevidence: null } },
      { ...proposal, review: 'inconclusive', counterevidence: null },
    );
    for (const patch of [
      { experiment: randomUUID() },
      { counterevidence: experiment },
      { counterevidence: randomUUID() },
      { historySeal: sha('stale') },
      { review: 'supported' },
      { review: 'contradicted', hypothesis: 'build-sensitive' },
      { review: 'supported', experiment: runs[1]!.id },
      { review: 'contradicted', counterevidence: runs[2]!.id },
    ] as const)
      await check({ ...intent, lead: { ...lead, ...patch } }, 'denied');
    for (const index of [0, 3]) {
      const fields = runs[index]!.fields;
      for (const patch of [{ isolated: false }, { initialEvidence: sha('other') }]) {
        runs[index]!.fields = { ...fields, ...patch };
        await check({ ...intent, lead: { ...lead, historySeal: seal() } }, 'denied');
      }
      runs[index]!.fields = fields;
    }
    await check(intent, proposal);
  });
}, 15000);

it('requires four owned rerun receipts in order and never reopens a reviewed contrast', async () => {
  await withStudy(async ({ sign, environment, capture, overlay, port }) => {
    const runs: Note[] = [];
    const findings: Note[] = [];
    overlay((s) => {
      for (const row of [...runs, ...findings]) s.state.notes.set(row.id, row);
    });
    // Replace only the isolated worker. Keep signing, consent, dispatch, exit handling,
    // redacted receipt storage and one-tab delivery on the actual local path.
    const worker = vi.spyOn(lab, 'investigate').mockImplementation(async (c) => {
      c.check();
      const action = c.action;
      if (
        action.command !== 'rerun' &&
        action.command !== 'finding record' &&
        action.command !== 'finding list'
      )
        throw Error('Unexpected study command');
      return {
        schema: 'freezeci.study/1',
        target: action.target,
        issue: null,
        payload:
          action.command === 'rerun'
            ? { exit: { kind: 'exit', code: action.from === 'captured' ? 1 : 0 } }
            : { findings },
      };
    });
    try {
      for (const sample of experiments(true)) {
        const from = sample.fields.startedFrom === 'clean' ? 'clean' : 'captured';
        const ticket = await sign({ action: 'rerun', from, environment });
        const { operation: id } = await ticket.claim(true, () => {});
        await ticket.start(() => {});
        expect((await port.read(id)).status).toMatchObject({
          state: 'complete',
          action: 'rerun',
          receipt: { exit: from === 'captured' ? 1 : 0 },
        });
        runs.push({
          ...sample,
          ...environment,
          capture,
          id,
          fields: {
            ...sample.fields,
            owner: id,
            mutableRevision: environment.revision,
            initialEvidence: input.manifest,
          },
        });
      }
      const seal = () => sha(canonical({ runs, findings, more: false, older: false }));
      const orderedRuns = runs.map((n) => n.id);
      const lead = {
        experiment: orderedRuns[0]!,
        counterevidence: orderedRuns[3]!,
        hypothesis: 'seed-sensitive',
        review: 'supported',
      } as const;
      const decide = () =>
        sign({ action: 'finding record', environment, lead: { ...lead, historySeal: seal() } });
      const read = records.get;
      // Only alter detached receipt views. None of these substitutions may enable a decision.
      for (const patch of [
        { action: 'app logs' as const },
        { phase: 'denied' as const },
        { actor: sha('foreign actor') },
        { scope: sha('foreign library') },
      ]) {
        const changed = vi.spyOn(records, 'get').mockImplementation((s, id) => {
          const row = read(s, id);
          if (id !== orderedRuns[1] || row?.kind !== 'operation' || !row.dispatch) return row;
          return { ...row, dispatch: { ...row.dispatch, ...patch } };
        });
        try {
          await expect(decide()).rejects.toMatchObject({ reason: 'denied' });
        } finally {
          changed.mockRestore();
        }
      }
      const ticket = await decide();
      expect(ticket.challenge).toMatchObject({
        run: {
          historySeal: seal(),
          orderedRuns,
          request: { command: 'finding record', observation: 'controlled-seed-v1', ...lead },
        },
      });
      const { operation: id } = await ticket.claim(true, () => {});
      await ticket.start(() => {});
      findings.push({
        kind: 'finding',
        id,
        at: 5,
        capture,
        ...environment,
        fields: {
          ...lead,
          observation: 'controlled-seed-v1',
        },
      });
      await expect(decide()).rejects.toMatchObject({ reason: 'denied' });
      const list = await sign({ action: 'finding list', environment });
      await list.claim(true, () => {});
      const deliver = vi.fn<NonNullable<Parameters<typeof list.start>[6]>>();
      await list.start(() => {}, undefined, undefined, undefined, undefined, undefined, deliver);
      expect(deliver).toHaveBeenCalledOnce();
      expect(deliver.mock.calls[0]![0]).toMatchObject({
        contrast: null,
        otherFindings: false,
        findings: [{ at: 5, run: 1, other: 4, hypothesis: 'seed-sensitive', review: 'supported' }],
      });
      expect(worker).toHaveBeenCalledTimes(6);
    } finally {
      worker.mockRestore();
    }
  }, 'contrast');
}, 30000);

it('allows only the newest different image from the same capture for a replacement proposal', async () => {
  await withStudy(async ({ check, environment, overlay }) => {
    const target = environment.copy;
    const current = sha('current'),
      older = randomUUID(),
      eligible = randomUUID(),
      same = randomUUID(),
      foreign = randomUUID(),
      crossed = randomUUID();
    overlay((s) => {
      const w = s.state.work.get(target)!;
      Object.assign(w, { image: current });
      for (const id of [older, eligible, same, foreign, crossed]) {
        s.state.builds.set(id, {
          id: id === crossed ? randomUUID() : id,
          capture: id === foreign ? randomUUID() : w.capture,
          image: id === same ? current : sha(id),
        } as Parameters<typeof s.state.builds.set>[1]);
      }
    });
    const intent = { action: 'app replace', environment } as const;
    await check(intent, 'denied');
    for (const build of [older, same, foreign, crossed, randomUUID()])
      await check({ ...intent, build }, 'conflict');
    await check(
      { ...intent, build: eligible },
      { command: 'app replace', target, build: eligible },
    );
  });
});

it('checks column policy, numeric filters and page boundaries before reviewing a database read', async () => {
  await withStudy(async ({ check, environment, overlay }) => {
    const target = environment.copy;
    const base = { table: 'orders', direction: 'asc' as const, limit: 1 };
    const database = { ...base, fields: ['status', 'amount_cents'], filter: null, offset: 0 };
    const read = { action: 'db query' as const, environment, database };
    await check(read, { command: 'db query', target, query: base });
    const continuation = {
      ...base,
      cursor: 'second',
      filter: { field: 'amount_cents', equals: '-2147483648' },
    };
    await check(
      { ...read, database: { ...database, ...continuation, offset: 1 } },
      { command: 'db query', target, query: continuation },
    );
    for (const patch of [
      { table: 'inventory' },
      { fields: [] },
      { fields: ['status', 'status'] },
      { fields: ['marker'] },
      { fields: ['unknown'] },
      { offset: 0.5 },
      { offset: 101 },
      { offset: -1 },
      { offset: 1 },
      { cursor: 'first' },
      { limit: 21 },
      { extra: 'no' },
      { filter: { field: 'marker', equals: 'x' } },
      { filter: { field: 'status', equals: 'Bad value' } },
      ...['01', '2147483648', '-2147483649'].map((equals) => ({
        filter: { field: 'amount_cents', equals },
      })),
    ])
      await check({ ...read, database: { ...database, ...patch } }, 'denied');
    await check(
      { action: 'db edit', environment, edit: { kind: 'update', before: 2, after: 2 } },
      'denied',
    );
    for (const patch of [
      { verified: false },
      { verifiedAt: null },
      { build: randomUUID() },
      { pending: {} },
      { dirty: true, verified: false, edits: [{ revision: 0 }] },
    ]) {
      overlay((s) => {
        Object.assign(s.state.work.get(target)!, patch);
      });
      await check(read, 'unavailable');
    }
    overlay((s) => {
      Object.assign(s.state.work.get(target)!, {
        dirty: true,
        verified: false,
        edits: [{ revision: 1 }],
      });
    });
    await check(read, { command: 'db query', target, query: base });
  });
}, 15000);

const badProjection = expect.objectContaining({ reason: 'untrusted' });
it('compares rerun inputs by page position and withholds native identifiers and exit details', () => {
  const runs = experiments(true);
  runs[1]!.fields.exit = { kind: 'signal', signal: 'SIGTERM' };
  runs[2]!.fields.exit = { kind: 'unknown', details: 'hidden' };
  runs[3]!.fields.browser = null;
  runs[3]!.fields.build = 'different';
  const rows = projectRuns(runs, 'manifest');
  expect(rows.map((r) => [r.source, r.profile, r.build, r.seed])).toEqual([
    [1, 1, 1, 1],
    [1, 1, 1, 2],
    [1, 1, 1, 1],
    [1, 1, 4, 2],
  ]);
  expect(rows.map((r) => r.exit)).toEqual([
    { kind: 'exit', code: 1 },
    { kind: 'signal' },
    { kind: 'unknown' },
    { kind: 'exit', code: 0 },
  ]);
  expect(rows.map((r) => r.browser)).toEqual([true, true, true, false]);
  for (const secret of [
    ...runs.map((n) => n.id),
    'manifest',
    '-digest',
    'SIGTERM',
    'pinned',
    'hidden',
    'different',
    'checkout',
  ])
    expect(JSON.stringify(rows)).not.toContain(secret);
  expect(projectRuns(runs.slice(2), 'manifest')[1]).toMatchObject({ source: 1, build: 2, seed: 2 });
  expect(projectRuns([], 'manifest')).toEqual([]);
});
it('rejects malformed, duplicated or foreign rerun rows before returning any history', () => {
  const [first, second] = experiments(true);
  const bad = (rows: Note[]) => expect(() => projectRuns(rows, 'manifest')).toThrow(badProjection);
  bad([first!, first!]);
  bad(Array.from({ length: 21 }, () => experiments(true)[0]!));
  bad([{ ...first!, kind: 'mutation' }]);
  for (const patch of [
    { at: NaN },
    { at: -1 },
    { at: 8640000000000001 },
    { generation: 0 },
    { generation: 1.5 },
    { revision: -1 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
  ])
    bad([
      { ...first!, ...patch, fields: { ...first!.fields, mutableRevision: patch.revision ?? 0 } },
    ]);
  for (const patch of [
    { view: 'inspect' },
    { browser: { name: 'private' } },
    { initialEvidence: 'other' },
    { owner: randomUUID() },
    { isolated: false },
    { mutableRevision: 1 },
    { appChanged: 'false' },
    { sourceDirty: 0 },
    { signature: null },
    { signature: { version: 2 } },
    { signature: { version: 1, baseline: 'private', observed: 'unknown' } },
    { exit: null },
    { exit: { kind: 'raw' } },
    ...['0', -1, 2.5, 256].map((code) => ({ exit: { kind: 'exit', code } })),
    { source: '' },
    { profile: 1 },
    { build: null },
    { seed: '' },
    { startedFrom: 'latest' },
    { status: 'OK' },
    { classification: 'guessed' },
  ])
    bad([first!, { ...second!, fields: { ...second!.fields, ...patch } }]);
});
function resultFor(target: string, payload: unknown) {
  return { schema: 'freezeci.study/1', target, issue: null, payload };
}
it('only projects facts from the exact masked single-row read without coercing unexpected native values', () => {
  const target = randomUUID();
  const order = { marker: '[masked]', amount_cents: '2400', status: 'pending' };
  const page = { table: 'orders', total: 1, next: null, asOf: 10, items: [{ values: order }] };
  const base = resultFor(target, page);
  const facts = (data: unknown) => projectFacts(data, target, 'orders');
  expect(facts(base)).toEqual({ table: 'orders', amountCents: 2400, status: 'pending', at: 10 });
  for (const data of [
    null,
    { ...base, schema: 'unknown' },
    { ...base, target: randomUUID() },
    { ...base, issue: 'failure' },
    resultFor(target, null),
  ])
    expect(() => facts(data)).toThrow(badProjection);
  for (const patch of [
    { table: 'payments' },
    { total: 2 },
    { next: 'more' },
    { items: null },
    { items: [] },
    { items: [null] },
    { items: [{}] },
    { asOf: '10' },
    { asOf: -1 },
    { asOf: 0.25 },
    { asOf: 8640000000000001 },
  ])
    expect(() => facts(resultFor(target, { ...page, ...patch }))).toThrow(badProjection);
  for (const patch of [
    { marker: 'unmasked' },
    { status: 'unexpected' },
    { amount_cents: 2400 },
    { amount_cents: ['2400'] },
    { amount_cents: '002400' },
    { amount_cents: '100000' },
  ])
    expect(() =>
      facts(resultFor(target, { ...page, items: [{ values: { ...order, ...patch } }] })),
    ).toThrow(badProjection);
  const stock = (sku: unknown, available: unknown) =>
    projectFacts(
      resultFor(target, { ...page, table: 'inventory', items: [{ values: { sku, available } }] }),
      target,
      'inventory',
    );
  expect(stock('1', '0')).toEqual({ table: 'inventory', at: 10, sku: 1, available: 0 });
  for (const bad of [null, 0, ['2'], '01', '999999', '-1']) {
    expect(() => stock(bad, '1')).toThrow(badProjection);
    expect(() => stock('1', bad)).toThrow(badProjection);
  }
  expect(() => stock('0', '3')).toThrow(badProjection);
});

it('checks ordered page bounds, continuation and the reviewed filter before projecting a row', () => {
  const target = randomUUID();
  const query = {
    table: 'orders',
    fields: ['amount_cents', 'status'],
    direction: 'asc' as const,
    limit: 1,
    offset: 0,
    filter: { field: 'status', equals: 'pending' },
  };
  const values = { marker: '[masked]', amount_cents: '2400', status: 'pending' };
  const item = { record: 'unpublished', values };
  const page = {
    table: 'orders',
    sort: 'stable-key-asc',
    total: 2,
    asOf: 11,
    items: [item],
    next: 'continuation',
  };
  const base = resultFor(target, page);
  const read = (data: unknown) => projectPage(data, target, query);
  const at = (patch: object) => read(resultFor(target, { ...page, ...patch }));
  expect(read(base)).toEqual({
    at: 11,
    total: 2,
    rows: [['2400', 'pending']],
    next: 'continuation',
  });
  for (const amount_cents of ['-2147483648', '2147483647']) {
    expect(at({ items: [{ values: { ...values, amount_cents } }] }).rows).toEqual([
      [amount_cents, 'pending'],
    ]);
  }
  expect(at({ total: 0, items: [], next: null })).toEqual({
    at: 11,
    total: 0,
    rows: [],
    next: null,
  });
  for (const data of [
    null,
    { ...base, target: randomUUID() },
    { ...base, issue: 'wrong' },
    resultFor(target, null),
  ])
    expect(() => read(data)).toThrow(badProjection);
  for (const patch of [
    { table: 'inventory' },
    { sort: 'stable-key-desc' },
    { asOf: -1 },
    { asOf: NaN },
    { asOf: 8640000000000001 },
    { total: 1.5 },
    { total: -1 },
    { total: 102 },
    { total: 1 },
    { items: {} },
    { items: [] },
    { items: [null] },
    { items: [item, item] },
    { next: 'x'.repeat(513) },
    { next: '' },
    { next: null },
  ])
    expect(() => at(patch)).toThrow(badProjection);
  for (const changes of [
    { amount_cents: 2400 },
    { amount_cents: '2147483648' },
    { amount_cents: '-2147483649' },
    { amount_cents: '-0' },
    { status: 'pending.' },
    { status: 'confirmed' },
  ])
    expect(() => at({ items: [{ values: { ...values, ...changes } }] })).toThrow(badProjection);
});

it('retains aligned checkpoint totals but never sends masked keys, raw rows or another selected pair', () => {
  const first = randomUUID(),
    second = randomUUID();
  const opts = { table: 'orders', page: 1, changesOnly: true };
  const pair = { left: { id: first }, right: { id: second }, alignment: 'stable-keys' };
  const empty = { left: 0, right: 0, added: 0, removed: 0, modified: 0 };
  const totals = { table: 'orders', left: 2, right: 2, added: 1, removed: 1, modified: 1 };
  const other = [
    { table: 'payments', ...empty },
    { table: 'deliveries', ...empty },
  ];
  const a = { marker: '[masked]', amount_cents: '2400', status: 'pending' };
  const b = { ...a, status: 'confirmed' };
  const rows = [
    { before: null, after: b },
    { before: a, after: null },
    { before: a, after: b },
  ];
  const page = { total: 3, rows };
  const summary = { ...totals, page };
  const payload = { ...pair, tables: [summary, ...other] };
  const data = resultFor(first, payload);
  const selected = (input: unknown) => comparisonTotals(input, first, second, 'checkout', opts);
  // Only inventory and adjustments expose a complete stable key. Reject a
  // repeated key or a fabricated change to that key, even if all counts add up.
  const stock = (peer: string, after = peer) => {
    const same = { sku: '1', available: '3' };
    const inventory = {
      table: 'inventory',
      ...empty,
      left: 2,
      right: 2,
      modified: 1,
      page: {
        total: 2,
        rows: [
          { before: same, after: same },
          { before: { sku: peer, available: '5' }, after: { sku: after, available: '4' } },
        ],
      },
    };
    const result = resultFor(first, {
      ...pair,
      tables: [inventory, { table: 'reservations', ...empty }, { table: 'adjustments', ...empty }],
    });
    return comparisonTotals(result, first, second, 'reservation', {
      table: 'inventory',
      changesOnly: false,
      page: 1,
    });
  };
  expect(stock('2').detail?.records).toHaveLength(2);
  expect(() => stock('1')).toThrow(badProjection);
  expect(() => stock('2', '3')).toThrow(badProjection);
  expect(() =>
    selected(
      resultFor(first, {
        ...pair,
        tables: [
          { ...summary, page: { total: 3, rows: [...rows.slice(0, 2), rows[0]] } },
          ...other,
        ],
      }),
    ),
  ).toThrow(badProjection);
  expect(comparisonTotals(data, first, second, 'checkout')).toEqual({
    tables: [totals, ...other],
    detail: null,
  });
  const { detail } = selected(data);
  expect(detail).toMatchObject({ fields: ['status', 'amount_cents'], total: 3, ...opts });
  const pending = ['pending', '2400'],
    confirmed = ['confirmed', '2400'];
  const records = detail!.records;
  expect(records.map(({ before, after }) => [before, after])).toEqual([
    [null, confirmed],
    [pending, null],
    [pending, confirmed],
  ]);
  expect(new Set(records.map((r) => r.join)).size).toBe(3);
  expect(JSON.stringify(detail)).not.toContain('marker');
  for (const bad of [
    null,
    { ...data, target: second },
    { ...data, issue: 'unavailable' },
    resultFor(first, null),
  ])
    expect(() => selected(bad)).toThrow(badProjection);
  for (const bad of [
    { alignment: 'unknown' },
    { left: pair.right },
    { right: pair.left },
    { tables: {} },
    { tables: other },
    { tables: [summary, other[0], other[0]] },
  ])
    expect(() => selected(resultFor(first, { ...payload, ...bad }))).toThrow(badProjection);
  const change = (patch: object) =>
    selected(resultFor(first, { ...pair, tables: [{ ...summary, ...patch }, ...other] }));
  for (const patch of [
    { left: 3 },
    { left: -1 },
    { left: 1.5 },
    { modified: 2 },
    { added: 102 },
    { page: null },
    { page: { rows: [], total: 3 } },
    { page: { rows, total: 4 } },
  ])
    expect(() => change(patch)).toThrow(badProjection);
  for (const row of [
    { before: null, after: null },
    { before: b, after: null },
    { before: a, after: b },
    { before: a, after: a },
    { before: { ...a, status: 'private text' }, after: b },
    { before: a, after: { ...b, amount_cents: '2147483648' } },
  ])
    expect(() => change({ page: { total: 3, rows: [row, ...rows.slice(1)] } })).toThrow(
      badProjection,
    );
  for (const patch of [
    { table: 'inventory' },
    { page: 0 },
    { page: 12 },
    { page: 1.5 },
    { extra: true },
  ]) {
    expect(() => comparisonTotals(data, first, second, 'checkout', { ...opts, ...patch })).toThrow(
      expect.objectContaining({ reason: 'denied' }),
    );
  }
});

it('only returns the last sixteen matching sanitized service checks for this copy', () => {
  const copy = { copy: randomUUID(), generation: 2, revision: 1 };
  const checks = Array.from({ length: 17 }, (_, i) => ({
    name: 'database',
    status: (['pass', 'skipped', 'failed'] as const)[i % 3]!,
    ms: i,
    reason: null,
  }));
  const state = { checks, verifiedAt: 15 };
  const page = {
    daemon: 'disabled',
    scope: 'sanitized service checks',
    observed: 15,
    events: checks.slice(-16),
  };
  const data = resultFor(copy.copy, page);
  const events = (input: unknown) => serviceEvents(input, state, copy);
  for (const at of [-1, 12.5, 8640000000000001])
    expect(() =>
      serviceEvents(
        resultFor(copy.copy, { ...page, observed: at }),
        { ...state, verifiedAt: at },
        copy,
      ),
    ).toThrow(badProjection);
  expect(events(data)).toEqual({
    generation: 2,
    revision: 1,
    at: 15,
    events: page.events.map(({ name, status, ms }) => ({ stage: name, state: status, ms })),
  });
  for (const input of [
    null,
    { ...data, target: randomUUID() },
    { ...data, issue: 'unavailable' },
    resultFor(copy.copy, null),
  ])
    expect(() => events(input)).toThrow(badProjection);
  for (const patch of [
    { daemon: 'enabled' },
    { scope: 'other' },
    { observed: 12 },
    { events: null },
    { events: checks },
    { events: page.events.slice(1) },
    { events: [...page.events.slice(1), checks[0]] },
    { events: [...page.events.slice(1), { ...checks[0], ms: -1 }] },
  ])
    expect(() => events(resultFor(copy.copy, { ...page, ...patch }))).toThrow(badProjection);
  for (const patch of [
    { name: 'unexpected' },
    { ms: -1 },
    { ms: 0.1 },
    { status: 'unexpected' as (typeof checks)[number]['status'] },
  ]) {
    const bad = [{ ...checks[0]!, ...patch }];
    expect(() =>
      serviceEvents(
        resultFor(copy.copy, { ...page, events: bad }),
        { ...state, checks: bad },
        copy,
      ),
    ).toThrow(badProjection);
  }
});
