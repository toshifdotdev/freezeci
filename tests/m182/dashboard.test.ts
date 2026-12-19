import { randomUUID } from 'node:crypto';
import { it, expect, vi, afterEach } from 'vitest';
import { openDispatch, StorageError } from '@freezeci/storage-local';
import type * as Storage from '@freezeci/storage-local';
import {
  openDashboard,
  type Gate,
  type Terminal,
} from '../../packages/local/src/dashboard/operations.ts';
import { row, state, appearance, storageTotals } from './fixture.ts';

vi.mock('@freezeci/storage-local', async (original) => ({
  ...(await original<typeof Storage>()),
  openDispatch: vi.fn(),
}));

type Port = Awaited<ReturnType<typeof openDispatch>>;
type Ticket = Awaited<ReturnType<Port['prepare']>>;
type Grants = Omit<Parameters<typeof openDashboard>[0], 'home' | 'project' | 'capture'>;
const activity = { reviewApplication: true, reviewLogs: true, reviewRuns: true } as const;
const flush = () => new Promise<void>((done) => setImmediate(done));
const selection = { project: 'checkout', home: 'private', capture: randomUUID() } as const;
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function harness(
  answer: Terminal = async () => true,
  history: boolean | 'project' = false,
  facts = false,
  reports = false,
  grants: Grants = {},
) {
  const op = randomUUID();
  const request = {
    operation: op,
    submission: randomUUID(),
    plan: randomUUID(),
    reference: 'abc012345678',
  };
  const expected = {
    ...row(),
    operation: op,
    receipt: null,
    state: 'queued' as const,
    cancellable: true,
    sequence: 0,
  };
  let trusted = true;
  const control = new AbortController();
  const gate: Gate = { signal: control.signal, session: randomUUID(), valid: () => true };
  const claim = vi.fn<Ticket['claim']>(async (ok, guard) => {
    if (ok === true) guard();
    return expected;
  });
  const start = vi.fn<Ticket['start']>(async (guard) => guard());
  const withdraw = vi.fn<Ticket['withdraw']>(async () => {});
  const ticket: Ticket = {
    challenge: {
      expires: Date.now() + 300000,
      reference: request.reference,
    } as Ticket['challenge'],
    request,
    claim,
    start,
    withdraw,
  };
  const port: Port = {
    history: history
      ? { search: vi.fn(), inspect: vi.fn(), revoke: vi.fn(), close: vi.fn() }
      : undefined,
    environments: history === 'project' ? vi.fn<NonNullable<Port['environments']>>() : undefined,
    checkpoints: history === 'project' ? vi.fn<NonNullable<Port['checkpoints']>>() : undefined,
    storage: vi.fn<Port['storage']>(),
    prepareSupport: vi.fn<Port['prepareSupport']>(),
    dependencies: vi.fn<Port['dependencies']>(),
    saved: vi.fn<Port['saved']>(),
    preferences: vi.fn<Port['preferences']>(async (_, valid) => {
      if (!valid()) throw new StorageError('revoked');
      return appearance();
    }),
    check: vi.fn(async () => state),
    list: vi.fn(async () => [expected]),
    lookup: vi.fn(async () => undefined),
    read: vi.fn(async () => ({ status: expected, events: [] })),
    prepare: vi.fn(async () => ticket),
  };
  vi.mocked(openDispatch).mockResolvedValueOnce(port);
  const api = await openDashboard(
    facts
      ? {
          ...selection,
          history: true,
          workingCopies: true,
          reviewFacts: true,
          reviewDatabase: true,
          ...(reports
            ? { support: { file: 'check.freezeci', recipient: 'age1' + 'q'.repeat(58) } }
            : {}),
          editDatabase: true,
        }
      : history
        ? {
            ...selection,
            history: true,
            ...(history === 'project'
              ? ({
                  reviewRestore: true,
                  workingCopies: true,
                  organize: true,
                  storageSummary: true,
                  reviewCheckpoints: true,
                  ...grants,
                } as const)
              : {}),
          }
        : selection,
    answer,
    () => trusted,
  );
  const plan = () => api.preview(gate, 'pin', null, 0);
  const submit = () => api.submit(gate, request);
  return {
    trusted: (v: boolean) => {
      trusted = v;
    },
    control,
    api,
    ticket,
    request,
    port,
    gate,
    plan,
    submit,
    start,
    claim,
    withdraw,
    expected,
  };
}

const project = (grants: Grants) => harness(undefined, 'project', false, false, grants);

it('withholds scoped projections without history and without the specific terminal grant', async () => {
  for (const history of [false, true]) {
    const h = await harness(undefined, history);
    try {
      for (const name of [
        'storage',
        'dependencies',
        'saved',
        'checkpoints',
        'environments',
      ] as const)
        await expect(h.api[name](h.gate, state.revision, () => true)).rejects.toMatchObject({
          status: 404,
        });
      expect(h.api.canRestore(selection.capture)).toBe(false);
      expect(h.port.storage).not.toHaveBeenCalled();
      expect(h.port.dependencies).not.toHaveBeenCalled();
      expect(h.port.saved).not.toHaveBeenCalled();
      expect(h.port.prepare).not.toHaveBeenCalled();
    } finally {
      await h.api.close();
    }
  }
});

