import { randomUUID } from 'node:crypto';
import { it, expect, vi, afterEach } from 'vitest';
import { openDispatch, StorageError } from '@freezeci/storage-local';
import type * as Storage from '@freezeci/storage-local';
import {
  openDashboard,
  type Gate,
  type Terminal,
} from '../../packages/local/src/dashboard/operations.ts';
import { row, state, appearance } from './fixture.ts';

vi.mock('@freezeci/storage-local', async (original) => ({
  ...(await original<typeof Storage>()),
  openDispatch: vi.fn(),
}));

type Port = Awaited<ReturnType<typeof openDispatch>>;
type Ticket = Awaited<ReturnType<Port['prepare']>>;
const flush = () => new Promise<void>((done) => setImmediate(done));
const selection = { project: 'checkout', home: 'private', capture: randomUUID() } as const;
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function harness(answer: Terminal = async () => true, history = false) {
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
    history ? { ...selection, history: true } : selection,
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
