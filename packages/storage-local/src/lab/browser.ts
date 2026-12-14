import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { join as path } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { RunResult, ExperimentResult } from '@freezeci/contracts/v1';
import { child } from '../capture/host.js';
import { event, join, type Before, type Report } from '../capture/join.js';
import { type Enrollment } from '../capture/profile.js';
import { query } from '../capture/postgres.js';
import { docker } from '../capture/process.js';
import { demand, progress, type Work } from '../restore/types.js';
import { grant } from '../restore/database.js';
import { isolated, probe, application } from '../restore/resources.js';
import type { Evidence } from '../restore/eligibility.js';
import type { Context } from './generations.js';

export type Failure = 'main-text' | 'submit-rejected' | 'unknown';
export function classify(
  baseline: Failure,
  observed: Failure,
  exit: RunResult,
  status: string,
  cancelled = false,
): ExperimentResult {
  if (cancelled || exit.kind === 'signal' || status === 'interrupted') return 'interrupted';
  if (exit.kind !== 'exit' || status === 'missing') return 'unable-to-run';
  if (status === 'passed' && exit.code === 0) return 'passed';
  if (status !== 'failed' || exit.code !== 1 || observed === 'unknown' || baseline === 'unknown')
    return 'inconclusive';
  return observed === baseline ? 'matching-failure' : 'different-failure';
}
type Collection = {
  before?: Before;
  report?: Report;
  key?: string;
  sent: boolean;
  browser?: string;
  submission?: 'ok' | 'rejected';
  bad: boolean;
};
// This private socket implements only the pinned Playwright fixture protocol.
// Neither URLs, headers, browser HTML nor control commands come from the client.
export async function browser(
  c: Context,
  w: Work,
  e: Evidence,
  enrollment: Enrollment,
  view?: 'preview' | 'interact',
) {
  c.check();
  demand(w.mode === 'full' && e.doc.runtime.browser, 'mode');
  await isolated(w, true);
  const dir = mkdtempSync(path(tmpdir(), 'fz-case-'));
  const handle = randomUUID(),
    trace: Collection = { sent: false, bad: false };
  const wire = path(dir, 'local.sock');
  const stop = AbortSignal.any([c.signal, AbortSignal.timeout(90000)]);
  const connections = new Set<Socket>();
  async function dispatch(raw: string) {
    c.check();
    const msg = event.parse(JSON.parse(raw)),
      key = JSON.stringify(msg.key);
    demand(
      msg.key.project === 'chromium' &&
        msg.key.selector === e.approved.selector &&
        msg.key.retry === 0 &&
        msg.key.repeat === 0,
      'provenance',
    );
    if (msg.kind === 'begin') {
      demand(
        !trace.key &&
          msg.browser === e.c.browserVersion &&
          msg.browser.split('.').slice(0, 3).join('.') === e.doc.runtime.browser,
        'provenance',
      );
      trace.key = key;
      trace.browser = msg.browser;
      return handle;
    }
    demand(trace.key === key, 'provenance');
    if (msg.kind === 'report') {
      demand(!trace.report, 'state');
      trace.report = msg;
      return '';
    }
    demand(msg.handle === handle && !trace.before, 'authority');
    if (msg.kind === 'before') {
      trace.before = msg;
      return '';
    }
    demand(!trace.sent, 'state');
    trace.sent = true;
    if (view === 'preview') {
      demand(await probe(w), 'health');
      return '<main>ready</main>';
    }
    demand(w.side === 'temporary', 'authority');
    await isolated(w, true);
    c.check();
    const result = await docker(
      [
        'exec',
        w.app,
        'node',
        '-e',
        "fetch('http://127.0.0.1:3000/submit',{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000)}).then(async r=>{if(r.status===500)process.stdout.write('rejected');else if(r.status===200)process.stdout.write(await r.text())})",
      ],
      undefined,
      9000,
      stop,
    );
    if (result === 'rejected') {
      trace.submission = 'rejected';
      return '<main>rejected</main>';
    }
    demand(/^<main>(pending|confirmed|available [0-9]{1,5})<\/main>$/.test(result), 'smoke');
    trace.submission = 'ok';
    return result;
  }
  let chain = Promise.resolve();
  const server = createServer((socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(30000, () => socket.destroy());
    let line = '',
      done = false;
    socket.on('data', (chunk: Buffer) => {
      if (done) return;
      line += chunk.toString();
      if (line.length > 4096) {
        socket.destroy();
        return;
      }
      if (!line.endsWith('\n')) return;
      done = true;
      chain = chain.then(async () => {
        try {
          socket.end('ok:' + (await dispatch(line)));
        } catch {
          if (trace.submission !== 'rejected') trace.bad = true;
          socket.end('error');
        }
      });
    });
  });
  server.maxConnections = 8;
  try {
    if (view !== 'preview') {
      demand(w.side === 'temporary', 'authority');
      const n = e.approved.definition.schema;
      await docker(['stop', '--time', '2', w.app]);
      await query(
        w.db,
        'BEGIN;GRANT INSERT,UPDATE ON ALL TABLES IN SCHEMA ' +
          n +
          ' TO sample_app;REVOKE ALL ON ' +
          n +
          '.consistency_probe FROM sample_app;ALTER ROLE sample_app SET default_transaction_read_only=off;COMMIT',
      );
      await application(c.s, w, await grant(w), e.doc.outcome.status === 'passed');
      await isolated(w, true);
    }
    server.listen(wire);
    await once(server, 'listening');
    progress.getStore()?.('browser');
    c.check();
    const exit = await child(enrollment, dir, wire, stop, view);
    await chain;
    let status = 'missing',
      reason: Failure = 'unknown';
    if (!trace.bad && trace.sent && trace.before && trace.report) {
      try {
        const result = join(trace.before, trace.report);
        status = result.status;
        if (trace.submission === 'rejected') reason = 'submit-rejected';
        else if (result.assertion === 'mismatch' && trace.submission === 'ok') reason = 'main-text';
        if (view === 'interact' && trace.submission === 'rejected') status = 'missing';
      } catch {
        status = 'unknown';
      }
    }
    const original: Failure = e.doc.outcome.assertion === 'mismatch' ? 'main-text' : 'unknown';
    const classification = classify(original, reason, exit, status, c.signal.aborted);
    return {
      exit,
      status,
      classification,
      signature: { version: 1, test: e.approved.selector, baseline: original, observed: reason },
      browser: trace.browser ?? null,
      view: view ?? 'test',
      source: e.doc.attempt.origin.checkout,
      profile: e.doc.profileDigest,
      build: w.image,
    };
  } finally {
    for (const socket of connections) socket.destroy();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await chain;
    rmSync(dir, { recursive: true, force: true });
  }
}
