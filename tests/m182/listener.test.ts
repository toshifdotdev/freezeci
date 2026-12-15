import type * as Http from 'node:http';
import { EventEmitter } from 'node:events';
import { type IncomingMessage, ServerResponse } from 'node:http';
import { expect, it, vi } from 'vitest';
import { start } from '../../apps/local-api/src/host.ts';
import { build, sample } from './fixture.ts';

const http = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('node:http', async (original) => ({
  ...(await original<typeof Http>()),
  createServer: http.create,
}));
// Substitute only the bind and close notifications. No real interface
// or fixed port can be opened in a negative address test.
function listener(address: unknown, shutdown?: Error) {
  const listen = vi.fn((_options: object, ready: () => void) => ready());
  const close = vi.fn((done?: (err?: Error) => void) => done?.(shutdown));
  const drain = vi.fn();
  const server = Object.assign(new EventEmitter(), {
    listen,
    close,
    closeAllConnections: drain,
    address: () => address,
    setTimeout: vi.fn(),
  });
  let request!: (input: IncomingMessage, res: ServerResponse) => void;
  http.create.mockImplementationOnce((_options: unknown, handler: typeof request) => {
    request = handler;
    return server;
  });
  const whenStopped = () => {
    const req = { method: 'GET', socket: { remoteAddress: '192.0.2.1' } } as IncomingMessage;
    const res = new ServerResponse(req);
    const write = vi.spyOn(res, 'writeHead');
    request(req, res);
    expect(write.mock.calls[0]?.[0]).toBe(503);
    expect(res.getHeader('Cache-Control')).toBe('no-store');
    expect(res.writableEnded).toBe(true);
  };
  return { listen, close, drain, server, whenStopped };
}
const assets = { build, csp: "default-src 'none'", files: {} };
it('Q2 never hands out a host when the listener reports an ambiguous or unexpected address', async () => {
  for (const address of [
    null,
    'pipe',
    { address: '0.0.0.0', port: 4747 },
    { address: '127.0.0.1', port: 0 },
    { address: '127.0.0.1', port: 4748 },
  ]) {
    const fixture = sample([]);
    const { listen, close, drain } = listener(address);
    try {
      await expect(start(fixture.api, assets, 4747)).rejects.toMatchObject({
        status: 503,
        code: 'address',
      });
      expect(listen.mock.calls[0]![0]).toEqual({ host: '127.0.0.1', port: 4747, exclusive: true });
      expect(close.mock.calls.length).toBe(1);
      expect(drain.mock.calls.length).toBe(0);
      expect(fixture.tally()).toEqual({ checks: 0, changes: 0, closed: false });
    } finally {
      await fixture.api.close();
    }
  }
});
it('Q3 shuts down once on a late socket error, preserves the close failure and refuses new requests', async () => {
  const fault = Error('listener shutdown');
  const { server, whenStopped, drain, close } = listener(
    { address: '127.0.0.1', port: 4747 },
    fault,
  );
  const fixture = sample([]);
  const release = vi.spyOn(fixture.api, 'close');
  const api = await start(fixture.api, assets, 4747);
  try {
    expect(api.origin).toBe('http://127.0.0.1:4747');
    server.emit('error', Error('listener failure'));
    expect(close.mock.calls.length).toBe(1);
    expect(drain.mock.calls.length).toBe(1);
    whenStopped();
    const result = api.close();
    expect(api.close() === result).toBe(true);
    await expect(result).rejects.toBe(fault);
    expect(release.mock.calls.length).toBe(1);
    expect(drain.mock.calls.length).toBe(1);
    expect(close.mock.calls.length).toBe(1);
    expect(fixture.tally()).toEqual({ checks: 0, changes: 0, closed: true });
  } finally {
    await api.close().catch(() => {});
    vi.restoreAllMocks();
  }
});
