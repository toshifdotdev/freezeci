import * as space from '../../packages/storage-local/src/files.ts';
import * as records from '../../packages/storage-local/src/developer/records.ts';
import { StorageError as PackagedError } from '@freezeci/storage-local';
import { success, failure } from '../../packages/local/src/outcomes.ts';
import * as consent from '../../packages/storage-local/src/authorization.ts';
import { update } from '../../packages/storage-local/src/catalog.ts';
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
import { openDispatch } from '../../packages/storage-local/src/developer/dispatch.ts';
import { projectSnapshot } from '../../packages/storage-local/src/ledger.ts';
import { signature } from '../../packages/storage-local/src/keys.ts';
import { presentation } from '../../packages/storage-local/src/developer/presentation.ts';
import { sql, transaction } from '../../packages/storage-local/src/database.ts';
import {
  get,
  put,
  push,
  type Activity,
} from '../../packages/storage-local/src/developer/records.ts';
import { access, control } from '../../packages/storage-local/src/developer/plans.ts';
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
async function interrupted() {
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
  await projectSnapshot(store.home, store.provider, (s) => {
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
  const scoped = await openDispatch(store, { ...pick, history: true }, outcome);
  const history = scoped.history!;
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
  const deletion = await enabled.prepare({
    ...action,
    change: { name, kind: 'delete-view', revision: saved.revision },
  });
  await deletion.claim(true, () => {});
  expect((await list()).views).toEqual([]);
  expect(await audit()).toEqual(before);
});
