import { it, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { channel, trusted, Refused } from '../../frontend/apps/local-ui/src/client.ts';
import { instruction, reasons } from '@freezeci/contracts/local-web/v1/codec';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { descriptor } from '../../frontend/packages/contracts/dist/descriptor.js';
import { row, appearance, storageTotals } from './fixture.ts';

// Synthetic fetch peer. Exercise the actual generated client's correlation,
// response validation and epoch logic without a network or terminal.
const code = '1'.repeat(32);
const key = (n: number) => n.toString(16).padStart(64, '0');
const cap: Wire['Capabilities'] = {
  now: 10,
  idleUntil: 100,
  expires: 200,
  leaseMs: 90,
  nonces: [1, 2, 3, 4].map(key),
  target: key(5),
  epoch: key(6),
  history: false,
  workingCopies: false,
  canPin: true,
  project: 'checkout',
  reason: 'ready',
  views: [],
};
function setup(reserve = false) {
  const origin = new URL('http://127.0.0.1:39020/');
  const tab = { isSecureContext: true };
  vi.stubGlobal('window', Object.assign(tab, { top: tab }));
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.stubGlobal('location', origin);
  vi.stubGlobal('navigator', {});
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const life = new AbortController();
  const { now, expires, idleUntil, leaseMs, nonces, epoch } = cap;
  const session: Wire['Session'] = {
    session: randomUUID(),
    bearer: key(7),
    now,
    expires,
    idleUntil,
    leaseMs,
    nonces: reserve ? [...nonces, key(900)] : nonces,
    epoch,
  };
  const requests: string[] = [];
  const writes: string[] = [];
  function reply(req: Request, value: unknown, status = 200) {
    const body = status === 204 ? null : JSON.stringify(value);
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body ?? '')),
      'Cache-Control': 'no-store',
      'X-Request-ID': req.headers.get('x-freezeci-request')!,
    });
    return Object.defineProperty(new Response(body, { status, headers }), 'url', {
      value: req.url,
      configurable: true,
    });
  }
  let answer: (req: Request) => Response | Promise<Response> = () => {
    throw Error('Unexpected request');
  };
  vi.stubGlobal('fetch', async (req: Request) => {
    const path = new URL(req.url).pathname;
    expect(new URL(req.url).origin).toBe(origin.origin);
    requests.push(req.method + ' ' + path);
    if (path === '/local/v1/version')
      return reply(req, {
        schema: 'freezeci.local-web.version/1',
        build: Object.fromEntries(Object.entries(descriptor.build).reverse()),
        challenge: key(8),
      });
    expect(req.headers.get('x-freezeci-proof')).toMatch(/^[0-9a-f]{128}$/);
    if (path === '/local/v1/session/exchange') return reply(req, session);
    expect(req.headers.get('authorization')).toBe('Bearer ' + session.bearer);
    if (req.method !== 'GET') writes.push(req.headers.get('x-freezeci-nonce')!);
    return answer(req);
  });
  const api = channel(life.signal);
  return {
    api,
    life,
    origin,
    writes,
    requests,
    reply,
    respond(fn: typeof answer) {
      answer = fn;
    },
    send(value: unknown, status = 200) {
      answer = (req) => reply(req, value, status);
    },
    tick(n: number) {
      clock += n;
    },
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function refused(fn: Promise<unknown>, status = 0) {
  let reason: unknown;
  try {
    await fn;
  } catch (e) {
    reason = e;
  }
  expect(reason).toBeInstanceOf(Refused);
  expect(reason).toMatchObject({ status });
}

it('Q3 checks trusted tab context, time, disposal and no retry before transport', async () => {
  const t = setup();
  expect(trusted()).toBe(true);
  for (const path of [
    '/projects/',
    '/start/',
    '/overview/',
    '/investigations/',
    '/investigation/',
    '/evidence/',
    '/environments/',
    '/workbench/',
    '/database/',
    '/settings/',
    '/diagnostics/',
    '/storage/',
    '/runner/',
    '/logs/',
  ]) {
    vi.stubGlobal('location', new URL(path, t.origin));
    expect(trusted()).toBe(true);
  }
  for (const target of [
    'http://127.0.0.1:39020/overview/?',
    'http://127.0.0.1:39020/overview/#',
    'http://127.0.0.1:39020/investigations/private/',
    'http://127.0.0.1:39020/settings/private/',
    'http://127.0.0.1:39020/settings',
    'http://127.0.0.1:39020/#credential',
    'http://user@127.0.0.1:39020/',
    'https://127.0.0.1:39020/',
    'http://localhost:39020/',
    'http://127.0.0.1/',
    'http://127.0.0.1:39020/?x=1',
  ]) {
    vi.stubGlobal('location', new URL(target));
    expect(trusted()).toBe(false);
  }
  vi.stubGlobal('location', t.origin);
  vi.stubGlobal('navigator', { serviceWorker: { controller: {} } });
  expect(trusted()).toBe(false);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('document', { visibilityState: 'hidden' });
  await refused(t.api.pair(code));
  expect(t.requests).toEqual([]);
  vi.stubGlobal('document', { visibilityState: 'visible' });
  await t.api.pair(code);
  await refused(t.api.pair(code));
  t.tick(89);
  t.api.ensure();
  t.tick(1);
  await refused(t.api.list(), 401);
  expect(t.requests).toHaveLength(2);
  t.life.abort();
  expect(t.api.epoch()).toBe('');
  expect(t.writes).toEqual([]);
});
it('Q2 rejects mismatched response media, cache, identity, bounds, problem and redirect metadata', async () => {
  const t = setup();
  await t.api.pair(code);
  const page = { items: [], next: null };
  for (const [name, value] of [
    ['content-type', 'text/plain'],
    ['cache-control', 'public'],
    ['x-request-id', randomUUID()],
    ['content-length', '0'],
    ['content-length', '1'],
    ['content-length', '261999'],
    ['content-length', '262145'],
  ] as const) {
    t.respond((req) => {
      const res = t.reply(req, page);
      res.headers.set(name, value);
      return res;
    });
    await refused(t.api.list());
  }
  t.respond((req) =>
    Object.defineProperty(t.reply(req, page), 'url', { value: t.origin.origin + '/other' }),
  );
  await refused(t.api.list());
  t.respond((req) => Object.defineProperty(t.reply(req, page), 'redirected', { value: true }));
  await refused(t.api.list());
  for (const status of Object.keys(reasons).map(Number) as (keyof typeof reasons)[]) {
    const problem = { schema: 'freezeci.local-web.problem/1', ...instruction(status, true) };
    t.respond((req) =>
      t.reply(req, { ...problem, requestId: req.headers.get('x-freezeci-request') }, status),
    );
    await refused(t.api.list(), status);
    t.send({ ...problem, requestId: randomUUID() }, status);
    await refused(t.api.list());
    const staleID = randomUUID();
    t.respond((req) => {
      const res = t.reply(req, { ...problem, requestId: staleID }, status);
      res.headers.set('x-request-id', staleID);
      return res;
    });
    await refused(t.api.list());
  }
  t.send(page, 201);
  await refused(t.api.list());
  t.send({ ...page, extra: 1 });
  await refused(t.api.list());
  t.send(page);
  expect(await t.api.list()).toEqual(page);
  expect(t.writes).toEqual([]);
  t.life.abort();
});
it('Q3 refuses an embedded or insecure tab before opening a transport and rejects an older renewal within the same epoch', async () => {
  const t = setup();
  const main = window;
  vi.stubGlobal('window', { top: main, isSecureContext: true });
  await refused(t.api.pair(code));
  const tab = { isSecureContext: false };
  vi.stubGlobal('window', Object.assign(tab, { top: tab }));
  await refused(t.api.pair(code));
  expect(t.requests).toEqual([]);
  vi.stubGlobal('window', main);
  await t.api.pair(code);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  t.respond(async (req) => {
    entered();
    await waiting;
    return t.reply(req, cap);
  });
  const first = t.api.renew([]);
  const enteredOrSettled = await Promise.race([
    ready.then(() => true),
    first.then(
      () => false,
      () => false,
    ),
  ]);
  expect(enteredOrSettled).toBe(true);
  t.tick(1);
  const fresh = { ...cap, leaseMs: 60, nonces: [41, 42, 43, 44].map(key) };
  t.send(fresh);
  try {
    expect(await t.api.renew([])).toEqual(fresh);
  } finally {
    release();
  }
  await refused(first);
  expect(t.api.epoch()).toBe(fresh.epoch);
  expect(t.api.deadline()).toBe(61);
  expect(t.requests.filter((v) => v.endsWith('/capabilities'))).toHaveLength(2);
  expect(t.writes).toEqual([]);
  t.life.abort();
});
it('Q4 rejects stale replies across capability rotation and does not reuse a consumed nonce', async () => {
  const t = setup();
  await t.api.pair(code);
  let release!: (v: Response) => void;
  const pending = new Promise<Response>((r) => {
    release = r;
  });
  let old!: Response;
  let begin!: () => void;
  const started = new Promise<void>((r) => {
    begin = r;
  });
  t.respond((req) => {
    old = t.reply(req, { items: [row()], next: null });
    begin();
    return pending;
  });
  const load = t.api.list();
  await started;
  const fresh = { ...cap, epoch: key(9) };
  t.send(fresh);
  expect(await t.api.renew([])).toEqual(fresh);
  release(old);
  await refused(load, 409);
  expect(t.api.epoch()).toBe(fresh.epoch);
  const body = { action: 'pin' as const, target: cap.target, epoch: fresh.epoch };
  t.send({ bad: true });
  await refused(t.api.preview(body));
  t.send(fresh);
  await t.api.renew([]);
  t.send(null, 204);
  await t.api.close();
  expect(t.writes).toEqual([key(1), key(2)]);
  expect(t.api.epoch()).toBe('');
  t.life.abort();
});
it('Q6 validates per-state receipt identity and rejects phantom success or contradictory availability', async () => {
  const t = setup();
  await t.api.pair(code);
  const base = row();
  const id = base.operation;
  const bad = [
    { ...base, receipt: null },
    { ...base, sequence: 0 },
    { ...base, receipt: { ...base.receipt!, id: randomUUID() } },
    { ...base, receipt: { ...base.receipt!, exit: 1 } },
    { ...base, subject: id },
    { ...base, cancellable: true },
    { ...base, recoverable: true },
    { ...base, state: 'started' },
    { ...base, state: 'queued', cancellable: true },
    { ...base, state: 'expired' },
    { ...base, state: 'failed' },
    { ...base, state: 'cancelled' },
    { ...base, state: 'uncertain' },
    row(),
  ];
  for (const state of ['reconciled-published', 'reconciled-aborted'] as const) {
    const resolved = {
      ...base,
      state,
      action: 'exchange export' as const,
      receipt: { ...base.receipt!, id: randomUUID() },
    };
    t.send(resolved);
    expect(await t.api.status(id)).toEqual(resolved);
    for (const invalid of [
      { ...resolved, action: 'pin' },
      { ...resolved, receipt: base.receipt },
      { ...resolved, state: 'complete' },
      { ...resolved, receipt: { ...resolved.receipt, exit: 1 } },
    ]) {
      t.send(invalid);
      await refused(t.api.status(id));
    }
  }
  for (const item of bad) {
    t.send(item);
    await refused(t.api.status(id));
  }
  t.send({ items: [base, base], next: null });
  await refused(t.api.list());
  for (const [state, result, reason, exit] of [
    ['complete', 'complete', 'none', 0],
    ['cancelled', 'cancelled', 'cancelled', 130],
    ['abandoned', 'cancelled', 'cancelled', 130],
    ['failed', 'failed', 'conflict', 6],
    ['denied', 'failed', 'denied', 3],
    ['expired', 'failed', 'expired', 6],
  ] as const) {
    const item: Wire['Status'] = { ...base, state, receipt: { id, result, reason, exit } };
    t.send(item);
    expect(await t.api.status(id)).toEqual(item);
  }
  expect(t.writes).toEqual([]);
  t.life.abort();
});
function statusReader(t: ReturnType<typeof setup>, operation: string) {
  return async (result: Wire['Status'], allowed: boolean) => {
    t.send(result);
    const response = t.api.status(operation);
    if (allowed) expect(await response).toEqual(result);
    else await refused(response);
  };
}
it('binds recovery receipts to the right operation family and a separate confirming operation', async () => {
  const t = setup();
  const base = row();
  const receipt = { ...base.receipt!, id: randomUUID() };
  const read = statusReader(t, base.operation);
  try {
    await t.api.pair(code);
    for (const state of [
      'reconciled-committed',
      'reconciled-rolled-back',
      'reconciled-retained',
      'reconciled-removed',
    ] as const) {
      const edit = state === 'reconciled-committed' || state === 'reconciled-rolled-back';
      for (const action of [
        'db edit',
        'db reconcile',
        'env recover',
        'restore-full',
        'restore-database',
        'pin',
        'exchange export',
      ] as const) {
        const match = edit
          ? ['db edit', 'db reconcile'].includes(action)
          : ['env recover', 'restore-full', 'restore-database'].includes(action);
        const resolved = { ...base, state, action, receipt };
        await read(resolved, match);
        if (match) {
          await read({ ...resolved, receipt: base.receipt }, false);
          await read({ ...resolved, receipt: null }, false);
          await read({ ...resolved, recoverable: true }, false);
        }
      }
    }
    const rerun = { ...base, action: 'rerun' as const, receipt: { ...base.receipt!, exit: 1 } };
    await read(rerun, true);
    await read({ ...rerun, action: 'finding record' }, false);
    expect(t.writes).toEqual([]);
  } finally {
    t.life.abort();
  }
});

it('distinguishes queued cancellation from observed restore progress and terminal-only decisions', async () => {
  const t = setup();
  try {
    await t.api.pair(code);
    const base = row();
    const queued = {
      ...base,
      sequence: 0,
      state: 'queued' as const,
      cancellable: true,
      receipt: null,
    };
    const read = statusReader(t, base.operation);
    for (const action of [
      'pin',
      'exchange export',
      'db query',
      'rerun',
      'finding list',
      'app preview',
      'checkpoint compare',
      'env stop',
      'restore-full',
      'restore-database',
    ] as const) {
      const ticket = { ...queued, action };
      await read(ticket, true);
      await read({ ...ticket, cancellable: false }, false);
      await read({ ...ticket, state: 'started' }, false);
      await read(
        { ...ticket, state: 'started', sequence: 1 },
        action === 'restore-full' || action === 'restore-database',
      );
    }
    await read({ ...queued, action: 'facts', cancellable: false }, true);
    await read({ ...queued, action: 'facts' }, false);
    await read({ ...base, action: 'organize' }, true);
    await read({ ...queued, action: 'organize' }, false);
    await read({ ...queued, state: 'uncertain', recoverable: true, cancellable: false }, true);
    await read({ ...queued, recoverable: true }, false);
    expect(t.writes).toEqual([]);
  } finally {
    t.life.abort();
  }
});

it('Q2 distinguishes an invalid or interrupted refusal from a genuinely interrupted accepted reply', async () => {
  const t = setup(true);
  await t.api.pair(code);
  const plan: Wire['Plan'] = {
    operation: randomUUID(),
    plan: randomUUID(),
    submission: randomUUID(),
    reference: '0123456789ab',
    expires: 300000,
    decision: 'approved',
    action: 'pin',
    subject: null,
  };
  const interrupted = new TypeError('Failed to fetch');
  for (const [status, drop] of [
    [202, false],
    [401, false],
    [403, true],
    [202, true],
  ] as const) {
    t.respond((req) => {
      const raw = '{"items":[],"items":[],"next":null}';
      const headers = t.reply(req, null).headers;
      headers.set('Content-Length', String(Buffer.byteLength(raw)));
      const body = drop
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(interrupted);
            },
          })
        : raw;
      return Object.defineProperty(new Response(body, { status, headers }), 'url', {
        value: req.url,
      });
    });
    const delivery = t.api.submit(plan);
    if (drop && status === 202) await expect(delivery).rejects.toBe(interrupted);
    else await refused(delivery);
  }
  expect(t.writes).toEqual(cap.nonces);
  expect(t.requests.slice(2)).toEqual(Array(4).fill('POST /local/v1/operations'));
  t.life.abort();
});

