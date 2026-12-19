import { openWelcome } from '@freezeci/local/dashboard';
import { it, expect, afterEach, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { connect } from 'node:net';
import { request, type IncomingMessage, type IncomingHttpHeaders } from 'node:http';
import supertest from 'supertest';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { instruction, type reasons } from '@freezeci/contracts/local-web/v1/codec';
import { attemptHandles, previewValid } from '../../apps/local-api/src/controller.ts';
import { start } from '../../apps/local-api/src/host.ts';
import { boundary, metadata, message, route, endpoints } from '../../apps/local-api/src/routes.ts';
import { operations } from '../../scripts/m182/spec.ts';
import { build, sample, signer, row, storageTotals } from './fixture.ts';
import type { Message } from '../../apps/local-api/src/sessions.ts';

const documentHeaders = {
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
  'Upgrade-Insecure-Requests': '1',
};
const base = {
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'X-Freezeci-Contract': build.contract,
  'X-Freezeci-Revision': build.revision,
  'X-Freezeci-Request': randomUUID(),
};
const prefix = '/local/v1/';
const hosts: Awaited<ReturnType<typeof start>>[] = [];
afterEach(async () => {
  while (hosts.length) await hosts.pop()!.close();
  vi.restoreAllMocks();
});
async function host(port: 0 | 4747 = 0, setup: boolean | string = false) {
  const data = Buffer.from('local');
  const assets = {
    build,
    csp: "default-src 'none'",
    files: {
      '/': {
        type: 'text/html',
        data: data.toString('base64'),
        sha: createHash('sha256').update(data).digest('hex'),
      },
    },
  };
  const fixture = sample(Array.from({ length: 52 }, row));
  const server = await start(
    setup
      ? await openWelcome(typeof setup === 'string' ? setup : undefined, () => true)
      : fixture.api,
    assets,
    port,
  );
  hosts.push(server);
  const origin = server.origin;
  const http = supertest(origin);
  const version = await http
    .get(prefix + 'version')
    .set(base)
    .expect(200);
  const { challenge } = dto.Version.parse(version.body);
  const key = signer(origin, challenge);
  function call(m: Message, extra: Record<string, string> = {}) {
    const headers = {
      ...base,
      Origin: origin,
      'X-Freezeci-Request': m.request,
      'X-Freezeci-Proof': m.proof,
      ...(m.scope ? { 'X-Freezeci-Scope': m.scope } : {}),
      ...(m.nonce ? { 'X-Freezeci-Nonce': m.nonce } : {}),
      ...(m.cursor ? { 'X-Freezeci-Cursor': m.cursor } : {}),
      ...(m.views ? { 'X-Freezeci-Views': m.views } : {}),
      ...(m.bearer ? { Authorization: 'Bearer ' + m.bearer } : {}),
      ...(m.method === 'POST' || m.method === 'PUT'
        ? { 'Content-Length': String(m.bytes.length), 'Content-Type': 'application/json' }
        : {}),
      ...extra,
    };
    return new Promise<{
      status: number;
      raw: string;
      headers: IncomingHttpHeaders;
    }>((resolve, reject) => {
      const req = request(origin + m.path, { headers, method: m.method, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('error', reject);
        res.on('data', (bytes: Buffer) => chunks.push(bytes));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            raw: Buffer.concat(chunks).toString(),
            headers: res.headers,
          }),
        );
      });
      req.on('error', reject);
      req.setTimeout(4000, () => req.destroy(new Error('timeout')));
      req.end(m.bytes.length ? m.bytes : undefined);
    });
  }
  const pair = async () => {
    const { m } = key.exchange(server.issue());
    const reply = await call(m);
    expect(reply.status).toBe(200);
    return dto.Session.parse(JSON.parse(reply.raw));
  };
  return { server, http, key, call, pair, fixture, origin, version, assets, challenge };
}
function raw(origin: string, input: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(Number(new URL(origin).port), '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('data', (v: Buffer) => chunks.push(v));
    socket.on('connect', () => {
      socket.write(input);
    });
    socket.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
    });
    socket.setTimeout(2500, () => socket.destroy(Error('timeout')));
    socket.once('close', () => resolve(Buffer.concat(chunks).toString()));
  });
}
function failure(text: string, status: keyof typeof reasons, read = true) {
  const issue = dto.ResponseProblem.parse(JSON.parse(text));
  expect(issue).toEqual({
    requestId: expect.any(String),
    schema: 'freezeci.local-web.problem/1',
    ...instruction(status, read),
  });
  expect(text.length).toBeLessThan(256);
  expect(text).not.toMatch(/CANARY|127\.0|Bearer|stack|freezeci-private/);
}
it('Q1/Q2 serves a verified public navigation and exact version without touching a vault', async () => {
  const { server, origin, http, version, fixture, assets } = await host();
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+$/);
  expect(Object.keys(version.body).sort()).toEqual(['build', 'challenge', 'schema']);
  expect(version.text.length).toBeLessThanOrEqual(1024);
  expect(version.body.build).toEqual(build);
  expect(version.headers).toMatchObject({
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'cross-origin-opener-policy': 'same-origin',
  });
  for (const key of [
    'x-powered-by',
    'etag',
    'set-cookie',
    'location',
    'access-control-allow-origin',
  ])
    expect(version.headers[key]).toBeUndefined();
  await http.get('/').set(documentHeaders).expect(200, 'local');
  const entry = assets.files['/'];
  const packed = gzipSync('local').toString('base64');
  Object.assign(entry, { data: packed, uncompressedSize: 5 });
  await http.get('/').set(documentHeaders).expect(200, 'local');
  for (const uncompressedSize of [4, 6, 0, 1.5, 8388609]) {
    Object.assign(entry, { uncompressedSize });
    await http.get('/').set(documentHeaders).expect(503);
  }
  Object.assign(entry, { data: gzipSync('other').toString('base64'), uncompressedSize: 5 });
  await http.get('/').set(documentHeaders).expect(503);
  entry.data = packed.slice(0, 12);
  await http.get('/').set(documentHeaders).expect(503);
  Reflect.deleteProperty(entry, 'uncompressedSize');
  assets.files['/'].data = 'AAAA';
  await http.get('/').set(documentHeaders).expect(503);
  await http
    .get('/')
    .set({ ...documentHeaders, 'Sec-Fetch-Dest': 'iframe' })
    .expect(403);
  await http
    .get('/')
    .set({ ...documentHeaders, 'Sec-Fetch-Site': 'cross-site' })
    .expect(403);
  await http
    .get('/')
    .set({ ...documentHeaders, Authorization: 'Bearer CANARY' })
    .expect(403);
  await http
    .get('/')
    .set({ ...documentHeaders, 'Upgrade-Insecure-Requests': '0' })
    .expect(403);
  await http
    .get('/unknown')
    .set({ ...base, 'Sec-Fetch-Dest': 'script' })
    .unset('X-Freezeci-Request')
    .unset('X-Freezeci-Revision')
    .unset('X-Freezeci-Contract')
    .expect(404);
  expect(fixture.tally()).toEqual({ checks: 0, changes: 0, closed: false });
  expect(server.ids()).toEqual([]);
});
it('Q2 matches the exact method catalogue, with no implicit HEAD, approval or generic endpoint', async () => {
  expect(endpoints).toEqual(
    operations.map(([name, method, path]) => [
      name,
      method.toUpperCase(),
      path.replace('{id}', ':id'),
    ]),
  );
  for (const [name, verb, path] of endpoints) {
    const id = randomUUID();
    const url = prefix + path.replace(':id', id);
    expect(route(url, verb)).toEqual({ name, id: path.includes(':id') ? id : '' });
    for (const v of ['HEAD', 'OPTIONS', 'PUT', 'PATCH'].filter((method) => method !== verb))
      expect(() => route(url, v)).toThrow(expect.objectContaining({ status: 405, code: 'method' }));
  }
  const { http, fixture, origin, server } = await host();
  for (const p of [
    'approve',
    'command',
    'session',
    'plans/' + randomUUID() + '/approve',
    'Version',
    'version/',
    'operations/not-an-id',
  ]) {
    const res = await http.get(prefix + p).set(base);
    const status = p === 'session' ? 405 : 404;
    expect(res.status).toBe(status);
    failure(res.text, status);
  }
  // HEAD without Origin fails the metadata boundary first. Even an
  // otherwise valid request cannot fall through to Express's GET route.
  for (const [headers, status] of [
    [base, 403],
    [{ ...base, Origin: origin }, 405],
  ] as const) {
    const response = await http
      .head(prefix + 'version')
      .set(headers)
      .expect(status);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.text ?? '').toBe('');
  }
  expect(server.ids()).toEqual([]);
  await http
    .options(prefix + 'version')
    .set(base)
    .set('Access-Control-Request-Method', 'GET')
    .expect(403);
  expect(fixture.tally().checks).toBe(0);
});
it('Q2/Q3 rejects socket, alias, upgrade, forwarding, framing and navigation confusion', async () => {
  const { origin, fixture, server } = await host();
  const h = origin.slice(7);
  const get = (path: string, extra: string, method = 'GET') =>
    raw(
      origin,
      method +
        ' ' +
        path +
        ' HTTP/1.1\r\nHost: ' +
        h +
        '\r\nConnection: close\r\n' +
        extra +
        '\r\n',
    );
  for (const [path, extra, status] of [
    ['//local/v1/version', '', 400],
    ['/local/%76%31/version', '', 400],
    ['/a/../local/v1/version', '', 400],
    [prefix + '%2fversion', '', 400],
    [prefix + 'version?q=CANARY', '', 400],
    [origin + prefix + 'version', '', 400],
    [prefix + 'version', 'Host: ' + h + '\r\n', 400],
    [prefix + 'version', 'Forwarded: CANARY\r\n', 403],
    [prefix + 'version', 'Content-Length: 0\r\n', 400],
    [prefix + 'version', 'Content-Type: application/json\r\n', 400],
    [prefix + 'version', 'Content-Encoding: gzip\r\n', 403],
    [prefix + 'version', 'Expect: 100-continue\r\n', 403],
    [prefix + 'version', 'Expect: secret\r\n', 403],
    [prefix + 'version', '', 403],
  ] as const) {
    const response = await get(path, extra);
    expect(response.split(' ')[1]).toBe(String(status));
    failure(response.split('\r\n\r\n')[1]!, status);
  }
  for (const input of [
    'GET / HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nHost: ' + h + '\r\n\r\n',
    'CONNECT ' + h + ' HTTP/1.1\r\nHost: ' + h + '\r\n\r\n',
    'GET / HTTP/1.1\r\nHost: ' + h + '\r\nContent-Length: 0\r\nContent-Length: 1\r\n\r\n',
    'GET / HTTP/1.1\r\nHost: ' + h + '\r\nX-Fill: ' + 'a'.repeat(8200) + '\r\n\r\n',
  ])
    expect(await raw(origin, input)).toBe('');
  expect(fixture.tally().checks).toBe(0);
  expect(server.ids()).toEqual([]);
});
it('Q2 rejects private metadata and origin mismatches without echoing offending input', async () => {
  const { http, origin, fixture, server } = await host();
  for (const [key, value, status] of [
    ['Host', 'localhost:' + new URL(origin).port, 403],
    ['Host', '127.0.0.2:4747', 403],
    ['Origin', 'null', 403],
    ['Origin', 'http://127.0.0.1:1', 403],
    ['Origin', 'https://example.invalid', 403],
    ['Cookie', 'CANARY', 403],
    ['X-Forwarded-Host', 'CANARY', 403],
    ['Via', 'CANARY', 403],
    ['Sec-Fetch-Dest', 'document', 403],
    ['Sec-Fetch-Mode', 'navigate', 403],
    ['Sec-Fetch-Site', 'same-site', 403],
    ['X-Freezeci-Revision', '1', 409],
    ['X-Freezeci-Contract', 'a', 409],
    ['X-Freezeci-Request', 'CANARY', 400],
    ['Authorization', 'Bearer CANARY', 401],
    ['X-Freezeci-Proof', 'a', 401],
    ['X-Freezeci-Nonce', '1', 403],
    ['X-Freezeci-Cursor', '1', 400],
    ['X-Freezeci-Views', randomUUID(), 400],
    ['X-Freezeci-Unknown', 'CANARY', 400],
  ] as const) {
    const reply = await http
      .get(prefix + 'version')
      .set(base)
      .set(key, value);
    expect(reply.status, key).toBe(status);
    failure(reply.text, status);
  }
  expect(server.ids()).toEqual([]);
  expect(fixture.tally().checks).toBe(0);
});
it('Q2 rejects malformed exchange with exact media, body and size failures, without consuming a valid code', async () => {
  const { key, server, call, fixture } = await host();
  const { m } = key.exchange(server.issue());
  for (const [content, status] of [
    ['', 400],
    ['{}', 400],
    ['{"code":"CANARY","code":"x"}', 400],
    ['{invalid', 400],
    ['x'.repeat(1023), 400],
    ['x'.repeat(1024), 400],
    ['x'.repeat(1025), 413],
  ] as const) {
    const denied = await call({ ...m, bytes: Buffer.from(content) });
    expect(denied.status).toBe(status);
    failure(denied.raw, status, false);
  }
  for (const meta of [
    { 'Content-Type': 'text/plain' },
    { 'Content-Type': 'application/json; charset=utf-8' },
  ]) {
    const reply = await call(m, meta);
    expect(reply.status).toBe(415);
    failure(reply.raw, 415, false);
  }
  expect(fixture.tally().checks).toBe(0);
  expect(server.ids()).toEqual([]);
  const results = await Promise.all([call(m), call(m)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  expect(fixture.tally().checks).toBe(1);
  expect(server.ids()).toHaveLength(1);
});
it('Q3 refuses a fixed port collision, releases the listener and tears down sessions once', async () => {
  const { server, pair, fixture, assets } = await host(4747);
  await pair();
  await expect(start(fixture.api, assets, 4747)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  await expect(start(fixture.api, assets, 1 as 0)).rejects.toMatchObject({ code: 'port' });
  await Promise.all([server.close(), server.close()]);
  expect(server.ids()).toEqual([]);
  expect(fixture.dropped).toHaveLength(1);
  expect(fixture.tally().closed).toBe(true);
  const next = await host(4747);
  expect(next.server.origin).toBe(server.origin);
});
it('Q4 filters opaque pages, cursors, operation details, stream resumes and view renewals by tab', async () => {
  const { call, pair, key, fixture, challenge, server, origin } = await host();
  const tab = await pair();
  const get = (url: string, cursor = '', views = '') =>
    call(key.message(prefix + url, { tab, cursor, views }));
  const list = dto.Page.parse(JSON.parse((await get('operations')).raw));
  expect(list.items).toHaveLength(50);
  expect(dto.Page.parse(JSON.parse((await get('operations', list.next!)).raw)).items).toHaveLength(
    2,
  );
  const id = list.items[0]!.operation;
  const other = signer(origin, challenge),
    ticket = other.exchange(server.issue());
  const second = dto.Session.parse(JSON.parse((await call(ticket.m)).raw));
  const stolen = await call(
    other.message(prefix + 'operations', { tab: second, cursor: list.next! }),
  );
  expect(stolen.status).toBe(409);
  expect((await call(other.message(prefix + 'operations', { tab }))).status).toBe(401);
  expect((await get('operations/' + id, list.next!)).status).toBe(400);
  const missing = randomUUID();
  for (const route of ['operations/' + missing, 'operations/' + missing + '/events']) {
    const bad = await get(route);
    expect(bad.status).toBe(404);
    failure(bad.raw, 404);
  }
  for (const [views, status] of [
    [id, 200],
    [id + ',' + id, 400],
    [Array.from({ length: 9 }, () => randomUUID()).join(','), 400],
    [missing, 404],
  ] as const)
    expect((await get('capabilities', '', views)).status).toBe(status);
  const stream = await get('operations/' + id + '/events');
  expect(stream.headers['content-type']).toBe('text/event-stream');
  const frames = stream.raw
    .trim()
    .split('\n\n')
    .map((line) => dto.Frame.parse(JSON.parse(line.slice(6))));
  expect(frames.map((f) => [f.receiptId, f.sequence])).toEqual([
    [null, 1],
    [id, 2],
  ]);
  const resume = await get('operations/' + id + '/events', frames[0]!.cursor);
  expect(resume.raw).toBe(
    'data: ' +
      JSON.stringify({ ...frames[1], cursor: JSON.parse(resume.raw.slice(6)).cursor }) +
      '\n\n',
  );
  expect(
    (await get('operations/' + list.items[1]!.operation + '/events', frames[0]!.cursor)).status,
  ).toBe(409);
  const events = 'operations/' + id + '/events';
  const cursor = frames[1]!.cursor;
  expect(await get(events, cursor)).toMatchObject({ status: 200, raw: '' });
  const foreign = await call(other.message(prefix + events, { tab: second, cursor }));
  expect(foreign.status).toBe(409);
  failure(foreign.raw, 409);
  // A resumed read cannot silently skip a truncated event history.
  const read = fixture.api.read;
  const reads = vi.spyOn(fixture.api, 'read').mockImplementationOnce(async (operation) => {
    const current = await read(operation);
    return { ...current, events: current.events.slice(0, 1) };
  });
  const gap = await get(events, cursor);
  expect(gap.status).toBe(409);
  failure(gap.raw, 409);
  // Finish a signed renewal between the native read and publication of its first frame.
  reads.mockImplementationOnce(async (operation) => {
    const current = await read(operation);
    fixture.advance();
    expect((await get('capabilities')).status).toBe(200);
    return current;
  });
  const stale = await get(events, frames[0]!.cursor);
  expect(stale.status).toBe(409);
  failure(stale.raw, 409);
  expect(stale.raw).not.toContain(id);
  expect((await get(events, cursor)).status).toBe(409);
  const fresh = dto.Capabilities.parse(JSON.parse((await get('capabilities')).raw));
  expect(fresh.epoch).not.toBe(tab.epoch);
  expect((await get(events)).headers['content-type']).toBe('text/event-stream');
  const msg = key.message(prefix + 'session', { tab, method: 'DELETE', nonce: fresh.nonces[0]! });
  expect((await call(msg)).status).toBe(204);
  expect((await call(msg)).status).toBe(401);
  expect(server.ids()).toEqual([second.session]);
  expect(fixture.tally().changes).toBe(0);
});
it('Q4 revokes all on native trust loss, including during pending issuance and scoped reads', async () => {
  const { call, pair, key, fixture, challenge, server, origin } = await host();
  const tab = await pair();
  const other = signer(origin, challenge);
  fixture.deny();
  expect((await call(other.exchange(server.issue()).m)).status).toBe(401);
  fixture.allow();
  expect(server.ids()).toEqual([]);
  expect((await call(key.message(prefix + 'capabilities', { tab }))).status).toBe(401);
  const newTab = await pair();
  const read = fixture.api.latest;
  vi.spyOn(fixture.api, 'latest').mockImplementationOnce(async (id) => {
    const value = await read(id);
    server.all();
    return value;
  });
  const record = [...fixture.records.keys()][0]!;
  const blocked = await call(key.message(prefix + 'operations/' + record, { tab: newTab }));
  expect(blocked.status).toBe(401);
  expect(blocked.raw).not.toContain(record);
  expect(server.ids()).toEqual([]);
});
it('Q5/Q6 admits only typed intents, no browser approval, consumed nonces and idempotent submit', async () => {
  const { key, call, fixture, pair } = await host();
  const tab = await pair();
  const read = (route: string) => call(key.message(prefix + route, { tab }));
  const cap = async () => dto.Capabilities.parse(JSON.parse((await read('capabilities')).raw));
  const { target, epoch } = await cap();
  const post = async (route: string, body: unknown, nonce?: string) =>
    call(
      key.message(prefix + route, {
        tab,
        method: 'POST',
        content: typeof body === 'string' ? body : JSON.stringify(body),
        nonce: nonce ?? (await cap()).nonces[0]!,
      }),
    );
  const intent = { target, epoch, action: 'pin' };
  for (const bad of [
    { ...intent, grant: randomUUID() },
    { ...intent, approve: true },
    { ...intent, project: 'reservation' },
    { ...intent, action: 'shell' },
  ]) {
    expect((await post('plans', bad)).status).toBe(400);
  }
  for (const [route, limit] of [
    ['plans', 16384],
    ['operations', 2048],
  ] as const) {
    for (const delta of [-1, 0, 1])
      expect((await post(route, 'x'.repeat(limit + delta))).status).toBe(delta === 1 ? 413 : 400);
  }
  expect((await post('plans', { ...intent, target: 'a'.repeat(64) })).status).toBe(409);
  expect((await post('plans', { ...intent, epoch: 'a'.repeat(64) })).status).toBe(409);
  const nonce = (await cap()).nonces[0]!;
  const plan = dto.Plan.parse(JSON.parse((await post('plans', intent, nonce)).raw));
  expect((await post('plans', intent, nonce)).status).toBe(409);
  const claim = {
    plan: plan.plan,
    submission: plan.submission,
    operation: plan.operation,
    reference: plan.reference,
  };
  expect((await post('operations', claim)).status).toBe(409);
  expect(fixture.tally().changes).toBe(0);
  fixture.approve();
  expect(dto.Plan.parse(JSON.parse((await read('plans/' + plan.plan)).raw)).decision).toBe(
    'approved',
  );
  for (const name of ['operation', 'submission', 'plan'])
    expect((await post('operations', { ...claim, [name]: randomUUID() })).status).toBe(409);
  const keys = (await cap()).nonces;
  const race = await Promise.all(keys.slice(0, 2).map((n) => post('operations', claim, n)));
  expect(race.map((r) => r.status)).toEqual([202, 202]);
  expect(fixture.tally().changes).toBe(1);
  const { operation } = claim;
  const status: Wire['Status'] = dto.Status.parse(
    JSON.parse((await read('operations/' + operation)).raw),
  );
  expect(status.operation).toBe(operation);
  expect(status.state).toBe('queued');
  const cancel = { target, epoch, sequence: 0 };
  expect(
    (await post('operations/' + operation + '/cancel', { ...cancel, sequence: 1 })).status,
  ).toBe(409);
  const challenge = dto.Plan.parse(
    JSON.parse((await post('operations/' + operation + '/cancel', cancel)).raw),
  );
  expect(challenge).toMatchObject({ action: 'cancel', subject: operation, decision: 'waiting' });
  expect(fixture.tally().changes).toBe(1);
});

it('Q2 refuses mismatched peer, request framing and navigation metadata before payload decoding', async () => {
  const origin = 'http://127.0.0.1:5050';
  const socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 5050 };
  const req = {
    socket,
    httpVersion: '1.1',
    method: 'GET',
    url: '/',
    rawHeaders: ['Host', '127.0.0.1:5050'],
    headers: {
      host: '127.0.0.1:5050',
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    },
  };
  const inspect = (mock: object) => boundary(mock as IncomingMessage, origin);
  expect(inspect(req)).toBeNull();
  const header = (extra: object) => ({ ...req.headers, ...extra });
  for (const [delta, status, code] of [
    [{ socket: { ...socket, remoteAddress: '::1' } }, 403, 'peer'],
    [{ socket: { ...socket, localAddress: '127.0.0.2' } }, 403, 'peer'],
    [{ socket: { ...socket, localPort: 5051 } }, 403, 'peer'],
    [{ httpVersion: '1.0' }, 400, 'protocol'],
    [{ method: 'POST' }, 405, 'method'],
    [{ headers: header({ connection: 'upgrade' }) }, 403, 'connection'],
    [{ method: 'DELETE', headers: header({ 'content-length': '2' }) }, 400, 'body'],
    [{ url: '/style.css' }, 403, 'navigation'],
    [
      {
        url: '/style.css',
        headers: header({
          'sec-fetch-site': 'same-origin',
          'sec-fetch-dest': 'style',
          'upgrade-insecure-requests': '1',
        }),
      },
      403,
      'navigation',
    ],
    [{ headers: header({ 'upgrade-insecure-requests': '0' }) }, 403, 'navigation'],
  ] as const)
    expect(() => inspect({ ...req, ...delta })).toThrow(expect.objectContaining({ status, code }));
  const fragments = async function* (content: (Buffer | string)[]) {
    for (const bytes of content) yield bytes;
  };
  const fields = { request: randomUUID(), proof: '', nonce: '', cursor: '', views: '', bearer: '' };
  const submit = (length: string | undefined, content: (Buffer | string)[], complete = true) =>
    message(
      {
        method: 'POST',
        url: '/local/v1/plans',
        headers: { 'content-length': length, 'content-type': 'application/json' },
        complete,
        [Symbol.asyncIterator]: () => fragments(content),
      } as unknown as IncomingMessage,
      'preview',
      fields,
    );
  const one = Buffer.from('{'),
    two = Buffer.from('}');
  for (const length of [undefined, '0', '01', '+2', '1.0'])
    await expect(submit(length, [one, two])).rejects.toMatchObject({ status: 400, code: 'length' });
  for (const parts of [['{}'], [one, two, one]])
    await expect(submit('2', parts)).rejects.toMatchObject({ status: 400, code: 'length' });
  await expect(submit('2', [one, two], false)).rejects.toMatchObject({
    status: 400,
    code: 'short',
  });
  await expect(submit('2', [one])).rejects.toMatchObject({ status: 400, code: 'short' });
  expect((await submit('2', [one, two])).bytes.toString()).toBe('{}');
  const base = {
    ...req,
    headers: {
      'x-freezeci-request': fields.request,
      'x-freezeci-contract': build.contract,
      'x-freezeci-revision': build.revision,
    },
  };
  for (const auth of [undefined, 'Bearer invalid']) {
    const candidate = { ...base, headers: { ...base.headers, authorization: auth } };
    expect(() => metadata(candidate as unknown as IncomingMessage, build, 'list')).toThrow(
      expect.objectContaining({ status: 401, code: 'bearer' }),
    );
  }
});

it('E0 scopes overview and keeps presentation validation and saving separate across tabs', async () => {
  const { origin, key, call, challenge, server, pair, fixture } = await host();
  const a = await pair();
  const other = signer(origin, challenge);
  const b = dto.Session.parse(JSON.parse((await call(other.exchange(server.issue()).m)).raw));
  const grants = async (tab: Wire['Session'], sign = key) =>
    dto.Capabilities.parse(
      JSON.parse((await call(sign.message(prefix + 'capabilities', { tab }))).raw),
    );
  let first = await grants(a),
    second = await grants(b, other);
  const get = (name: string, scope = first.target) =>
    call(key.message(prefix + name, { tab: a, scope }));
  for (const name of ['projects', 'overview', 'preferences', 'environments']) {
    expect((await get(name, '')).status).toBe(400);
    expect((await get(name, second.target)).status).toBe(404);
    const signed = key.message(prefix + name, { tab: a, scope: first.target });
    expect((await call(signed, { 'X-Freezeci-Scope': second.target })).status).toBe(401);
  }
  expect((await get('operations')).status).toBe(400);
  const projects = dto.Projects.parse(JSON.parse((await get('projects')).raw));
  expect(projects).toMatchObject({ epoch: first.epoch, scope: first.target, project: 'checkout' });
  expect(server.timing()).toEqual([]);
  expect(server.timing(true)).toEqual([0, 0, 0, 0, 0]);
  const overview = await get('overview');
  const sample = server.timing();
  expect(sample).toHaveLength(5);
  expect(sample[0]).toBe(1);
  expect(sample.every((n) => Number.isSafeInteger(n) && n >= 0)).toBe(true);
  expect(sample[1]).toBeGreaterThan(0);
  expect(sample.slice(2).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(sample[1]! + 2);
  expect((await get('overview', second.target)).status).toBe(404);
  expect(server.timing()).toEqual(sample);
  expect(server.timing(false)).toEqual([]);
  expect(server.timing()).toEqual([]);
  expect(Buffer.byteLength(overview.raw)).toBeLessThanOrEqual(32768);
  expect(dto.Overview.parse(JSON.parse(overview.raw))).toMatchObject({
    disk: { status: 'unknown' },
    health: 'ready',
    activity: { observed: 50, more: true },
  });
  expect(overview.raw).not.toMatch(/Bearer|127\.0|CANARY|token|path|hostname/);
  const ready = await fixture.api.check();
  expect((await get('environments')).status).toBe(404);
  expect((await get('checkpoints')).status).toBe(404);
  expect((await get('storage')).status).toBe(404);
  expect((await get('diagnostics')).status).toBe(404);
  const observation = { availableMiB: 238, retained: 4, lastRunning: 1, attention: 2 };
  const scopedCheck = vi.spyOn(fixture.api, 'check').mockImplementation(async (overview) => ({
    ...ready,
    history: true,
    workingCopies: true,
    ...(overview ? { observation } : {}),
  }));
  try {
    expect(dto.Overview.parse(JSON.parse((await get('overview')).raw))).toMatchObject({
      disk: { source: 'filesystem', availableMiB: 238 },
      copies: { source: 'receipts', retained: 4, lastRunning: 1, attention: 2 },
    });
    expect((await get('projects')).raw).not.toMatch(/availableMiB|lastRunning/);
    const diagnostics = await get('diagnostics');
    expect(dto.Diagnostics.parse(JSON.parse(diagnostics.raw))).toMatchObject({
      availableMiB: 238,
      attention: 2,
      access: {
        // Both paired tabs are live. Only the aggregate is disclosed.
        sessions: 2,
        workingCopies: true,
        idleUntil: expect.any(Number),
        expires: expect.any(Number),
      },
    });
    expect(diagnostics.raw).not.toMatch(/CANARY|operation"|hostname|paths|bearer/i);
    expect((await get('storage')).status).toBe(404);
    const capture = randomUUID();
    const copy = randomUUID();
    const receipt = {
      copy,
      phase: 'running',
      verified: true,
      generation: 1,
      revision: 0,
      modified: false,
      mode: 'database-only',
      verifiedAt: 10,
      diskBytes: 2048,
      lastActive: 10,
      recovery: 'none',
      replacement: false,
      editDatabase: false,
      lastEdit: null,
      reviewDatabase: false,
      reviewFacts: false,
      origin: 'original',
      fromGeneration: null,
      lastAction: 'restore',
      outcome: 'complete',
      verification: { passed: 3, failed: 0, skipped: 1 },
      reviewRuns: false,
      reviewLogs: false,
      reviewApplication: false,
      prepared: null,
      controls: [] as Wire['Environments']['items'][number]['controls'],
      idleMinutes: 0,
      number: 1,
      edits: 0,
    } as const;
    const copies = vi
      .spyOn(fixture.api, 'environments')
      .mockResolvedValue({ items: [receipt], more: false, capture, checkpoints: false });
    try {
      const lookup = async (tab: typeof a, scope: string, signer: typeof key) => {
        const reply = await call(signer.message(prefix + 'environments', { tab, scope }));
        expect(reply.raw).not.toContain(copy);
        expect(reply.raw).not.toContain(capture);
        return dto.Environments.parse(JSON.parse(reply.raw)).items[0]!.handle;
      };
      const handle = await lookup(a, first.target, key);
      expect(await lookup(a, first.target, key)).toBe(handle);
      expect(await lookup(b, second.target, other)).not.toBe(handle);
      copies.mockResolvedValueOnce({
        items: [{ ...receipt, generation: 2 }],
        more: false,
        capture,
        checkpoints: false,
      });
      const id = randomUUID();
      const snapshots = vi.spyOn(fixture.api, 'checkpoints').mockResolvedValue({
        compareRows: false,
        more: false,
        items: [
          {
            id,
            number: 1,
            label: 'baseline',
            generation: 2,
            revision: 0,
            created: 10,
            bytes: 512,
            mode: 'database-only',
            replacement: false,
            parent: null,
            ancestor: false,
            dependents: 0,
          },
        ],
      });
      try {
        const read = async (tab: typeof a, scope: string, signer: typeof key) => {
          const reply = await call(signer.message(prefix + 'checkpoints', { tab, scope }));
          expect(reply.raw).not.toContain(id);
          return dto.Checkpoints.parse(JSON.parse(reply.raw)).items[0]!.handle;
        };
        const saved = await read(a, first.target, key);
        expect(await read(a, first.target, key)).toBe(saved);
        expect(await read(b, second.target, other)).not.toBe(saved);
      } finally {
        snapshots.mockRestore();
      }
      expect(await lookup(a, first.target, key)).not.toBe(handle);
    } finally {
      copies.mockRestore();
    }
  } finally {
    scopedCheck.mockRestore();
  }
  const hold = vi.spyOn(fixture.api, 'check').mockResolvedValue({ ...ready, reason: 'hold' });
  try {
    expect(dto.Overview.parse(JSON.parse((await get('overview')).raw))).toMatchObject({
      health: 'unavailable',
      reason: 'hold',
    });
  } finally {
    hold.mockRestore();
  }
  const prefs = async () => dto.Preferences.parse(JSON.parse((await get('preferences')).raw));
  const initial = await prefs();
  const draft: Wire['Draft'] = {
    revision: initial.revision,
    values: { ...initial.values, theme: 'Frost' },
  };
  function write(body: unknown, save = false, tab = a, sign = key, lease = first) {
    const m = sign.message(prefix + (save ? 'preferences/presentation' : 'preferences/validate'), {
      tab,
      scope: lease.target,
      nonce: lease.nonces.shift()!,
      method: save ? 'PUT' : 'POST',
      content: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return call(m);
  }
  for (const [body, status] of [
    [{ ...draft, policy: true }, 400],
    ['{"revision":0,"revision":1}', 400],
    [' '.repeat(8193), 413],
    [{ ...draft, values: { ...draft.values, split: 76 } }, 400],
  ] as const)
    expect((await write(body)).status).toBe(status);
  first = await grants(a);
  const preview = async () => dto.Diff.parse(JSON.parse((await write(draft)).raw));
  const diff = await preview();
  expect(diff.changed).toEqual(['theme']);
  expect(await prefs()).toEqual(initial);
  const foreign = dto.Diff.parse(JSON.parse((await write(draft, false, b, other, second)).raw));
  expect((await write({ ...draft, validation: foreign.validation }, true)).status).toBe(409);
  const changed = await preview();
  expect(
    (
      await write(
        { revision: draft.revision, values: initial.values, validation: changed.validation },
        true,
      )
    ).status,
  ).toBe(409);
  expect(await prefs()).toEqual(initial);
  first = await grants(a);
  const approved = await preview();
  const save = { ...draft, validation: approved.validation };
  const result = await write(save, true);
  expect(result.status).toBe(200);
  expect(Buffer.byteLength(result.raw)).toBeLessThanOrEqual(8192);
  const stored = await prefs();
  expect(stored).toEqual(JSON.parse(result.raw));
  expect(stored.values).toEqual(draft.values);
  expect((await write(save, true)).status).toBe(409);
  expect(
    (await write({ ...draft, validation: foreign.validation }, true, b, other, second)).status,
  ).toBe(409);
  expect((await write(draft)).status).toBe(409);
  second = await grants(b, other);
  expect(second.target).not.toBe(first.target);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const list = fixture.api.list;
  const block = vi.spyOn(fixture.api, 'list').mockImplementationOnce(async (...args) => {
    await waiting;
    return list(...args);
  });
  const old = first.target;
  const late = get('overview');
  try {
    await vi.waitFor(() => expect(block).toHaveBeenCalledOnce());
    fixture.advance();
    expect((await get('overview')).status).toBe(409);
    first = await grants(a);
  } finally {
    release();
    block.mockRestore();
  }
  expect((await late).status).toBe(409);
  expect((await get('preferences', old)).status).toBe(404);
  expect(await prefs()).toEqual(stored);
});
it('E0 reserves renewal and close under read saturation and refuses late publication', async () => {
  const { call, pair, key, fixture } = await host();
  const tab = await pair();
  const renew = () => call(key.message(prefix + 'capabilities', { tab }));
  const scope = dto.Capabilities.parse(JSON.parse((await renew()).raw)).target;
  const prior = fixture.api.preferences;
  let release!: () => void;
  const pending = new Promise<void>((r) => {
    release = r;
  });
  const block = vi.spyOn(fixture.api, 'preferences').mockImplementation(async (...args) => {
    await pending;
    return prior(...args);
  });
  const request = () => call(key.message(prefix + 'preferences', { tab, scope }));
  const all = Promise.all(Array.from({ length: 4 }, request));
  try {
    await vi.waitFor(() => expect(block).toHaveBeenCalledTimes(4));
    expect((await request()).status).toBe(429);
    expect((await renew()).status).toBe(200);
    expect(
      (
        await call(
          key.message(prefix + 'session', { tab, nonce: tab.nonces[0]!, method: 'DELETE' }),
        )
      ).status,
    ).toBe(204);
  } finally {
    release();
  }
  expect((await all).map((r) => r.status)).toEqual([401, 401, 401, 401]);
  expect((await request()).status).toBe(401);
});
it('E0 prevents a delayed save after close and rejects speculative and alternate navigation', async () => {
  let time = 10;
  const checkExpiry = previewValid(
    () => true,
    11,
    () => time,
  );
  expect(checkExpiry()).toBe(true);
  time++;
  expect(checkExpiry()).toBe(false);
  expect(
    previewValid(
      () => false,
      20,
      () => time,
    )(),
  ).toBe(false);
  const { http, key, pair, call, fixture } = await host();
  for (const header of ['Purpose', 'Sec-Purpose', 'Next-Router-Prefetch', 'RSC'])
    await http.get('/').set(documentHeaders).set(header, 'prefetch').expect(403);
  for (const path of [
    '/projects/',
    '/start/',
    '/overview/',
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
  ]) {
    await http.get(path).set(documentHeaders).expect(200, 'local');
    await http.get(path).set(documentHeaders).set('Sec-Fetch-Site', 'cross-site').expect(403);
    await http.get(path).set(documentHeaders).set('Sec-Fetch-Dest', 'iframe').expect(403);
    await http.get(path).set(documentHeaders).set('Purpose', 'prefetch').expect(403);
    await http.get(path).set(documentHeaders).set('Authorization', 'Bearer CANARY').expect(403);
    await http
      .get(path + '?name=CANARY')
      .set(documentHeaders)
      .expect(400);
  }
  expect(fixture.tally().checks).toBe(0);
  for (const path of [
    '/overview',
    '/overview/id/',
    '/investigations/other/',
    '/evidence/private/',
    '/investigation/42/',
    '/_next/data/private.json',
    '/settings/private/',
    '/settings',
  ])
    await http.get(path).set(documentHeaders).expect(403);
  const tab = await pair();
  const cap = dto.Capabilities.parse(
    JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
  );
  const scope = cap.target;
  const prefs = dto.Preferences.parse(
    JSON.parse((await call(key.message(prefix + 'preferences', { tab, scope }))).raw),
  );
  const draft = { revision: prefs.revision, values: { ...prefs.values, theme: 'Carbon' } };
  const check = await call(
    key.message(prefix + 'preferences/validate', {
      tab,
      scope,
      method: 'POST',
      nonce: cap.nonces[0]!,
      content: JSON.stringify(draft),
    }),
  );
  const { validation } = dto.Diff.parse(JSON.parse(check.raw));
  const original = fixture.api.preferences;
  let committed = false;
  vi.spyOn(fixture.api, 'preferences').mockImplementationOnce(async (...args) => {
    expect(
      (
        await call(
          key.message(prefix + 'session', { tab, nonce: cap.nonces[2]!, method: 'DELETE' }),
        )
      ).status,
    ).toBe(204);
    const result = await original(...args);
    committed = true;
    return result;
  });
  const save = await call(
    key.message(prefix + 'preferences/presentation', {
      tab,
      scope,
      method: 'PUT',
      nonce: cap.nonces[1]!,
      content: JSON.stringify({ ...draft, validation }),
    }),
  );
  expect(save.status).toBe(401);
  expect(committed).toBe(false);
});

it('discloses only selected diagnostic counters and consumes the preview proof once', async () => {
  const { key, call, pair, fixture } = await host();
  const ready = await fixture.api.check();
  const observation = { availableMiB: 238, retained: 4, lastRunning: 1, attention: 2 };
  const state = vi.spyOn(fixture.api, 'check').mockImplementation(async (overview) => ({
    ...ready,
    history: true,
    workingCopies: true,
    ...(overview ? { observation } : {}),
  }));
  const list = vi.spyOn(fixture.api, 'list');
  const tab = await pair();
  const capabilities = async () =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
    );
  const empty = { health: false, operations: false, copies: false, resources: false };
  const probe = async (fields: Partial<Wire['DiagnosticSelection']>, active = 0) => {
    const grant = await capabilities();
    const sign = () =>
      key.message(prefix + 'diagnostics/preview', {
        tab,
        scope: grant.target,
        method: 'POST',
        nonce: grant.nonces[0]!,
        content: JSON.stringify({ ...empty, ...fields }),
      });
    const message = sign();
    list.mockClear();
    state.mockClear();
    const result = await call(message);
    if (!Object.values(fields).some(Boolean)) {
      expect(result.status).toBe(400);
      expect(list).not.toHaveBeenCalled();
      return;
    }
    expect(result.status).toBe(200);
    expect(list).toHaveBeenCalledTimes(fields.operations ? 1 : 0);
    expect(state.mock.calls.some(([overview]) => overview === true)).toBe(
      !!(fields.resources || fields.copies),
    );
    expect(dto.DiagnosticReport.parse(JSON.parse(result.raw))).toMatchObject({
      scope: grant.target,
      epoch: grant.epoch,
      review: null,
      fields: {
        health: fields.health ? 'ready' : null,
        operations: fields.operations ? { active, unknown: 0, failed: 0 } : null,
        availableMiB: fields.resources ? 238 : null,
        copiesNeedingAttention: fields.copies ? 2 : null,
      },
    });
    expect(result.raw).not.toMatch(/CANARY|operation"|hostname|paths|bearer|lastRunning|sessions/i);
    expect((await call(message)).status).toBe(409);
    const reused = sign();
    expect(reused.request).not.toBe(message.request);
    expect(reused.nonce).toBe(message.nonce);
    expect((await call(reused)).status).toBe(409);
    expect(list).toHaveBeenCalledTimes(fields.operations ? 1 : 0);
  };
  try {
    await probe({});
    await probe({ health: true });
    await probe({ copies: true });
    await probe({ resources: true });
    await probe({ operations: true });
    list.mockResolvedValueOnce({
      items: [
        { ...row(), state: 'queued', receipt: null },
        { ...row(), state: 'started', receipt: null },
        row(),
      ],
      snapshot: 'a'.repeat(64),
    });
    await probe({ operations: true }, 2);
  } finally {
    state.mockRestore();
    list.mockRestore();
  }
});

it('withholds the terminal support reference after a revision change and during recovery hold', async () => {
  const { key, pair, fixture, call } = await host();
  const api = fixture.api;
  const check = api.check;
  let held = false;
  api.check = async () => {
    const state = await check();
    return { ...state, history: true, reason: held ? 'hold' : state.reason };
  };
  const tab = await pair();
  const selection = { health: true, operations: false, resources: false, copies: false };
  const reference = 'abcdef012345';
  const fields = {
    health: 'ready' as const,
    operations: null,
    availableMiB: null,
    copiesNeedingAttention: null,
  };
  let change = true;
  const take = vi.fn(() => undefined);
  api.support = {
    mode: 'support',
    take,
    async preview(gate, _revision, filter, connected) {
      expect(gate.valid() && connected()).toBe(true);
      expect(filter).toEqual(selection);
      if (change) fixture.advance();
      return { review: reference, fields };
    },
  };
  const preview = vi.spyOn(api.support, 'preview');
  const request = async () => {
    const cap = dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
    );
    return call(
      key.message(prefix + 'diagnostics/preview', {
        tab,
        scope: cap.target,
        nonce: cap.nonces[0]!,
        method: 'POST',
        content: JSON.stringify(selection),
      }),
    );
  };
  const stale = await request();
  expect(stale.status).toBe(409);
  expect(stale.raw).not.toContain(reference);
  expect(preview).toHaveBeenCalledOnce();
  change = false;
  held = true;
  const restricted = await request();
  expect(restricted.status).toBe(200);
  expect(dto.DiagnosticReport.parse(JSON.parse(restricted.raw))).toMatchObject({
    review: null,
    fields: { ...fields, health: 'hold' },
  });
  expect(preview).toHaveBeenCalledOnce();
  held = false;
  const current = await request();
  expect(current.status).toBe(200);
  expect(dto.DiagnosticReport.parse(JSON.parse(current.raw))).toMatchObject({
    review: reference,
    fields,
  });
  expect(preview).toHaveBeenCalledTimes(2);
  expect(take).not.toHaveBeenCalled();
  expect(fixture.requests).toEqual([]);
});

it('scopes investigation search, denies implicit history and burns each proof once', async () => {
  const { key, call, pair, fixture } = await host();
  const tab = await pair();
  const capabilities = async () =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
    );
  const handles = new Map<string, string>();
  const seed = attemptHandles(handles);
  const oldest = randomUUID();
  const expired = seed(oldest);
  for (let i = 1; i < 256; i++) seed(randomUUID());
  const next = attemptHandles(handles);
  next(randomUUID());
  const renewed = next(oldest);
  expect(renewed).not.toBe(expired);
  expect(handles.size).toBe(256);
  expect(next(oldest)).toBe(renewed);
  expect(handles.has(expired)).toBe(false);
  const first = await capabilities();
  const body: Wire['InvestigationSearch'] = {
    term: null,
    repository: null,
    branch: null,
    revision: null,
    pullRequest: null,
    run: null,
    test: null,
    trust: null,
    completeness: null,
    availability: null,
    pinned: null,
    status: null,
    retention: null,
    collection: null,
    from: null,
    through: null,
    limit: 25,
    cursor: null,
  };
  const search = (scope = first.target, content: unknown = body, nonce = first.nonces.shift()!) =>
    key.message(prefix + 'investigations/search', {
      tab,
      scope,
      method: 'POST',
      nonce,
      content: JSON.stringify(content),
    });
  const denied = search();
  expect((await call(denied)).status).toBe(404);
  expect((await call(denied)).status).toBe(409);
  expect((await call(search('b'.repeat(64)))).status).toBe(404);
  expect((await call(search(first.target, { ...body, override: true }))).status).toBe(400);
  const current = await fixture.api.check();
  const native = randomUUID();
  const retry = randomUUID();
  const page: Awaited<ReturnType<typeof fixture.api.search>> = {
    revision: current.revision,
    observedAt: Date.now(),
    items: [
      {
        id: native,
        project: randomUUID(),
        manifest: 'c'.repeat(64),
        investigation: randomUUID(),
        created: new Date().toISOString(),
        reviewAt: Date.now() + 60000,
        saved: 2,
        relationship: 'linked',
        related: { id: retry, status: 'passed', retry: 1 },
        comparisonOf: null,
        repository: null,
        branch: null,
        revision: null,
        pullRequest: null,
        run: null,
        test: 'checkout',
        pinned: false,
        status: 'failed',
        completeness: 'complete',
        availability: 'original',
        trust: 'verified',
        retry: 0,
      },
    ],
    next: null,
  };
  const searches = vi
    .spyOn(fixture.api, 'search')
    .mockImplementation(async (gate, epoch, revision, query, connected) => {
      expect(gate.valid() && connected()).toBe(true);
      expect({ epoch, revision, query }).toEqual({
        epoch: first.epoch,
        revision: current.revision,
        query: body,
      });
      return page;
    });
  const response = await call(search());
  expect(response.status).toBe(200);
  expect(response.raw).not.toContain(native);
  expect(response.raw).not.toContain(retry);
  expect(response.raw).not.toContain('c'.repeat(64));
  expect(dto.Investigations.parse(JSON.parse(response.raw)).items[0]).toMatchObject({
    status: 'failed',
    test: 'checkout',
  });

  const { attempt, related } = dto.Investigations.parse(JSON.parse(response.raw)).items[0]!;
  expect(related).toMatchObject({ status: 'passed', retry: 1 });
  expect(related!.attempt).not.toBe(attempt);
  const get = (path: string) => call(key.message(prefix + path, { tab, scope: first.target }));
  expect((await get('investigations/saved')).status).toBe(404);
  expect((await get('investigations/' + native)).status).toBe(404);
  expect((await get('investigations/' + attempt)).status).toBe(404);
  const source = randomUUID();
  const entry = {
    id: source,
    role: 'database',
    requiredFor: 'both',
    state: 'missing',
    reason: null,
    bytes: 12,
    sha256: 'f'.repeat(64),
  } as const;
  const observation: Awaited<ReturnType<typeof fixture.api.inspect>> = {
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
    components: [entry, { ...entry, id: randomUUID(), role: 'image', requiredFor: 'full' }],
  };
  const inspect = vi
    .spyOn(fixture.api, 'inspect')
    .mockImplementation(async (gate, revision, capture, connected) => {
      expect(gate.valid() && connected()).toBe(true);
      expect(revision).toBe(current.revision);
      if (capture === retry)
        return { ...observation, manifest: 'a'.repeat(64), retry: 1, status: 'passed' as const };
      expect(capture).toBe(native);
      return observation;
    });
  const detail = await get('investigations/' + attempt);
  expect(detail.status).toBe(200);
  expect(dto.Investigation.parse(JSON.parse(detail.raw))).toMatchObject({
    attempt,
    assertion: 'mismatch',
  });
  const list = await get('captures/' + attempt + '/components');
  expect(list.raw).not.toContain(source);
  const result = dto.Components.parse(JSON.parse(list.raw));
  const { component } = result.items[0]!;
  expect((await get('components/' + source)).status).toBe(404);
  expect((await get('components/' + attempt)).status).toBe(404);
  const item = await get('components/' + component);
  expect(item.raw).not.toContain(source);
  expect(dto.Component.parse(JSON.parse(item.raw))).toMatchObject({
    attempt,
    component,
    state: 'missing',
  });
  const repeated = await get('captures/' + attempt + '/components');
  expect(dto.Components.parse(JSON.parse(repeated.raw)).items).toEqual(result.items);
  expect(inspect).toHaveBeenCalledTimes(4);
  expect(inspect.mock.calls.every((call) => call[2] === native)).toBe(true);
  // The retry reuses the same internal component IDs. Neither attempt may alias the other.
  const retryList = await get('captures/' + related!.attempt + '/components');
  const retryComponent = dto.Components.parse(JSON.parse(retryList.raw)).items[0]!.component;
  expect(retryComponent).not.toBe(component);
  const retried = await get('components/' + retryComponent);
  expect(dto.Component.parse(JSON.parse(retried.raw))).toMatchObject({
    component: retryComponent,
    attempt: related!.attempt,
    manifest: 'a'.repeat(64),
  });
  expect(inspect.mock.calls.at(-1)![2]).toBe(retry);
  // A component handle is only a reference to this entry in this manifest.
  inspect.mockResolvedValueOnce({ ...observation, manifest: 'b'.repeat(64) });
  const refreshed = await get('captures/' + attempt + '/components');
  const replacement = dto.Components.parse(JSON.parse(refreshed.raw)).items[0]!.component;
  expect([component, retryComponent]).not.toContain(replacement);
  inspect.mockResolvedValueOnce({ ...observation, manifest: 'b'.repeat(64) });
  const replaced = await get('components/' + component);
  expect(replaced.status).toBe(409);
  inspect.mockResolvedValueOnce({ ...observation, manifest: 'b'.repeat(64) });
  const resolved = await get('components/' + replacement);
  expect(dto.Component.parse(JSON.parse(resolved.raw))).toMatchObject({
    component: replacement,
    attempt,
    manifest: 'b'.repeat(64),
  });
  inspect.mockResolvedValueOnce({
    ...observation,
    components: observation.components.filter((item) => item.id !== source),
  });
  const removed = await get('components/' + component);
  expect(removed.status).toBe(404);
  for (const response of [replaced, removed])
    for (const secret of [source, native, component, entry.sha256, 'manifest'])
      expect(response.raw).not.toContain(secret);
  expect((await get('components/' + component)).status).toBe(200);
  const plan = async (intent: object) => {
    const cap = await capabilities();
    const response = await call(
      key.message(prefix + 'plans', {
        tab,
        method: 'POST',
        nonce: cap.nonces[0]!,
        content: JSON.stringify({ ...intent, target: cap.target, epoch: cap.epoch }),
      }),
    );
    expect(response.raw).not.toContain(native);
    return response;
  };
  const preview = vi.spyOn(fixture.api, 'preview');
  const restore = { action: 'restore-full', attempt };
  const archive = { action: 'exchange export', attempt, mode: 'database-only' };
  const pin = { action: 'pin', attempt };
  const change = { kind: 'add', attempt, name: 'Reviewed cases', revision: 'b'.repeat(64) };
  const organize = { action: 'organize', change };
  for (const intent of [pin, restore, archive]) expect((await plan(intent)).status).toBe(404);
  fixture.api.pairedCapture = (id) => id === native;
  for (const intent of [pin, restore, archive]) {
    for (const crossed of [native, component])
      expect((await plan({ ...intent, attempt: crossed })).status).toBe(404);
  }
  for (const intent of [
    restore,
    archive,
    { ...organize, change: { ...change, attempt: component } },
  ])
    expect((await plan(intent)).status).toBe(404);
  fixture.api.exportMode = (id) => (id === native ? 'database-only' : null);
  fixture.api.canRestore = (id) => id === native;
  expect((await plan({ ...archive, mode: 'full' })).status).toBe(404);
  expect(preview).not.toHaveBeenCalled();
  for (const intent of [
    pin,
    restore,
    { ...restore, action: 'restore-database' },
    archive,
    organize,
  ]) {
    const pending = await plan(intent);
    expect(pending.status).toBe(200);
    expect(dto.Plan.parse(JSON.parse(pending.raw))).toMatchObject({
      action: intent.action,
      decision: 'waiting',
      subject: null,
    });
  }
  expect(preview).toHaveBeenCalledTimes(5);
  expect(preview.mock.calls.at(-1)![4]).toEqual({ ...change, attempt: native });
  // Same revision, different search result. Do not manufacture a related link.
  const unlinked = await capabilities();
  searches.mockResolvedValueOnce({
    ...page,
    items: [
      {
        ...page.items[0]!,
        related: null,
        relationship: 'none',
      },
    ],
  });
  const plain = await call(search(unlinked.target, body, unlinked.nonces[0]!));
  expect(dto.Investigations.parse(JSON.parse(plain.raw)).items[0]!.related).toBeNull();
  // A tab renewal invalidates both the in-flight search and the component it was inspecting.
  const grant = await capabilities();
  searches.mockImplementationOnce(async (gate) => {
    fixture.advance();
    expect((await capabilities()).epoch).not.toBe(grant.epoch);
    expect(gate.valid()).toBe(false);
    return page;
  });
  inspect.mockImplementationOnce(async (gate) => {
    const staleSearch = await call(search(grant.target, body, grant.nonces[0]!));
    expect(staleSearch.status).toBe(409);
    failure(staleSearch.raw, 409, false);
    expect(gate.valid()).toBe(false);
    return observation;
  });
  const late = await get('components/' + component);
  expect(late.status).toBe(409);
  failure(late.raw, 409);
  const fresh = await capabilities();
  const expiredRead = await call(
    key.message(prefix + 'components/' + component, { tab, scope: fresh.target }),
  );
  expect(expiredRead.status).toBe(404);
  failure(expiredRead.raw, 404);
  expect(fixture.requests).toEqual([]);
});

it('scopes discovery to a paired setup tab and never accepts a browser path', async () => {
  const { key, call, pair } = await host(0, true);
  const tab = await pair();
  const current = dto.Capabilities.parse(
    JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
  );
  expect(current).toMatchObject({
    project: 'start',
    reason: 'setup',
    canPin: false,
    history: false,
    workingCopies: false,
  });
  const request = (body: unknown) =>
    key.message(prefix + 'projects/discovery', {
      method: 'POST',
      tab,
      scope: current.target,
      content: JSON.stringify(body),
      nonce: current.nonces.shift()!,
    });
  expect((await call(request({ source: 'workspace', path: '.' }))).status).toBe(400);
  expect((await call(request({ source: 'workspace' }))).status).toBe(404);
  const message = request({ source: 'checkout' });
  const response = await call(message);
  expect(response.status).toBe(200);
  expect((await call(message)).status).toBe(409);
  const { handle } = dto.Candidate.parse(JSON.parse(response.raw));
  const check = (id: string) =>
    call(key.message(prefix + 'projects/' + id + '/config', { tab, scope: current.target }));
  expect((await check(randomUUID())).status).toBe(404);
  const invalidDraft = key.message(prefix + 'configuration/preview', {
    method: 'POST',
    tab,
    scope: current.target,
    content: JSON.stringify({ handle, root: '.', yaml: 'CANARY' }),
    nonce: current.nonces.shift()!,
  });
  expect((await call(invalidDraft)).status).toBe(400);
  const matched = await check(handle);
  expect(dto.Candidate.parse(JSON.parse(matched.raw))).toMatchObject({
    handle,
    source: 'checkout',
  });
  expect(
    (await call(key.message(prefix + 'overview', { tab, scope: current.target }))).status,
  ).toBe(404);
});

it('previews a workspace draft only in the discovering setup tab and never writes it', async () => {
  const root = 'setup-' + randomUUID().slice(0, 16);
  mkdirSync(root, { mode: 0o700 });
  try {
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'checkout', devDependencies: { '@playwright/test': '1', pg: '1' } }),
    );
    writeFileSync(
      join(root, 'compose.yaml'),
      'services:\n  orders:\n    image: postgres:17\n  store:\n    build: .\n',
    );
    const { key, call, pair, origin, challenge, server } = await host(0, root);
    const tab = await pair();
    const capabilities = async (session = tab, sign = key, send = call) =>
      dto.Capabilities.parse(
        JSON.parse((await send(sign.message(prefix + 'capabilities', { tab: session }))).raw),
      );
    const current = await capabilities();
    const post = (path: string, body: object, grant = current, session = tab, sign = key) =>
      sign.message(prefix + path, {
        tab: session,
        method: 'POST',
        scope: grant.target,
        nonce: grant.nonces.shift()!,
        content: JSON.stringify(body),
      });
    const source = { source: 'workspace' };
    const found = await call(post('projects/discovery', source));
    const candidate = dto.Candidate.parse(JSON.parse(found.raw));
    expect(candidate).toMatchObject({ source: 'workspace', config: 'absent', supported: true });
    const draft: Wire['Configuration'] = {
      handle: candidate.handle,
      selector: 'submit-order',
      ci: 'disabled',
      trace: 'excluded',
      days: 3,
      limit: 240000000,
      timeout: 10000,
      retry: false,
    };
    const route = 'configuration/preview';
    const other = signer(origin, challenge);
    const peer = dto.Session.parse(JSON.parse((await call(other.exchange(server.issue()).m)).raw));
    const peerGrant = await capabilities(peer, other);
    const crossed = await call(post(route, draft, peerGrant, peer, other));
    expect(crossed.status).toBe(404);
    failure(crossed.raw, 404, false);
    const signed = post(route, draft);
    const reply = await call(signed);
    expect(reply.status).toBe(200);
    expect(dto.ConfigurationReview.parse(JSON.parse(reply.raw))).toMatchObject({
      ...draft,
      scope: current.target,
      epoch: current.epoch,
      effect: 'create',
    });
    expect(reply.raw).not.toContain(root);
    expect((await call(signed)).status).toBe(409);
    const replacement = await call(post('projects/discovery', source));
    expect(dto.Candidate.parse(JSON.parse(replacement.raw)).handle).not.toBe(draft.handle);
    const obsolete = await call(post(route, draft));
    expect(obsolete.status).toBe(404);
    failure(obsolete.raw, 404, false);

    const library = await host();
    const paired = await library.pair();
    const grant = await capabilities(paired, library.key, library.call);
    for (const request of [
      post('projects/discovery', source, grant, paired, library.key),
      post(route, draft, grant, paired, library.key),
    ]) {
      const denied = await library.call(request);
      expect(denied.status).toBe(404);
      failure(denied.raw, 404, false);
    }
    expect(existsSync(join(root, 'freezeci.yaml'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function supplyEnvironment(
  fixture: Awaited<ReturnType<typeof host>>['fixture'],
  capture: string,
  copy: string,
  buildId: string,
  revision: () => number,
) {
  fixture.api.environments = async () => ({
    capture,
    checkpoints: true,
    more: false,
    items: [
      {
        copy,
        number: 1,
        generation: 1,
        revision: revision(),
        mode: 'full',
        phase: 'running',
        recovery: 'none',
        lastActive: 1,
        verified: true,
        modified: false,
        verifiedAt: 1,
        diskBytes: 4096,
        edits: 0,
        replacement: false,
        editDatabase: true,
        lastEdit: null,
        reviewDatabase: true,
        reviewFacts: true,
        origin: 'original',
        fromGeneration: null,
        lastAction: 'restore',
        outcome: 'complete',
        verification: { passed: 3, failed: 0, skipped: 1 },
        reviewRuns: true,
        reviewLogs: true,
        reviewApplication: true,
        prepared: buildId,
        controls: ['env stop'],
        idleMinutes: 0,
      },
    ],
  });
}

it('checks copy identity again before returning a database page or run history', async () => {
  const { pair, key, fixture, call } = await host();
  const state = await fixture.api.check();
  fixture.api.check = async () => ({ ...state, history: true, workingCopies: true });
  const capture = randomUUID(),
    copy = randomUUID(),
    build = randomUUID();
  let revision = 0;
  supplyEnvironment(fixture, capture, copy, build, () => revision);
  const tab = await pair();
  const grant = async (views = '') =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab, views }))).raw),
    );
  const current = async () => {
    const cap = await grant();
    const res = await call(key.message(prefix + 'environments', { tab, scope: cap.target }));
    expect(res.status).toBe(200);
    return dto.Environments.parse(JSON.parse(res.raw)).items[0]!.handle;
  };
  const handle = await current();
  const read = async (
    history: boolean,
    selection: { handle: string; generation: number; revision: number },
    status: 200 | 404,
  ) => {
    // Each disclosure has its own receipt, view enrollment and one-use proof.
    const item = row();
    fixture.records.set(item.operation, { ...item, action: history ? 'finding list' : 'db query' });
    const cap = await grant(item.operation);
    const response = await call(
      key.message(prefix + (history ? 'findings/read' : 'queries'), {
        tab,
        method: 'POST',
        scope: cap.target,
        nonce: cap.nonces[0]!,
        content: JSON.stringify({ operation: item.operation }),
      }),
    );
    expect(response.status).toBe(status);
    for (const internal of [capture, copy, build]) expect(response.raw).not.toContain(internal);
    if (status === 404) {
      for (const value of [selection.handle, 'pending', 'findings', 'rows'])
        expect(response.raw).not.toContain(value);
    } else {
      const value = (history ? dto.RunHistory : dto.DatabasePage).parse(JSON.parse(response.raw));
      expect(value).toMatchObject({
        ...selection,
        operation: item.operation,
        ...(history ? { runs: [], findings: [] } : { rows: [['pending']] }),
      });
    }
  };
  const runs = vi.spyOn(fixture.api, 'takeHistory');
  const pages = vi.spyOn(fixture.api, 'takePage');
  const check = async (
    selection: { handle: string; generation: number; revision: number },
    status: 200 | 404,
  ) => {
    runs.mockReturnValueOnce({
      ...selection,
      more: false,
      otherFindings: false,
      contrast: null,
      runs: [],
      findings: [],
    });
    pages.mockReturnValueOnce({
      ...selection,
      query: { table: 'orders', fields: ['status'], direction: 'asc', limit: 1, filter: null },
      at: 12,
      rows: [['pending']],
      offset: 0,
      total: 1,
      review: null,
    });
    await read(true, selection, status);
    await read(false, selection, status);
  };
  const selected = { handle, generation: 1, revision: 0 };
  await check({ ...selected, generation: 2 }, 404);
  await check({ ...selected, revision: 1 }, 404);
  await check(selected, 200);
  revision++;
  const next = await current();
  expect(next).not.toBe(handle);
  await check(selected, 404);
  await check({ handle: next, generation: 1, revision }, 200);
  expect(runs).toHaveBeenCalledTimes(5);
  expect(pages).toHaveBeenCalledTimes(5);
  expect(fixture.requests).toEqual([]);
});

it('discards all four in-flight library views when a paired tab advances to a new revision', async () => {
  const { pair, key, fixture, call } = await host();
  const api = fixture.api;
  const check = api.check;
  api.check = async () => ({ ...(await check()), history: true, workingCopies: true });
  const capture = randomUUID(),
    copy = randomUUID(),
    buildId = randomUUID();
  supplyEnvironment(fixture, capture, copy, buildId, () => 0);
  const environments = api.environments;
  const tab = await pair();
  const renew = async () =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
    );
  const first = await renew();
  const routes = ['environments', 'checkpoints', 'storage', 'investigations/saved'];
  const read = (scope: string) =>
    Promise.all(routes.map((path) => call(key.message(prefix + path, { tab, scope }))));
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = new Set<string>();
  const delay = async (path: string, valid: () => boolean, connected: () => boolean) => {
    if (valid() && connected()) pending.add(path);
    await barrier;
  };
  api.environments = async (gate, revision, connected) => {
    const data = await environments(gate, revision, connected);
    await delay('environments', gate.valid, connected);
    return data;
  };
  api.checkpoints = async (gate, _rev, connected) => {
    await delay('checkpoints', gate.valid, connected);
    return { more: false, compareRows: false, items: [] };
  };
  api.storage = async (gate, _rev, connected) => {
    await delay('storage', gate.valid, connected);
    return storageTotals();
  };
  api.saved = async (gate, _rev, connected) => {
    await delay('investigations/saved', gate.valid, connected);
    return {
      revision: 'a'.repeat(64),
      views: [],
      collections: [{ name: 'Private cases', size: 1 }],
    };
  };
  const replies = read(first.target);
  try {
    await vi.waitFor(() => expect(pending).toEqual(new Set(routes)));
    fixture.advance();
    const next = await renew();
    expect(next.target).not.toBe(first.target);
    expect(next.epoch).not.toBe(first.epoch);
  } finally {
    release();
  }
  for (const response of await replies) {
    expect(response.status).toBe(409);
    for (const secret of [
      first.target,
      capture,
      copy,
      buildId,
      'Private cases',
      'items',
      'physical',
    ])
      expect(response.raw).not.toContain(secret);
  }
  for (const response of await read(first.target)) expect(response.status).toBe(404);
  const fresh = await renew();
  for (const response of await read(fresh.target)) {
    expect(response.status).toBe(200);
    expect(JSON.parse(response.raw)).toMatchObject({ scope: fresh.target, epoch: fresh.epoch });
    for (const id of [capture, copy, buildId]) expect(response.raw).not.toContain(id);
  }
  for (const grants of [
    { history: false, workingCopies: false },
    { history: true, workingCopies: false },
  ]) {
    api.check = async () => ({ ...(await check()), ...grants });
    for (const path of ['environments', 'checkpoints', 'storage']) {
      const reply = await call(key.message(prefix + path, { tab, scope: fresh.target }));
      if (path === 'storage' && grants.history) expect(reply.status).toBe(200);
      else {
        expect(reply.status).toBe(path === 'storage' ? 409 : 404);
        expect(reply.raw).not.toContain('items');
        expect(reply.raw).not.toContain(copy);
      }
    }
  }
  expect(fixture.requests).toEqual([]);
});

