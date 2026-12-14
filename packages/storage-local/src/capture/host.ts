import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { join as path } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { RunResult } from '@freezeci/contracts/v1';
import { environment, reason, requireCheck, elapsed, reject } from './process.js';
import {
  event,
  register,
  join,
  decision,
  type Report,
  type Before,
  type Event,
  type Key,
} from './join.js';
import type { Enrollment } from './profile.js';
import type { Session } from '../ledger.js';
import { append } from '../ledger.js';
import { update } from '../catalog.js';
import { usage } from '../accounting.js';
import { lease, provision, submit, dispose } from './compose.js';
import { prepare } from './archive.js';
import { boundary, metrics, type Services } from './boundary.js';
import { reserve, allocate, type Reservation, type Producer } from './reserve.js';
import { finalize } from './finalize.js';

type Row = {
  key: Key;
  attempt: ReturnType<typeof allocate>;
  handle: string;
  lease: ReturnType<typeof lease>;
  browser: string;
  timing: ReturnType<typeof metrics>;
  reservation?: Reservation;
  before?: Before;
  services?: Services;
  result?: Awaited<ReturnType<typeof boundary>>;
  issue?: string;
  submitted: boolean;
  disposed: boolean;
};
export type PublicationResult = Awaited<ReturnType<typeof finalize>>;
export type AttemptResult = {
  id: string;
  retry: number;
  worker: number;
  status: string;
  expected: string;
  capture: string;
  cleanup: string;
  disposal: string;
  timing: ReturnType<typeof metrics>;
  record: PublicationResult | null;
};
export type Context = { s: Session; producer: Producer };
export function childResult(code: number | null, signal: NodeJS.Signals | null): RunResult {
  if (signal) return { kind: 'signal', signal };
  return code === null ? { kind: 'unknown' } : { kind: 'exit', code };
}
export async function child(
  e: Enrollment,
  dir: string,
  socket: string,
  signal: AbortSignal,
  view?: 'preview' | 'interact',
): Promise<RunResult> {
  const c = spawn(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright/live/config.ts'],
    {
      stdio: 'ignore',
      detached: true,
      env: {
        ...environment(),
        FZ_OUTPUT: path(dir, 'browser'),
        FZ_SOCKET: socket,
        ...(view ? { FZ_VIEW: view } : {}),
        FZ_RETRIES: String(e.target.retries),
        FZ_EXPECTED: e.profile.expected,
        FZ_SELECTOR: e.policy.capture.selector,
        FZ_TRACE: e.policy.capture.trace,
        FZ_BOUNDARY: e.policy.capture.boundary,
      },
    },
  );
  let kill: NodeJS.Timeout | undefined;
  const terminate = (sig: NodeJS.Signals) => {
    if (c.pid)
      try {
        process.kill(-c.pid, sig);
      } catch {
        /* already closed */
      }
  };
  const stop = () => {
    terminate('SIGTERM');
    kill = setTimeout(() => terminate('SIGKILL'), 3000);
    kill.unref();
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const [code, sig] = await once(c, 'close');
    return childResult(code, sig);
  } catch {
    return { kind: 'unknown' };
  } finally {
    clearTimeout(kill);
    signal.removeEventListener('abort', stop);
  }
}
export async function supervise(
  e: Enrollment,
  dir: string,
  signal: AbortSignal,
  context?: Context,
  blocked?: string,
) {
  const started = performance.now();
  const initial = context ? usage(context.s.root, context.s.state).physical : 0;
  const p = await prepare(e, dir);
  if (signal.aborted) reject('aborted');
  const preparation = elapsed(started);
  const rows = new Map<string, Row>(),
    reports = new Map<string, Report>(),
    errors = new Set<string>();
  if (blocked) errors.add(blocked);
  const wire = path(dir, 'capture.sock');
  requireCheck(wire.length < 106, 'profile');
  let parent: string | null = null;
  const conflicts = new Set<string>();
  const completed = new Map<string, { capture: string; record: PublicationResult | null }>();
  async function seal(key: string, row: Row) {
    if (completed.has(key)) return;
    const report = reports.get(key);
    const { reservation: r, services, result } = row;
    let capture = blocked ?? 'disabled',
      record: PublicationResult | null = null;
    try {
      if (conflicts.has(key)) reject('conflict');
      const outcome = join(row.before, report);
      requireCheck(report && services && result, 'boundary');
      const action = decision(
        outcome.status,
        outcome.expected,
        !!parent && e.policy.capture.retryComparison,
      );
      if (action === 'skip') capture = blocked ?? 'skipped';
      else if (action === 'unjoined') capture = 'unjoined';
      else if (row.issue) {
        capture = row.issue;
        errors.add(capture);
      } else if (context && r) {
        record = await finalize(
          context.s,
          e,
          p,
          r,
          context.producer,
          services,
          result,
          outcome,
          report,
          row.browser,
          action === 'comparison' ? parent : null,
          row.timing,
        );
        capture = record.projected ? record.completeness : 'committed-repair-required';
        if (!record.projected) errors.add('catalog');
        if (record.completeness !== 'complete') errors.add(record.issue ?? 'incomplete');
        if (!parent && action === 'unexpected') parent = record.id;
      }
    } catch (err) {
      capture = reason(err);
      errors.add(capture);
    } finally {
      if (r && context) {
        const { s } = context;
        try {
          if (s.state.ops.get(r.claim.nonce)?.status === 'claimed') {
            append(s, { type: 'abort', nonce: r.claim.nonce });
            update(s.root, s.state);
          }
        } catch {
          errors.add('publication');
        }
      }
    }

    completed.set(key, { capture, record });
  }
  async function flushJoined() {
    for (const [key, row] of rows) {
      if (!reports.has(key) || !row.before) break;
      await seal(key, row);
    }
  }
  async function dispatch(msg: Event) {
    const key = JSON.stringify(msg.key);
    if (msg.kind === 'report') {
      try {
        register(reports, msg);
      } catch {
        conflicts.add(key);
        reject('conflict');
      }
      return '';
    }
    if (msg.kind === 'begin') {
      await flushJoined();
      requireCheck(
        !rows.has(key) &&
          rows.size <= e.target.retries &&
          [...rows.values()].every(
            (row) =>
              row.key.testId === msg.key.testId &&
              row.key.repeat === msg.key.repeat &&
              row.key.retry < msg.key.retry,
          ),
        'identity',
      );
      const attempt = allocate(e, msg.key),
        l = lease(e);
      const row: Row = {
        key: msg.key,
        attempt,
        handle: randomUUID(),
        lease: l,
        browser: msg.browser,
        timing: metrics(),
        submitted: false,
        disposed: false,
      };
      rows.set(key, row);
      if (context && !signal.aborted) {
        const now = performance.now();
        try {
          row.reservation = await reserve(context.s, e, p, l, msg.key, attempt, context.producer);
        } catch (error) {
          row.issue = reason(error);
        }
        row.timing.reserve = elapsed(now);
      }
      row.services = await provision(l, e, p, msg.key.retry);
      return row.handle;
    }
    const row = rows.get(key);
    requireCheck(row && row.services && row.handle === msg.handle && !row.before, 'identity');
    if (msg.kind === 'submit') {
      requireCheck(!row.submitted, 'conflict');
      row.submitted = true;
      return submit(row.services.app);
    }
    requireCheck(msg.manual === (e.policy.capture.boundary === 'manual'), 'boundary');
    row.before = msg;
    const prior = [...rows.values()].some(
      (a) =>
        a.before &&
        a.key.retry < msg.key.retry &&
        decision(a.before.status, a.before.expected, false) === 'unexpected',
    );
    const action = decision(msg.status, msg.expected, prior && e.policy.capture.retryComparison);
    const writer =
      !signal.aborted &&
      context &&
      row.reservation &&
      (action === 'unexpected' || action === 'comparison')
        ? { s: context.s, r: row.reservation }
        : undefined;
    row.result = await boundary(e, p, row.lease, row.services, msg, row.timing, writer);
    if (row.result.timing.cleanup !== 'succeeded') reject('cleanup');
    return '';
  }
  let chain = Promise.resolve();
  let closing = false;
  const connections = new Set<Socket>();
  const server = createServer((channel) => {
    if (closing) {
      channel.destroy();
      return;
    }
    connections.add(channel);
    channel.once('close', () => connections.delete(channel));
    let line = '',
      used = false;
    channel.on('error', () => {});
    channel.setTimeout(150000, () => channel.destroy());
    channel.on('data', (chunk: Buffer) => {
      if (used || closing) return;
      line += chunk.toString();
      if (line.length > 4096) {
        channel.destroy();
        return;
      }
      if (!line.endsWith('\n')) return;
      used = true;
      chain = chain.then(async () => {
        try {
          channel.end('ok:' + (await dispatch(event.parse(JSON.parse(line)))));
        } catch (err) {
          errors.add(reason(err));
          channel.end('error');
        }
      });
    });
  });
  server.maxConnections = 16;
  server.listen(wire);
  await once(server, 'listening');
  const began = performance.now();
  let exit: RunResult;
  let childMs: number;
  try {
    exit = await child(e, dir, wire, signal);
  } finally {
    childMs = elapsed(began);
    closing = true;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const connection of connections) connection.destroy();
    await chain;
    await closed;
    for (const row of rows.values()) {
      try {
        await dispose(row.lease);
        row.disposed = true;
      } catch {
        errors.add('cleanup');
      }
    }
  }

  const results: AttemptResult[] = [];
  const observations = [];
  for (const [key, r] of reports)
    if (!rows.has(key)) {
      const skip = r.status === 'skipped';
      observations.push({
        retry: r.key.retry,
        status: r.status,
        capture: skip ? 'skipped' : 'unjoined',
      });
      if (!skip) errors.add('reporter');
    }
  if (!rows.size && !observations.length) errors.add('framework');
  for (const [key, row] of rows) {
    await seal(key, row);
    const report = reports.get(key),
      result = row.result,
      { capture, record } = completed.get(key)!;
    results.push({
      id: row.attempt.captureId,
      retry: row.key.retry,
      worker: row.key.worker,
      status: report?.status ?? 'unknown',
      expected: report?.expected ?? 'unknown',
      capture,
      cleanup: result?.timing.cleanup ?? 'unknown',
      disposal: row.disposed ? 'verified' : 'unconfirmed',
      timing: row.timing,
      record,
    });
  }
  let physical = 0;
  try {
    if (context) physical = usage(context.s.root, context.s.state).physical - initial;
  } catch {
    errors.add('publication');
  }
  return {
    schema: 'freezeci.capture-summary/1' as const,
    project: e.policy.project,
    execution: e.executionId,
    origin: e.origin.kind,
    shard: e.target.shard,
    child: exit,
    attempts: results,
    observations,
    issues: [...errors],
    physical,
    preparation,
    childMs,
    overall: elapsed(started),
    storage: 'private-local',
    restore: 'unavailable',
    limitations: 'committed-state-only',
    next: errors.size ? 'review-incomplete-attempts' : 'inspect-original-and-retry-separately',
  };
}