it('Q4 refuses contradictory capabilities without replacing the last scoped lease or writing', async () => {
  const t = setup();
  await t.api.pair(code);
  const deadline = t.api.deadline();
  const view = randomUUID();
  t.tick(10);
  for (const mismatch of [
    { views: [randomUUID()] },
    { project: 'start' },
    { project: 'workspace' },
    { project: 'workspace', reason: 'setup', history: true, canPin: false },
    { reason: 'setup', canPin: false },
    { canPin: false },
    { now: cap.expires },
    { idleUntil: cap.now },
    { idleUntil: cap.expires + 1 },
    { nonces: [key(1), key(1)] },
  ]) {
    t.send({ ...cap, views: [view], epoch: key(19), ...mismatch });
    await refused(t.api.renew([view]));
    expect(t.api.epoch()).toBe(cap.epoch);
    expect(t.api.deadline()).toBe(deadline);
  }
  const rotated = { ...cap, views: [view], epoch: key(10), idleUntil: cap.now + 3 };
  t.send(rotated);
  expect(await t.api.renew([view])).toEqual(rotated);
  expect(t.api.deadline()).toBe(13);
  t.tick(3);
  await refused(t.api.list(), 401);
  expect(t.writes).toEqual([]);
  t.life.abort();
});

it('Q5 and Q8 bind decision changes and cancellations to the same subject and the same request', async () => {
  const t = setup(true);
  await t.api.pair(code);
  const subject = randomUUID();
  const plan: Wire['Plan'] = {
    operation: randomUUID(),
    plan: randomUUID(),
    submission: randomUUID(),
    subject,
    decision: 'waiting',
    reference: '0123456789ab',
    expires: 300000,
    action: 'cancel',
  };
  const body = { target: cap.target, epoch: cap.epoch, sequence: 1 };
  t.send({ ...plan, action: 'reconcile' });
  await refused(t.api.cancel(subject, body));
  t.send({ ...plan, subject: randomUUID() });
  await refused(t.api.cancel(subject, body));
  t.send(plan);
  expect(await t.api.cancel(subject, body)).toEqual(plan);
  await refused(t.api.submit(plan));
  const approved: Wire['Plan'] = { ...plan, decision: 'approved' };
  for (const change of [
    { plan: randomUUID() },
    { operation: randomUUID() },
    { submission: randomUUID() },
    { subject: randomUUID() },
    { action: 'reconcile' },
    { expires: plan.expires + 1 },
    { reference: '0123456789ac' },
  ]) {
    t.send({ ...approved, ...change });
    await refused(t.api.decision(plan));
  }
  t.send(approved);
  expect(await t.api.decision(plan)).toEqual(approved);
  const edit: Wire['Plan'] = { ...plan, subject: null, action: 'db edit' };
  const shortened: Wire['Plan'] = { ...edit, decision: 'approved', expires: 60000 };
  t.send(shortened);
  expect(await t.api.decision(edit)).toEqual(shortened);
  for (const reply of [
    { ...edit, expires: 60000 },
    { ...shortened, expires: edit.expires + 1 },
    { ...shortened, operation: randomUUID() },
  ]) {
    t.send(reply);
    await refused(t.api.decision(edit));
  }
  t.send({ ...shortened, expires: shortened.expires + 1 });
  await refused(t.api.decision(shortened));
  const receipt = row();
  t.send(
    {
      ...receipt,
      action: 'cancel',
      subject: randomUUID(),
      operation: plan.operation,
      receipt: { ...receipt.receipt!, id: plan.operation },
    },
    202,
  );
  await refused(t.api.submit(approved));
  const calls = t.requests.length;
  await refused(t.api.cancel(subject, body), 429);
  expect(t.requests).toHaveLength(calls);
  expect(t.writes).toEqual(cap.nonces);
  expect(t.requests.filter((r) => r === 'POST /local/v1/operations')).toHaveLength(1);
  t.life.abort();
});

