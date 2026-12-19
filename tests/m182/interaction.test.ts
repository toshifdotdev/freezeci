import { it, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { session, type View } from '../../frontend/apps/local-ui/src/session.ts';
import * as wire from '../../frontend/apps/local-ui/src/client.ts';
import {
  parseSelect,
  validPage,
  statement,
  defaults,
  related,
} from '../../frontend/apps/local-ui/src/query.ts';
import { appearance, row } from './fixture.ts';

// Virtual time checks the complete retry schedule without asking the host to
// extend a real lease. Real sockets, signatures and revocation run separately.
function create() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const caps: Wire['Capabilities'] = {
    now: 0,
    idleUntil: 900000,
    expires: 14400000,
    leaseMs: 5000,
    nonces: ['a'.repeat(64)],
    target: 'b'.repeat(64),
    epoch: 'c'.repeat(64),
    history: false,
    workingCopies: false,
    canPin: true,
    project: 'reservation',
    reason: 'ready',
    views: [],
  };
  const item: Wire['Status'] = {
    ...row(),
    receipt: null,
    state: 'queued',
    sequence: 0,
    cancellable: true,
  };
  const plan: Wire['Plan'] = {
    operation: item.operation,
    plan: randomUUID(),
    submission: randomUUID(),
    decision: 'waiting',
    reference: '000000000000',
    expires: 300000,
    action: 'pin',
    subject: null,
  };
  const approved: Wire['Plan'] = { ...plan, decision: 'approved' };
  const port = {
    investigation: vi.fn<wire.Client['investigation']>(),
    components: vi.fn<wire.Client['components']>(),
    component: vi.fn<wire.Client['component']>(),
    configuration: vi.fn<wire.Client['configuration']>(),
    discover: vi.fn<wire.Client['discover']>(),
    facts: vi.fn<wire.Client['facts']>(),
    diagnostics: vi.fn<wire.Client['diagnostics']>(),
    report: vi.fn<wire.Client['report']>(),
    storage: vi.fn<wire.Client['storage']>(),
    dependencies: vi.fn<wire.Client['dependencies']>(),
    findings: vi.fn<wire.Client['findings']>(),
    channels: vi.fn<wire.Client['channels']>(),
    comparison: vi.fn<wire.Client['comparison']>(),
    checkpoints: vi.fn<wire.Client['checkpoints']>(),
    environments: vi.fn<wire.Client['environments']>(),
    saved: vi.fn<wire.Client['saved']>(),
    search: vi.fn<wire.Client['search']>(),
    projects: vi.fn<wire.Client['projects']>(),
    overview: vi.fn<wire.Client['overview']>(),
    preferences: vi.fn<wire.Client['preferences']>(),
    validate: vi.fn<wire.Client['validate']>(),
    save: vi.fn<wire.Client['save']>(),
    ensure: vi.fn<wire.Client['ensure']>(),
    canSubmit: vi.fn(() => true),
    epoch: vi.fn(() => caps.epoch),
    deadline: vi.fn(() => performance.now() + 5000),
    pair: vi.fn<wire.Client['pair']>().mockResolvedValue(undefined),
    renew: vi.fn<wire.Client['renew']>().mockResolvedValue(caps),
    close: vi.fn<wire.Client['close']>().mockResolvedValue(undefined),
    preview: vi.fn<wire.Client['preview']>().mockResolvedValue(plan),
    decision: vi.fn<wire.Client['decision']>().mockResolvedValue(approved),
    cancel: vi
      .fn<wire.Client['cancel']>()
      .mockResolvedValue({ ...plan, action: 'cancel', subject: item.operation }),
    submit: vi.fn<wire.Client['submit']>().mockResolvedValue(item),
    status: vi.fn<wire.Client['status']>().mockResolvedValue(item),
    list: vi.fn<wire.Client['list']>().mockResolvedValue({ items: [], next: null }),
    watch: vi.fn<wire.Client['watch']>().mockRejectedValue(new wire.Refused(503)),
  } satisfies wire.Client;
  vi.spyOn(wire, 'channel').mockReturnValue(port);
  const reset = vi.fn(),
    mask = vi.fn();
  const received: View[] = [];
  const ui = session(
    (v) => {
      received.push(v);
    },
    reset,
    mask,
  );
  const last = () => received.at(-1)!;
  return { caps, port, item, plan, approved, received, ui, last, reset, mask };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it('Q7 stops after three bounded reconnects and two minutes of read-only fallback', async () => {
  const { port, item, ui, last } = create();
  const reads: number[] = [];
  port.status.mockImplementation(async () => {
    reads.push(performance.now());
    return item;
  });
  await ui.pair('synthetic');
  await ui.select(item.operation);
  await vi.advanceTimersByTimeAsync(120001);
  expect(reads).toEqual([
    0, 0, 500, 1500, 3500, 5500, 9500, 17500, 27500, 37500, 47500, 57500, 67500, 77500, 87500,
    97500, 107500, 117500,
  ]);
  expect(port.watch).toHaveBeenCalledTimes(4);
  expect(last()).toMatchObject({
    selected: null,
    unresolved: item.operation,
    page: { items: [], next: null },
  });
  expect(last().message).toContain('Live updates stopped');
  await vi.advanceTimersByTimeAsync(15000);
  expect(port.status).toHaveBeenCalledTimes(18);
  await ui.plan(null);
  expect(port.preview).not.toHaveBeenCalled();
  expect(port.submit).not.toHaveBeenCalled();
  ui.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for the selected receipt lease and does not replay a lost row response', async () => {
  const { caps, ui, port } = create();
  const record = { ...row(), action: 'facts' as const };
  caps.history = true;
  caps.workingCopies = true;
  port.status.mockResolvedValue(record);
  port.renew.mockImplementation(async (views) => ({ ...caps, views }));
  port.facts.mockRejectedValue(new wire.Refused(404));
  await ui.pair('synthetic');
  await ui.select(record.operation);
  const controller = new AbortController();
  const refused = expect(ui.facts(record.operation, controller.signal)).rejects.toMatchObject({
    status: 404,
  });
  expect(port.facts).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5500);
  await refused;
  expect(port.facts).toHaveBeenCalledExactlyOnceWith(
    caps.target,
    record.operation,
    controller.signal,
  );
  await expect(ui.facts(randomUUID(), controller.signal)).rejects.toMatchObject({ status: 409 });
  expect(port.facts).toHaveBeenCalledOnce();
  ui.stop();
});

it('binds pin review to an attempt and reconciles superseded collection decisions', async () => {
  const review = create();
  review.caps.history = true;
  const attempt = randomUUID();
  await review.ui.pair('synthetic');
  await review.ui.plan(null, { kind: 'pin', attempt });
  expect(review.port.preview).toHaveBeenCalledExactlyOnceWith({
    action: 'pin',
    attempt,
    epoch: review.caps.epoch,
    target: review.caps.target,
  });
  await vi.advanceTimersByTimeAsync(500);
  expect(review.last().plan?.decision).toBe('approved');
  expect(review.port.submit).not.toHaveBeenCalled();
  review.ui.stop();
  const { caps, port, ui, plan, item, last } = create();
  caps.history = true;
  const change = { name: 'Retry', kind: 'delete-collection' as const, revision: 'f'.repeat(64) };
  const preview = { ...plan, action: 'organize' as const };
  port.preview.mockResolvedValue(preview);
  port.decision.mockResolvedValue({ ...preview, decision: 'approved' });
  const expired: Wire['Status'] = {
    ...item,
    action: 'organize',
    state: 'expired',
    cancellable: false,
    sequence: 1,
    receipt: { id: item.operation, result: 'failed', exit: 6, reason: 'expired' },
  };
  port.submit.mockRejectedValueOnce(new TypeError('lost'));
  port.status.mockResolvedValueOnce(expired);
  await ui.pair('synthetic');
  await ui.plan(null, change);
  await vi.advanceTimersByTimeAsync(500);
  await ui.submit();
  expect(last()).toMatchObject({ unresolved: null, selected: expired });
  expect(port.status).toHaveBeenCalledExactlyOnceWith(plan.operation);
  await ui.plan(null, { ...change, revision: 'd'.repeat(64) });
  expect(port.preview).toHaveBeenCalledTimes(2);
  expect(port.submit).toHaveBeenCalledOnce();
  ui.stop();
});

