import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import {
  frames,
  consume,
  Gap,
  jitter,
  reconnect,
} from '../../frontend/apps/local-ui/src/events.ts';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { position, replay, handle } from '../../apps/local-api/src/controller.ts';
import { sessions, token } from '../../apps/local-api/src/sessions.ts';
import { build, state, sample, signer, row } from './fixture.ts';

const id = randomUUID();
function frame(sequence = 1): Wire['Frame'] {
  // The producer serializes the validated frame in schema order. The
  // consumer also accepts equivalent key orders in fragmented input.
  return {
    v: 1,
    operation: id,
    stream: id,
    sequence,
    stage: 'authorized',
    elapsedMs: 1,
    cursor: token(),
    terminal: false,
    receiptId: null,
  };
}
const packet = (f: object) => Buffer.from('data: ' + JSON.stringify(f) + '\n\n');
const last = { ...frame(2), stage: 'finished', terminal: true, receiptId: id } as const;
it('Q7 reassembles fragmented byte streams and deduplicates resumes before terminal lookup', () => {
  const first = frame();
  const bytes = Buffer.concat([
    Buffer.from(': live\n\n'),
    packet(Object.fromEntries(Object.entries(first).reverse())),
    packet(first),
    packet(last),
  ]);
  for (const step of [1, 2, 31, 97, bytes.length]) {
    const events: Wire['Frame'][] = [];
    const p = frames(id, 0, (f) => events.push(f));
    for (let i = 0; i < bytes.length; i += step) p.push(bytes.subarray(i, i + step));
    expect(p.finish()).toBe(true);
    expect(events).toEqual([first, last]);
    expect(() => p.push(packet(last))).toThrow(Gap);
  }
  const p = frames(id, 1, () => {});
  p.push(packet(last).subarray(0, -1));
  expect(() => p.finish()).toThrow(Gap);
  expect(replay([first, last], 0, id)).toEqual([packet(first).toString(), packet(last).toString()]);
});
it('Q7 rejects unexpected stream, event, cursor, order, encoding, payload and overflow', () => {
  for (const change of [
    { operation: randomUUID() },
    { stream: randomUUID() },
    { receiptId: id },
    { terminal: true },
    { stage: 'finished' as const },
    { sequence: 2 },
  ]) {
    const event = { ...frame(), ...change };
    expect(() => replay([event], 0, id)).toThrow(
      expect.objectContaining({ status: 409, code: 'gap' }),
    );
    let accepted = false;
    const events: Wire['Frame'][] = [];
    try {
      frames(id, 0, (v) => events.push(v)).push(packet(event));
      accepted = true;
    } catch (error) {
      expect(error).toBeInstanceOf(Gap);
    }
    expect(accepted, 'm182-frame-denial').toBe(false);
    expect(events).toEqual([]);
  }
  for (const bytes of [
    Buffer.alloc(8193),
    Buffer.from('event: unexpected\n\n'),
    packet({ ...frame(), cursor: 'short' }),
    packet({ ...frame(), extra: '€' }),
    Buffer.from([100, 97, 116, 97, 58, 32, 255, 10, 10]),
  ]) {
    const p = frames(id, 0, () => {});
    expect(() => {
      for (const b of bytes) p.push(Uint8Array.of(b));
    }).toThrow();
  }
  const set = Array.from({ length: 129 }, (_, i) => frame(i + 1));
  expect(replay(set.slice(0, 128), 0, id)).toHaveLength(128);
  expect(() => replay(set, 0, id)).toThrow('Request refused');
  const p = frames(id, 0, () => {});
  expect(() => set.forEach((e) => p.push(packet(e)))).toThrow(Gap);
  const large = frames(id, 0, () => {});
  const padded = Buffer.from(('data: ' + JSON.stringify(frame())).padEnd(8190) + '\n\n');
  for (let i = 0; i < 32; i++) large.push(padded);
  expect(() => large.push(padded)).toThrow(Gap);
  const time = 10,
    offset = 20,
    until = 20;
  const { service, tab } = connected();
  const t = service.authorize(tab);
  const cursor = token();
  t.cursors.set(cursor, { offset, until, operation: id, snapshot: t.epoch });
  expect(position(t, cursor, id, t.epoch, time)).toBe(offset);
  for (const [key, op, epoch, now] of [
    [cursor, id, t.epoch, until],
    [cursor, '', t.epoch, time],
    [cursor, id, '', time],
    [token(), id, t.epoch, time],
  ] as const)
    expect(() => position(t, key, op, epoch, now)).toThrow('Request refused');
});
function connected() {
  const origin = 'http://127.0.0.1:5050';
  const service = sessions(build, origin, () => {});
  const k = signer(origin, service.challenge);
  const { input, m } = k.exchange(service.issue());
  const auth = service.beginExchange(input, m)(state);
  return {
    service,
    tab: k.message('/local/v1/operations/' + id + '/events', { tab: auth }),
    auth,
    k,
  };
}
it('Q7 bounds connections, aborts a stalled reader and never extends a lease with heartbeats', async () => {
  expect(reconnect).toEqual([500, 1000, 2000]);
  for (const base of reconnect) {
    expect(jitter(base)).toBeGreaterThanOrEqual(base * 0.9);
    expect(jitter(base)).toBeLessThan(base * 1.1);
  }
  vi.useFakeTimers();
  try {
    for (const action of ['stall', 'abort', 'success']) {
      const signal = new AbortController();
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({
        cancel,
        start(c) {
          c.enqueue(Buffer.from(': live\n\n'));
          if (action === 'success') {
            c.enqueue(packet(frame()));
            c.enqueue(packet(last));
            c.close();
          }
        },
      });
      const result = consume(stream, id, 0, () => {}, signal.signal);
      if (action === 'success') {
        expect(await result).toBe(true);
        continue;
      }
      const refused = expect(result).rejects.toThrow();
      if (action === 'abort') signal.abort();
      else await vi.advanceTimersByTimeAsync(15001);
      await refused;
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
    }
  } finally {
    vi.useRealTimers();
  }
});
it('Q7 drops a slow subscriber, stops on an epoch switch and rejects a gap without losing status', async () => {
  for (const point of ['slow', 'epoch', 'gap', 'revoked', 'stream-cap', 'read-cap']) {
    const { service, tab, auth, k } = connected();
    const t = service.authorize(k.message('/local/v1/capabilities', { tab: auth }));
    const fixture = sample([
      { ...row(), operation: id, receipt: { id, result: 'complete', exit: 0, reason: 'none' } },
    ]);
    const write = vi.fn(() => false);
    const sink = Object.assign(new EventEmitter(), {
      write,
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      end: vi.fn(),
    });
    const initial = fixture.api.read;
    fixture.api.read = async (op) => {
      const value = await initial(op);
      if (point === 'gap') value.events[0]!.sequence = 3;
      if (point === 'epoch') {
        service.renew(t, { ...state, revision: 'fresh' }, []);
        fixture.advance();
      }
      if (point === 'revoked') service.all();
      return value;
    };
    t.streams = point === 'stream-cap' ? 2 : 0;
    t.reads = point === 'read-cap' ? 4 : 0;
    await expect(
      handle(
        fixture.api,
        service,
        build,
        sink as unknown as ServerResponse,
        point === 'read-cap' ? 'status' : 'watch',
        id,
        tab,
      ),
    ).rejects.toMatchObject({
      status: point === 'revoked' ? 401 : point === 'gap' || point === 'epoch' ? 409 : 429,
    });
    expect(write).toHaveBeenCalledTimes(point === 'slow' ? 1 : 0);
    expect(sink.listenerCount('close')).toBe(0);
    expect((await fixture.api.latest(id)).state).toBe('complete');
    expect(fixture.tally().changes).toBe(0);
  }
});