it('Q6 rejects conflicting action identity and transport metadata even on successful HTTP responses', async () => {
  const t = setup(true);
  await t.api.pair(code);
  const entry = row();
  const plan: Wire['Plan'] = {
    operation: entry.operation,
    plan: randomUUID(),
    submission: randomUUID(),
    subject: null,
    decision: 'approved',
    reference: '0123456789ab',
    expires: 300000,
    action: 'pin',
  };
  t.send({ ...plan, action: 'reconcile', subject: randomUUID(), decision: 'waiting' });
  await refused(t.api.preview({ action: 'pin', epoch: cap.epoch, target: cap.target }));
  t.send(row(), 202);
  await refused(t.api.submit(plan));
  t.send({ ...entry, action: 'reconcile', subject: randomUUID() }, 202);
  await refused(t.api.submit(plan));
  t.send(entry, 202);
  expect(await t.api.submit(plan)).toEqual(entry);
  expect(t.writes).toEqual(cap.nonces);
  const observedFailure = { ...entry, action: 'rerun', receipt: { ...entry.receipt!, exit: 1 } };
  t.send(observedFailure);
  expect(await t.api.status(entry.operation)).toEqual(observedFailure);
  for (const change of [{ result: 'failed' }, { reason: 'unavailable' }, { exit: 3 }] as const) {
    t.send({ ...entry, receipt: { ...entry.receipt!, ...change } });
    await refused(t.api.status(entry.operation));
  }
  for (const [status, media] of [
    [202, 'text/event-stream'],
    [200, 'application/json'],
  ] as const) {
    t.respond((req) => {
      const response = t.reply(req, '', status);
      response.headers.set('Content-Type', media);
      return response;
    });
    await refused(t.api.watch(entry.operation, '', t.life.signal));
  }
  expect(t.writes).toEqual(cap.nonces);
  t.life.abort();
});
it('Q2 correlates every refusal instruction field and request ID before surfacing a retry decision', async () => {
  const t = setup();
  await t.api.pair(code);
  const expected = instruction(429, true);
  const other = instruction(401, true);
  for (const change of [
    { reason: other.reason },
    { next: other.next },
    { retryable: !expected.retryable },
  ]) {
    t.respond((req) =>
      t.reply(
        req,
        {
          schema: 'freezeci.local-web.problem/1',
          ...expected,
          ...change,
          requestId: req.headers.get('x-freezeci-request'),
        },
        429,
      ),
    );
    await refused(t.api.list());
  }
  expect(t.writes).toEqual([]);
  t.life.abort();
});