it('binds prepared builds, selected generations and checkpoint pairs to current tab handles', async () => {
  const { pair, key, fixture, call, server, origin, challenge } = await host();
  const state = await fixture.api.check();
  fixture.api.check = async () => ({ ...state, history: true, workingCopies: true });
  const capture = randomUUID(),
    copy = randomUUID(),
    buildId = randomUUID(),
    first = randomUUID(),
    second = randomUUID();
  let revision = 0;
  supplyEnvironment(fixture, capture, copy, buildId, () => revision);
  fixture.api.checkpoints = async () => ({
    compareRows: true,
    more: false,
    items: [first, second].map((id, i) => ({
      id,
      number: i + 1,
      label: i ? 'after' : 'before',
      generation: 1,
      revision: i,
      created: i + 1,
      bytes: 4096,
      mode: 'full' as const,
      replacement: false,
      parent: null,
      ancestor: false,
      dependents: 0,
    })),
  });
  const tab = await pair();
  const other = signer(origin, challenge);
  const peer = dto.Session.parse(JSON.parse((await call(other.exchange(server.issue()).m)).raw));
  const grant = async (session = tab, sign = key) =>
    dto.Capabilities.parse(
      JSON.parse((await call(sign.message(prefix + 'capabilities', { tab: session }))).raw),
    );
  const get = async (route: string) => {
    const result = await call(key.message(prefix + route, { tab, scope: (await grant()).target }));
    expect(result.status).toBe(200);
    for (const id of [capture, copy, buildId, first, second]) expect(result.raw).not.toContain(id);
    return JSON.parse(result.raw);
  };
  const preview = vi.spyOn(fixture.api, 'preview');
  const plan = async (intent: object, session = tab, sign = key) => {
    const { target, epoch, nonces } = await grant(session, sign);
    return call(
      sign.message(prefix + 'plans', {
        tab: session,
        method: 'POST',
        nonce: nonces[0]!,
        content: JSON.stringify({ target, epoch, ...intent }),
      }),
    );
  };
  const environment = async () => dto.Environments.parse(await get('environments')).items[0]!;
  const archived = async () =>
    dto.Checkpoints.parse(await get('checkpoints')).items.map((r) => r.handle);
  const { handle, prepared } = await environment();
  expect(prepared).toBeTruthy();
  expect(await environment()).toMatchObject({ handle, prepared });
  const handles = await archived();
  expect(await archived()).toEqual(handles);
  const target = { handle, generation: 1, revision: 0 };
  const replacement = { ...target, action: 'app replace', build: prepared };
  const selection = { table: 'orders', page: 1, changesOnly: true };
  const compare = {
    action: 'checkpoint compare',
    checkpoint: handles[0],
    other: handles[1],
    selection,
  };
  for (const intent of [replacement, compare])
    expect((await plan(intent, peer, other)).status).toBe(404);
  for (const invalid of [
    { ...replacement, build: randomUUID() },
    { ...replacement, revision: 1 },
    { ...replacement, generation: 2 },
    { ...compare, checkpoint: randomUUID() },
    { ...compare, other: randomUUID() },
    { ...compare, other: handles[0] },
  ]) {
    const denied = await plan(invalid);
    expect(denied.status).toBe(404);
    expect(denied.raw).not.toContain(copy);
  }
  expect(preview).not.toHaveBeenCalled();
  const accept = async (intent: object) => {
    const response = await plan(intent);
    expect(response.status).toBe(200);
    const review = dto.Plan.parse(JSON.parse(response.raw));
    expect(review.decision).toBe('waiting');
    return preview.mock.calls.at(-1)!;
  };
  expect((await accept(replacement)).slice(5, 8)).toEqual([
    { copy, generation: 1, revision: 0 },
    undefined,
    buildId,
  ]);
  expect((await accept(compare))[6]).toEqual({ id: first, other: second, selection });
  const summary = { ...compare, checkpoint: handles[1], other: handles[0], selection: null };
  expect((await accept(summary))[6]).toStrictEqual({ id: second, other: first });
  for (const page of [0, 12]) {
    const invalid = await plan({ ...compare, selection: { ...selection, page } });
    expect(invalid.status).toBe(400);
    failure(invalid.raw, 400, false);
  }
  expect(
    (await accept({ ...target, action: 'env reset', loss: 'safety', checkpoint: handles[0] }))[6],
  ).toEqual({ id: first, loss: 'safety' });
  expect(
    (await accept({ ...target, action: 'env reset', loss: 'discard', checkpoint: null }))[6],
  ).toEqual({ loss: 'discard' });
  expect((await accept({ ...target, action: 'env duplicate' }))[6]).toEqual({});
  expect(
    (await accept({ ...target, action: 'checkpoint create', label: 'safety-copy' }))[6],
  ).toEqual({ label: 'safety-copy' });
  expect((await accept({ action: 'checkpoint verify', checkpoint: handles[0] }))[6]).toEqual({
    id: first,
  });
  const query = { table: 'orders', fields: ['status'], direction: 'asc', limit: 1, filter: null };
  expect((await accept({ ...target, action: 'db query', query, pageFrom: null }))[8]).toEqual({
    handle,
    query,
    pageFrom: null,
  });
  const edit = { kind: 'update', before: 2400, after: 2401 };
  expect((await accept({ ...target, action: 'db edit', edit }))[9]).toEqual(edit);
  expect((await accept({ ...target, action: 'rerun', from: 'clean' }))[10]).toMatchObject({
    ...target,
    action: 'rerun',
    from: 'clean',
  });
  revision++;
  const updated = await environment();
  expect(updated.handle).not.toBe(handle);
  expect(updated.prepared).not.toBe(prepared);
  expect((await plan(replacement)).status).toBe(404);
  expect((await plan({ ...replacement, handle: updated.handle, revision })).status).toBe(404);
  const environments = fixture.api.environments;
  let activeCopy = copy;
  fixture.api.environments = async (...args) => {
    const data = await environments(...args);
    return {
      ...data,
      items: data.items.map((row) => ({ ...row, copy: activeCopy, generation: 2 })),
    };
  };
  const regenerated = await environment();
  expect(regenerated.handle).not.toBe(updated.handle);
  expect(regenerated.prepared).not.toBe(updated.prepared);
  activeCopy = randomUUID();
  const swapped = await environment();
  expect(swapped.handle).not.toBe(regenerated.handle);
  expect(swapped.prepared).not.toBe(regenerated.prepared);
  const current = { ...replacement, handle: swapped.handle, generation: 2, revision };
  expect((await plan({ ...current, build: regenerated.prepared })).status).toBe(404);
  expect((await accept({ ...current, build: swapped.prepared })).slice(5, 8)).toEqual([
    { copy: activeCopy, generation: 2, revision },
    undefined,
    buildId,
  ]);
  const checkpoints = fixture.api.checkpoints;
  fixture.api.checkpoints = async (...args) => {
    const data = await checkpoints(...args);
    return { ...data, items: data.items.filter((item) => item.id === first) };
  };
  expect(await archived()).toEqual([handles[0]]);
  for (const stale of [compare, summary]) expect((await plan(stale)).status).toBe(404);
  expect(preview).toHaveBeenCalledTimes(12);
  expect(fixture.requests).toEqual([]);
});