it('fences saved views, copy counts and storage projections before and after a read', async () => {
  const h = await harness(undefined, 'project');
  let connected = true;
  const read = (name: 'storage' | 'dependencies' | 'saved' | 'checkpoints' | 'environments') =>
    h.api[name](h.gate, state.revision, () => connected);
  const saved = { revision: 'd'.repeat(64), views: [], collections: [] };
  const environments = { items: [], checkpoints: true, more: false };
  const checkpoints = { items: [], more: false, compareRows: false };
  vi.mocked(h.port.saved).mockResolvedValue(saved);
  vi.mocked(h.port.environments!).mockResolvedValue(environments);
  vi.mocked(h.port.checkpoints!).mockResolvedValue(checkpoints);
  const storage = storageTotals();
  vi.mocked(h.port.storage).mockResolvedValue(storage);
  const detail = {
    reviewAt: 100,
    days: 7,
    eligible: false,
    pinned: false,
    active: 1,
    modified: 0,
    checkpoints: 0,
    pending: false,
    integrity: 'observed' as const,
    parts: [],
    estimate: 0,
  };
  vi.mocked(h.port.dependencies).mockResolvedValue(detail);
  try {
    expect(h.api.canRestore(selection.capture)).toBe(true);
    expect(h.api.canRestore(randomUUID())).toBe(false);
    expect(await read('storage')).toEqual(storage);
    expect(await read('saved')).toEqual(saved);
    connected = false;
    await expect(read('saved')).rejects.toMatchObject({ status: 401 });
    expect(h.port.saved).toHaveBeenCalledTimes(1);
    connected = true;
    expect(await read('dependencies')).toEqual(detail);
    expect(await read('checkpoints')).toEqual(checkpoints);
    expect(await read('environments')).toEqual({ ...environments, capture: selection.capture });
    h.trusted(false);
    expect(h.api.canRestore(selection.capture)).toBe(false);
    await expect(read('storage')).rejects.toMatchObject({ status: 401 });
    expect(h.port.storage).toHaveBeenCalledTimes(1);
    h.trusted(true);

    for (const name of [
      'storage',
      'dependencies',
      'saved',
      'checkpoints',
      'environments',
    ] as const) {
      // An already-resolved native read can race disconnection before its
      // continuation delivers the result. No stale projection may escape.
      const pending = read(name);
      const calls = vi.mocked(h.port[name]!).mock.calls;
      const [head, valid] = calls.at(-1)!;
      expect(head).toBe(state.revision);
      expect(valid()).toBe(true);
      connected = false;
      expect(valid()).toBe(false);
      await expect(pending).rejects.toMatchObject({ status: 401 });
      connected = true;
    }
    const inFlight = read('saved');
    h.control.abort();
    await expect(inFlight).rejects.toMatchObject({ status: 401 });
    await expect(read('environments')).rejects.toMatchObject({ status: 401 });
    expect(h.port.prepare).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
  expect(h.api.canRestore(selection.capture)).toBe(false);
});

it('Q5 holds browser requests while waiting and prevents a second terminal decision or changed submit', async () => {
  const enrolled = await harness(undefined, true);
  expect(enrolled.api.pairedCapture(selection.capture)).toBe(true);
  expect(enrolled.api.pairedCapture(randomUUID())).toBe(false);
  enrolled.trusted(false);
  expect(enrolled.api.pairedCapture(selection.capture)).toBe(false);
  enrolled.trusted(true);
  await enrolled.api.close();
  expect(enrolled.api.pairedCapture(selection.capture)).toBe(false);
  expect(enrolled.port.prepare).not.toHaveBeenCalled();
  let release!: (ok: boolean) => void;
  const h = await harness(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  expect(h.api.pairedCapture(selection.capture)).toBe(false);
  const preview = await h.plan();
  expect(preview.decision).toBe('waiting');
  await expect(h.plan()).rejects.toMatchObject({ status: 429 });
  await expect(h.submit()).rejects.toMatchObject({ status: 409 });
  expect(() => h.api.decision({ ...h.gate, session: randomUUID() }, preview.plan)).toThrow();
  release(true);
  await flush();
  expect(h.api.decision(h.gate, preview.plan).decision).toBe('approved');
  try {
    for (const key of ['plan', 'operation', 'submission', 'reference']) {
      const changed = { ...h.request, [key]: key === 'reference' ? '123456789abc' : randomUUID() };
      const admitted = await h.api.submit(h.gate, changed).then(
        () => true,
        (error: unknown) => {
          expect(error).toMatchObject({ status: key === 'plan' ? 404 : 409 });
          return false;
        },
      );
      expect(admitted, 'm182-binding-denial').toBe(false);
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.api.decision(h.gate, preview.plan).decision).toBe('approved');
    }
  } finally {
    h.api.revoke(h.gate.session);
    await h.api.close();
  }
  expect(h.claim).toHaveBeenCalledWith('expired', expect.any(Function));
  expect(h.start).not.toHaveBeenCalled();
});
it('Q5 distinguishes denial, disposal, deadline, terminal disconnect and lost foreground during preparation', async () => {
  for (const mode of ['deny', 'throw', 'expire', 'abort', 'tty', 'replace']) {
    const h = await harness(async () => {
      if (mode === 'throw') throw Error('private');
      return mode !== 'deny';
    });
    const preview = await h.plan();
    await flush();
    if (mode === 'expire') {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(preview.expires);
    }
    if (mode === 'abort') h.control.abort();
    if (mode === 'tty') h.trusted(false);
    if (mode === 'replace') h.api.revoke(h.gate.session);
    h.api.tick();
    if (mode === 'deny' || mode === 'throw')
      expect(h.api.decision(h.gate, preview.plan).decision).toBe('denied');
    if (mode === 'expire' || mode === 'tty')
      expect(h.api.decision(h.gate, preview.plan).decision).toBe('expired');
    await expect(h.submit()).rejects.toMatchObject({
      status: mode === 'abort' ? 401 : mode === 'replace' ? 404 : 409,
    });
    await h.api.close();
    expect(h.claim).toHaveBeenCalledExactlyOnceWith(
      ['deny', 'throw'].includes(mode) ? false : 'expired',
      expect.any(Function),
    );
    expect(h.start).not.toHaveBeenCalled();
    vi.useRealTimers();
  }
  const h = await harness();
  vi.mocked(h.port.prepare).mockImplementation(async () => {
    h.control.abort();
    return h.ticket;
  });
  await expect(h.plan()).rejects.toMatchObject({ status: 401 });
  expect(h.claim).not.toHaveBeenCalled();
  await h.api.close();
});
it('Q5/Q6 freezes scope before native claim, consumes once, accepts only a matching status replay', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const h = await harness();
  await h.plan();
  await flush();
  const race = await Promise.allSettled([h.submit(), h.submit()]);
  expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(race.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
  expect(h.claim).toHaveBeenCalledOnce();
  vi.mocked(h.port.lookup).mockResolvedValue(h.expected);
  expect(await h.submit()).toEqual({ status: h.expected, fresh: false });
  expect(h.claim).toHaveBeenCalledOnce();
  // A process shutdown aborts a queued reservation without repeating it.
  h.control.abort();
  await h.api.close();
  expect(h.start).not.toHaveBeenCalled();
  expect(h.withdraw).toHaveBeenCalledOnce();
  expect(h.claim).toHaveBeenCalledOnce();
});
it('rechecks the caller after lookup even when the native operation already exists', async () => {
  const h = await harness();
  let valid = true;
  const caller = { ...h.gate, valid: () => valid };
  const submit = () => h.api.submit(caller, h.request);
  try {
    vi.mocked(h.port.lookup).mockResolvedValue(h.expected);
    const stale = submit();
    valid = false;
    await expect(stale).rejects.toMatchObject({ status: 401 });
    await expect(submit()).rejects.toMatchObject({ status: 401 });
    expect(h.port.lookup).toHaveBeenCalledExactlyOnceWith(h.request, caller.session);
    valid = true;
    expect(await submit()).toEqual({ status: h.expected, fresh: false });
    expect(h.port.prepare).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('Q6 never retries a failed or ambiguous claim, detects a lost foreground inside the commit guard', async () => {
  for (const point of ['lost', 'tty', 'signal']) {
    const h = await harness();
    await h.plan();
    await flush();
    h.claim.mockImplementationOnce(async (_, guard) => {
      if (point === 'lost') throw Error('acknowledgement lost');
      if (point === 'tty') h.trusted(false);
      if (point === 'signal') h.control.abort();
      guard();
      return h.expected;
    });
    await expect(h.submit()).rejects.toMatchObject({ status: point === 'lost' ? 503 : 401 });
    await expect(h.submit()).rejects.toMatchObject({ status: point === 'signal' ? 401 : 409 });
    expect(h.claim).toHaveBeenCalledOnce();
    expect(h.start).not.toHaveBeenCalled();
    await h.api.close();
  }
});
it('Q4/Q6 reports only native state, maps bounded reasons and fail-closes an interrupted denial receipt', async () => {
  const h = await harness();
  expect((await h.api.check()).reason).toBe('ready');
  expect((await h.api.list()).snapshot).toMatch(/^[a-f0-9]{64}$/);
  expect((await h.api.read(h.expected.operation)).status).toEqual(h.expected);
  expect((await h.api.latest(h.expected.operation)).receipt).toBeNull();
  for (const [reason, status] of [
    ['unavailable', 404],
    ['expired', 409],
    ['conflict', 409],
    ['protected', 409],
    ['revoked', 401],
    ['denied', 401],
    ['ownership', 401],
    ['untrusted', 401],
    ['reserve', 422],
    ['quota', 422],
    ['busy', 429],
    ['unsupported', 503],
  ] as const) {
    vi.mocked(h.port.check).mockRejectedValueOnce(new StorageError(reason));
    await expect(h.api.check()).rejects.toMatchObject({ status });
  }
  vi.mocked(h.port.check).mockImplementationOnce(async () => {
    h.trusted(false);
    return state;
  });
  await expect(h.api.check()).rejects.toMatchObject({ status: 401 });
  await expect(h.api.check()).rejects.toMatchObject({ status: 401 });
  h.trusted(true);
  await h.api.close();
  await expect(h.api.check()).rejects.toMatchObject({ status: 401 });
  const failed = await harness(async () => false);
  failed.claim.mockRejectedValueOnce(new StorageError('quota'));
  await failed.plan();
  await flush();
  expect((await failed.api.check()).reason).toBe('hold');
  await expect(failed.plan()).rejects.toMatchObject({ status: 503 });
  await expect(failed.api.close()).rejects.toMatchObject({ status: 503 });
  expect(failed.start).not.toHaveBeenCalled();
});
it('Q5 expires late terminal decisions after revocation or foreground loss without a second native claim', async () => {
  for (const phase of ['revoke', 'foreground'] as const) {
    let release!: (v: boolean) => void;
    const h = await harness(
      async () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const plan = await h.plan();
      expect(plan.decision).toBe('waiting');
      if (phase === 'revoke') h.api.revoke(h.gate.session);
      else h.trusted(false);
      release(true);
      await flush();
      h.trusted(true);
      if (phase === 'revoke')
        expect(() => h.api.decision(h.gate, plan.plan)).toThrow(
          expect.objectContaining({ status: 404 }),
        );
      else expect(h.api.decision(h.gate, plan.plan).decision).toBe('expired');
      await expect(h.submit()).rejects.toMatchObject({ status: phase === 'revoke' ? 404 : 409 });
      expect(h.claim.mock.calls.map((v) => v[0])).toEqual(['expired']);
      expect(h.start).not.toHaveBeenCalled();
    } finally {
      release?.(false);
      await h.api.close();
    }
    expect(h.claim).toHaveBeenCalledOnce();
  }
});
it('Q5 rechecks shutdown and foreground ownership after native preparation and enforces four distinct sessions with approved plans', async () => {
  for (const phase of ['closing', 'lost'] as const) {
    const answer = vi.fn(async () => true);
    const h = await harness(answer);
    try {
      vi.mocked(h.port.prepare).mockImplementationOnce(async () => {
        if (phase === 'closing') await h.api.close();
        else h.trusted(false);
        return h.ticket;
      });
      await expect(h.plan()).rejects.toMatchObject({ status: 503 });
      expect(answer).not.toHaveBeenCalled();
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.start).not.toHaveBeenCalled();
    } finally {
      await h.api.close();
    }
  }
  const h = await harness();
  try {
    vi.mocked(h.port.prepare).mockImplementation(async (intent) => {
      const request = {
        ...h.request,
        operation: randomUUID(),
        submission: randomUUID(),
        plan: randomUUID(),
      };
      return {
        ...h.ticket,
        request,
        challenge: { ...h.ticket.challenge, ...request, session: intent.session },
      };
    });
    const gates = Array.from({ length: 5 }, () => ({ ...h.gate, session: randomUUID() }));
    for (const gate of gates.slice(0, 4)) {
      const plan = await h.api.preview(gate, 'pin', null, 0);
      await flush();
      expect(h.api.decision(gate, plan.plan).decision).toBe('approved');
    }
    await expect(h.api.preview(gates[4]!, 'pin', null, 0)).rejects.toMatchObject({ status: 429 });
    expect(h.port.prepare).toHaveBeenCalledTimes(4);
    h.api.revoke(gates[1]!.session);
    await h.api.preview(gates[4]!, 'pin', null, 0);
    await flush();
    expect(h.port.prepare).toHaveBeenCalledTimes(5);
  } finally {
    await h.api.close();
  }
  expect(h.claim.mock.calls.map((v) => v[0])).toEqual(Array(5).fill('expired'));
  expect(h.start).not.toHaveBeenCalled();
});
it('Q6 consumes a cancellation without starting a pin and fences an earlier approval after a failed decline receipt', async () => {
  const h = await harness();
  try {
    const subject = randomUUID();
    const completed = {
      ...h.expected,
      action: 'cancel' as const,
      cancellable: false,
      subject,
      state: 'complete' as const,
      receipt: {
        id: h.request.operation,
        result: 'complete' as const,
        reason: 'none' as const,
        exit: 0,
      },
    };
    h.claim.mockImplementationOnce(async (accept, guard) => {
      if (accept !== true) throw Error('not approved');
      guard();
      return completed;
    });
    const preview = await h.api.preview(h.gate, 'cancel', subject, 0);
    await flush();
    expect(preview).toMatchObject({ action: 'cancel', subject });
    expect(h.port.prepare).toHaveBeenCalledExactlyOnceWith({
      session: h.gate.session,
      action: 'cancel',
      subject,
      sequence: 0,
    });
    expect(await h.submit()).toEqual({ status: completed, fresh: true });
    await expect(h.submit()).rejects.toMatchObject({ status: 409 });
  } finally {
    await h.api.close();
  }
  expect(h.claim).toHaveBeenCalledOnce();
  expect(h.start).not.toHaveBeenCalled();
  expect(h.withdraw).not.toHaveBeenCalled();
  let approve = true;
  const held = await harness(async () => approve);
  const earlier = await held.plan();
  await flush();
  expect(held.api.decision(held.gate, earlier.plan).decision).toBe('approved');
  approve = false;
  const other = { ...held.gate, session: randomUUID() };
  vi.mocked(held.port.prepare).mockImplementationOnce(async (intent) => {
    const request = {
      ...held.request,
      operation: randomUUID(),
      submission: randomUUID(),
      plan: randomUUID(),
    };
    return {
      ...held.ticket,
      request,
      challenge: { ...held.ticket.challenge, ...request, session: intent.session },
    };
  });
  held.claim.mockRejectedValueOnce(new StorageError('quota'));
  await held.api.preview(other, 'pin', null, 0);
  await flush();
  expect((await held.api.check()).reason).toBe('hold');
  await expect(held.submit()).rejects.toMatchObject({ status: 503 });
  expect(held.claim.mock.calls.map((c) => c[0])).toEqual([false]);
  await expect(held.api.close()).rejects.toMatchObject({ status: 503 });
  expect(held.claim.mock.calls.map((c) => c[0])).toEqual([false, 'expired']);
  expect(held.start).not.toHaveBeenCalled();
});

it('E0 binds the foreground and live gate at preference commit time', async () => {
  const h = await harness();
  expect(await h.api.preferences(h.gate, state.revision)).toEqual(appearance());
  for (const gate of [
    { ...h.gate, valid: () => false },
    { ...h.gate, signal: AbortSignal.abort() },
  ])
    await expect(h.api.preferences(gate, state.revision)).rejects.toMatchObject({ status: 401 });
  h.trusted(false);
  await expect(h.api.preferences(h.gate, state.revision)).rejects.toMatchObject({ status: 401 });
  h.trusted(true);
  await h.api.close();
  await expect(h.api.preferences(h.gate, state.revision)).rejects.toMatchObject({ status: 401 });
});

it('delivers a read once in the requesting session and purges on revocation', async () => {
  const facts = { copy: randomUUID(), generation: 1, revision: 0 };
  const blocked = await harness();
  await expect(
    blocked.api.preview(blocked.gate, 'facts', null, 0, undefined, facts),
  ).rejects.toMatchObject({ status: 404 });
  expect(blocked.port.prepare).not.toHaveBeenCalled();
  await blocked.api.close();
  for (const revoke of [false, true]) {
    const h = await harness(async () => true, true, true);
    Object.assign(h.ticket.challenge, {
      facts: { ...facts, table: 'orders', limit: 1, fields: ['status', 'amount_cents'] },
    });
    const row = { table: 'orders', status: 'pending', amountCents: 2599, at: 12 } as const;
    h.start.mockImplementationOnce(async (guard, signal, give) => {
      guard();
      if (!signal?.aborted) give?.(row);
    });
    const { operation } = await h.api.preview(h.gate, 'facts', null, 0, undefined, facts);
    await flush();
    expect(() => h.api.takeFacts(h.gate, operation)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    await h.submit();
    await flush();
    expect(h.start).toHaveBeenCalledOnce();
    expect(() => h.api.takeFacts({ ...h.gate, session: randomUUID() }, operation)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(() => h.api.takeFacts(h.gate, randomUUID())).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    if (revoke) h.api.revoke(h.gate.session);
    else expect(h.api.takeFacts(h.gate, operation)).toEqual({ row, generation: 1, revision: 0 });
    expect(() => h.api.takeFacts(h.gate, operation)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    await h.api.close();
  }
});

async function pendingFacts() {
  const h = await harness(undefined, true, true);
  const facts = { copy: randomUUID(), generation: 1, revision: 2 };
  Object.assign(h.ticket.challenge, {
    facts: { ...facts, table: 'orders', limit: 1, fields: ['status', 'amount_cents'] },
  });
  let release!: () => void;
  const publishing = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.start.mockImplementationOnce(async (guard, _signal, give) => {
    guard();
    await publishing;
    give!({ table: 'orders', status: 'pending', amountCents: 2599, at: 12 });
  });
  return { ...h, release, facts };
}

it('waits only for the matching completed read and expires its unclaimed facts', async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const h = await pendingFacts();
  const { release, facts } = h;
  const { operation } = h.request;
  const complete = (id: string) => ({
    ...row(),
    action: 'facts' as const,
    operation: id,
    receipt: { id, result: 'complete' as const, reason: 'none' as const, exit: 0 },
  });
  const current = complete(operation);
  const other = complete(randomUUID());
  const read = vi.mocked(h.port.read);
  read.mockResolvedValueOnce({ status: current, events: [] });
  read.mockResolvedValueOnce({ status: other, events: [] });
  try {
    await h.api.preview(h.gate, 'facts', null, 0, undefined, facts);
    await flush();
    await h.submit();
    expect(h.start).toHaveBeenCalledOnce();
    const delivered = vi.fn();
    const result = h.api.latest(operation).then(delivered);
    expect(await h.api.latest(other.operation)).toEqual(other);
    await flush();
    expect(delivered).not.toHaveBeenCalled();
    const take = () => h.api.takeFacts(h.gate, operation);
    expect(take).toThrow(expect.objectContaining({ status: 404 }));
    release();
    await result;
    expect(delivered).toHaveBeenCalledExactlyOnceWith(current);
    vi.advanceTimersByTime(60000);
    h.api.tick();
    expect(take).toThrow(expect.objectContaining({ status: 404 }));
    expect(h.api.decision(h.gate, h.request.plan).decision).toBe('consumed');
    expect(h.withdraw).not.toHaveBeenCalled();
  } finally {
    release();
    await h.api.close();
  }
});

it('discards an in-flight facts read when its session is revoked', async () => {
  const h = await pendingFacts();
  const { release, facts } = h;
  try {
    await h.api.preview(h.gate, 'facts', null, 0, undefined, facts);
    await flush();
    await h.submit();
    const signal = h.start.mock.calls[0]![1]!;
    h.api.revoke(randomUUID());
    expect(signal.aborted).toBe(false);
    h.api.revoke(h.gate.session);
    expect(signal.aborted).toBe(true);
    release();
    await flush();
    expect(h.withdraw).toHaveBeenCalledOnce();
    expect(() => h.api.takeFacts(h.gate, h.request.operation)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    await expect(h.submit()).rejects.toMatchObject({ status: 404 });
    expect(h.claim).toHaveBeenCalledOnce();
  } finally {
    release();
    await h.api.close();
  }
});

it.each(['pin', 'db query'] as const)(
  'keeps a submitted %s alive when cancellation review is denied or malformed',
  async (action) => {
    const h = await harness(
      async (challenge) => challenge.reference === h.request.reference,
      true,
      true,
    );
    try {
      if (action === 'pin') await h.plan();
      else
        await h.api.preview(
          h.gate,
          action,
          null,
          0,
          undefined,
          { copy: randomUUID(), generation: 1, revision: 0 },
          undefined,
          undefined,
          {
            handle: randomUUID(),
            pageFrom: null,
            query: {
              table: 'orders',
              fields: ['status'],
              limit: 1,
              filter: null,
              direction: 'desc',
            },
          },
        );
      await flush();
      await h.submit();
      const rejected = {
        ...h.ticket,
        request: {
          ...h.request,
          operation: randomUUID(),
          submission: randomUUID(),
          plan: randomUUID(),
          reference: '123456abcdef',
        },
        challenge: { ...h.ticket.challenge, reference: '123456abcdef' },
      };
      vi.mocked(h.port.prepare).mockResolvedValueOnce(rejected);
      await h.api.preview(h.gate, 'cancel', h.request.operation, 0);
      await flush();
      expect(h.api.decision(h.gate, rejected.request.plan).decision).toBe('denied');
      vi.mocked(h.port.prepare).mockRejectedValueOnce(new StorageError('conflict'));
      await expect(h.api.preview(h.gate, 'cancel', h.request.operation, 0)).rejects.toMatchObject({
        status: 409,
      });
      await vi.waitFor(() => expect(h.start).toHaveBeenCalledOnce(), {
        timeout: 12500,
        interval: 200,
      });
      expect(h.withdraw).not.toHaveBeenCalled();
    } finally {
      h.control.abort();
      await h.api.close();
    }
  },
  15000,
);

it('binds page continuation to a consumed read and rejects guessed cursors and disabled edits', async () => {
  const copy = { copy: randomUUID(), generation: 1, revision: 0 };
  const browse = {
    handle: randomUUID(),
    pageFrom: { operation: randomUUID(), move: 'next' as const },
    query: {
      table: 'orders' as const,
      fields: ['status' as const],
      limit: 1,
      filter: null,
      direction: 'desc' as const,
    },
  };
  const blocked = await harness();
  await expect(
    blocked.api.preview(
      blocked.gate,
      'db query',
      null,
      0,
      undefined,
      copy,
      undefined,
      undefined,
      browse,
    ),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    blocked.api.preview(
      blocked.gate,
      'db edit',
      null,
      0,
      undefined,
      copy,
      undefined,
      undefined,
      undefined,
      { kind: 'update', before: 2, after: 3 },
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(blocked.port.prepare).not.toHaveBeenCalled();
  await blocked.api.close();
  const h = await harness(async () => true, true, true);
  await expect(
    h.api.preview(h.gate, 'db query', null, 0, undefined, copy, undefined, undefined, browse),
  ).rejects.toMatchObject({ status: 409 });
  expect(h.port.prepare).not.toHaveBeenCalled();
  await h.api.close();
});
it('starts the short edit timer when the owner decides, never on submit', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const h = await harness(async () => true, true, true);
  const copy = { copy: randomUUID(), generation: 1, revision: 0 };
  const proposal = await h.api.preview(
    h.gate,
    'db edit',
    null,
    0,
    undefined,
    copy,
    undefined,
    undefined,
    undefined,
    { kind: 'update', before: 5, after: 9 },
  );
  await flush();
  const decision = h.api.decision(h.gate, proposal.plan);
  expect(decision.decision).toBe('approved');
  expect(decision.expires).toBe(Date.now() + 60000);
  vi.setSystemTime(decision.expires);
  expect(h.api.decision(h.gate, proposal.plan).decision).toBe('expired');
  await expect(h.submit()).rejects.toMatchObject({ status: 409 });
  expect(h.start).not.toHaveBeenCalled();
  await h.api.close();
});

it('reviews a previous page without returning native anchors or caching projected values', async () => {
  const field = { file: 'field.freezeci', recipient: 'age1' + 'q'.repeat(58) };
  const h = await project({ reviewDatabase: true, field });
  const copy = { copy: randomUUID(), generation: 1, revision: 0 };
  const handle = randomUUID();
  const query = {
    table: 'orders' as const,
    fields: ['status' as const],
    limit: 1,
    filter: null,
    direction: 'asc' as const,
  };
  const prepare = (pageFrom: { operation: string; move: 'next' | 'previous' } | null) =>
    h.api.preview(h.gate, 'db query', null, 0, undefined, copy, undefined, undefined, {
      handle,
      query,
      pageFrom,
    });
  const anchor = randomUUID();
  const offer = {
    ...field,
    command: 'exchange report',
    kind: 'field',
    request: randomUUID(),
    target: selection.capture,
    proof: 'a'.repeat(128),
    fields: { table: 'orders', field: 'status', value: 'pending' },
  } as const;
  const read = async (index: number) => {
    h.start.mockImplementationOnce(async (guard, _abort, _facts, _comparison, _events, page) => {
      guard();
      page?.({
        at: 12,
        total: 2,
        rows: [[index ? 'paid' : 'pending']],
        next: index ? null : anchor,
        ...(index ? {} : { offer: { ...offer, checkedAt: Date.now() } }),
      });
    });
    await flush();
    await h.submit();
    await vi.waitFor(() => expect(h.start).toHaveBeenCalledTimes(index + 1), {
      timeout: 12500,
      interval: 200,
    });
    const take = (gate: Gate, operation: string) => h.api.takePage(gate, operation);
    const missing = expect.objectContaining({ status: 404 });
    expect(() => take({ ...h.gate, session: randomUUID() }, h.request.operation)).toThrow(missing);
    expect(() => take(h.gate, randomUUID())).toThrow(missing);
    const result = take(h.gate, h.request.operation);
    expect(result).toEqual({
      offset: index,
      query,
      handle,
      generation: copy.generation,
      revision: copy.revision,
      rows: [[index ? 'paid' : 'pending']],
      at: 12,
      total: 2,
      review: index ? null : expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    if (!index) {
      expect(h.api.support!.take(result.review!)).toEqual({
        ...offer,
        checkedAt: expect.any(Number),
      });
      expect(h.api.support!.take(result.review!)).toBeUndefined();
    }
    expect(() => h.api.takePage(h.gate, h.request.operation)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
  };
  try {
    expect(h.api.support!.mode).toBe('field');
    await expect(
      h.api.support!.preview(
        h.gate,
        state.revision,
        { health: true, operations: false, resources: false, copies: false },
        () => true,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(h.port.prepareSupport).not.toHaveBeenCalled();
    const first = await prepare(null);
    await read(0);
    const pageFrom = { operation: first.operation, move: 'next' } as const;
    for (const [selected, browse] of [
      [
        { ...copy, copy: randomUUID() },
        { handle, query },
      ],
      [
        { ...copy, generation: 2 },
        { handle, query },
      ],
      [
        { ...copy, revision: 1 },
        { handle, query },
      ],
      [copy, { handle: randomUUID(), query }],
      [copy, { handle, query: { ...query, direction: 'desc' as const } }],
    ] as const) {
      await expect(
        h.api.preview(h.gate, 'db query', null, 0, undefined, selected, undefined, undefined, {
          ...browse,
          pageFrom,
        }),
      ).rejects.toMatchObject({ status: 409 });
    }
    expect(h.port.prepare).toHaveBeenCalledOnce();
    await expect(prepare({ operation: first.operation, move: 'previous' })).rejects.toMatchObject({
      status: 409,
    });
    h.request.operation = randomUUID();
    const second = await prepare({ operation: first.operation, move: 'next' });
    expect(h.port.prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({ database: { ...query, offset: 1, cursor: anchor } }),
    );
    await read(1);
    await expect(prepare({ operation: first.operation, move: 'previous' })).rejects.toMatchObject({
      status: 409,
    });
    await expect(prepare({ operation: second.operation, move: 'next' })).rejects.toMatchObject({
      status: 409,
    });
    h.request.operation = randomUUID();
    await prepare({ operation: second.operation, move: 'previous' });
    expect(h.port.prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({ database: { ...query, offset: 0 } }),
    );
    expect(h.claim).toHaveBeenCalledTimes(2);
  } finally {
    h.control.abort();
    await h.api.close();
  }
}, 30000);

it('keeps the signed support selection in terminal custody and invalidates old or revoked references', async () => {
  const h = await harness(async () => true, true, true, true);
  const review = h.api.support!;
  const fields = {
    health: 'ready' as const,
    operations: null,
    copiesNeedingAttention: null,
    availableMiB: null,
  };
  const preview = () =>
    review.preview(
      h.gate,
      state.revision,
      { health: true, operations: false, copies: false, resources: false },
      () => true,
    );
  let n = 0;
  vi.mocked(h.port.prepareSupport).mockImplementation(async () => ({
    kind: 'support',
    command: 'exchange report',
    file: 'check.freezeci',
    recipient: 'age1' + 'q'.repeat(58),
    request: randomUUID(),
    target: selection.capture,
    checkedAt: Date.now(),
    fields,
    proof: String(++n).padStart(128, '0'),
  }));
  try {
    const a = await preview();
    expect(a).toEqual({ fields, review: expect.stringMatching(/^[0-9a-f]{12}$/) });
    const b = await preview();
    expect(review.take(a.review)).toBeUndefined();
    expect(review.take(b.review)?.fields).toEqual(fields);
    expect(review.take(b.review)).toBeUndefined();
    const c = await preview();
    h.api.revoke(h.gate.session);
    expect(review.take(c.review)).toBeUndefined();
    expect(h.port.prepare).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('denies unpaired restore, export and organization before preparing a terminal question', async () => {
  const h = await harness(undefined, true);
  const change = { kind: 'delete-view', name: 'Focus', revision: state.revision } as const;
  try {
    expect(h.api.exportMode(selection.capture)).toBeNull();
    for (const action of ['restore-full', 'restore-database', 'exchange export'] as const)
      await expect(h.api.preview(h.gate, action, null, 0)).rejects.toMatchObject({ status: 404 });
    await expect(h.api.preview(h.gate, 'organize', null, 0, change)).rejects.toMatchObject({
      status: 404,
    });
    expect(h.port.prepare).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
  const enrolled = await project({});
  try {
    await enrolled.api.preview(enrolled.gate, 'organize', null, 0, change);
    expect(enrolled.port.prepare).toHaveBeenCalledExactlyOnceWith({
      session: enrolled.gate.session,
      action: 'organize',
      subject: null,
      sequence: 0,
      change,
    });
    expect(enrolled.claim).not.toHaveBeenCalled();
  } finally {
    await enrolled.api.close();
  }
});

it('keeps export bound to the terminal target and withdraws a queued export on disconnect', async () => {
  const outgoing = {
    command: 'exchange export',
    target: selection.capture,
    selection: 'database-only',
    recipient: 'age1' + 'q'.repeat(58),
    file: 'copy.freezeci',
  } as const;
  const wrong = await project({ outgoing: { ...outgoing, target: randomUUID() } });
  try {
    await expect(wrong.api.preview(wrong.gate, 'exchange export', null, 0)).rejects.toMatchObject({
      status: 404,
    });
    expect(wrong.port.prepare).not.toHaveBeenCalled();
  } finally {
    await wrong.api.close();
  }
  const h = await project({ outgoing });
  try {
    expect(h.api.exportMode(selection.capture)).toBe('database-only');
    expect(h.api.exportMode(randomUUID())).toBeNull();
    h.trusted(false);
    expect(h.api.exportMode(selection.capture)).toBeNull();
    h.trusted(true);
    await h.api.preview(h.gate, 'exchange export', null, 0);
    await flush();
    expect(h.port.prepare).toHaveBeenCalledExactlyOnceWith({
      session: h.gate.session,
      action: 'exchange export',
      subject: null,
      sequence: 0,
    });
    const queued = { ...h.expected, action: 'exchange export' as const };
    h.claim.mockResolvedValueOnce(queued);
    expect(await h.submit()).toEqual({ status: queued, fresh: true });
    h.control.abort();
  } finally {
    await h.api.close();
  }
  expect(h.api.exportMode(selection.capture)).toBeNull();
  expect(h.claim).toHaveBeenCalledOnce();
  expect(h.start).not.toHaveBeenCalled();
  expect(h.withdraw).toHaveBeenCalledOnce();
});

it('follows only the approved writer across its own commits and detaches on success or withdrawal', async () => {
  const edit = await project({ reviewDatabase: true, editDatabase: true });
  const transfer = await project({
    outgoing: {
      command: 'exchange export',
      target: selection.capture,
      selection: 'database-only',
      recipient: 'age1' + 'q'.repeat(58),
      file: 'copy.freezeci',
    },
  });
  const pin = await project({});
  const all = [edit, transfer, pin];
  try {
    const selected = { copy: randomUUID(), generation: 1, revision: 0 };
    await edit.api.preview(
      edit.gate,
      'db edit',
      null,
      0,
      undefined,
      selected,
      undefined,
      undefined,
      undefined,
      { kind: 'update', before: 2, after: 4 },
    );
    await transfer.api.preview(transfer.gate, 'exchange export', null, 0);
    await pin.plan();
    await flush();
    const actions = ['db edit', 'exchange export', 'pin'] as const;
    const writes = all.map((h, i) => {
      const head = () => String(i).repeat(64);
      const detach = vi.fn();
      const follow = vi.fn(() => detach);
      h.gate.followWrite = follow;
      h.claim.mockResolvedValueOnce({ ...h.expected, action: actions[i]! });
      h.start.mockImplementationOnce(async (check) => {
        check();
        check(head);
        check(head);
        if (h === transfer) throw new Error('write interrupted');
      });
      return { head, follow, detach };
    });
    await Promise.all(all.map((h) => h.submit()));
    expect(edit.claim.mock.calls[0]![2]).toEqual({
      approved: expect.any(Number),
      monotonic: expect.any(Number),
    });
    await vi.waitFor(
      () => {
        for (const h of all) expect(h.start).toHaveBeenCalledOnce();
      },
      { timeout: 15000, interval: 100 },
    );
    await flush();
    for (const { head, follow, detach } of writes.slice(0, 2)) {
      expect(follow).toHaveBeenCalledExactlyOnceWith(head);
      expect(detach).toHaveBeenCalledOnce();
    }
    expect(writes[2]!.follow).not.toHaveBeenCalled();
    expect(edit.withdraw).not.toHaveBeenCalled();
    expect(transfer.withdraw).toHaveBeenCalledOnce();
    expect(pin.withdraw).not.toHaveBeenCalled();
  } finally {
    await Promise.all(all.map((h) => h.api.close()));
  }
}, 20000);

it('requires the matching read and edit grants even for an otherwise valid copy selection', async () => {
  const selected = { copy: randomUUID(), generation: 1, revision: 0 };
  const browse = {
    handle: randomUUID(),
    pageFrom: null,
    query: {
      table: 'orders' as const,
      fields: ['status' as const],
      limit: 1,
      filter: null,
      direction: 'desc' as const,
    },
  };
  const edit = { kind: 'update', before: 2, after: 3 } as const;
  const h = await project({ reviewDatabase: true });
  const { preview } = h.api;
  const args = [null, 0, undefined, selected, undefined, undefined] as const;
  const runner = {
    action: 'finding list',
    target: 'a'.repeat(64),
    epoch: 'b'.repeat(64),
    handle: randomUUID(),
    generation: 1,
    revision: 0,
  } as const;
  try {
    const denied = [
      () => preview(h.gate, 'db edit', ...args, undefined, edit),
      () => preview(h.gate, 'db reconcile', ...args),
      () => preview(h.gate, 'db query', ...args),
      () =>
        preview(h.gate, 'db query', null, 0, undefined, undefined, undefined, undefined, browse),
      () => preview(h.gate, 'facts', null, 0, undefined, selected),
      () => preview(h.gate, 'pin', ...args, browse),
      () => preview(h.gate, 'finding list', ...args, undefined, undefined, runner),
      () =>
        preview(h.gate, 'checkpoint create', null, 0, undefined, selected, {
          selection: { table: 'orders', changesOnly: true, page: 1 },
        }),
    ];
    for (const attempt of denied) await expect(attempt()).rejects.toMatchObject({ status: 404 });
    expect(h.port.prepare).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('queues only the reviewed restore or copy command and withdraws before start on shutdown', async () => {
  for (const action of ['restore-full', 'restore-database', 'env stop', 'db reconcile'] as const) {
    const h = await project({ manageCopies: true, reviewDatabase: true, editDatabase: true });
    const selected = { copy: randomUUID(), generation: 2, revision: 4 };
    const restore = action === 'restore-full' || action === 'restore-database';
    try {
      if (!restore)
        await expect(h.api.preview(h.gate, action, null, 0)).rejects.toMatchObject({ status: 404 });
      await h.api.preview(h.gate, action, null, 0, undefined, restore ? undefined : selected);
      await flush();
      expect(h.port.prepare).toHaveBeenCalledExactlyOnceWith({
        session: h.gate.session,
        action,
        subject: null,
        sequence: 0,
        ...(restore ? {} : { environment: selected }),
      });
      const queued = { ...h.expected, action };
      h.claim.mockResolvedValueOnce(queued);
      expect(await h.submit()).toEqual({ status: queued, fresh: true });
      await expect(h.submit()).rejects.toMatchObject({ status: 409 });
    } finally {
      await h.api.close();
    }
    expect(h.claim).toHaveBeenCalledOnce();
    expect(h.withdraw).toHaveBeenCalledOnce();
    expect(h.start).not.toHaveBeenCalled();
  }
});

it('rejects a request with a stale review context before native preparation', async () => {
  const h = await harness(undefined, 'project');
  const selected = { copy: randomUUID(), generation: 1, revision: 0 };
  const archive = { id: randomUUID(), other: randomUUID() };
  const preview = h.api.preview;
  try {
    const denied = [
      () => preview(h.gate, 'app logs', null, 0, undefined, selected),
      () => preview(h.gate, 'app replace', null, 0, undefined, selected, undefined, randomUUID()),
      () => preview(h.gate, 'env stop', null, 0, undefined, selected),
      () =>
        preview(h.gate, 'checkpoint compare', null, 0, undefined, undefined, {
          ...archive,
          selection: { table: 'orders', changesOnly: true, page: 1 },
        }),
      () => preview(h.gate, 'checkpoint create', null, 0, undefined, selected),
      () => preview(h.gate, 'pin', null, 0, undefined, undefined, archive),
      () => preview(h.gate, 'db edit', null, 0, undefined, selected),
      () =>
        preview(
          h.gate,
          'db reconcile',
          null,
          0,
          undefined,
          selected,
          undefined,
          undefined,
          undefined,
          { kind: 'insert', key: 3, value: 50 },
        ),
      () => preview(h.gate, 'pin', null, 0, undefined, undefined, undefined, randomUUID()),
      () => preview(h.gate, 'finding list', null, 0, undefined, selected),
      () => preview(h.gate, 'rerun', null, 0, undefined, selected),
    ];
    for (const attempt of denied) await expect(attempt()).rejects.toMatchObject({ status: 404 });
    expect(h.port.prepare).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('expires unclaimed reads, field approvals and database continuations without losing completed receipts', async () => {
  // Only advance the disclosure clock. All five native starts still wait the real cancellation window.
  vi.useFakeTimers({ toFake: ['performance'] });
  const selected = { copy: randomUUID(), generation: 1, revision: 0 };
  const handle = randomUUID();
  const logs = await project(activity);
  const pair = await project(activity);
  const runs = await project(activity);
  const field = { file: 'field.freezeci', recipient: 'age1' + 'q'.repeat(58) };
  const pages = [
    await project({ reviewDatabase: true, field }),
    await project({ reviewDatabase: true, field }),
  ];
  const all = [logs, pair, runs, ...pages];
  const browse = (h: typeof logs, next: boolean) =>
    h.api.preview(h.gate, 'db query', null, 0, undefined, selected, undefined, undefined, {
      handle,
      query: { table: 'orders', fields: ['status'], limit: 1, filter: null, direction: 'asc' },
      pageFrom: next ? { operation: h.request.operation, move: 'next' } : null,
    });
  try {
    await logs.api.preview(logs.gate, 'app logs', null, 0, undefined, selected);
    await pair.api.preview(pair.gate, 'checkpoint compare', null, 0, undefined, undefined, {
      id: randomUUID(),
      other: randomUUID(),
    });
    await runs.api.preview(
      runs.gate,
      'finding list',
      null,
      0,
      undefined,
      selected,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        action: 'finding list',
        target: 'a'.repeat(64),
        epoch: 'b'.repeat(64),
        handle,
        generation: 1,
        revision: 0,
      },
    );
    logs.start.mockImplementationOnce(async (check, _signal, _facts, _pair, send) => {
      check();
      send!({ at: 12, generation: 1, revision: 0, events: [] });
    });
    pair.start.mockImplementationOnce(async (check, _signal, _facts, send) => {
      check();
      send!({ tables: [], detail: null });
    });
    runs.start.mockImplementationOnce(
      async (check, _signal, _facts, _pair, _events, _page, send) => {
        check();
        send!({
          runs: [],
          findings: [],
          more: false,
          otherFindings: false,
          contrast: null,
          ids: [],
          historySeal: 'a'.repeat(64),
        });
      },
    );
    for (const h of pages) {
      await browse(h, false);
      h.start.mockImplementationOnce(async (check, _signal, _facts, _pair, _events, send) => {
        check();
        send!({
          at: 12,
          total: 2,
          rows: [['pending']],
          next: randomUUID(),
          offer: {
            ...field,
            command: 'exchange report',
            kind: 'field',
            request: randomUUID(),
            target: selection.capture,
            proof: 'a'.repeat(128),
            checkedAt: Date.now(),
            fields: { table: 'orders', field: 'status', value: 'pending' },
          },
        });
      });
    }
    await flush();
    await Promise.all(all.map((h) => h.submit()));
    const actions = [
      'app logs',
      'checkpoint compare',
      'finding list',
      'db query',
      'db query',
    ] as const;
    await Promise.all(
      all.map(async (h, i) => {
        const id = h.request.operation;
        const status = {
          ...row(),
          action: actions[i]!,
          operation: id,
          receipt: { id, result: 'complete' as const, reason: 'none' as const, exit: 0 },
        };
        vi.mocked(h.port.read).mockResolvedValue({ status, events: [] });
        expect(await h.api.latest(id)).toEqual(status);
        expect(h.start).toHaveBeenCalledOnce();
      }),
    );
    const consumed = pages[0]!;
    const untouched = pages[1]!;
    const { review } = consumed.api.takePage(consumed.gate, consumed.request.operation);
    expect(review).toMatch(/^[a-f0-9]{12}$/);
    vi.advanceTimersByTime(60000);
    for (const h of all) h.api.tick();
    for (const [h, take] of [
      [logs, logs.api.takeEvents],
      [pair, pair.api.takeComparison],
      [runs, runs.api.takeHistory],
      [untouched, untouched.api.takePage],
    ] as const)
      expect(() => take(h.gate, h.request.operation)).toThrow(
        expect.objectContaining({ status: 404 }),
      );
    expect(consumed.api.support!.take(review!)).toBeUndefined();
    await expect(browse(consumed, true)).rejects.toMatchObject({ status: 409 });
    for (const h of all) {
      expect((await h.api.latest(h.request.operation)).state).toBe('complete');
      expect(h.withdraw).not.toHaveBeenCalled();
      expect(h.port.prepare).toHaveBeenCalledOnce();
    }
  } finally {
    for (const h of all) h.control.abort();
    await Promise.all(all.map((h) => h.api.close()));
  }
}, 20000);

it('isolates the three disclosure channels and resolves a finding only from consumed history', async () => {
  // Use independent synthetic ports so the real cancellation windows can overlap.
  const logs = await project(activity);
  const pair = await project(activity);
  const runs = await project(activity);
  const selected = { copy: randomUUID(), generation: 1, revision: 0 };
  const handle = randomUUID();
  const identity = {
    target: 'a'.repeat(64),
    epoch: 'b'.repeat(64),
    handle,
    generation: 1,
    revision: 0,
  };
  const events = {
    at: 11,
    generation: 1,
    revision: 0,
    events: [{ stage: 'database', state: 'pass' as const, ms: 45 }],
  };
  const comparison = {
    tables: (['orders', 'payments', 'deliveries'] as const).map((table) => ({
      table,
      left: 1,
      right: 1,
      added: 0,
      removed: 0,
      modified: table === 'orders' ? 1 : 0,
    })),
    detail: null,
  };
  const ids = [randomUUID(), randomUUID()];
  const historySeal = 'a'.repeat(64);
  const run = {
    at: 23,
    generation: 1,
    revision: 0,
    from: 'captured',
    changed: false,
    dirty: false,
    source: 1,
    profile: 1,
    build: 1,
    seed: 1,
    browser: true,
    classification: 'matching-failure',
    status: 'failed',
    exit: { kind: 'exit', code: 1 },
    version: 1,
    baseline: 'main-text',
    observed: 'main-text',
  } as const;
  const publicHistory = {
    runs: [run, { ...run, at: 24 }],
    more: false,
    findings: [],
    otherFindings: false,
    contrast: null,
  };
  const history = { ...publicHistory, ids, historySeal };
  const question = {
    ...identity,
    action: 'finding record',
    history: runs.request.operation,
    run: 1,
    other: 2,
    hypothesis: 'unresolved',
    review: 'open',
  } as const;
  const record = (
    patch: {
      history?: string;
      handle?: string;
      run?: number;
      other?: number;
      generation?: number;
      revision?: number;
    } = {},
    copy = selected,
  ) =>
    runs.api.preview(
      runs.gate,
      'finding record',
      null,
      0,
      undefined,
      copy,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...question, ...patch },
    );
  logs.start.mockImplementationOnce(async (check, _signal, _facts, _pair, give) => {
    check();
    give!(events);
  });
  pair.start.mockImplementationOnce(async (check, _signal, _facts, give) => {
    check();
    give!(comparison);
  });
  runs.start.mockImplementationOnce(async (check, _signal, _facts, _pair, _logs, _page, give) => {
    check();
    give!(history);
  });
  const all = [logs, pair, runs];
  const unavailable = expect.objectContaining({ status: 404 });
  try {
    await logs.api.preview(logs.gate, 'app logs', null, 0, undefined, selected);
    await pair.api.preview(pair.gate, 'checkpoint compare', null, 0, undefined, undefined, {
      id: randomUUID(),
      other: randomUUID(),
    });
    await runs.api.preview(
      runs.gate,
      'finding list',
      null,
      0,
      undefined,
      selected,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...identity, action: 'finding list' },
    );
    await flush();
    await Promise.all(all.map((h) => h.submit()));
    for (const h of all) expect(h.start).not.toHaveBeenCalled();
    await vi.waitFor(
      () => {
        for (const h of all) expect(h.start).toHaveBeenCalledOnce();
      },
      { timeout: 14500, interval: 100 },
    );
    for (const [h, read] of [
      [logs, logs.api.takeEvents],
      [pair, pair.api.takeComparison],
      [runs, runs.api.takeHistory],
    ] as const) {
      expect(() => read({ ...h.gate, session: randomUUID() }, h.request.operation)).toThrow(
        unavailable,
      );
      expect(() => read(h.gate, randomUUID())).toThrow(unavailable);
    }
    await expect(record()).rejects.toMatchObject({ status: 409 });
    expect(logs.api.takeEvents(logs.gate, logs.request.operation)).toEqual(events);
    expect(pair.api.takeComparison(pair.gate, pair.request.operation)).toEqual(comparison);
    expect(runs.api.takeHistory(runs.gate, runs.request.operation)).toEqual({
      ...publicHistory,
      handle,
      generation: 1,
      revision: 0,
    });
    expect(() => logs.api.takeEvents(logs.gate, logs.request.operation)).toThrow(unavailable);
    expect(() => pair.api.takeComparison(pair.gate, pair.request.operation)).toThrow(unavailable);
    expect(() => runs.api.takeHistory(runs.gate, runs.request.operation)).toThrow(unavailable);
    for (const change of [
      { history: randomUUID() },
      { handle: randomUUID() },
      { run: 3 },
      { other: 3 },
      { other: 1 },
    ])
      await expect(record(change)).rejects.toMatchObject({ status: 409 });
    for (const change of [{ generation: 2 }, { revision: 1 }])
      await expect(record(change)).rejects.toMatchObject({ status: 404 });
    await expect(record({}, { ...selected, copy: randomUUID() })).rejects.toMatchObject({
      status: 409,
    });
    for (const change of [{ generation: 2 }, { revision: 1 }])
      await expect(record(change, { ...selected, ...change })).rejects.toMatchObject({
        status: 409,
      });
    expect(runs.port.prepare).toHaveBeenCalledOnce();
    // Inspect the native input and stop before a second approval can be requested.
    vi.mocked(runs.port.prepare).mockRejectedValueOnce(new StorageError('conflict'));
    await expect(record()).rejects.toMatchObject({ status: 409 });
    expect(runs.port.prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'finding record',
        environment: selected,
        lead: {
          experiment: ids[0],
          counterevidence: ids[1],
          historySeal,
          hypothesis: 'unresolved',
          review: 'open',
        },
      }),
    );
    await expect(record()).rejects.toMatchObject({ status: 409 });
    expect(runs.port.prepare).toHaveBeenCalledTimes(2);
    expect(runs.claim).toHaveBeenCalledOnce();
  } finally {
    for (const h of all) h.control.abort();
    await Promise.all(all.map((h) => h.api.close()));
  }
}, 20000);

it('checks the selected capture and the live caller again before delivering inspected metadata', async () => {
  const h = await harness(undefined, true);
  const inspect = vi.mocked(h.port.history!.inspect);
  const record = {
    timing: {
      detectedAt: 1,
      exportStart: null,
      snapshotAt: null,
      exportEnd: null,
      cleanupStart: null,
      cleanupEnd: null,
      before: null,
      after: null,
      cleanup: 'unknown',
      writes: 'unknown',
      order: 'unproved',
    },
    status: 'failed',
    test: 'checkout',
    origin: 'local',
    selection: 'original',
    retry: 0,
    expected: 'passed',
    assertion: 'mismatch',
    created: 1,
    finalized: 2,
    reviewAt: 3,
    completeness: 'complete',
    pinned: false,
    manifest: 'c'.repeat(64),
    signer: 'd'.repeat(64),
  } as const;
  const metadata = { ...record, components: [] };
  inspect.mockResolvedValue({ revision: state.revision, record: metadata });
  let valid = true;
  const gate = { ...h.gate, valid: () => valid };
  const read = (revision = state.revision) =>
    h.api.inspect(gate, revision, selection.capture, () => true);
  try {
    expect(await read()).toEqual(metadata);
    expect(inspect).toHaveBeenCalledWith(expect.any(Object), selection.capture);
    await expect(read('9'.repeat(64))).rejects.toMatchObject({ status: 409 });
    const hidden = read();
    const access = inspect.mock.calls.at(-1)![0];
    expect(access.valid()).toBe(true);
    h.trusted(false);
    expect(access.valid()).toBe(false);
    await expect(hidden).rejects.toMatchObject({ status: 409 });
    h.trusted(true);
    const revoked = read();
    valid = false;
    expect(inspect.mock.calls.at(-1)![0].valid()).toBe(false);
    await expect(revoked).rejects.toMatchObject({ status: 401 });
    await expect(read()).rejects.toMatchObject({ status: 401 });
    expect(inspect).toHaveBeenCalledTimes(4);
    expect(h.port.prepare).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('binds date and collection filters to the live tab and rejects history that changed while reading', async () => {
  const query: Parameters<Awaited<ReturnType<typeof harness>>['api']['search']>[3] = {
    term: null,
    repository: null,
    branch: 'main',
    revision: null,
    pullRequest: null,
    run: null,
    test: null,
    trust: null,
    completeness: null,
    availability: null,
    pinned: false,
    status: null,
    retention: null,
    collection: { name: 'Focus', revision: 'e'.repeat(64) },
    from: 0,
    through: 86400000,
    limit: 25,
    cursor: null,
  };
  const epoch = 'f'.repeat(64);
  const closed = await harness();
  try {
    await expect(
      closed.api.search(closed.gate, epoch, state.revision, query, () => true),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      closed.api.inspect(closed.gate, state.revision, selection.capture, () => true),
    ).rejects.toMatchObject({ status: 404 });
  } finally {
    await closed.api.close();
  }
  const h = await harness(undefined, 'project');
  const history = h.port.history!;
  const search = vi.mocked(history.search);
  const inspect = vi.mocked(history.inspect);
  const page = { items: [], next: null, observedAt: 23, revision: state.revision };
  let live = true;
  const read = (patch: Partial<typeof query> = {}) =>
    h.api.search(h.gate, epoch, state.revision, { ...query, ...patch }, () => live);
  try {
    for (const patch of [
      { from: 100, through: 99 },
      { from: 253402300800000, through: null },
      { through: 253402300800000 },
    ])
      await expect(read(patch)).rejects.toMatchObject({ status: 422 });
    expect(search).not.toHaveBeenCalled();
    search.mockImplementation(async (request) => {
      expect(request.valid()).toBe(true);
      expect(request.connected?.()).toBe(true);
      return page;
    });
    expect(await read()).toEqual(page);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        session: h.gate.session,
        epoch,
        terms: {
          branch: 'main',
          pinned: false,
          from: '1970-01-01T00:00:00.000Z',
          through: '1970-01-02T00:00:00.000Z',
        },
        collection: query.collection,
        limit: 25,
        cursor: null,
      }),
    );
    await read({ collection: null, from: null, through: null });
    const args = search.mock.calls.at(-1)![0];
    expect(args).not.toHaveProperty('collection');
    expect(args.terms).toEqual({ branch: 'main', pinned: false });
    search.mockResolvedValueOnce({ ...page, revision: '9'.repeat(64) });
    await expect(read()).rejects.toMatchObject({ status: 409 });
    inspect.mockImplementationOnce(async (access) => {
      expect(access.valid()).toBe(true);
      expect(access.connected?.()).toBe(true);
      throw new StorageError('unavailable');
    });
    await expect(
      h.api.inspect(h.gate, state.revision, selection.capture, () => live),
    ).rejects.toMatchObject({ status: 404 });
    live = false;
    expect(args.connected?.()).toBe(false);
    live = true;
    const hidden = read();
    h.trusted(false);
    expect(args.valid()).toBe(false);
    await expect(hidden).rejects.toMatchObject({ status: 409 });
    h.trusted(true);
    const revoked = read();
    h.control.abort();
    expect(args.valid()).toBe(false);
    await expect(revoked).rejects.toMatchObject({ status: 401 });
    await expect(read()).rejects.toMatchObject({ status: 401 });
    expect(search).toHaveBeenCalledTimes(5);
    expect(h.port.prepare).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('discards late support previews, refuses concurrent disclosure and expires references on both clocks', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  const h = await harness(undefined, true, true, true);
  const support = h.api.support!;
  const fields = {
    health: 'ready' as const,
    operations: null,
    availableMiB: null,
    copiesNeedingAttention: null,
  };
  const filter = { health: true, resources: false, operations: false, copies: false };
  let serial = 0;
  const selectionTarget = selection.capture;
  const prepare = vi.mocked(h.port.prepareSupport);
  prepare.mockImplementation(async (_revision, valid, requested) => {
    expect(requested).toEqual({
      health: true,
      operations: false,
      availableMiB: false,
      copiesNeedingAttention: false,
    });
    expect(valid()).toBe(true);
    return {
      kind: 'support',
      command: 'exchange report',
      file: 'check.freezeci',
      recipient: 'age1' + 'q'.repeat(58),
      request: randomUUID(),
      target: selectionTarget,
      checkedAt: Date.now(),
      fields,
      proof: String(++serial).padStart(128, '0'),
    };
  });
  let connected = true;
  const preview = () => support.preview(h.gate, state.revision, filter, () => connected);
  try {
    const pending = preview();
    const second = preview();
    connected = false;
    await Promise.all([
      expect(second).rejects.toMatchObject({ status: 429 }),
      expect(pending).rejects.toMatchObject({ status: 409 }),
    ]);
    expect(prepare).toHaveBeenCalledOnce();
    connected = true;
    const monotonic = await preview();
    const start = Date.now();
    vi.advanceTimersByTime(60000);
    vi.setSystemTime(start);
    h.api.tick();
    expect(support.take(monotonic.review)).toBeUndefined();
    const backwards = await preview();
    vi.setSystemTime(start - 1);
    h.api.tick();
    vi.setSystemTime(start);
    expect(support.take(backwards.review)).toBeUndefined();
    const expired = await preview();
    vi.setSystemTime(start + 60000);
    expect(support.take(expired.review)).toBeUndefined();
    const ready = await preview();
    expect(support.take(ready.review)?.fields).toEqual(fields);
    const stale = await preview();
    h.trusted(false);
    h.api.tick();
    h.trusted(true);
    expect(support.take(stale.review)).toBeUndefined();
    const pendingCheck = h.api.check();
    h.trusted(false);
    await expect(pendingCheck).rejects.toMatchObject({ status: 401 });
    h.trusted(true);
    const gate = vi.fn(() => true);
    h.gate.valid = gate;
    const lost = await preview();
    gate.mockReturnValue(false);
    h.api.tick();
    gate.mockReturnValue(true);
    expect(support.take(lost.review)).toBeUndefined();
    const aborted = await preview();
    h.control.abort();
    h.api.tick();
    expect(support.take(aborted.review)).toBeUndefined();
    expect(h.port.prepare).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});

it('separates rerun inputs from replacement builds and checkpoint plans before terminal approval', async () => {
  const h = await project(activity);
  const selected = { copy: randomUUID(), generation: 2, revision: 4 };
  const build = randomUUID();
  const checkpoint = { label: 'before-replacement' };
  const { preview } = h.api;
  const intent = {
    action: 'rerun',
    target: 'a'.repeat(64),
    epoch: 'b'.repeat(64),
    handle: randomUUID(),
    generation: selected.generation,
    revision: selected.revision,
    from: 'clean',
  } as const;
  const plan = (action: 'rerun' | 'finding list' | 'pin', from: 'clean' | 'captured') =>
    preview(
      h.gate,
      action,
      null,
      0,
      undefined,
      selected,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...intent, from },
    );
  try {
    await expect(plan('finding list', 'captured')).rejects.toMatchObject({ status: 404 });
    await expect(plan('pin', 'clean')).rejects.toMatchObject({ status: 404 });
    await expect(
      preview(h.gate, 'app replace', null, 0, undefined, selected),
    ).rejects.toMatchObject({ status: 404 });
    expect(h.port.prepare).not.toHaveBeenCalled();

    // Stop at native validation without creating a ticket or claiming any operation.
    vi.mocked(h.port.prepare).mockRejectedValue(new StorageError('conflict'));
    const verify = async (
      action: 'rerun' | 'app replace' | 'checkpoint create',
      extra: object,
      pending: Promise<unknown>,
    ) => {
      await expect(pending).rejects.toMatchObject({ status: 409 });
      expect(h.port.prepare).toHaveBeenLastCalledWith({
        session: h.gate.session,
        action,
        subject: null,
        sequence: 0,
        environment: selected,
        ...extra,
      });
    };
    for (const from of ['clean', 'captured'] as const)
      await verify('rerun', { from }, plan('rerun', from));
    await verify(
      'app replace',
      { build },
      preview(h.gate, 'app replace', null, 0, undefined, selected, undefined, build),
    );
    await verify(
      'checkpoint create',
      { checkpoint },
      preview(h.gate, 'checkpoint create', null, 0, undefined, selected, checkpoint),
    );
    expect(h.port.prepare).toHaveBeenCalledTimes(4);
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  } finally {
    await h.api.close();
  }
});