it('E0 correlates scope, epoch and presentation replies and reserves one nonce for close', async () => {
  const t = setup();
  await t.api.pair(code);
  const scope = cap.target;
  const project = { scope, epoch: cap.epoch, source: 'paired', project: cap.project, checkedAt: 1 };
  const overview = {
    ...project,
    health: 'ready',
    reason: 'ready',
    copies: null,
    disk: { status: 'unknown', reason: 'not-inspected', source: 'none', checkedAt: 1 },
    activity: { observed: 0, more: false, source: 'receipts', checkedAt: 1 },
  };
  const prefs = appearance(),
    draft = { values: { ...prefs.values, theme: 'Frost' as const }, revision: prefs.revision };
  const save = { ...draft, validation: key(99) };
  t.respond((req) => {
    expect(req.headers.get('x-freezeci-scope')).toBe(scope);
    return t.reply(req, project);
  });
  expect(await t.api.projects(scope)).toEqual(project);
  t.send(overview);
  expect(await t.api.overview(scope)).toEqual(overview);
  const observed = {
    ...overview,
    disk: { status: 'observed', source: 'filesystem', checkedAt: 1, availableMiB: 1402 },
    copies: { checkedAt: 1, source: 'receipts', retained: 3, lastRunning: 2, attention: 1 },
  };
  t.send(observed);
  expect(await t.api.overview(scope)).toEqual(observed);
  for (const invalid of [
    { copies: null },
    { copies: { ...observed.copies, retained: 1 } },
    { disk: { ...observed.disk, checkedAt: 2 } },
  ]) {
    t.send({ ...observed, ...invalid });
    await refused(t.api.overview(scope));
  }
  await refused(t.api.overview(key(123)));
  t.send({ ...project, scope: key(123) });
  await refused(t.api.projects(scope));
  t.send({ ...project, epoch: key(9) });
  await refused(t.api.projects(scope));
  t.send(prefs);
  expect(await t.api.preferences(scope)).toEqual(prefs);
  t.send({ ...save, changed: ['theme'] });
  expect((await t.api.validate(scope, draft)).validation).toBe(save.validation);
  const stored = { ...prefs, source: 'saved', values: draft.values, revision: key(9) };
  t.send(stored);
  expect(await t.api.save(scope, save)).toEqual(stored);
  t.send({ ...save, changed: ['theme'], revision: key(99) });
  await refused(t.api.validate(scope, draft));
  await refused(t.api.save(scope, save), 429);
  await refused(t.api.preview({ action: 'pin', target: scope, epoch: cap.epoch }), 429);
  t.send(null, 204);
  await t.api.close();
  expect(t.writes).toEqual(cap.nonces);
});
it('E0 rejects duplicate or oversized nonce leases and mismatched save replies', async () => {
  const t = setup();
  await t.api.pair(code);
  for (const nonces of [[key(1), key(1)], Array.from({ length: 9 }, (_, i) => key(i)), []]) {
    t.send({ ...cap, nonces });
    await refused(t.api.renew([]));
  }
  const prefs = appearance();
  const draft = { revision: prefs.revision, values: prefs.values, validation: key(7) };
  for (const reply of [
    { ...prefs, revision: key(8) },
    { ...prefs, source: 'saved' },
    { ...prefs, source: 'saved', revision: key(8), values: { ...prefs.values, theme: 'Frost' } },
  ]) {
    t.send(reply);
    await refused(t.api.save(cap.target, draft));
  }
  expect(t.writes).toEqual(cap.nonces.slice(0, 3));
});