it('requires a renewed view and a matching completed operation for each disclosure', async () => {
  const { pair, key, fixture, call } = await host();
  const state = await fixture.api.check();
  fixture.api.check = async () => ({ ...state, history: true, workingCopies: true });
  const tab = await pair();
  const grant = async (views = '') =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab, views }))).raw),
    );
  const read = async (name: string, operation: string, views = operation) => {
    const cap = await grant(views);
    return call(
      key.message(prefix + name, {
        tab,
        method: 'POST',
        scope: cap.target,
        nonce: cap.nonces[0]!,
        content: JSON.stringify({ operation }),
      }),
    );
  };
  const facts = vi.spyOn(fixture.api, 'takeFacts').mockReturnValue({
    generation: 1,
    revision: 0,
    row: { table: 'orders', at: 15, status: 'pending', amountCents: 2400 },
  });
  const events = vi.spyOn(fixture.api, 'takeEvents').mockReturnValue({
    generation: 1,
    revision: 0,
    events: [{ stage: 'database', state: 'pass', ms: 12 }],
    at: 12,
  });
  const comparison = vi.spyOn(fixture.api, 'takeComparison').mockReturnValue({
    detail: null,
    tables: (['orders', 'payments', 'deliveries'] as const).map((table) => ({
      table,
      added: 0,
      removed: 0,
      left: 1,
      right: 1,
      modified: 0,
    })),
  });
  const sample = row();
  const id = sample.operation;
  fixture.records.set(id, { ...sample, action: 'facts' });
  expect((await read('queries', id, '')).status).toBe(404);
  for (const route of ['channels/read', 'comparisons', 'findings/read'])
    expect((await read(route, id)).status).toBe(404);
  expect(events).not.toHaveBeenCalled();
  expect(comparison).not.toHaveBeenCalled();
  fixture.records.set(id, { ...sample, action: 'facts', state: 'started', receipt: null });
  expect((await read('queries', id)).status).toBe(404);
  fixture.records.set(id, {
    ...sample,
    action: 'facts',
    receipt: { ...sample.receipt!, id: randomUUID() },
  });
  expect((await read('queries', id)).status).toBe(404);
  expect(facts).not.toHaveBeenCalled();
  fixture.records.set(id, { ...sample, action: 'facts' });
  // Revoke the grant after lookup. Neither missing permission may consume the row.
  for (const grants of [
    { history: false, workingCopies: false },
    { history: true, workingCopies: false },
  ]) {
    const cap = await grant(id);
    fixture.api.check = async () => ({ ...state, ...grants });
    const denied = await call(
      key.message(prefix + 'queries', {
        tab,
        method: 'POST',
        scope: cap.target,
        nonce: cap.nonces[0]!,
        content: JSON.stringify({ operation: id }),
      }),
    );
    expect(denied.status).toBe(404);
    expect(denied.raw).not.toContain('amountCents');
    expect(facts).not.toHaveBeenCalled();
    fixture.api.check = async () => ({ ...state, history: true, workingCopies: true });
  }
  expect(dto.QueryResult.parse(JSON.parse((await read('queries', id)).raw))).toMatchObject({
    operation: id,
    source: 'paired',
    row: { amountCents: 2400 },
  });
  fixture.records.set(id, { ...sample, action: 'app logs' });
  expect(dto.ServiceEvents.parse(JSON.parse((await read('channels/read', id)).raw))).toMatchObject({
    operation: id,
    events: [{ stage: 'database', ms: 12 }],
  });
  fixture.records.set(id, { ...sample, action: 'checkpoint compare' });
  expect(dto.ComparisonResult.parse(JSON.parse((await read('comparisons', id)).raw))).toMatchObject(
    { operation: id, detail: null },
  );
  for (const take of [events, facts, comparison]) expect(take).toHaveBeenCalledOnce();
  expect(fixture.requests).toEqual([]);
});