it('Q3 logout takes priority over saturated read and stream quotas', async () => {
  const { service, auth, k, tab } = connected();
  const t = service.authorize(tab);
  t.reads = 4;
  t.streams = 2;
  const sink = { writeHead: vi.fn(), end: vi.fn() };
  const message = k.message('/local/v1/session', {
    method: 'DELETE',
    nonce: auth.nonces[0]!,
    tab: auth,
  });
  await handle(
    sample().api,
    service,
    build,
    sink as unknown as ServerResponse,
    'close',
    '',
    message,
  );
  expect(sink.writeHead).toHaveBeenCalledWith(204);
  expect(t.abort.signal.aborted).toBe(true);
  expect(service.ids()).toEqual([]);
});

it('Q7 enforces replay bounds, disconnects and lease rotation between snapshots, headers and frame writes', async () => {
  for (const [point, code, status] of [
    ['epoch-read', 'epoch', 409],
    ['epoch-write', 'epoch', 409],
    ['overrun', 'gap', 409],
    ['missing-receipt', 'gap', 409],
    ['abort', 'backpressure', 429],
    ['destroy', 'backpressure', 429],
    ['during-read', 'epoch', 409],
    ['renew', 'disconnected', 401],
  ] as const) {
    const { service, auth, k, tab } = connected();
    const caps = () => k.message('/local/v1/capabilities', { tab: auth });
    const t = service.authorize(caps());
    const fixture = sample([
      { ...row(), operation: id, receipt: { id, result: 'complete', exit: 0, reason: 'none' } },
    ]);
    const rotate = () => service.renew(t, { ...state, revision: randomUUID() }, []);
    const sink = Object.assign(new EventEmitter(), {
      write: vi.fn(() => true),
      end: vi.fn(),
      writeHead: vi.fn(),
      destroyed: point === 'during-read' || point === 'renew',
      flushHeaders: () => {
        if (point === 'epoch-write') rotate();
        if (point === 'abort') sink.emit('close');
        if (point === 'destroy') sink.destroyed = true;
      },
    });
    const initial = fixture.api.read;
    fixture.api.read = async (operation) => {
      const value = await initial(operation);
      if (point === 'epoch-read') {
        fixture.advance();
        service.renew(t, await fixture.api.check(), []);
      }
      if (point === 'overrun') value.events = Array.from({ length: 129 }, () => value.events[0]!);
      if (point === 'missing-receipt') value.status.receipt = null;
      return value;
    };
    const renew = point === 'renew';
    await expect(
      handle(
        fixture.api,
        service,
        build,
        sink as unknown as ServerResponse,
        renew ? 'capabilities' : 'watch',
        id,
        renew ? caps() : tab,
      ),
    ).rejects.toMatchObject({ status, code });
    expect(sink.write).not.toHaveBeenCalled();
    expect(sink.listenerCount('close')).toBe(0);
    expect(t.reads + t.streams).toBe(0);
    expect(t.abort.signal.aborted).toBe(renew);
    expect(fixture.tally().changes).toBe(0);
    expect((await fixture.api.latest(id)).receipt?.id).toBe(id);
    service.all();
  }
});
it('Q4 evicts stale and oldest cursors while preserving scoped replay and revokes all tabs only on an authority failure', async () => {
  const { service, auth, k, tab } = connected();
  const extra = signer('http://127.0.0.1:5050', service.challenge);
  const other = extra.exchange(service.issue());
  const second = service.beginExchange(other.input, other.m)(state);
  const secondTab = service.authorize(extra.message('/local/v1/capabilities', { tab: second }));
  const t = service.authorize(tab);
  const m = () => k.message('/local/v1/operations', { tab: auth });
  const fixture = sample(Array.from({ length: 51 }, () => row()));
  const { snapshot } = await fixture.api.list();
  const now = service.active(t);
  const stale = token();
  const keys = Array.from({ length: 256 }, () => token());
  for (const name of keys)
    t.cursors.set(name, { operation: 'list', snapshot, offset: 1, until: now + 300000 });
  // Place the expired cursor last so FIFO eviction alone cannot pass.
  t.cursors.set(stale, { operation: 'list', snapshot, offset: 1, until: now });
  const sink = { writeHead: vi.fn(), end: vi.fn() };
  const list = () =>
    handle(fixture.api, service, build, sink as unknown as ServerResponse, 'list', '', m());
  await list();
  expect(t.cursors.size).toBe(256);
  expect(t.cursors.has(stale) || t.cursors.has(keys[0]!)).toBe(false);
  expect(t.cursors.has(keys[1]!)).toBe(true);
  const cursor = JSON.parse((sink.end.mock.calls[0]![0] as Buffer).toString()).next;
  expect(position(t, cursor, 'list', snapshot, service.active(t))).toBe(50);
  expect(() => position(secondTab, cursor, 'list', snapshot, service.active(secondTab))).toThrow();
  const check = fixture.api.check;
  fixture.api.check = async () => {
    throw new Error('snapshot unavailable');
  };
  await expect(list()).rejects.toThrow(/^snapshot unavailable$/);
  expect(t.abort.signal.aborted || secondTab.abort.signal.aborted).toBe(false);
  fixture.api.check = check;
  fixture.deny();
  await expect(list()).rejects.toMatchObject({ status: 401 });
  expect(t.abort.signal.aborted && secondTab.abort.signal.aborted).toBe(true);
  expect(t.reads).toBe(0);
  expect(sink.end).toHaveBeenCalledOnce();
  expect(fixture.tally().changes).toBe(0);
});
it('Q4 consumes a detached pairing without issuing a session and fences status reads across epoch changes', async () => {
  const { service, auth, k } = connected();
  const origin = 'http://127.0.0.1:5050';
  const peer = signer(origin, service.challenge);
  const exchange = peer.exchange(service.issue());
  const fixture = sample([
    { ...row(), operation: id, receipt: { id, result: 'complete', reason: 'none', exit: 0 } },
  ]);
  const sink = { destroyed: true, end: vi.fn(), writeHead: vi.fn() };
  const res = sink as unknown as ServerResponse;
  await expect(
    handle(fixture.api, service, build, res, 'exchange', '', exchange.m),
  ).rejects.toMatchObject({ status: 401, code: 'disconnected' });
  expect(service.ids()).toEqual([auth.session]);
  expect(() => service.beginExchange(exchange.input, exchange.m)).toThrow(
    expect.objectContaining({ status: 401, code: 'code' }),
  );
  sink.destroyed = false;
  const t = service.authorize(k.message('/local/v1/capabilities', { tab: auth }));
  const status = k.message('/local/v1/operations/' + id, { tab: auth });
  const read = fixture.api.latest;
  fixture.api.latest = async (key) => {
    const answer = await read(key);
    fixture.advance();
    service.renew(t, await fixture.api.check(), []);
    return answer;
  };
  await expect(
    handle(fixture.api, service, build, res, 'status', id, status),
  ).rejects.toMatchObject({ status: 409, code: 'epoch' });
  expect(t.epoch).not.toBe(auth.epoch);
  expect(t.reads).toBe(0);
  expect(sink.end.mock.calls.length + sink.writeHead.mock.calls.length).toBe(0);
  expect(fixture.tally().changes).toBe(0);
  service.all();
});
it('Q7 releases an abandoned reader and refuses a cursor past the end before sending headers', async () => {
  for (const fault of ['gone', 'offset', 'opaque']) {
    const { service, k, auth } = connected();
    const t = service.authorize(k.message('/local/v1/capabilities', { tab: auth }));
    const fixture = sample([
      { ...row(), operation: id, receipt: { id, result: 'complete', reason: 'none', exit: 0 } },
    ]);
    const sink = Object.assign(new EventEmitter(), {
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    });
    const cursor = token();
    t.cursors.set(cursor, {
      operation: id,
      snapshot: t.epoch,
      until: service.active(t) + 10000,
      offset: fault === 'offset' ? 3 : 0,
    });
    const watch = k.message('/local/v1/operations/' + id + '/events', { tab: auth, cursor });
    const read = fixture.api.read;
    const called = vi.fn(async (key: string) => {
      if (fault === 'opaque') return Promise.reject('opaque rejection');
      return read(key);
    });
    fixture.api.read = called;
    if (fault === 'gone') {
      const once = sink.once.bind(sink);
      vi.spyOn(sink, 'once').mockImplementation((name, listener) => {
        once(name, listener);
        sink.destroyed = true;
        sink.emit('close');
        return sink;
      });
    }
    const request = handle(
      fixture.api,
      service,
      build,
      sink as unknown as ServerResponse,
      'watch',
      id,
      watch,
    );
    if (fault === 'gone') await request;
    else if (fault === 'opaque') await expect(request).rejects.toBe('opaque rejection');
    else await expect(request).rejects.toMatchObject({ status: 409, code: 'gap' });
    expect(called.mock.calls.length).toBe(fault === 'gone' ? 0 : 1);
    expect(t.streams).toBe(0);
    expect(t.abort.signal.aborted).toBe(false);
    expect(sink.listenerCount('close')).toBe(0);
    expect(
      sink.writeHead.mock.calls.length + sink.end.mock.calls.length + sink.write.mock.calls.length,
    ).toBe(0);
    expect(fixture.tally().changes).toBe(0);
    service.all();
    vi.restoreAllMocks();
  }
});