it('binds private history reads to their selectors and keeps criteria out of paths', async () => {
  const t = setup();
  await t.api.pair(code);
  const scope = cap.target;
  const attempt = randomUUID(),
    component = randomUUID();
  const project = {
    scope,
    epoch: cap.epoch,
    project: cap.project,
    source: 'paired',
    checkedAt: 1,
  } as const;
  const filter: Wire['InvestigationSearch'] = {
    repository: null,
    branch: null,
    revision: null,
    pullRequest: null,
    run: null,
    test: null,
    term: 'guest',
    trust: null,
    completeness: null,
    availability: null,
    pinned: false,
    status: 'failed',
    retention: null,
    collection: null,
    from: null,
    through: null,
    limit: 25,
    cursor: null,
  };
  const page = { ...project, observedAt: 1, items: [], next: null };
  t.respond(async (req) => {
    expect(req.headers.get('x-freezeci-scope')).toBe(scope);
    expect(await req.json()).toEqual(filter);
    return t.reply(req, page);
  });
  expect(await t.api.search(scope, filter)).toEqual(page);
  expect(t.requests.at(-1)).toBe('POST /local/v1/investigations/search');
  const saved: Wire['Saved'] = {
    ...project,
    revision: key(79),
    collections: [{ name: 'Recent failures', size: 3 }],
    views: [],
  };
  t.send(saved);
  expect(await t.api.saved(scope)).toEqual(saved);
  for (const patch of [
    { scope: key(80) },
    { epoch: key(81) },
    { collections: [...saved.collections, { name: 'Recent failures', size: 2 }] },
  ]) {
    t.send({ ...saved, ...patch });
    await refused(t.api.saved(scope));
  }
  const summary = {
    ...project,
    attempt,
    manifest: key(7),
    signer: key(8),
    origin: 'local',
    reviewExport: null,
    reviewRestore: false,
    selection: 'original',
    timing: {
      detectedAt: 1,
      exportStart: null,
      snapshotAt: null,
      exportEnd: null,
      cleanupStart: null,
      cleanupEnd: null,
      before: false,
      after: null,
      cleanup: 'unknown',
      writes: 'unknown',
      order: 'unproved',
    },
    retry: 0,
    test: 'guest',
    status: 'failed',
    expected: 'passed',
    assertion: 'mismatch',
    created: 1,
    finalized: 2,
    completeness: 'complete',
    pinned: false,
    reviewAt: 3,
  };
  t.send(summary);
  expect(await t.api.investigation(scope, attempt)).toEqual(summary);
  await refused(t.api.investigation(scope, component));
  const item = {
    component,
    role: 'database',
    requiredFor: 'both',
    state: 'present',
    reason: null,
    bytes: 123,
    sha256: key(1),
  };
  const record = { ...project, attempt, manifest: key(7) };
  const parts = {
    ...record,
    items: [item, { ...item, role: 'image', component: randomUUID(), requiredFor: 'full' }],
  };
  t.send(parts);
  expect(await t.api.components(scope, attempt)).toEqual(parts);
  for (const mismatch of [{ attempt: component }, { scope: key(66) }, { epoch: key(67) }]) {
    t.send({ ...parts, ...mismatch });
    await refused(t.api.components(scope, attempt));
  }
  t.send({ ...parts, items: [item, item] });
  await refused(t.api.components(scope, attempt));
  t.send({ ...record, ...item });
  expect(await t.api.component(scope, component)).toEqual({ ...record, ...item });
  await refused(t.api.component(scope, attempt));
  const prior = t.requests.length;
  await refused(t.api.component(scope, '../overview'));
  expect(t.requests).toHaveLength(prior);
  expect(t.writes).toEqual(cap.nonces.slice(0, 1));
});

// Protected reads use one nonce per POST. Renew through the real client so
// an exhausted lease or a mismatched transport cannot satisfy a refusal.
async function checkedReplies(
  t: ReturnType<typeof setup>,
  read: () => Promise<unknown>,
  valid: unknown[],
  invalid: unknown[],
) {
  await t.api.pair(code);
  for (const [index, reply] of [...valid, ...invalid].entries()) {
    if (!t.api.canSubmit()) {
      t.send({
        ...cap,
        history: true,
        workingCopies: true,
        nonces: Array.from({ length: 8 }, (_, n) => key(1000 + index * 8 + n)),
      });
      await t.api.renew([]);
    }
    t.send(reply);
    if (index < valid.length) expect(await read()).toEqual(reply);
    else await refused(read());
    expect(t.writes).toHaveLength(index + 1);
  }
  expect(new Set(t.writes).size).toBe(t.writes.length);
}