it('keeps storage estimates read-only and binds each dependency request to the exact launch epoch', async () => {
  const { key, call, pair, fixture } = await host();
  const api = fixture.api;
  const initial = await api.check();
  const state = vi.spyOn(api, 'check').mockResolvedValue({ ...initial, history: true });
  const tab = await pair();
  const renew = async () =>
    dto.Capabilities.parse(
      JSON.parse((await call(key.message(prefix + 'capabilities', { tab }))).raw),
    );
  const storage = vi.spyOn(api, 'storage').mockImplementation(async (gate, rev, connected) => {
    expect(gate.valid() && connected()).toBe(true);
    expect(rev).toBe(initial.revision);
    return storageTotals();
  });
  const record = {
    reviewAt: 1,
    days: 7,
    eligible: false,
    pinned: false,
    active: 1,
    modified: 0,
    checkpoints: 0,
    pending: false,
    integrity: 'observed' as const,
    parts: [{ role: 'image' as const, bytes: 45, present: true, shared: false }],
    estimate: 0,
  };
  const dependencies = vi
    .spyOn(api, 'dependencies')
    .mockImplementation(async (gate, rev, connected) => {
      expect(gate.valid() && connected()).toBe(true);
      expect(rev).toBe(initial.revision);
      return record;
    });
  const grant = await renew();
  const read = await call(key.message(prefix + 'storage', { tab, scope: grant.target }));
  expect(dto.Storage.parse(JSON.parse(read.raw))).toMatchObject({
    ...storageTotals(),
    scope: grant.target,
    epoch: grant.epoch,
  });
  expect(storage).toHaveBeenCalledOnce();
  const select = async (patch: object = {}) => {
    const { nonces, target, epoch } = await renew();
    return key.message(prefix + 'storage/dependencies', {
      tab,
      scope: target,
      nonce: nonces[0]!,
      method: 'POST',
      content: JSON.stringify({ target, epoch, ...patch }),
    });
  };
  for (const patch of [{ target: 'c'.repeat(64) }, { epoch: 'd'.repeat(64) }]) {
    const result = await call(await select(patch));
    expect(result.status).toBe(409);
    expect(result.raw).not.toContain('parts');
  }
  expect((await call(await select({ capture: randomUUID() }))).status).toBe(400);
  expect(dependencies).not.toHaveBeenCalled();
  const signed = await select();
  const result = await call(signed);
  expect(result.status).toBe(200);
  expect(dto.Dependencies.parse(JSON.parse(result.raw))).toMatchObject({
    ...record,
    scope: grant.target,
    epoch: grant.epoch,
  });
  expect((await call(signed)).status).toBe(409);
  expect(dependencies).toHaveBeenCalledOnce();
  const withdrawn = await select();
  state.mockResolvedValueOnce({ ...initial, history: true }).mockResolvedValue(initial);
  const ended = await call(withdrawn);
  expect(dependencies).toHaveBeenCalledTimes(2);
  expect(ended.status).toBe(409);
  expect(ended.raw).not.toContain('parts');
  expect(fixture.requests).toEqual([]);
});