it('E0 scopes display and overview services to the paired tab and releases hint listeners on change', async () => {
  const previous = globalThis.BroadcastChannel;
  const close = vi.fn(),
    postMessage = vi.fn();
  const broadcast = {
    onmessage: undefined as undefined | ((e: { data: string }) => void),
    close,
    postMessage,
  };
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      constructor() {
        return broadcast;
      }
    },
  );
  const { ui, port, caps } = create();
  try {
    expect(() => ui.access()).toThrow(wire.Refused);
    ui.offline();
    expect(port.renew).not.toHaveBeenCalled();
    await ui.pair('synthetic');
    ui.offline();
    expect(ui.alive(caps.epoch)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(port.renew).toHaveBeenCalledTimes(2);
    const first = ui.access();
    expect(ui.access()).toBe(first);
    expect(first.current()).toBe('C02');
    broadcast.onmessage!({ data: 'changed' });
    expect(postMessage).not.toHaveBeenCalled();
    port.renew.mockResolvedValueOnce({ ...caps, reason: 'hold', canPin: false });
    await vi.advanceTimersByTimeAsync(1600);
    expect(close).toHaveBeenCalledOnce();
    await ui.plan(null);
    expect(port.preview).not.toHaveBeenCalled();
    expect(() => first.current()).toThrow(wire.Refused);
    expect(ui.access()).not.toBe(first);
    await ui.close();
    expect(close).toHaveBeenCalledTimes(2);
    vi.stubGlobal('BroadcastChannel', undefined);
    const isolated = create();
    await isolated.ui.pair('synthetic');
    const workspace = isolated.ui.access();
    expect(workspace.current()).toBe('C02');
    isolated.ui.stop();
    expect(() => workspace.current()).toThrow(wire.Refused);
    const expired = create();
    await expired.ui.pair('synthetic');
    expired.port.ensure.mockImplementation(() => {
      throw new wire.Refused(401);
    });
    expect(() => expired.ui.access()).toThrow(wire.Refused);
    expect(expired.mask).toHaveBeenCalledOnce();
    expect(expired.reset).toHaveBeenCalledOnce();
    expired.ui.stop();
    expect(() => ui.access()).toThrow(wire.Refused);
  } finally {
    ui.stop();
    vi.stubGlobal('BroadcastChannel', previous);
  }
});
it('Q7 clears an expired live record once and ignores a later timeout on a superseded subscription', async () => {
  const { ui, port, item, received, last, reset } = create();
  const first = new AbortController(),
    second = new AbortController();
  const deadline = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValueOnce(first.signal)
    .mockReturnValueOnce(second.signal);
  const watches: AbortSignal[] = [];
  port.watch.mockImplementation(
    (_id, _cursor, signal) =>
      new Promise((_resolve, reject) => {
        watches.push(signal);
        signal.addEventListener('abort', () => reject(Error('closed')), { once: true });
      }),
  );
  await ui.pair('synthetic');
  await ui.select(item.operation);
  const next = { ...item, operation: randomUUID() };
  port.status.mockResolvedValueOnce(next);
  await ui.select(next.operation);
  expect(watches).toHaveLength(2);
  expect(watches[0]!.aborted).toBe(true);
  const count = received.length;
  first.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(received).toHaveLength(count);
  expect(last().selected).toEqual(next);
  second.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(watches[1]!.aborted).toBe(true);
  expect(deadline.mock.calls).toEqual([[120000], [120000]]);
  expect(last()).toMatchObject({
    selected: null,
    unresolved: next.operation,
    page: { items: [], next: null },
  });
  expect(last().message).toContain('Live updates stopped');
  expect(received.filter((v) => v.unresolved === next.operation)).toHaveLength(1);
  expect(port.status).toHaveBeenCalledTimes(2);
  expect(reset).not.toHaveBeenCalled();
  await ui.plan(null);
  expect(port.preview).not.toHaveBeenCalled();
  await ui.close();
  expect(port.submit).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q4 drops late status and renewal failures during close and ignores repeated close and navigation', async () => {
  const { ui, port, caps, received, reset, mask } = create();
  await ui.pair('synthetic');
  await ui.plan(null);
  await vi.advanceTimersByTimeAsync(500);
  let rejectStatus!: (e: Error) => void, rejectRenew!: (e: Error) => void;
  port.status.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectStatus = reject;
      }),
  );
  port.renew.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectRenew = reject;
      }),
  );
  const pending = ui.submit();
  await vi.advanceTimersByTimeAsync(1100);
  expect(port.renew).toHaveBeenCalledTimes(2);
  expect(port.status).toHaveBeenCalledOnce();
  let finish!: () => void;
  port.close.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const closing = ui.close();
  expect(ui.alive(caps.epoch)).toBe(false);
  const count = received.length;
  await ui.refresh();
  await ui.close();
  rejectStatus(new wire.Refused(403));
  rejectRenew(new wire.Refused(401));
  await pending;
  await vi.advanceTimersByTimeAsync(3200);
  expect(mask).toHaveBeenCalledOnce();
  expect(port.renew).toHaveBeenCalledTimes(2);
  expect(port.close).toHaveBeenCalledOnce();
  expect(reset).not.toHaveBeenCalled();
  expect(received).toHaveLength(count);
  finish();
  await closing;
  expect(reset).toHaveBeenCalledExactlyOnceWith('This tab was revoked.');
  expect(port.submit).toHaveBeenCalledOnce();
  expect(port.list).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q4 fails closed on an untyped refresh failure and never reopens a revoked tab on a second pair request', async () => {
  const { ui, port, caps, reset, received } = create();
  await ui.refresh();
  expect(port.list).not.toHaveBeenCalled();
  await ui.pair('synthetic');
  port.list.mockRejectedValueOnce(Error('no authenticated response'));
  await ui.refresh();
  expect(reset).toHaveBeenCalledExactlyOnceWith(
    'Session closed. Pair again to check the latest records.',
  );
  const before = received.length;
  expect(ui.alive(caps.epoch)).toBe(false);
  await ui.pair('synthetic');
  await vi.advanceTimersByTimeAsync(5000);
  expect(port.renew).toHaveBeenCalledOnce();
  expect(port.list).toHaveBeenCalledTimes(2);
  expect(received).toHaveLength(before);
  expect(port.submit).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q5 never submits a waiting plan consumed elsewhere, even after a repeated approval poll', async () => {
  const { caps, ui, port, approved, plan, last, reset } = create();
  try {
    await ui.pair('synthetic');
    expect(ui.alive(caps.epoch)).toBe(true);
    expect(ui.alive('e'.repeat(64))).toBe(false);
    port.decision
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce({ ...plan, decision: 'consumed' });
    await ui.plan(null);
    await vi.advanceTimersByTimeAsync(500);
    expect(last().plan?.decision).toBe('waiting');
    await ui.submit();
    expect(port.submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(last().plan?.decision).toBe('approved');
    await vi.advanceTimersByTimeAsync(2000);
    expect(last().plan?.decision).toBe('consumed');
    expect(last().unresolved).toBe(plan.operation);
    expect(last().message).toContain('no longer available');
    await ui.plan(null);
    expect(port.preview).toHaveBeenCalledOnce();
    await ui.submit();
    await vi.advanceTimersByTimeAsync(1100);
    expect(port.decision).toHaveBeenCalledTimes(4);
    expect(port.submit).not.toHaveBeenCalled();
    expect(port.list).toHaveBeenCalledOnce();
    expect(reset).not.toHaveBeenCalled();
  } finally {
    ui.stop();
  }
});
it('Q4 discards a late pairing reply after the view is unmounted', async () => {
  const h = create();
  let accept!: () => void;
  h.port.pair.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        accept = resolve;
      }),
  );
  const pending = h.ui.pair('synthetic');
  h.ui.stop();
  accept();
  await pending;
  expect(h.port.renew).not.toHaveBeenCalled();
  expect(h.port.list).not.toHaveBeenCalled();
  expect(h.received).toEqual([]);
  expect(h.ui.alive(h.caps.epoch)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
it('Q7 masks an uncertain operation and discards a late list failure during revocation', async () => {
  const { port, ui, plan, item, last, received, reset, mask } = create();
  await ui.pair('synthetic');
  await ui.plan(null);
  await vi.advanceTimersByTimeAsync(500);
  port.status.mockResolvedValueOnce({ ...item, state: 'uncertain', cancellable: false });
  let reject!: (error: Error) => void;
  port.list.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const pending = ui.submit();
  await vi.advanceTimersByTimeAsync(0);
  expect(port.status).toHaveBeenCalledExactlyOnceWith(plan.operation);
  expect(last().selected?.state).toBe('uncertain');
  let close!: () => void;
  port.close.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        close = resolve;
      }),
  );
  const closing = ui.close();
  const count = received.length;
  reject(new wire.Refused(503));
  await pending;
  expect(mask).toHaveBeenCalledOnce();
  expect(reset).not.toHaveBeenCalled();
  expect(received).toHaveLength(count);
  close();
  await closing;
  expect(reset).toHaveBeenCalledExactlyOnceWith('This tab was revoked.');
  expect(port.submit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('Q7 rechecks a complete record after stream close and also closes the reader on explicit logout', async () => {
  for (const final of ['receipt', 'revoked'] as const) {
    const { port, item, ui, last, reset, mask, received } = create();
    const finished = row();
    finished.operation = item.operation;
    finished.receipt!.id = item.operation;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(c) {
        if (final === 'receipt') {
          const update: Wire['Frame'] = {
            v: 1,
            stream: item.operation,
            operation: item.operation,
            stage: 'finished',
            receiptId: item.operation,
            terminal: true,
            elapsedMs: 4,
            cursor: 'f'.repeat(64),
            sequence: 1,
          };
          c.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(update) + '\n\n'));
          c.close();
        }
      },
      cancel,
    });
    port.watch.mockResolvedValueOnce(stream);
    port.list
      .mockResolvedValueOnce({ items: [item], next: null })
      .mockResolvedValueOnce({ items: [finished], next: null });
    port.status.mockResolvedValueOnce(item).mockResolvedValueOnce(finished);
    await ui.pair('synthetic');
    await ui.select(item.operation);
    await vi.advanceTimersByTimeAsync(2);
    expect(port.watch).toHaveBeenCalledOnce();
    if (final === 'receipt') {
      expect(last()).toMatchObject({
        selected: finished,
        page: { items: [finished] },
        message: 'Checked against the local operation record.',
      });
      expect(port.status).toHaveBeenCalledTimes(2);
    } else {
      expect(stream.locked).toBe(true);
      expect(port.status).toHaveBeenCalledOnce();
    }
    const count = received.length;
    await ui.close();
    await ui.close();
    await vi.advanceTimersByTimeAsync(16000);
    expect(received).toHaveLength(count);
    expect(stream.locked).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(final === 'receipt' ? 0 : 1);
    expect(mask).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledOnce();
    expect(port.close).toHaveBeenCalledOnce();
    expect(port.submit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    ui.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('Q4 stops overlapping navigation and late renewal or list rejection from repopulating a revoked tab', async () => {
  for (const point of ['renew', 'refresh', 'failure'] as const) {
    const { port, caps, ui, received, reset } = create();
    await ui.pair('synthetic');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pending: Promise<void> | undefined;
    if (point === 'renew') {
      port.renew.mockImplementationOnce(async () => {
        await held;
        return caps;
      });
      await vi.advanceTimersByTimeAsync(1600);
      expect(port.renew).toHaveBeenCalledTimes(2);
    } else {
      port.list.mockImplementationOnce(async () => {
        await held;
        if (point === 'failure') throw new Error('transport closed');
        return { items: [row()], next: null };
      });
      pending = ui.refresh();
      await ui.plan(null);
      expect(port.preview).not.toHaveBeenCalled();
    }
    await ui.close();
    const count = received.length;
    release();
    await pending;
    await vi.advanceTimersByTimeAsync(5001);
    expect(reset).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(received).toHaveLength(count);
    expect(port.submit).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it('checks deep links against the newly paired scope before fetching the first activity page', async () => {
  const setup = ['/start/', '/projects/'];
  const paired = ['/overview/'];
  const history = [
    '/settings/',
    '/storage/',
    '/diagnostics/',
    '/investigations/',
    '/investigation/',
    '/evidence/',
    '/restore/',
  ];
  const copies = ['/environments/', '/workbench/', '/database/', '/runner/', '/logs/'];
  const paths = [...setup, ...paired, ...history, ...copies, '/unrecognized/'];
  for (const scope of ['setup', 'paired', 'history', 'copies'] as const) {
    const permitted = new Set(scope === 'setup' ? setup : paired);
    if (scope === 'history' || scope === 'copies') for (const path of history) permitted.add(path);
    if (scope === 'copies') for (const path of copies) permitted.add(path);
    for (const path of paths) {
      const { ui, caps, port, reset, received } = create();
      if (scope === 'setup')
        Object.assign(caps, { reason: 'setup', project: 'start', canPin: false });
      caps.history = scope === 'history' || scope === 'copies';
      caps.workingCopies = scope === 'copies';
      try {
        expect(ui.menu()).toEqual([]);
        await ui.pair('synthetic', path);
        const entered = permitted.has(path);
        expect(port.list).toHaveBeenCalledTimes(Number(entered));
        expect(port.close).toHaveBeenCalledTimes(Number(!entered));
        expect(received).toHaveLength(Number(entered));
        if (!entered) {
          expect(reset).toHaveBeenCalledExactlyOnceWith(
            'Page unavailable. Use the address and a fresh code from your terminal.',
          );
          expect(() => ui.access()).toThrow(wire.Refused);
        } else expect(reset).not.toHaveBeenCalled();
        expect(port.preview).not.toHaveBeenCalled();
        expect(port.submit).not.toHaveBeenCalled();
      } finally {
        ui.stop();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    }
  }
});

it('refuses a delayed receipt after rotation loses authority or a newer selection takes ownership', async () => {
  for (const superseded of [false, true]) {
    const { ui, port, caps, reset, last } = create();
    const old = row(),
      next = row();
    let reject!: (e: Error) => void;
    try {
      await ui.pair('synthetic');
      port.status.mockResolvedValueOnce(old);
      await ui.select(old.operation);
      const updated = { ...caps, epoch: 'd'.repeat(64) };
      port.epoch.mockReturnValue(updated.epoch);
      port.renew.mockResolvedValue(updated);
      port.status.mockImplementationOnce(
        () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      );
      await vi.advanceTimersByTimeAsync(1600);
      expect(port.status).toHaveBeenLastCalledWith(old.operation);
      if (superseded) {
        port.status.mockResolvedValueOnce(next);
        await ui.select(next.operation);
      }
      reject(new wire.Refused(superseded ? 409 : 401));
      await vi.advanceTimersByTimeAsync(1);
      if (superseded) {
        expect(last()).toMatchObject({ selected: next, unresolved: null });
        expect(reset).not.toHaveBeenCalled();
      } else {
        expect(reset).toHaveBeenCalledOnce();
        expect(() => ui.access()).toThrow(wire.Refused);
      }
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      ui.stop();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('Q4 closes a session whose deadline has already passed and ignores delayed pairing and refresh', async () => {
  const { ui, port, reset, received } = create();
  port.deadline.mockReturnValue(0);
  await ui.checkOutcome();
  await ui.pair('expired');
  expect(reset).toHaveBeenCalledOnce();
  expect(received).toHaveLength(0);
  expect(port.renew).not.toHaveBeenCalled();
  expect(port.list).not.toHaveBeenCalled();
  await ui.refresh();
  ui.end();
  expect(reset).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q7 recovers a lost response through an authenticated record and clears it if the refresh loses authority', async () => {
  const { ui, port, reset, last, plan, caps } = create();
  await ui.pair('synthetic');
  await ui.checkOutcome();
  expect(port.status).not.toHaveBeenCalled();
  await ui.plan(null);
  await vi.advanceTimersByTimeAsync(500);
  const completed = row();
  completed.operation = plan.operation;
  completed.receipt!.id = plan.operation;
  port.canSubmit.mockReturnValueOnce(false);
  await ui.submit();
  expect(last().plan?.decision).toBe('approved');
  expect(last().unresolved).toBeNull();
  expect(port.submit).not.toHaveBeenCalled();
  expect(last().message).toContain('No request sent');
  port.submit.mockRejectedValueOnce(new wire.Refused(503));
  port.status.mockResolvedValueOnce(completed);
  port.list.mockResolvedValueOnce({ items: [completed], next: null });
  await ui.submit();
  expect(last()).toMatchObject({
    selected: completed,
    unresolved: null,
    message: 'Reply interrupted. Showing the retained local record.',
  });
  expect(port.watch).not.toHaveBeenCalled();
  await ui.submit();
  expect(port.submit).toHaveBeenCalledOnce();
  expect(port.status).toHaveBeenCalledOnce();
  port.renew.mockResolvedValueOnce({ ...caps, epoch: 'd'.repeat(64) });
  port.status.mockRejectedValueOnce(new wire.Refused(0));
  await vi.advanceTimersByTimeAsync(1100);
  expect(port.renew).toHaveBeenLastCalledWith([plan.operation]);
  expect(reset).toHaveBeenCalledOnce();
  expect(port.submit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q7 drops successful and failed late submission replies after explicit revocation', async () => {
  for (const lost of [true, false]) {
    const { ui, port, mask, reset, item, received } = create();
    await ui.pair('synthetic');
    await ui.plan(null);
    await vi.advanceTimersByTimeAsync(500);
    let release!: () => void;
    port.submit.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          release = () => (lost ? reject(new wire.Refused(503)) : resolve(item));
        }),
    );
    const pending = ui.submit();
    expect(port.submit).toHaveBeenCalledOnce();
    await ui.close();
    const count = received.length;
    release();
    await pending;
    expect(mask).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledExactlyOnceWith('This tab was revoked.');
    expect(port.status).not.toHaveBeenCalled();
    expect(port.list).toHaveBeenCalledOnce();
    expect(received).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('Q7 rechecks interruptions once and stops on invalid status authority without replay or retry', async () => {
  for (const phase of ['receipt', 'revoked', 'connection'] as const) {
    const { ui, port, reset, item, last } = create();
    const completed = row();
    completed.operation = item.operation;
    completed.receipt!.id = item.operation;
    port.status.mockResolvedValueOnce(item);
    if (phase === 'revoked') port.status.mockRejectedValueOnce(new wire.Refused(0));
    else port.status.mockResolvedValueOnce(completed);
    if (phase === 'connection') port.watch.mockRejectedValueOnce(Error('transport'));
    await ui.pair('synthetic');
    await ui.select(item.operation);
    await vi.advanceTimersByTimeAsync(1000);
    expect(port.watch).toHaveBeenCalledOnce();
    expect(port.status).toHaveBeenCalledTimes(2);
    expect(port.submit).not.toHaveBeenCalled();
    if (phase === 'revoked') expect(reset).toHaveBeenCalledOnce();
    else {
      expect(last()).toMatchObject({
        selected: completed,
        message: 'Live updates were interrupted. Showing the latest local record.',
      });
      expect(reset).not.toHaveBeenCalled();
    }
    ui.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('Q4 fails closed when a decision check or explicit outcome lookup loses authority', async () => {
  for (const stage of ['decision', 'status', 'outcome', 'list'] as const) {
    const { ui, port, reset, received } = create();
    await ui.pair('synthetic');
    await ui.plan(null);
    if (stage === 'decision') port.decision.mockRejectedValueOnce(new wire.Refused(503));
    await vi.advanceTimersByTimeAsync(500);
    if (stage === 'status') port.status.mockRejectedValueOnce(new wire.Refused(0));
    if (stage === 'outcome')
      port.status
        .mockRejectedValueOnce(new wire.Refused(503))
        .mockRejectedValueOnce(new wire.Refused(0));
    if (stage === 'list') port.list.mockRejectedValueOnce(new wire.Refused(0));
    await ui.submit();
    if (stage === 'outcome') await ui.checkOutcome();
    expect(reset).toHaveBeenCalledOnce();
    const count = received.length;
    await ui.submit();
    await ui.refresh();
    expect(received).toHaveLength(count);
    expect(port.submit).toHaveBeenCalledTimes(Number(stage !== 'decision'));
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('Q6 holds preknown identity through a lost reply, missing receipt and an explicit check', async () => {
  const { ui, port, plan, item, last, approved } = create();
  await ui.pair('synthetic');
  await ui.plan(null);
  await ui.submit();
  expect(port.submit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  port.submit.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  port.status
    .mockRejectedValueOnce(new wire.Refused(404))
    .mockRejectedValueOnce(new wire.Refused(404));
  await Promise.all([ui.submit(), ui.submit()]);
  expect(port.submit).toHaveBeenCalledExactlyOnceWith(approved);
  expect(last()).toMatchObject({ unresolved: plan.operation, plan: null, selected: null });
  await ui.checkOutcome();
  expect(last().message).toContain('still unknown');
  await ui.plan(item);
  expect(port.cancel).not.toHaveBeenCalled();
  const confirmed: Wire['Status'] = {
    ...row(),
    operation: item.operation,
    receipt: { id: item.operation, result: 'complete', exit: 0, reason: 'none' },
  };
  port.status.mockResolvedValueOnce(confirmed);
  port.list.mockRejectedValueOnce(new wire.Refused(429));
  await ui.checkOutcome();
  expect(last()).toMatchObject({ selected: confirmed, unresolved: null });
  expect(last().message).toContain('Refresh activity');
  expect(port.submit).toHaveBeenCalledTimes(1);
  expect(port.status.mock.calls.map((a) => a[0])).toEqual([
    item.operation,
    item.operation,
    item.operation,
  ]);
  ui.stop();
});
it('E0 clears interrupted pairing before a delayed first list can reveal records', async () => {
  for (const path of [
    '/projects/',
    '/start/',
    '/investigations/',
    '/investigation/',
    '/evidence/',
    '/restore/',
    '/environments/',
    '/workbench/',
    '/database/',
    '/settings/',
    '/diagnostics/',
    '/storage/',
    '/runner/',
    '/logs/',
    '/overview/other/',
  ]) {
    const denied = create();
    await denied.ui.pair('synthetic', path);
    expect(denied.port.close).toHaveBeenCalledOnce();
    expect(denied.port.list).not.toHaveBeenCalled();
    expect(denied.port.preview).not.toHaveBeenCalled();
    expect(denied.received).toEqual([]);
    expect(denied.reset).toHaveBeenCalledWith(expect.stringContaining('Page unavailable'));
  }
  const { ui, port, reset, received } = create();
  let resume!: (page: Wire['Page']) => void;
  port.list.mockImplementationOnce(
    () =>
      new Promise<Wire['Page']>((resolve) => {
        resume = resolve;
      }),
  );
  const pending = ui.pair('synthetic');
  await vi.advanceTimersByTimeAsync(1);
  expect(port.list).toHaveBeenCalledOnce();
  ui.offline();
  expect(reset).toHaveBeenCalledOnce();
  expect(received).toHaveLength(0);
  resume({ items: [row()], next: null });
  await pending;
  expect(received).toHaveLength(0);
  expect(reset).toHaveBeenCalledOnce();
  expect(() => ui.access()).toThrow(wire.Refused);
  expect(port.renew).toHaveBeenCalledOnce();
  expect(port.list).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it('E0 keeps activity masked until a fresh local probe succeeds within the previous lease', async () => {
  for (const outcome of ['restored', 'denied', 'late', 'deadline', 'closed']) {
    const { ui, port, received, reset, caps, mask } = create();
    port.deadline.mockReturnValue(5000);
    await ui.pair('synthetic');
    const tab = ui.access();
    const pending: Array<(result: Wire['Capabilities']) => void> = [];
    port.renew.mockImplementation(
      () =>
        new Promise<Wire['Capabilities']>((resolve) => {
          pending.push(resolve);
        }),
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(pending).toHaveLength(1);
    const count = received.length;
    ui.offline();
    ui.offline();
    expect(mask).toHaveBeenCalledTimes(2);
    expect(ui.alive(caps.epoch)).toBe(false);
    expect(() => ui.access()).toThrow(wire.Refused);
    await expect(tab.overview()).rejects.toMatchObject({ status: 503 });
    await ui.plan(null);
    expect(port.preview).not.toHaveBeenCalled();
    expect(port.overview).not.toHaveBeenCalled();
    expect(pending).toHaveLength(1);
    port.deadline.mockReturnValue(6600);
    pending[0]!(caps);
    await vi.advanceTimersByTimeAsync(1);
    expect(pending).toHaveLength(2);
    expect(ui.alive(caps.epoch)).toBe(false);
    expect(received).toHaveLength(count);
    if (outcome === 'closed') await ui.close();
    if (outcome === 'late') await vi.advanceTimersByTimeAsync(3400);
    if (outcome === 'deadline') vi.spyOn(performance, 'now').mockReturnValue(5000);
    if (outcome === 'denied')
      port.ensure.mockImplementation(() => {
        throw new wire.Refused(401);
      });
    pending[1]!(caps);
    await vi.advanceTimersByTimeAsync(1);
    expect(received).toHaveLength(count + Number(outcome === 'restored'));
    expect(ui.alive(caps.epoch)).toBe(outcome === 'restored');
    expect(reset).toHaveBeenCalledTimes(Number(outcome !== 'restored'));
    expect(port.renew).toHaveBeenCalledTimes(3);
    ui.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('keeps the original receipt reachable after a rotated status check is interrupted', async () => {
  const { port, caps, ui, last } = create();
  const original = row();
  port.status.mockResolvedValueOnce(original);
  await ui.pair('synthetic');
  await ui.select(original.operation);
  const updated = { ...caps, epoch: 'e'.repeat(64) };
  port.epoch.mockReturnValue(updated.epoch);
  port.renew.mockResolvedValue(updated);
  port.status.mockRejectedValueOnce(new wire.Refused(429));
  await vi.advanceTimersByTimeAsync(1600);
  expect(last()).toMatchObject({
    activityPending: true,
    epoch: updated.epoch,
    selected: null,
    unresolved: original.operation,
  });
  await ui.select(randomUUID());
  await ui.refresh();
  await ui.plan(null);
  expect(port.preview).not.toHaveBeenCalled();
  port.status.mockResolvedValueOnce(original);
  await ui.checkOutcome();
  expect(last()).toMatchObject({ selected: original, unresolved: null });
  expect(port.status.mock.calls.map((call) => call[0])).toEqual(Array(3).fill(original.operation));
  expect(port.submit).not.toHaveBeenCalled();
  ui.stop();
});

it('ends the paired session when a rotated receipt is refused outside the recoverable set', async () => {
  for (const error of [
    new wire.Refused(401),
    new wire.Refused(503),
    new TypeError('interrupted'),
  ]) {
    const { port, caps, ui, reset } = create();
    const original = row();
    port.status.mockResolvedValueOnce(original).mockRejectedValueOnce(error);
    try {
      await ui.pair('synthetic');
      await ui.select(original.operation);
      const rotated = { ...caps, epoch: 'd'.repeat(64) };
      port.epoch.mockReturnValue(rotated.epoch);
      port.renew.mockResolvedValue(rotated);
      await vi.advanceTimersByTimeAsync(1600);
      expect(reset).toHaveBeenCalledOnce();
      expect(port.status.mock.calls.map(([id]) => id)).toEqual([
        original.operation,
        original.operation,
      ]);
      expect(port.submit).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      ui.stop();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('resolves an uncertain Appearance save only against the same live tab and never repeats it', async () => {
  for (const result of ['matches', 'different', 'rotated'] as const) {
    const { ui, port, caps, reset } = create();
    const original = appearance();
    const values = { ...original.values, theme: 'Carbon' as const };
    port.preferences.mockResolvedValueOnce(original);
    port.validate.mockImplementationOnce(async (_, draft) => ({
      ...draft,
      validation: 'a'.repeat(64),
      changed: ['theme'],
    }));
    port.save.mockRejectedValueOnce(new TypeError('response lost'));
    try {
      await ui.pair('synthetic');
      await expect(ui.reconcileAppearance()).rejects.toMatchObject({ status: 409 });
      const workspace = ui.access();
      await workspace.preferences();
      workspace.preview(values);
      await workspace.validate();
      await expect(workspace.save()).rejects.toThrow(TypeError);
      expect(ui.alive(caps.epoch)).toBe(false);
      await expect(workspace.save()).rejects.toMatchObject({ status: 409 });
      if (result === 'rotated') {
        const updated = { ...caps, epoch: 'd'.repeat(64) };
        port.epoch.mockReturnValue(updated.epoch);
        port.renew.mockResolvedValue(updated);
        await vi.advanceTimersByTimeAsync(1600);
        expect(reset).toHaveBeenCalledExactlyOnceWith(
          'The session changed. Pair again to check Appearance.',
        );
        expect(port.preferences).toHaveBeenCalledOnce();
      } else {
        const record = result === 'matches' ? { ...original, values } : original;
        port.preferences.mockResolvedValueOnce(record);
        expect(await ui.reconcileAppearance()).toEqual({ outcome: result, record });
        expect(ui.alive(caps.epoch)).toBe(true);
        expect(reset).not.toHaveBeenCalled();
      }
      await expect(ui.reconcileAppearance()).rejects.toMatchObject({ status: 409 });
      expect(port.save).toHaveBeenCalledOnce();
    } finally {
      ui.stop();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('limits held database sessions to reconciliation and keeps facts bound to a ready copy', async () => {
  for (const held of [true, false]) {
    const { ui, port, caps, plan, last } = create();
    Object.assign(caps, { history: true, workingCopies: true, reason: held ? 'hold' : 'ready' });
    const copy = { handle: randomUUID(), generation: 2, revision: 4 };
    try {
      await ui.pair('synthetic');
      const action = held ? 'db reconcile' : 'facts';
      port.preview.mockResolvedValueOnce({ ...plan, action });
      if (held) {
        await ui.plan(null, { kind: 'facts', ...copy });
        await ui.plan(null, {
          kind: 'mutation',
          request: { ...copy, action: 'db edit', edit: { kind: 'update', before: 3, after: 5 } },
        });
        expect(port.preview).not.toHaveBeenCalled();
        await ui.plan(null, { kind: 'mutation', request: { ...copy, action: 'db reconcile' } });
      } else await ui.plan(null, { kind: 'facts', ...copy });
      expect(port.preview).toHaveBeenCalledExactlyOnceWith({
        ...copy,
        target: caps.target,
        epoch: caps.epoch,
        action,
      });
      expect(last().plan?.action).toBe(action);
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      ui.stop();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('allows a held session to request exact copy recovery, without opening ordinary controls', async () => {
  const { port, caps, ui, plan } = create();
  Object.assign(caps, { history: true, workingCopies: true, reason: 'hold', canPin: false });
  const source = { kind: 'control' as const, handle: randomUUID(), generation: 2, revision: 3 };
  await ui.pair('synthetic');
  await ui.plan(null, { ...source, action: 'env remove' });
  expect(port.preview).not.toHaveBeenCalled();
  port.preview.mockResolvedValueOnce({ ...plan, action: 'env recover' });
  await ui.plan(null, { ...source, action: 'env recover' });
  expect(port.preview).toHaveBeenCalledExactlyOnceWith({
    target: caps.target,
    epoch: caps.epoch,
    handle: source.handle,
    generation: 2,
    revision: 3,
    action: 'env recover',
  });
  expect(port.submit).not.toHaveBeenCalled();
  ui.stop();
});

it('E0 discards delayed rotation results after a newer navigation takes ownership', async () => {
  for (const phase of ['list', 'status']) {
    const { port, caps, ui, last, received } = create();
    const selected = row(),
      fresh = row();
    port.status.mockResolvedValueOnce(selected);
    await ui.pair('synthetic');
    await ui.select(selected.operation);
    const next = { ...caps, epoch: 'f'.repeat(64) };
    port.epoch.mockReturnValue(next.epoch);
    port.renew.mockResolvedValueOnce(next);
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (phase === 'list')
      port.list.mockImplementationOnce(async () => {
        await barrier;
        return { items: [selected], next: null };
      });
    else
      port.status.mockImplementationOnce(async () => {
        await barrier;
        return selected;
      });
    await vi.advanceTimersByTimeAsync(1600);
    expect(port.list).toHaveBeenCalledTimes(2);
    expect(port.status).toHaveBeenCalledTimes(phase === 'list' ? 1 : 2);
    port.list.mockResolvedValueOnce({ items: [fresh], next: null });
    await ui.refresh();
    const count = received.length;
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(received).toHaveLength(count);
    expect(last()).toMatchObject({ epoch: next.epoch, selected: null, page: { items: [fresh] } });
    ui.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
it('Q4 masks rotated views, ignores late reads and fails closed on lease renewal denial', async () => {
  const { port, caps, ui, mask, last, reset, received } = create();
  await ui.pair('synthetic');
  const next = { ...caps, epoch: '9'.repeat(64), reason: 'hold' as const, canPin: false };
  let resume!: (c: Wire['Capabilities']) => void;
  port.renew.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(1600);
  await ui.refresh();
  const latest = row();
  port.list.mockResolvedValueOnce({ items: [latest], next: null });
  port.epoch.mockReturnValue(next.epoch);
  resume(next);
  await vi.advanceTimersByTimeAsync(1);
  expect(last().page.items).toEqual([latest]);
  expect(last().message).toContain('Activity refreshed');
  expect(mask).toHaveBeenCalledOnce();
  expect(last()).toMatchObject({ epoch: next.epoch, reason: 'hold', selected: null, plan: null });
  expect(ui.alive(caps.epoch)).toBe(false);
  let release!: (value: Wire['Page']) => void;
  port.list.mockImplementationOnce(
    () =>
      new Promise<Wire['Page']>((resolve) => {
        release = resolve;
      }),
  );
  const reading = ui.refresh();
  port.renew.mockRejectedValueOnce(new wire.Refused(401));
  await vi.advanceTimersByTimeAsync(1600);
  expect(reset).toHaveBeenCalledOnce();
  expect(ui.alive(next.epoch)).toBe(false);
  const before = received.length;
  release({ items: [row()], next: null });
  await reading;
  expect(received).toHaveLength(before);
  expect(port.submit).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it('Q5 expires delayed decisions, separates cancellation and reconciliation, and refuses an unconfirmed close', async () => {
  const { ui, port, plan, item, last, reset, mask } = create();
  await ui.pair('synthetic');
  for (const decision of ['denied', 'expired'] as const) {
    port.decision.mockImplementationOnce(async (p) => ({ ...p, decision }));
    await ui.plan(
      decision === 'denied'
        ? item
        : { ...item, state: 'uncertain', recoverable: true, cancellable: false },
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(last().plan?.decision).toBe(decision);
    await ui.submit();
  }
  expect(port.cancel).toHaveBeenCalledExactlyOnceWith(
    item.operation,
    expect.objectContaining({ sequence: item.sequence }),
  );
  expect(port.preview).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'reconcile', operation: plan.operation }),
  );
  expect(port.submit).not.toHaveBeenCalled();
  port.close.mockRejectedValueOnce(new wire.Refused(409));
  await ui.close();
  await ui.close();
  expect(port.close).toHaveBeenCalledOnce();
  expect(mask).toHaveBeenCalledOnce();
  expect(reset).toHaveBeenCalledExactlyOnceWith(
    'Tab cleared. Confirm revocation in your terminal.',
  );
  expect(vi.getTimerCount()).toBe(0);
});
it('Q2 and Q4 close on malformed protected metadata during a write or stream without another read or replay', async () => {
  for (const phase of ['submit', 'watch'] as const) {
    const { port, ui, item, reset, received } = create();
    await ui.pair('synthetic');
    if (phase === 'submit') {
      await ui.plan(null);
      await vi.advanceTimersByTimeAsync(500);
      port.submit.mockRejectedValueOnce(new wire.Refused(0));
      await ui.submit();
    } else {
      port.watch.mockRejectedValueOnce(new wire.Refused(0));
      await ui.select(item.operation);
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(reset).toHaveBeenCalledExactlyOnceWith(
      'Session closed. Pair again to check the latest records.',
    );
    expect(port.submit).toHaveBeenCalledTimes(Number(phase === 'submit'));
    expect(port.status).toHaveBeenCalledTimes(Number(phase === 'watch'));
    const before = received.length;
    await ui.refresh();
    await ui.checkOutcome();
    await ui.submit();
    expect(received).toHaveLength(before);
    expect(port.list).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it('Q4 distinguishes refreshable refusal from lost authority and erases the previous record on both paths', async () => {
  const { ui, port, last, reset, received } = create();
  const original = row();
  port.status.mockResolvedValue(original);
  await ui.pair('synthetic');
  for (const [status, message] of [
    [429, 'service is busy'],
    [422, 'Check capacity'],
    [409, 'record changed'],
  ] as const) {
    port.list.mockResolvedValueOnce({ items: [original], next: null });
    await ui.refresh();
    await ui.select(original.operation);
    expect(last().selected).toEqual(original);
    port.preview.mockRejectedValueOnce(new wire.Refused(status));
    await ui.plan(null);
    expect(last()).toMatchObject({
      plan: null,
      selected: null,
      page: { items: [], next: null },
      working: false,
    });
    expect(last().message).toContain(message);
    expect(reset).not.toHaveBeenCalled();
  }
  port.list.mockRejectedValueOnce(new wire.Refused(503));
  await ui.refresh();
  expect(reset).toHaveBeenCalledExactlyOnceWith(
    'Session closed. Pair again to check the latest records.',
  );
  const before = received.length;
  await ui.plan(null);
  await ui.submit();
  expect(received).toHaveLength(before);
  expect(port.preview).toHaveBeenCalledTimes(3);
  expect(port.submit).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

// A progress hint can immediately close cancellation. Only a fresh matching
// status may reopen it, and only while the import frame is still current.
function pendingStream(action: Wire['Status']['action']) {
  const h = create();
  const queued = { ...h.item, action };
  h.port.status.mockResolvedValueOnce(queued);
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      const frame: Wire['Frame'] = {
        v: 1,
        operation: queued.operation,
        stream: queued.operation,
        sequence: 1,
        elapsedMs: 1400,
        cursor: 'a'.repeat(64),
        terminal: false,
        stage: action === 'restore-full' ? 'import' : 'authorized',
        receiptId: null,
      };
      controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
    },
  });
  h.port.watch.mockResolvedValueOnce(stream);
  const open = async () => {
    await h.ui.pair('synthetic');
    await h.ui.select(queued.operation);
    await vi.advanceTimersByTimeAsync(1);
  };
  const close = async () => {
    h.ui.stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(stream.locked).toBe(false);
    expect(h.port.cancel).not.toHaveBeenCalled();
    expect(h.port.submit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  };
  return { ...h, queued, open, close };
}
it('closes queued cancellation on first authorization without treating progress as a receipt', async () => {
  for (const action of [
    'exchange export',
    'rerun',
    'finding list',
    'db edit',
    'app prepare',
    'checkpoint create',
    'env stop',
  ] as const) {
    const { open, close, last, port, queued, reset } = pendingStream(action);
    try {
      await open();
      expect(last()).toMatchObject({
        progress: { operation: queued.operation, stage: 'authorized', sequence: 1 },
        selected: { action, state: 'started', cancellable: false, sequence: 1, receipt: null },
      });
      expect(port.status).toHaveBeenCalledOnce();
      expect(reset).not.toHaveBeenCalled();
    } finally {
      await close();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});
it('ignores a late import permission or refusal once the progress reader closes', async () => {
  for (const refused of [true, false]) {
    const { open, close, port, queued, reset, received } = pendingStream('restore-full');
    let finish!: () => void;
    port.status.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            refused
              ? reject(new wire.Refused(401))
              : resolve({ ...queued, state: 'started', sequence: 1 });
        }),
    );
    try {
      await open();
      expect(port.status).toHaveBeenCalledTimes(2);
      await close();
      const count = received.length;
      finish();
      await vi.advanceTimersByTimeAsync(10);
      expect(received).toHaveLength(count);
      expect(reset).not.toHaveBeenCalled();
      expect(port.watch).toHaveBeenCalledOnce();
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('opens import cancellation only for a current status and fails closed on lost authority', async () => {
  for (const decision of ['current', 'old', 'unavailable', 'revoked']) {
    const { open, close, port, queued, reset, last } = pendingStream('restore-full');
    if (decision === 'revoked' || decision === 'unavailable')
      port.status.mockRejectedValueOnce(new wire.Refused(decision === 'revoked' ? 401 : 503));
    else
      port.status.mockResolvedValueOnce(
        decision === 'old' ? queued : { ...queued, state: 'started', sequence: 1 },
      );
    try {
      await open();
      expect(port.status.mock.calls.map(([id]) => id)).toEqual([
        queued.operation,
        queued.operation,
      ]);
      if (decision === 'revoked') {
        expect(reset).toHaveBeenCalledOnce();
        expect(port.watch).toHaveBeenCalledOnce();
      } else {
        expect(reset).not.toHaveBeenCalled();
        expect(last()).toMatchObject({
          selected: {
            action: 'restore-full',
            sequence: 1,
            state: 'started',
            cancellable: decision === 'current',
            receipt: null,
          },
          progress: { stage: 'import', sequence: 1 },
        });
      }
    } finally {
      await close();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

it('closes the import cancellation window on a later frame even when a previous status arrives late', async () => {
  const { ui, port, item, last } = create();
  const queued: Wire['Status'] = { ...item, action: 'restore-database' };
  const importing: Wire['Status'] = { ...queued, state: 'started', sequence: 1, cancellable: true };
  let resolveStatus!: (status: Wire['Status']) => void;
  port.status.mockResolvedValueOnce(queued).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveStatus = resolve;
      }),
  );
  let push!: (frame: Wire['Frame']) => void;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      push = (frame) =>
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
    },
  });
  port.watch.mockResolvedValueOnce(stream);
  const frame: Wire['Frame'] = {
    v: 1,
    operation: item.operation,
    stream: item.operation,
    sequence: 1,
    elapsedMs: 1400,
    cursor: 'a'.repeat(64),
    terminal: false,
    stage: 'import',
    receiptId: null,
  };
  try {
    await ui.pair('synthetic');
    await ui.select(item.operation);
    push(frame);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({
      progress: { stage: 'import', sequence: 1 },
      selected: { operation: item.operation, state: 'started', cancellable: false },
    });
    expect(port.status).toHaveBeenCalledTimes(2);
    push({ ...frame, stage: 'schema', cursor: 'b'.repeat(64), sequence: 2, elapsedMs: 1520 });
    await vi.advanceTimersByTimeAsync(1);
    resolveStatus(importing);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({
      progress: { stage: 'schema', sequence: 2 },
      selected: { cancellable: false },
    });
    expect(port.cancel).not.toHaveBeenCalled();
    expect(port.submit).not.toHaveBeenCalled();
  } finally {
    ui.stop();
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(stream.locked).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('Q7 rechecks an authenticated status after a terminal event and never infers success from that event', async () => {
  const { ui, port, item, last } = create();
  const unresolved: Wire['Status'] = {
    ...item,
    cancellable: false,
    recoverable: true,
    state: 'uncertain',
    sequence: 1,
  };
  port.status.mockResolvedValueOnce(item).mockResolvedValueOnce(unresolved);
  port.list
    .mockResolvedValueOnce({ items: [item], next: null })
    .mockResolvedValueOnce({ items: [unresolved], next: null });
  const frame: Wire['Frame'] = {
    v: 1,
    operation: item.operation,
    stream: item.operation,
    sequence: 1,
    elapsedMs: 1,
    cursor: 'f'.repeat(64),
    terminal: true,
    stage: 'finished',
    receiptId: item.operation,
  };
  const bytes = new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n');
  const stream = new ReadableStream<typeof bytes>({
    start(c) {
      c.enqueue(bytes.subarray(0, 12));
      c.enqueue(bytes.subarray(12));
      c.close();
    },
  });
  port.watch.mockResolvedValueOnce(stream);
  await ui.pair('synthetic');
  await ui.select(item.operation);
  await vi.advanceTimersByTimeAsync(1);
  expect(port.status.mock.calls.map((v) => v[0])).toEqual([item.operation, item.operation]);
  expect(last()).toMatchObject({ selected: unresolved, page: { items: [unresolved] } });
  expect(last().message).toContain('Outcome unconfirmed');
  expect(port.watch).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
  expect(port.submit).not.toHaveBeenCalled();
  ui.stop();
  expect(vi.getTimerCount()).toBe(0);
});

async function receiptContext(action: Wire['Status']['action'], enrolled = true) {
  const h = create();
  const status = { ...row(), action };
  const { operation } = status;
  const { ui, caps, port } = h;
  const controller = new AbortController();
  caps.history = true;
  caps.workingCopies = true;
  if (enrolled) caps.views = [operation];
  port.status.mockResolvedValue(status);
  await ui.pair('synthetic');
  await ui.select(operation);
  expect(h.last().selected).toEqual(status);
  const common = {
    scope: caps.target,
    epoch: caps.epoch,
    source: 'paired',
    project: 'reservation',
    checkedAt: 50,
    operation,
    generation: 1,
    revision: 0,
  } as const;
  const fact: Wire['FactResult'] = {
    ...common,
    row: { table: 'inventory', at: 41, sku: 2, available: 6 },
  };
  const read = (...flags: [boolean?, boolean?, boolean?, boolean?]) =>
    ui.facts(operation, controller.signal, ...flags);
  return { ...h, operation, read, common, controller, fact };
}

it('reads a selected receipt only through its authorized disclosure channel', async () => {
  for (const action of [
    'facts',
    'app logs',
    'finding list',
    'checkpoint compare',
    'db query',
  ] as const) {
    const { ui, port, common, read, fact, controller } = await receiptContext(action);
    const flags: [boolean, boolean, boolean, boolean] = [
      action === 'checkpoint compare',
      action === 'db query',
      action === 'app logs',
      action === 'finding list',
    ];
    const logs: Wire['ServiceEvents'] = { ...common, at: 40, events: [] };
    const history: Wire['RunHistory'] = {
      ...common,
      handle: randomUUID(),
      contrast: null,
      more: false,
      otherFindings: false,
      runs: [],
      findings: [],
    };
    const page: Wire['DatabasePage'] = {
      ...common,
      handle: randomUUID(),
      review: null,
      at: 44,
      query: { table: 'inventory', filter: null, fields: ['sku'], direction: 'asc', limit: 2 },
      rows: [['5']],
      offset: 0,
      total: 1,
    };
    const totals = { left: 0, right: 0, added: 0, removed: 0, modified: 0 };
    const comparison: Wire['ComparisonResult'] = {
      scope: common.scope,
      epoch: common.epoch,
      source: 'paired',
      project: 'reservation',
      checkedAt: 50,
      operation: common.operation,
      tables: [
        { ...totals, table: 'inventory' },
        { ...totals, table: 'reservations' },
        { ...totals, table: 'adjustments' },
      ],
      detail: null,
    };
    port.facts.mockResolvedValue(action === 'facts' ? fact : page);
    port.comparison.mockResolvedValue(comparison);
    port.channels.mockResolvedValue(logs);
    port.findings.mockResolvedValue(history);
    const answers = {
      'app logs': logs,
      'finding list': history,
      'checkpoint compare': comparison,
      'db query': page,
      facts: fact,
    };
    const channels = [port.facts, port.channels, port.findings, port.comparison];
    try {
      await expect(read(action === 'facts')).rejects.toMatchObject({ status: 409 });
      for (const channel of channels) expect(channel).not.toHaveBeenCalled();
      expect(await read(...flags)).toEqual(answers[action]);
      const called = channels.filter((fn) => fn.mock.calls.length > 0);
      expect(called).toHaveLength(1);
      expect(called[0]).toHaveBeenCalledExactlyOnceWith(
        common.scope,
        common.operation,
        controller.signal,
      );
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      ui.stop();
    }
  }
});

it('waits for both a renewed view and a free nonce, then sends only one read', async () => {
  const { ui, port, read, caps, fact, operation } = await receiptContext('facts', false);
  try {
    port.canSubmit.mockReturnValue(false);
    port.facts.mockResolvedValue(fact);
    port.renew.mockResolvedValue({ ...caps, views: [operation] });
    const pending = read();
    await vi.advanceTimersByTimeAsync(1800);
    expect(port.renew).toHaveBeenLastCalledWith([operation]);
    expect(port.facts).not.toHaveBeenCalled();
    port.canSubmit.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual(fact);
    expect(port.facts).toHaveBeenCalledOnce();
  } finally {
    ui.stop();
  }
});

it('expires an unregistered disclosure without replaying or consuming it', async () => {
  const { ui, port, read, reset } = await receiptContext('facts', false);
  try {
    const expired = expect(read()).rejects.toMatchObject({ status: 409 });
    await vi.advanceTimersByTimeAsync(4000);
    await expired;
    expect(port.facts).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  } finally {
    ui.stop();
  }
});

it('discards a delayed disclosure when selection, rights or the active tab change', async () => {
  for (const reason of [
    'navigation',
    'working-copy',
    'history',
    'abort',
    'project',
    'offline',
    'closed',
    'target',
  ] as const) {
    const { ui, port, read, caps, controller, fact, reset } = await receiptContext('facts');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    port.facts.mockImplementationOnce(async () => {
      await gate;
      return reason === 'project'
        ? {
            ...fact,
            project: 'checkout',
            row: { table: 'orders', at: 41, status: 'confirmed', amountCents: 123 },
          }
        : fact;
    });
    try {
      const result = read();
      expect(port.facts).toHaveBeenCalledOnce();
      if (reason === 'navigation') await ui.refresh();
      if (reason === 'offline') {
        // Keep renewal pending until the one-use read has completed.
        port.renew.mockImplementationOnce(() => new Promise(() => {}));
        ui.offline();
      }
      if (reason === 'closed') ui.stop();
      if (reason === 'target') {
        port.renew.mockResolvedValue({ ...caps, target: 'd'.repeat(64) });
        await vi.advanceTimersByTimeAsync(1600);
      }
      if (reason === 'abort') controller.abort();
      if (reason === 'working-copy' || reason === 'history') {
        port.renew.mockResolvedValue({
          ...caps,
          workingCopies: false,
          history: reason !== 'history',
        });
        await vi.advanceTimersByTimeAsync(1600);
      }
      release();
      if (reason === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      else await expect(result).rejects.toMatchObject({ status: reason === 'project' ? 0 : 409 });
      expect(port.facts).toHaveBeenCalledOnce();
      expect(reset).toHaveBeenCalledTimes(Number(reason === 'project'));
    } finally {
      release();
      ui.stop();
    }
  }
});

it('keeps copy previews behind working-copy permission and sends only the selected operation and revision', async () => {
  const copy = { handle: randomUUID(), generation: 3, revision: 8 };
  type Change = NonNullable<Parameters<ReturnType<typeof session>['plan']>[1]>;
  const changes = [
    {
      kind: 'mutation',
      request: { ...copy, action: 'db edit', edit: { kind: 'update', before: 400, after: 200 } },
    },
    {
      kind: 'database',
      request: {
        ...copy,
        action: 'db query',
        pageFrom: null,
        query: { table: 'inventory', fields: ['sku'], filter: null, direction: 'asc', limit: 1 },
      },
    },
    { kind: 'runner', request: { ...copy, action: 'rerun', from: 'clean' } },
    { kind: 'logs', request: { ...copy, action: 'app logs' } },
    { kind: 'application', request: { ...copy, action: 'app inspect' } },
    {
      kind: 'checkpoint',
      request: { ...copy, action: 'env reset', checkpoint: null, loss: 'safety' },
    },
  ] satisfies Change[];
  const restricted = create();
  restricted.caps.history = true;
  try {
    await restricted.ui.pair('synthetic');
    for (const change of [...changes, { kind: 'facts' as const, ...copy }]) {
      await restricted.ui.plan(null, change);
      expect(restricted.last().message).toContain('record changed');
      expect(restricted.last().plan).toBeNull();
    }
    expect(restricted.port.preview).not.toHaveBeenCalled();
    expect(restricted.port.submit).not.toHaveBeenCalled();
  } finally {
    restricted.ui.stop();
  }
  for (const change of changes) {
    const { ui, port, caps, plan, last } = create();
    caps.history = true;
    caps.workingCopies = true;
    const preview = { ...plan, action: change.request.action };
    port.preview.mockResolvedValueOnce(preview);
    try {
      await ui.pair('synthetic');
      await ui.plan(null, change);
      expect(port.preview).toHaveBeenCalledExactlyOnceWith({
        ...change.request,
        epoch: caps.epoch,
        target: caps.target,
      });
      expect(last().plan).toEqual(preview);
      await ui.submit();
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      ui.stop();
    }
  }
});

it('discards a late export proposal after tab closure or library rotation without exposing the old approval', async () => {
  for (const reason of ['close', 'rotate'] as const) {
    const { ui, port, caps, plan, last, received } = create();
    caps.history = true;
    caps.canPin = false;
    const attempt = randomUUID();
    let done!: (p: Wire['Plan']) => void;
    port.preview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    try {
      await ui.pair('synthetic');
      await ui.plan(null, { kind: 'pin', attempt });
      expect(port.preview).not.toHaveBeenCalled();
      const pending = ui.plan(null, { kind: 'exchange', attempt, mode: 'database-only' });
      expect(port.preview).toHaveBeenCalledExactlyOnceWith({
        action: 'exchange export',
        target: caps.target,
        epoch: caps.epoch,
        attempt,
        mode: 'database-only',
      });
      if (reason === 'close') ui.stop();
      else port.epoch.mockReturnValue('d'.repeat(64));
      const count = received.length;
      done({ ...plan, action: 'exchange export' });
      await pending;
      if (reason === 'close') expect(received).toHaveLength(count);
      else expect(last().message).toContain('library changed during review');
      expect(last().plan).toBeNull();
      await vi.advanceTimersByTimeAsync(600);
      expect(port.decision).not.toHaveBeenCalled();
      expect(port.submit).not.toHaveBeenCalled();
    } finally {
      ui.stop();
    }
  }
});

it('binds each restore mode to the selected attempt with no automatic submission', async () => {
  for (const mode of ['full', 'database-only'] as const) {
    const { ui, port, caps, plan } = create();
    const attempt = randomUUID();
    const action = mode === 'full' ? ('restore-full' as const) : ('restore-database' as const);
    caps.history = true;
    caps.workingCopies = true;
    port.preview.mockResolvedValueOnce({ ...plan, action });
    await ui.pair('synthetic');
    await ui.plan(null, { kind: 'restore', mode, attempt });
    expect(port.preview).toHaveBeenCalledExactlyOnceWith({
      action,
      attempt,
      target: caps.target,
      epoch: caps.epoch,
    });
    expect(port.submit).not.toHaveBeenCalled();
    ui.stop();
  }
});

it('binds copy review to the current generation, receipt revision and tab handle', async () => {
  const { ui, port, caps } = create();
  caps.history = true;
  caps.workingCopies = true;
  await ui.pair('synthetic');
  const item = { handle: randomUUID(), generation: 5, revision: 2, action: 'env stop' as const };
  await ui.plan(null, { kind: 'control', ...item });
  expect(port.preview).toHaveBeenCalledExactlyOnceWith({
    ...item,
    target: caps.target,
    epoch: caps.epoch,
  });
  expect(port.submit).not.toHaveBeenCalled();
  ui.stop();
});

it('shares the synthetic projection grammar and never accepts a free-form query', () => {
  for (const table of [
    'orders',
    'payments',
    'deliveries',
    'inventory',
    'reservations',
    'adjustments',
  ] as const) {
    const q = defaults(table);
    const project = ['orders', 'payments', 'deliveries'].includes(table)
      ? 'checkout'
      : 'reservation';
    expect(parseSelect(statement(q), project)).toEqual(q);
    expect(
      parseSelect(statement(q), project === 'checkout' ? 'reservation' : 'checkout'),
    ).toBeNull();
  }
  const source =
    "SELECT status FROM orders WHERE status = 'pending' ORDER BY stable_key DESC LIMIT 2";
  expect(parseSelect(source, 'checkout')).toEqual({
    fields: ['status'],
    table: 'orders',
    filter: { field: 'status', equals: 'pending' },
    direction: 'desc',
    limit: 2,
  });
  const quoted = source.replace('pending', 'retry--pending');
  expect(parseSelect(quoted, 'checkout')?.filter).toEqual({
    field: 'status',
    equals: 'retry--pending',
  });
  expect(parseSelect(quoted.replace(' ORDER', '-- ORDER'), 'checkout')).toBeNull();
  const numeric = 'select delta from adjustments where delta=-2 order by stable_key asc limit 20';
  expect(parseSelect(numeric, 'reservation')?.filter).toEqual({ field: 'delta', equals: '-2' });
  for (const text of [
    source + ';',
    source + ' -- test',
    source + ' UNION ' + source,
    source.replace('status', '*'),
    source.replace('status', 'status,status'),
    source.replace('status', 'marker'),
    source.replace('status', 'lower(status)'),
    source.replace('WHERE status', 'WHERE amount_cents'),
    source.replace('orders', 'orders JOIN payments'),
    source.replace('stable_key', 'marker'),
    source.replace('pending', 'a'.repeat(49)),
    source.replace('LIMIT 2', 'LIMIT 21'),
    source.replace('SELECT', 'DELETE'),
    source.replace('orders', '(select status from orders)'),
    source.replace('orders', 'orders/*x*/'),
    source + ' '.repeat(384),
  ])
    expect(parseSelect(text, 'checkout')).toBeNull();
});

it('rejects mismatched fields, filters, pages and unsafe field references before display', () => {
  const query = { ...defaults('inventory'), fields: ['available' as const], limit: 1 };
  const page = {
    project: 'reservation' as const,
    query,
    offset: 0,
    total: 1,
    rows: [['8']],
    review: 'a'.repeat(12),
  };
  expect(validPage(page)).toBe(true);
  expect(validPage({ ...page, project: 'checkout' })).toBe(false);
  expect(validPage({ ...page, query: { ...query, fields: ['sku'] } })).toBe(false);
  expect(validPage({ ...page, query: { ...query, fields: ['status'] }, rows: [['pending']] })).toBe(
    false,
  );
  expect(
    validPage({ ...page, query: { ...query, filter: { field: 'available', equals: '9' } } }),
  ).toBe(false);
  expect(validPage({ ...page, rows: [['8', '9']] })).toBe(false);
  expect(validPage({ ...page, rows: [['hidden']] })).toBe(false);
  expect(validPage({ ...page, offset: 1 })).toBe(false);
  expect(validPage({ ...page, review: null, query: { ...query, fields: ['sku'] } })).toBe(true);
});

it('proposes only visible inventory keys and independent first-page queries', () => {
  const query = defaults('inventory');
  const next = related('reservation', query, ['77', '10']);
  expect(next).toEqual({ ...defaults('reservations'), filter: { field: 'sku', equals: '77' } });
  expect(related('reservation', next!, ['77', '4', 'pending'])).toEqual({
    ...query,
    filter: { field: 'sku', equals: '77' },
  });
  expect(related('checkout', query, ['77', '10'])).toBeNull();
  expect(related('reservation', { ...query, fields: ['available'] }, ['77'])).toBeNull();
  expect(related('checkout', defaults('orders'), ['pending', '10'])).toBeNull();
  expect(related('reservation', defaults('adjustments'), ['1', '2'])).toBeNull();
  for (const value of ['-1', '0', '01', '100000', '1;', '77\n'])
    expect(related('reservation', query, [value, '1'])).toBeNull();
});