it('binds checkpoint differences to the approved visible fields and exact ordered page', async () => {
  const operation = randomUUID();
  const pair = { join: randomUUID(), before: ['pending', '2400'], after: ['confirmed', '2400'] };
  const totals = { left: 0, right: 0, added: 0, removed: 0, modified: 0 };
  const sales: Wire['ComparisonResult'] = {
    ...pairedProject(),
    operation,
    tables: [
      { table: 'orders', ...totals, left: 2, right: 2, added: 1, removed: 1, modified: 1 },
      { table: 'payments', ...totals },
      { table: 'deliveries', ...totals },
    ],
    detail: {
      table: 'orders',
      fields: ['status', 'amount_cents'],
      page: 1,
      changesOnly: true,
      total: 3,
      records: [
        pair,
        { join: randomUUID(), before: null, after: ['pending', '52'] },
        { join: randomUUID(), before: ['confirmed', '93'], after: null },
      ],
    },
  };
  const stock: Wire['ComparisonResult'] = {
    ...pairedProject(),
    project: 'reservation',
    operation,
    tables: [
      { table: 'inventory', ...totals },
      { table: 'reservations', ...totals },
      { table: 'adjustments', ...totals },
    ],
    detail: {
      table: 'inventory',
      fields: ['sku', 'available'],
      page: 1,
      changesOnly: false,
      total: 0,
      records: [],
    },
  };
  const unchanged = { join: randomUUID(), before: ['1', '10'], after: ['1', '10'] };
  const tail = {
    ...stock,
    tables: [{ ...stock.tables[0]!, left: 21, right: 21 }, ...stock.tables.slice(1)],
    detail: { ...stock.detail!, total: 21, page: 2, records: [unchanged] },
  };
  // Different masked orders can share a delivery number. These are
  // distinct rows, each with an immutable composite key.
  const deliveries: Wire['ComparisonResult'] = {
    ...sales,
    tables: [sales.tables[0]!, sales.tables[1]!, { ...sales.tables[2]!, left: 2, right: 2 }],
    detail: {
      table: 'deliveries',
      fields: ['delivery'],
      page: 1,
      changesOnly: false,
      total: 2,
      records: Array.from({ length: 2 }, () => ({
        join: randomUUID(),
        before: ['1'],
        after: ['1'],
      })),
    },
  };
  const invalidPair = {
    ...deliveries,
    tables: [deliveries.tables[0], deliveries.tables[1], { ...deliveries.tables[2], modified: 1 }],
    detail: {
      ...deliveries.detail!,
      records: [
        { join: randomUUID(), before: ['1'], after: ['2'] },
        deliveries.detail!.records[1]!,
      ],
    },
  };
  const detail = sales.detail!;
  const change = (patch: Partial<typeof detail>) => ({ ...sales, detail: { ...detail, ...patch } });
  const replace = (patch: Partial<typeof pair>) =>
    change({ records: [{ ...pair, ...patch }, ...detail.records.slice(1)] });
  const t = setup();
  await checkedReplies(
    t,
    () => t.api.comparison(cap.target, operation, t.life.signal),
    [
      sales,
      stock,
      tail,
      deliveries,
      replace({ before: ['pending', '-2147483648'], after: ['confirmed', '2147483647'] }),
      { ...sales, detail: null },
    ],
    [
      invalidPair,
      { ...sales, scope: key(987) },
      { ...sales, epoch: key(765) },
      { ...sales, operation: randomUUID() },
      { ...sales, project: 'reservation' },
      { ...sales, tables: [...sales.tables].reverse() },
      { ...sales, tables: sales.tables.map((row) => ({ ...row, added: 2 })) },
      { ...sales, tables: sales.tables.map((row) => ({ ...row, modified: 2 })) },
      change({ fields: ['sku', 'available'] }),
      change({ fields: ['amount_cents', 'status'] }),
      change({ table: 'inventory' }),
      change({ records: [pair] }),
      change({ total: 2 }),
      change({ records: [pair, { ...detail.records[1]!, join: pair.join }, detail.records[2]!] }),
      replace({ before: ['pending'] }),
      replace({ after: ['confirmed', '001'] }),
      replace({ after: ['confirmed', '2147483648'] }),
      replace({ before: ['pending', '-2147483649'] }),
      {
        ...stock,
        tables: [{ ...stock.tables[0]!, left: 1, right: 1, modified: 1 }, ...stock.tables.slice(1)],
        detail: { ...stock.detail!, total: 1, records: [{ ...unchanged, after: ['2', '10'] }] },
      },
      {
        ...stock,
        tables: [{ ...stock.tables[0]!, left: 2, right: 2 }, ...stock.tables.slice(1)],
        detail: {
          ...stock.detail!,
          total: 2,
          records: [unchanged, { ...unchanged, join: randomUUID() }],
        },
      },
      replace({ before: ['1', '2400'] }),
      replace({ after: pair.before }),
      change({ records: [{ ...pair, before: null }, ...detail.records.slice(1)] }),
      change({ records: [{ ...pair, after: null }, ...detail.records.slice(1)] }),
      change({ records: [pair, { ...pair, join: randomUUID() }, detail.records[2]!] }),
      { ...tail, detail: { ...tail.detail, records: [{ ...unchanged, after: ['1', '20'] }] } },
      change({ records: [{ ...pair, before: null, after: null }, ...detail.records.slice(1)] }),
      {
        ...stock,
        tables: [{ table: 'inventory', ...totals, left: 20, right: 20 }, ...stock.tables.slice(1)],
        detail: { ...stock.detail!, total: 20, page: 2 },
      },
    ],
  );
});

it('keeps outcomes, seed contrasts and findings bound to the selected run receipt', async () => {
  const operation = randomUUID();
  const run: Wire['RunHistory']['runs'][number] = {
    at: 21,
    generation: 1,
    revision: 0,
    from: 'captured',
    changed: false,
    dirty: false,
    source: 1,
    profile: 1,
    build: 1,
    seed: 1,
    classification: 'matching-failure',
    status: 'failed',
    version: 1,
    baseline: 'main-text',
    observed: 'main-text',
    browser: true,
    exit: { kind: 'exit', code: 1 },
  };
  const pass: typeof run = {
    ...run,
    at: 22,
    from: 'clean',
    seed: 2,
    classification: 'passed',
    status: 'passed',
    observed: 'unknown',
    exit: { kind: 'exit', code: 0 },
  };
  const finding: Wire['RunHistory']['findings'][number] = {
    at: 25,
    run: 1,
    other: 4,
    hypothesis: 'seed-sensitive',
    review: 'supported',
  };
  const result: Wire['RunHistory'] = {
    ...pairedProject(),
    operation,
    handle: randomUUID(),
    generation: 1,
    revision: 0,
    contrast: 'supported',
    more: false,
    otherFindings: false,
    runs: [run, pass, { ...run, at: 23 }, { ...pass, at: 24 }],
    findings: [],
  };
  const failed = (patch: Partial<typeof run>) => ({
    ...result,
    runs: [run, { ...pass, ...patch }, ...result.runs.slice(2)],
  });
  const changed = (patch: Partial<typeof finding>) => ({
    ...result,
    contrast: null,
    findings: [{ ...finding, ...patch }],
  });
  const reads = setup();
  await checkedReplies(
    reads,
    () => reads.api.findings(cap.target, operation, reads.life.signal),
    [
      result,
      changed({}),
      {
        ...result,
        contrast: null,
        runs: [run],
        findings: [{ ...finding, review: 'open', other: null }],
      },
    ],
    [
      { ...result, operation: randomUUID() },
      { ...result, scope: key(75) },
      { ...result, epoch: key(76) },
      { ...result, more: true },
      { ...result, runs: [run], findings: [] },
      failed({ seed: 3 }),
      failed({ status: 'failed' }),
      failed({ exit: { kind: 'signal' } }),
      failed({ exit: { kind: 'exit', code: 1 } }),
      changed({ run: 5 }),
      changed({ other: 1 }),
      changed({ other: 3, review: 'contradicted' }),
      changed({ hypothesis: 'build-sensitive' }),
      changed({ other: 5, review: 'open' }),
    ],
  );
});

it('refuses another receipt or session on the service channel', async () => {
  const operation = randomUUID();
  const view: Wire['ServiceEvents'] = {
    ...pairedProject(),
    operation,
    generation: 1,
    revision: 0,
    at: 35,
    events: [{ stage: 'smoke', state: 'pass', ms: 10 }],
  };
  const t = setup();
  await checkedReplies(
    t,
    () => t.api.channels(cap.target, operation, t.life.signal),
    [view],
    [
      { ...view, scope: key(71) },
      { ...view, epoch: key(72) },
      { ...view, operation: randomUUID() },
    ],
  );
});

function pairedProject() {
  return {
    scope: cap.target,
    epoch: cap.epoch,
    project: cap.project,
    source: 'paired',
    checkedAt: 50,
  } as const;
}

it('refuses inconsistent copy permissions, state and controls before a paired tab can show them', async () => {
  const t = setup();
  await t.api.pair(code);
  const copy: Wire['Environments']['items'][number] = {
    handle: randomUUID(),
    generation: 1,
    revision: 0,
    number: 1,
    mode: 'full',
    phase: 'running',
    modified: false,
    verifiedAt: 40,
    verified: true,
    diskBytes: 100,
    lastActive: 49,
    recovery: 'none',
    replacement: false,
    editDatabase: false,
    lastEdit: null,
    reviewDatabase: false,
    reviewFacts: false,
    origin: 'original',
    fromGeneration: null,
    lastAction: 'inspect',
    outcome: 'complete',
    verification: { passed: 1, skipped: 0, failed: 0 },
    reviewRuns: false,
    reviewLogs: false,
    reviewApplication: false,
    prepared: null,
    controls: ['env inspect', 'env stop', 'env idle-stop'],
    idleMinutes: 30,
    edits: 0,
  };
  const view: Wire['Environments'] = {
    ...pairedProject(),
    checkedAt: 1_800_050,
    attempt: randomUUID(),
    checkpoints: false,
    items: [copy],
    more: false,
  };
  const read = () => t.api.environments(view.scope);
  t.send(view);
  expect(await read()).toEqual(view);
  const granted = {
    ...copy,
    reviewDatabase: true,
    editDatabase: true,
    reviewApplication: true,
    reviewLogs: true,
  };
  const allowed = { ...view, items: [granted] };
  t.send(allowed);
  expect(await read()).toEqual(allowed);
  const prepared = {
    ...granted,
    revision: 2,
    edits: 1,
    modified: true,
    verified: false,
    prepared: randomUUID(),
    lastEdit: { revision: 2, kind: 'update', outcome: 'committed', at: 40 },
  };
  t.send({ ...view, items: [prepared] });
  expect((await read()).items).toEqual([prepared]);
  for (const patch of [
    { scope: key(818) },
    { epoch: key(819) },
    { more: true },
    { items: [{ ...prepared, number: 2 }] },
    { items: [{ ...prepared, mode: 'database-only' }] },
    { items: [{ ...prepared, revision: 1 }] },
    { items: [{ ...prepared, phase: 'stopped', controls: ['env idle-stop'] }] },
  ]) {
    t.send({ ...view, ...patch });
    await refused(read());
  }
  for (const patch of [
    { reviewLogs: true },
    { editDatabase: true },
    { prepared: randomUUID() },
    { lastEdit: { revision: 1, kind: 'update', outcome: 'committed', at: 40 }, revision: 1 },
    { verifiedAt: null },
    { modified: true },
    { phase: 'stopped', controls: [] },
    { recovery: 'pending-edit' },
    { controls: ['env inspect', 'env inspect'] },
    { controls: ['env remove'] },
    { controls: ['env resume'] },
    { idleMinutes: 0 },
  ]) {
    t.send({ ...view, items: [{ ...copy, ...patch }] });
    await refused(read());
  }
  t.send({ ...view, items: [copy, { ...copy, number: 2 }] });
  await refused(read());
  expect(t.writes).toHaveLength(0);
});

it('accepts only internally consistent checkpoint lineage on the requested scope', async () => {
  const t = setup();
  await t.api.pair(code);
  const base: Wire['Checkpoints']['items'][number] = {
    number: 2,
    handle: randomUUID(),
    label: 'initial',
    generation: 1,
    revision: 0,
    created: 20,
    bytes: 100,
    mode: 'full',
    replacement: false,
    parent: null,
    ancestor: false,
    dependents: 1,
  };
  const child = {
    ...base,
    number: 1,
    handle: randomUUID(),
    label: 'second',
    created: 30,
    parent: 2,
    ancestor: true,
    dependents: 0,
  };
  const page: Wire['Checkpoints'] = {
    ...pairedProject(),
    compareRows: true,
    items: [child, base],
    more: false,
  };
  const read = () => t.api.checkpoints(page.scope);
  t.send(page);
  expect(await read()).toEqual(page);
  for (const patch of [
    { more: true },
    { epoch: key(817) },
    { scope: key(819) },
    ...[
      { handle: base.handle },
      { number: 2 },
      { ancestor: false },
      { parent: 1 },
      { parent: null },
      { parent: 3 },
      { mode: 'database-only' },
    ].map((change) => ({ items: [{ ...child, ...change }, base] })),
  ]) {
    t.send({ ...page, ...patch });
    await refused(read());
  }
  expect(t.writes).toHaveLength(0);
});

it('rejects inflated storage headroom, inconsistent accounting and reserves that were not deducted', async () => {
  const t = setup();
  await t.api.pair(code);
  const storage: Wire['Storage'] = {
    ...pairedProject(),
    ...storageTotals(),
  };
  const read = () => t.api.storage(storage.scope, t.life.signal);
  for (const page of [
    storage,
    { ...storage, diskFree: 200, available: 30 },
    { ...storage, diskFree: 15, available: 0 },
  ]) {
    t.send(page);
    expect(await read()).toEqual(page);
  }
  for (const patch of [
    { capacity: 0 },
    { scope: key(57) },
    { available: 30 },
    { criticalPercent: 80 },
    { criticalPercent: 101 },
    { logical: 50 },
    { physical: 59 },
    { reserved: 0 },
    { recoveryHeadroom: 0 },
    { diskFree: 100 },
    { epoch: key(43) },
  ]) {
    t.send({ ...storage, ...patch });
    await refused(read());
  }
  expect(t.writes).toHaveLength(0);
});

it('only credits reclaimable exclusive bytes for observed, eligible, unreferenced captures', async () => {
  const target = cap.target;
  const eligible: Wire['Dependencies'] = {
    ...pairedProject(),
    reviewAt: 40,
    days: 7,
    eligible: true,
    pinned: false,
    active: 0,
    modified: 0,
    checkpoints: 0,
    pending: false,
    integrity: 'observed',
    estimate: 11,
    parts: [
      { role: 'image', bytes: 80, present: true, shared: true },
      { role: 'database', bytes: 11, present: true, shared: false },
    ],
  };
  const held = { ...eligible, eligible: false, estimate: 0, active: 1, modified: 1 };
  const wrong = [
    { estimate: 91 },
    { reviewAt: 51 },
    { modified: 1 },
    { active: 1 },
    { pinned: true },
    { checkpoints: 1 },
    { pending: true },
    { integrity: 'unknown' },
    { parts: eligible.parts.map((p) => ({ ...p, present: false })) },
    { eligible: false },
    { scope: key(889) },
    { epoch: key(888) },
  ];
  const t = setup();
  await checkedReplies(
    t,
    () => t.api.dependencies(target, t.life.signal),
    [eligible, held],
    wrong.map((patch) => ({ ...eligible, ...patch })),
  );
});

it('refuses mixed observation clocks and stale diagnostic reports', async () => {
  const t = setup();
  await t.api.pair(code);
  const { target } = cap;
  const common = pairedProject();
  const missing = {
    checkedAt: 50,
    source: 'none',
    status: 'unknown',
    reason: 'not-inspected',
  } as const;
  const overview: Wire['Overview'] = {
    ...common,
    health: 'ready',
    reason: 'ready',
    copies: { source: 'receipts', checkedAt: 50, retained: 3, lastRunning: 2, attention: 1 },
    activity: { source: 'receipts', checkedAt: 50, observed: 5, more: false },
    disk: { source: 'filesystem', status: 'observed', checkedAt: 50, availableMiB: 5000 },
  };
  t.send({ ...overview, disk: { ...missing, reason: 'unavailable' } });
  expect(await t.api.overview(target)).toMatchObject({ disk: { reason: 'unavailable' } });
  for (const patch of [
    { activity: { ...overview.activity, checkedAt: 49 } },
    { copies: { ...overview.copies, checkedAt: 49 } },
    { disk: missing },
    { epoch: key(10) },
  ]) {
    t.send({ ...overview, ...patch });
    await refused(t.api.overview(target));
  }
  const operations = { unknown: 1, active: 0, failed: 0 };
  const stats: Wire['Diagnostics'] = {
    ...common,
    ...operations,
    reason: 'ready',
    availableMiB: 5000,
    attention: 1,
    access: { sessions: 1, idleUntil: 100, expires: 200, workingCopies: true },
  };
  for (const patch of [{ epoch: key(10) }, { scope: key(11) }]) {
    t.send({ ...stats, ...patch });
    await refused(t.api.diagnostics(target, t.life.signal));
  }
  t.send(stats);
  expect(await t.api.diagnostics(target, t.life.signal)).toEqual(stats);
  expect(t.writes).toEqual([]);
});

it('prevents unselected diagnostic fields and cross-session report previews', async () => {
  const t = setup();
  const selection = { health: true, operations: false, resources: false, copies: false };
  const fields = {
    health: 'ready',
    operations: null,
    availableMiB: null,
    copiesNeedingAttention: null,
  } as const;
  const report: Wire['DiagnosticReport'] = { ...pairedProject(), review: null, fields };
  await checkedReplies(
    t,
    () => t.api.report(cap.target, selection, t.life.signal),
    [report],
    [
      { ...report, scope: key(10) },
      { ...report, epoch: key(11) },
      ...[
        { health: null },
        { operations: { unknown: 0, active: 0, failed: 0 } },
        { availableMiB: 0 },
        { copiesNeedingAttention: 0 },
      ].map((patch) => ({ ...report, fields: { ...fields, ...patch } })),
    ],
  );
  const all = { health: true, operations: true, resources: true, copies: true };
  const full = {
    ...report,
    fields: {
      health: 'ready',
      operations: { unknown: 1, active: 0, failed: 2 },
      availableMiB: 0,
      copiesNeedingAttention: 0,
    },
  };
  t.send(full);
  expect(await t.api.report(cap.target, all, t.life.signal)).toEqual(full);
});

it('rejects a substituted project, discovery source or draft reflected by configuration preview', async () => {
  const t = setup();
  const { scope, epoch, checkedAt } = pairedProject();
  const handle = randomUUID();
  const candidate: Wire['Candidate'] = {
    scope,
    epoch,
    checkedAt,
    handle,
    source: 'checkout',
    name: 'checkout',
    playwright: true,
    postgres: true,
    supported: true,
    application: 'store',
    database: 'orders',
    config: 'sample',
    policy: null,
  };
  const draft: Wire['Configuration'] = {
    handle,
    selector: null,
    days: 7,
    limit: 230000000,
    timeout: 9000,
    ci: 'unexpected-failures',
    trace: 'excluded',
    retry: true,
  };
  const review: Wire['ConfigurationReview'] = {
    scope,
    epoch,
    checkedAt,
    ...draft,
    effect: 'patch',
    policy: key(77),
    boundary: 20000,
  };
  await checkedReplies(
    t,
    () => t.api.configuration(scope, draft, t.life.signal),
    [review],
    [
      { epoch: key(11) },
      { scope: key(12) },
      { handle: randomUUID() },
      { selector: 'other' },
      { days: 9 },
      { limit: 240000000 },
      { timeout: 10000 },
      { ci: 'disabled' },
      { trace: 'approved' },
      { retry: false },
    ].map((patch) => ({ ...review, ...patch })),
  );
  for (const patch of [{ epoch: key(11) }, { scope: key(12) }, { handle: randomUUID() }]) {
    t.send({ ...candidate, ...patch });
    await refused(t.api.discover(scope, { handle }));
  }
  t.send(candidate);
  expect(await t.api.discover(scope, { handle })).toEqual(candidate);
  expect(await t.api.discover(scope, { source: 'checkout' })).toEqual(candidate);
  await refused(t.api.discover(scope, { source: 'reservation' }));
  expect(t.requests.slice(-3)).toEqual([
    'GET /local/v1/projects/' + handle + '/config',
    'POST /local/v1/projects/discovery',
    'POST /local/v1/projects/discovery',
  ]);
});

it('separates single projected facts from database pages and rejects crossed profiles and receipts', async () => {
  const t = setup();
  const operation = randomUUID();
  const common = { ...pairedProject(), operation, generation: 1, revision: 0 };
  const orders = { table: 'orders', at: 40, status: 'pending', amountCents: 2400 } as const;
  const inventory = { table: 'inventory', at: 40, sku: 15, available: 7 } as const;
  const fact: Wire['FactResult'] = { ...common, row: orders, project: 'checkout' };
  const stock = { ...common, project: 'reservation', row: inventory };
  const page: Wire['DatabasePage'] = {
    ...common,
    handle: randomUUID(),
    project: 'checkout',
    review: null,
    at: 44,
    query: {
      table: 'orders',
      filter: null,
      fields: ['status', 'amount_cents'],
      direction: 'asc',
      limit: 2,
    },
    rows: [['pending', '2400']],
    offset: 0,
    total: 1,
  };
  await checkedReplies(
    t,
    () => t.api.facts(cap.target, operation, t.life.signal),
    [fact, stock, page],
    [
      { ...fact, scope: key(12) },
      { ...fact, epoch: key(13) },
      { ...fact, operation: randomUUID() },
      { ...fact, row: inventory },
      { ...stock, row: orders },
      { ...page, project: 'reservation' },
      { ...page, review: 'a'.repeat(12) },
      { ...page, rows: [['pending']] },
      { ...page, rows: [['pending', '02400']] },
      { ...page, query: { ...page.query, filter: { field: 'status', equals: 'confirmed' } } },
      { ...page, total: 0 },
    ],
  );
});
