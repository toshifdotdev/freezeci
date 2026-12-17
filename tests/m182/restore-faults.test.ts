import * as engine from '../../packages/storage-local/src/restore/execute.ts';
import * as profileSource from '../../packages/storage-local/src/capture/profile.ts';
import * as archiveSource from '../../packages/storage-local/src/capture/archive.ts';
import { trusted, files as appFiles } from '../../packages/storage-local/src/lab/application.ts';
import * as runner from '../../packages/storage-local/src/lab/browser.ts';
import * as database from '../../packages/storage-local/src/restore/database.ts';
import { environments } from '../../packages/storage-local/src/restore/api.ts';
import { connect } from 'node:net';
import { execFileSync } from 'node:child_process';
import { reviewTarget } from '../../packages/storage-local/src/capture/profile.ts';
import * as host from '../../packages/storage-local/src/capture/host.ts';
import { browser } from '../../packages/storage-local/src/lab/browser.ts';
import { type Key } from '../../packages/storage-local/src/capture/join.ts';
import { importRows, rows as readRows } from '../../packages/storage-local/src/restore/database.ts';
import * as postgres from '../../packages/storage-local/src/capture/postgres.ts';
import * as resources from '../../packages/storage-local/src/restore/resources.ts';
import {
  commit,
  hashRows,
  retain,
  openSnapshot,
  auditSnapshots,
  forget,
} from '../../packages/storage-local/src/lab/checkpoints.ts';
import { editRows, reconcileEdit } from '../../packages/storage-local/src/lab/edits.ts';
import {
  investigate,
  reviewStudy,
  resources as listResources,
  snapshots,
} from '../../packages/storage-local/src/lab/operations.ts';
import * as eligibility from '../../packages/storage-local/src/restore/eligibility.ts';

import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Manifest, Study, type BuildRef } from '@freezeci/contracts/v1';
import { sample } from '../fixtures/library-sample.ts';
import { initialize, library } from '../../packages/storage-local/src/index.ts';
import { sha } from '../../packages/storage-local/src/keys.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { verifyCapture } from '../../packages/storage-local/src/evidence.ts';
import { drift } from '../../packages/storage-local/src/catalog.ts';
import { type Session } from '../../packages/storage-local/src/ledger.ts';
import * as processTools from '../../packages/storage-local/src/capture/process.ts';
import * as restore from '../../packages/storage-local/src/restore/types.ts';
import {
  authenticate,
  machine,
  type Evidence,
} from '../../packages/storage-local/src/restore/eligibility.ts';
import { projects } from '../../packages/storage-local/src/restore/profiles.ts';
import { freshWork } from '../../packages/storage-local/src/restore/new.ts';
import { execute } from '../../packages/storage-local/src/restore/execute.ts';
import {
  active,
  reconcile,
  publish,
  residuals,
  verifyLive,
  type Input,
  type Context,
} from '../../packages/storage-local/src/lab/generations.ts';

// Exercise the execution kernel after planning, with a signed test fixture
// and an empty, read-only daemon model. Never approve a fixture through
// restore eligibility or claim that any resource was allocated.
type Harness = { s: Session; e: Evidence; w: restore.Work; build: BuildRef; calls: string[] };
async function scenario(test: (h: Harness) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'fz-execution-'));
  try {
    const o = { home: join(root, 'vault'), provider: 'disposable' as const };
    await initialize(o, async (v) => v.provider === o.provider && v.home === o.home);
    const fixture = sample('execution', 16);
    const manifest = Manifest.parse(JSON.parse(fixture.input.manifest.toString()));
    manifest.attempt.projectId = projects.checkout.definition.projectId;
    fixture.input.manifest = Buffer.from(JSON.stringify(manifest));
    const api = library(o);
    try {
      const plan = await api.plan(fixture.input);
      await api.execute(plan, async (p) => p.digest === plan.digest, fixture.parts);
    } finally {
      api.close();
    }
    const calls: string[] = [],
      unexpected: string[] = [];
    const info = {
      ID: randomUUID(),
      DockerRootDir: root,
      OSType: 'linux',
      Architecture: 'amd64',
      ServerVersion: '28.1.0',
      DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']],
    };
    vi.spyOn(processTools, 'docker').mockImplementation(async (args) => {
      const cmd = args.join(' ');
      calls.push(cmd);
      if (cmd === 'info --format {{json .}}') return JSON.stringify(info);
      if (cmd === 'compose version --short') return '2.29.0';
      if (
        cmd === 'volume ls -q' ||
        cmd === 'image ls -aq --no-trunc' ||
        cmd.startsWith('ps -aq --no-trunc --filter label=io.freezeci.m15.owner=')
      )
        return '';
      unexpected.push(args[0] ?? '');
      throw Error('unexpected command');
    });
    const run = vi.spyOn(processTools, 'run').mockRejectedValue(Error('unexpected process'));
    const inspect = vi.spyOn(processTools, 'inspect').mockRejectedValue(Error('unexpected object'));
    const original = await access(o, true, async (s) => {
      const c = structuredClone(s.state.captures.get(fixture.id)!);
      expect(c.fixture).toBe(true);
      await expect(authenticate(s, c.id, 'full')).rejects.toMatchObject({ issue: 'provenance' });
      const doc = await verifyCapture(s, c);
      const image = 'sha256:' + sha('source');
      const e: Evidence = {
        c,
        doc,
        approved: projects.checkout,
        dump: Buffer.alloc(0),
        archive: undefined,
        db: 'sha256:' + sha('database'),
        image,
        config: image,
        manifest: image,
        layers: [],
        verified: 1,
        decrypt: 1,
      };
      const w = freshWork(
        {
          copy: randomUUID(),
          generation: 1,
          operation: randomUUID(),
          machine: await machine(),
          capture: c.id,
          manifest: c.manifest,
          mode: 'full',
          digest: sha('restore'),
          action: 'restore',
          expires: Date.now() + 300000,
          idleMinutes: 30,
        },
        randomUUID(),
        e,
      );
      const replacement = 'sha256:' + sha('replacement');
      const build: BuildRef = {
        id: randomUUID(),
        capture: c.id,
        source: sha('variant'),
        revision: 'a'.repeat(40),
        recipe: sha('recipe'),
        original: image,
        image: replacement,
        config: replacement,
        manifest: replacement,
        bundle: sha('bundle'),
        layers: [],
      };
      await test({ s, e, w, build, calls });
      return { c, work: structuredClone(s.state.work) };
    });
    expect(unexpected).toEqual([]);
    expect(run.mock.calls.length + inspect.mock.calls.length).toBe(0);
    await access(o, false, async (s) => {
      expect(s.state.captures.get(fixture.id)).toEqual(original.c);
      expect(s.state.work).toEqual(original.work);
      expect((await verifyCapture(s, original.c)).attempt.captureId).toBe(original.c.id);
      expect(drift(s.root, s.state)).toBe('ok');
      expect(s.state.transfers.size).toBe(0);
    });
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}

it('Q6 distinguishes lost receipts from lost replies after a durable write after a failed restoration and never starts a database', async () => {
  for (const cut of ['before', 'after', 'none']) {
    await scenario(async ({ s, e, w, build, calls }) => {
      w.build = build;
      w.image = build.image;
      const save = restore.checkpoint;
      const intents: string[] = [];
      const receipt = vi
        .spyOn(restore, 'checkpoint')
        .mockImplementation((current, copy, intent) => {
          intents.push(intent);
          if (intent === 'receipt' && cut === 'before') throw Error('receipt lost');
          save(current, copy, intent);
          if (intent === 'receipt' && cut === 'after') throw Error('projection reply lost');
        });
      const result = await execute(s, w, e, new AbortController().signal, performance.now());
      receipt.mockRestore();
      expect(intents).toEqual(['approved', 'load-image', 'absent', 'receipt']);
      expect(calls.filter((cmd) => cmd.startsWith('image '))).toEqual(['image ls -aq --no-trunc']);
      expect(result).toMatchObject({
        phase: 'removed',
        ready: false,
        verified: false,
        build: build.id,
        result: cut === 'none' ? 'failed' : 'degraded',
        reason:
          cut === 'none' ? 'image' : cut === 'after' ? 'projection-repair' : 'receipt-recovery',
      });
      expect(result.checks.at(-1)).toMatchObject({
        name: 'archive',
        status: 'failed',
        reason: 'image',
      });
      expect(s.state.work.get(w.copy)).toMatchObject({
        intent: cut === 'before' ? 'absent' : 'receipt',
        result: 'failed',
        reason: 'image',
      });
    });
  }
});
it('Q6 guards promotion, inspection and resume independently when a previously running service disappears', async () => {
  for (const action of ['promote', 'inspect', 'resume'] as const) {
    await scenario(async ({ s, e, w, calls }) => {
      w.action = action;
      w.phase = action === 'resume' ? 'stopped' : 'running';
      w.verified = true;
      w.result = 'complete';
      const result = await execute(s, w, e, new AbortController().signal, performance.now());
      const reason = action === 'resume' ? 'ownership' : 'isolation';
      expect(result).toMatchObject({
        action,
        result: 'failed',
        reason,
        phase: 'attention',
        next: 'review-recovery',
        samplePromoted: false,
        verified: false,
        ready: false,
      });
      expect(s.state.work.get(w.copy)).toMatchObject({
        intent: 'receipt',
        result: 'failed',
        reason,
        promoted: false,
      });
      expect(calls.filter((cmd) => cmd.startsWith('image '))).toHaveLength(
        action === 'resume' ? 1 : 0,
      );
      expect(calls.filter((cmd) => cmd === 'volume ls -q')).toHaveLength(3);
    });
  }
});
it('Q8 preserves a missing archive reason during cancellation and holds cleanup past the recovery deadline', async () => {
  for (const late of [false, true]) {
    await scenario(async ({ s, e, w, calls }) => {
      const abort = new AbortController();
      const save = restore.checkpoint;
      const receipt = vi
        .spyOn(restore, 'checkpoint')
        .mockImplementation((current, copy, intent) => {
          save(current, copy, intent);
          if (intent === 'load-image') abort.abort();
        });
      const now = Date.now();
      const clock = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => (late && abort.signal.aborted ? w.expiry + 120001 : now));
      let answer;
      try {
        answer = await execute(s, w, e, abort.signal, performance.now());
      } finally {
        clock.mockRestore();
        receipt.mockRestore();
      }
      expect(answer).toMatchObject({
        result: 'cancelled',
        reason: 'mode',
        phase: late ? 'attention' : 'removed',
        next: late ? 'review-recovery' : 'none',
        ready: false,
      });
      expect(s.state.work.get(w.copy)).toMatchObject({
        result: 'cancelled',
        intent: 'receipt',
        reason: 'mode',
      });
      expect(calls.filter((cmd) => cmd === 'volume ls -q')).toHaveLength(late ? 0 : 1);
    });
  }
});

function generation(s: Session, w: restore.Work, e: Evidence) {
  const id = randomUUID();
  const c: Context = {
    s,
    id,
    digest: sha(id),
    expires: Date.now() + 300000,
    signal: new AbortController().signal,
    action: { command: 'env duplicate', target: w.copy },
    check: () => {},
  };
  const source: Input = {
    e,
    mode: w.mode,
    dirty: true,
    parent: {
      copy: w.copy,
      generation: w.generation,
      operation: id,
      checkpoint: null,
      revision: 0,
    },
  };
  return { c, source };
}
it('Q6 refuses a successor with crossed ownership or build inputs before creating a candidate and records a failed startup separately', async () => {
  await scenario(async ({ s, e, w, build, calls }) => {
    const { c, source } = generation(s, w, e);
    const original = s.state.hash;
    for (const old of [
      { ...w, machine: sha('foreign') },
      { ...w, mode: 'database-only' as const },
    ]) {
      await expect(publish({ ...c, id: randomUUID() }, source, old)).rejects.toMatchObject({
        issue: 'ownership',
      });
    }
    for (const patch of [{ capture: randomUUID() }, { original: sha('other') }]) {
      await expect(
        publish({ ...c, id: randomUUID() }, { ...source, build: { ...build, ...patch } }),
      ).rejects.toMatchObject({ issue: 'image' });
    }
    await expect(
      publish({ ...c, id: randomUUID() }, { ...source, mode: 'database-only', build }),
    ).rejects.toMatchObject({ issue: 'image' });
    expect(s.state.hash).toBe(original);
    expect(s.state.work.size).toBe(0);
    await expect(publish(c, { ...source, build })).rejects.toMatchObject({ issue: 'startup' });
    expect(s.state.work.has(c.id)).toBe(false);
    expect([...s.state.work.values()]).toMatchObject([
      {
        copy: c.id,
        generation: 1,
        side: 'candidate',
        phase: 'removed',
        result: 'failed',
        reason: 'image',
      },
    ]);
    expect(residuals(s)).toEqual([]);
    expect(calls.filter((v) => v.startsWith('image '))).toHaveLength(1);
  });
});
it('Q6 keeps active and foreign generations out of inactive resource retirement and rejects wrong provenance before inspecting resources', async () => {
  await scenario(async ({ s, e, w, calls }) => {
    const { c } = generation(s, w, e);
    c.action = { command: 'env reconcile', target: w.copy };
    w.phase = 'running';
    w.result = 'complete';
    const slot = randomUUID();
    restore.checkpoint(s, w, 'receipt');
    const original = structuredClone(s.state.work.get(w.copy));
    const start = s.state.hash;
    await expect(reconcile(c)).rejects.toMatchObject({ issue: 'state' });
    await expect(verifyLive({ ...w, manifest: sha('elsewhere') }, e)).rejects.toMatchObject({
      issue: 'provenance',
    });
    await expect(verifyLive({ ...w, profile: sha('elsewhere') }, e)).rejects.toMatchObject({
      issue: 'provenance',
    });
    expect(calls).toHaveLength(1);
    expect(s.state.hash).toBe(start);
    const old = {
      ...w,
      side: 'candidate' as const,
      slot,
      owner: randomUUID(),
      operation: randomUUID(),
      generation: 2,
      phase: 'attention' as const,
    };
    restore.checkpoint(s, old, 'interrupted');
    const checkpoint = s.state.hash;
    const captured = s.state.work.get(slot)!;
    s.state.work.set(slot, { ...captured, owner: w.owner });
    try {
      await expect(reconcile({ ...c, id: randomUUID() })).rejects.toMatchObject({
        issue: 'ownership',
      });
    } finally {
      s.state.work.set(slot, captured);
    }
    expect(s.state.hash).toBe(checkpoint);
    expect(s.state.work.get(w.copy)).toEqual(original);
    expect(calls).toHaveLength(1);
    expect(await reconcile(c)).toEqual({ removed: 1, active: 1 });
    expect(residuals(s, w.copy)).toEqual([]);
    expect(s.state.work.get(w.copy)).toEqual(original);
    expect(s.state.work.get(slot)).toMatchObject({
      phase: 'removed',
      intent: 'discarded',
      owner: old.owner,
      operation: c.id,
    });
  });
});
it('Q4 binds checkpoint content to its owner and active generation and distinguishes absent, damaged and unowned payloads', async () => {
  await scenario(async ({ s, w, build }) => {
    const rows = new Map([['orders', ['synthetic']]]);
    const snapshotId = randomUUID();
    Object.assign(w, {
      facts: hashRows(rows),
      phase: 'running',
      result: 'complete',
      schemaDigest: sha('schema'),
      build,
      image: build.image,
    });
    restore.checkpoint(s, w, 'receipt');
    const before = s.state.hash;
    const attempt = (candidate: restore.Work) =>
      retain(s, candidate, rows, 'review', snapshotId, () => {});
    expect(() => attempt({ ...w, owner: randomUUID() })).toThrow(/^facts$/);
    expect(() => attempt({ ...w, facts: sha('wrong') })).toThrow(/^facts$/);
    const oversized = new Map([['orders', ['a'.repeat(32768)]]]);
    expect(() =>
      retain(s, { ...w, facts: hashRows(oversized) }, oversized, 'large', randomUUID(), () => {}),
    ).toThrow(/^capacity$/);
    expect(s.state.hash).toBe(before);
    const snapshot = attempt(w);
    expect(snapshot.source).toEqual({
      copy: w.copy,
      generation: w.generation,
      revision: 0,
      checkpoint: null,
      operation: snapshotId,
    });
    expect(snapshot.build).toEqual(build);
    expect(openSnapshot(s, snapshotId).rows).toEqual(rows);
    const after = s.state.hash;
    const good = { stored: 1, invalid: 0, missing: 0, unowned: 0, healthy: true };
    expect(auditSnapshots(s)).toEqual(good);
    for (const patch of [
      { source: { ...snapshot.source, generation: 2 } },
      { library: randomUUID() },
      { facts: sha('other') },
    ]) {
      s.state.snapshots.set(snapshotId, { ...snapshot, ...patch });
      try {
        expect(() => openSnapshot(s, snapshotId)).toThrow(/^authority$/);
        expect(auditSnapshots(s)).toEqual({ ...good, healthy: false, invalid: 1 });
      } finally {
        s.state.snapshots.set(snapshotId, snapshot);
      }
    }
    const original = s.state.captures.get(w.capture)!;
    s.state.captures.set(w.capture, { ...original, manifest: sha('changed') });
    try {
      expect(() => openSnapshot(s, snapshotId)).toThrow(/^authority$/);
    } finally {
      s.state.captures.set(w.capture, original);
    }
    s.state.dead.add(w.capture);
    try {
      expect(() => openSnapshot(s, snapshotId)).toThrow(/^authority$/);
    } finally {
      s.state.dead.delete(w.capture);
    }
    for (const fault of ['missing', 'swapped', 'unowned', 'missing-table']) {
      s.db.exec('BEGIN IMMEDIATE');
      try {
        if (fault === 'swapped')
          s.db
            .prepare('UPDATE checkpoints SET payload=zeroblob(?) WHERE id=?')
            .run(snapshot.bytes, snapshotId);
        if (fault === 'missing') s.db.prepare('DELETE FROM checkpoints WHERE id=?').run(snapshotId);
        if (fault === 'unowned')
          s.db.prepare('INSERT INTO checkpoints VALUES(?,?)').run(randomUUID(), Buffer.alloc(1));
        if (fault === 'missing-table') s.db.exec('DROP TABLE checkpoints');
        const damaged = fault === 'swapped',
          foreign = fault === 'unowned';
        expect(auditSnapshots(s)).toEqual({
          stored: foreign ? 2 : damaged ? 1 : 0,
          invalid: Number(damaged),
          missing: Number(!damaged && !foreign),
          unowned: Number(foreign),
          healthy: false,
        });
        if (damaged || fault === 'missing')
          expect(() => openSnapshot(s, snapshotId)).toThrow(/^receipt$/);
      } finally {
        s.db.exec('ROLLBACK');
      }
      expect(s.state.hash).toBe(after);
      expect(openSnapshot(s, snapshotId).rows).toEqual(rows);
      expect(auditSnapshots(s)).toEqual(good);
    }
    forget(s, snapshotId);
    expect(auditSnapshots(s)).toEqual({ ...good, stored: 0 });
  });
});

// Model only database and isolation replies. The pending record, SQL,
// correlation checks, evidence, rereads and reconciliation are real.
function transaction({ s, e, w }: Harness) {
  const { c } = generation(s, w, e),
    abort = new AbortController();
  c.signal = abort.signal;
  const edit = { kind: 'update', before: 5, after: 6 } as const;
  c.action = { command: 'db edit', target: w.copy, edit };
  const approved = Date.now();
  c.editDecision = { approved, monotonic: performance.now(), deadline: approved + 60000 };
  const window = 'open:' + approved + ':' + (approved + 60000);
  const key = 'purchase-' + randomUUID();
  const rows = new Map([
    ['orders', [key + '\tpending\t5']],
    ['payments', []],
    ['deliveries', []],
    ['consistency_probe', ['1']],
  ]);
  const next = structuredClone(rows);
  next.set('orders', [key + '\tpending\t6']);
  const before = hashRows(rows),
    after = hashRows(next);
  Object.assign(w, {
    phase: 'running',
    result: 'complete',
    facts: before,
    schemaDigest: sha('shape'),
    db: sha('db'),
    verified: true,
    verifiedAt: Date.now(),
    promoted: true,
  });
  restore.checkpoint(s, w, 'receipt');
  const model = {
    control: 'absent',
    verdict: 'committed',
    observed: next,
    shape: 'shape',
    interruptSetup: false,
    cancel: false,
  };
  const writes: string[] = [],
    reads: string[] = [],
    unexpected: string[] = [],
    fences: string[] = [];
  vi.spyOn(resources, 'isolated').mockResolvedValue(undefined);
  vi.spyOn(resources, 'disk').mockResolvedValue(123);
  vi.spyOn(postgres, 'query').mockImplementation(async (db, sql, role, signal) => {
    if (db !== w.db) unexpected.push('db');
    if (sql.startsWith('SELECT CASE WHEN to_regnamespace')) return model.control;
    if (sql.startsWith('BEGIN;SET LOCAL lock_timeout=2000;CREATE SCHEMA')) {
      if (!sql.includes("VALUES ('" + c.id + "','" + c.digest + "',1,'" + window + "');COMMIT"))
        unexpected.push('ticket');
      if (model.interruptSetup) throw Error('setup interrupted');
      model.control = 'trusted';
      return '';
    }
    if (sql.startsWith('BEGIN; SET LOCAL statement_timeout=4000')) {
      if (role !== 'postgres' || signal !== abort.signal) unexpected.push('caller');
      writes.push(sql);
      if (model.cancel) abort.abort();
      throw Error('lost reply');
    }
    if (sql.startsWith('select count(*)=4')) return 't';
    if (sql.startsWith('SET search_path TO sales,pg_catalog;select jsonb_build_object'))
      return model.shape;
    if (sql.startsWith('BEGIN;SET LOCAL lock_timeout=4000;UPDATE fz_control.edits')) {
      fences.push(sql);
      return model.verdict;
    }
    if (
      sql.startsWith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;') &&
      role === 'sample_reader'
    ) {
      const [marker, status, amount] = model.observed.get('orders')![0]!.split('\t');
      return JSON.stringify([
        [{ marker, status, amount_cents: Number(amount) }],
        [],
        [],
        [{ id: 1 }],
      ]);
    }
    for (const [name, values] of model.observed) {
      if (sql === 'COPY sales.' + name + ' TO STDOUT' && role === 'sample_reader') {
        reads.push(name);
        return values.join('\n');
      }
    }
    unexpected.push('statement');
    throw Error('unmodeled query');
  });
  const ticket = "id='" + c.id + "' AND plan='" + c.digest + "' AND revision=1";
  const start = () => editRows(c, w, e.approved, rows, edit);
  function recover(candidate = w) {
    const { c: review } = generation(s, w, e);
    review.action = { command: 'db reconcile', target: w.copy };
    return reconcileEdit(review, candidate, e.approved);
  }
  return {
    model,
    writes,
    reads,
    unexpected,
    fences,
    start,
    recover,
    rows,
    before,
    after,
    next,
    key,
    ticket,
    window,
    decision: c.editDecision,
    id: c.id,
  };
}

it('Q6 settles a lost write reply by ticket and observed facts, including cancelled and never armed transactions', async () => {
  for (const fault of ['reply', 'rollback', 'cancel', 'setup']) {
    await scenario(async (h) => {
      const {
        start,
        recover,
        model,
        id,
        writes,
        reads,
        unexpected,
        fences,
        rows,
        before,
        after,
        ticket,
        window,
        key,
      } = transaction(h);
      const committed = fault === 'reply',
        setup = fault === 'setup';
      if (!committed) {
        model.verdict = 'rolled-back';
        model.observed = rows;
      }
      model.interruptSetup = setup;
      model.cancel = fault === 'cancel';
      if (committed)
        expect(await start()).toEqual({
          mutation: id,
          revision: 1,
          outcome: 'committed',
          verified: false,
          affected: 1,
        });
      else
        await expect(start()).rejects.toMatchObject({
          issue: model.cancel ? 'cancelled' : 'rollback',
        });
      const outcome = committed ? 'committed' : 'rolled-back';
      const recorded = h.s.state.work.get(h.w.copy)!;
      expect(recorded).toMatchObject({
        verified: false,
        verifiedAt: null,
        promoted: false,
        dirty: true,
        diskBytes: 123,
        facts: committed ? after : before,
        intent: 'mutation-' + outcome,
        revision: 1,
        edits: [{ id, revision: 1, kind: 'update', outcome }],
      });
      expect(recorded.pending).toBeUndefined();
      await expect(recover()).rejects.toMatchObject({ issue: 'state' });
      expect(writes).toHaveLength(Number(!setup));
      expect(fences).toHaveLength(Number(!setup));
      if (!setup) {
        expect(writes[0]).toContain(ticket + " AND status='" + window + "' FOR UPDATE");
        const sql = writes[0]!;
        const lock = sql.indexOf('LOCK TABLE sales.orders IN EXCLUSIVE MODE');
        expect(lock).toBeGreaterThan(sql.indexOf('FOR UPDATE'));
        expect(sql.indexOf('clock_timestamp()')).toBeGreaterThan(lock);
        expect(sql.indexOf('WITH changed')).toBeGreaterThan(sql.indexOf('clock_timestamp()'));
        expect(sql.lastIndexOf('clock_timestamp()')).toBeGreaterThan(
          sql.indexOf("SET status='committed'"),
        );
        expect(sql.lastIndexOf('clock_timestamp()')).toBeLessThan(sql.indexOf('COMMIT'));
        expect(writes[0]).toContain(
          "UPDATE sales.orders SET amount_cents=6 WHERE marker='" +
            key +
            "' AND amount_cents=5 RETURNING 1",
        );
        expect(writes[0]).toContain(
          "UPDATE fz_control.edits SET status='committed' WHERE " + ticket + ';',
        );
        expect(fences[0]).toContain(ticket + ' RETURNING status');
      }
      expect(reads).toEqual([...rows.keys()]);
      expect(unexpected).toEqual([]);
    });
  }
});
it('Q6 keeps an armed edit pending across uncertain replies, invalid tickets and schema or facts drift without replaying SQL', async () => {
  await scenario(async (h) => {
    const { s, w } = h;
    const {
      model,
      start,
      recover,
      rows,
      next,
      before,
      after,
      id,
      unexpected,
      writes,
      fences,
      reads,
    } = transaction(h);
    const head = s.state.hash;
    model.control = 'blocked';
    await expect(start()).rejects.toMatchObject({ issue: 'permissions' });
    expect(s.state.hash).toBe(head);
    model.control = 'absent';
    model.verdict = 'open';
    await expect(start()).rejects.toMatchObject({ issue: 'receipt' });
    const armed = structuredClone(s.state.work.get(w.copy)!);
    expect(armed).toMatchObject({
      pending: { id, revision: 1, before, after, armed: true },
      intent: 'mutation-armed',
      facts: before,
      verified: false,
    });
    const mark = s.state.hash;
    model.shape = 'drift';
    await expect(recover()).rejects.toMatchObject({ issue: 'schema' });
    model.shape = 'shape';
    model.control = 'absent';
    await expect(recover()).rejects.toMatchObject({ issue: 'receipt' });
    model.control = 'trusted';
    for (const patch of [
      { id: 'invalid' },
      { digest: 'invalid' },
      { revision: 1.5 },
      { revision: 2 },
    ]) {
      await expect(
        recover({ ...armed, pending: { ...armed.pending!, ...patch } }),
      ).rejects.toMatchObject({ issue: 'receipt' });
    }
    expect(fences).toHaveLength(1);
    expect(reads).toEqual([]);
    model.verdict = 'committed';
    model.observed = rows;
    await expect(recover()).rejects.toMatchObject({ issue: 'facts' });
    expect(s.state.hash).toBe(mark);
    expect(s.state.work.get(w.copy)).toEqual(armed);
    model.observed = next;
    expect(await recover()).toMatchObject({
      mutation: id,
      revision: 1,
      outcome: 'committed',
      affected: 1,
    });
    expect(s.state.work.get(w.copy)?.pending).toBeUndefined();
    expect(s.state.work.get(w.copy)?.facts).toBe(after);
    expect(fences).toHaveLength(3);
    expect(writes).toHaveLength(1);
    expect(unexpected).toEqual([]);
  });
});

// A generated fixture is ineligible. Model only the post-admission
// environment for the following study and provenance checks.
function study(h: Harness) {
  const { s, w, e } = h;
  const tx = transaction(h);
  tx.model.observed = tx.rows;
  vi.spyOn(resources, 'probe').mockResolvedValue(true);
  vi.spyOn(eligibility, 'preflight').mockImplementation(async (session, capture, mode, peak) => {
    if (session !== s || capture !== w.capture || mode !== 'full' || peak !== 0)
      throw Error('scope');
    return e;
  });
  const issue = async (action: Study) => {
    const { c } = generation(s, w, e);
    c.action = Study.parse(action);
    const plan = reviewStudy(s, c.action, c.id);
    expect(plan.project).toBe(projects.checkout.definition.projectId);
    const answer = await investigate(c);
    expect(answer.target).toBe(action.target);
    if (answer.issue === 'state' || answer.issue === 'provenance')
      expect(answer.payload).toEqual({});
    return { ...answer, id: c.id, plan };
  };
  return { ...tx, issue };
}
it('Q6 keeps competing findings bound to actual experiments on one copy and compares only recorded test runs', async () => {
  await scenario(async (h) => {
    const { s, e, w } = h;
    const { issue, writes, unexpected } = study(h);
    const target = w.copy;
    const note = (copy: string, view: string) => {
      const id = randomUUID();
      commit(s, {
        type: 'note',
        note: {
          kind: 'experiment',
          id,
          copy,
          generation: 1,
          revision: 0,
          capture: w.capture,
          at: Date.now(),
          fields: { view, classification: 'inconclusive' },
        },
      });
      return id;
    };
    const experiment = note(target, 'test'),
      alternative = note(target, 'interact'),
      foreign = note(randomUUID(), 'test');
    const command = {
      target,
      command: 'finding record',
      observation: 'timeout',
      hypothesis: 'delay',
      experiment,
      counterevidence: alternative,
      review: 'inconclusive',
    } as const;
    const original = s.state.hash;
    for (const run of [randomUUID(), alternative, foreign]) {
      expect(await issue({ target, command: 'rerun compare', run })).toMatchObject({
        issue: 'state',
        payload: {},
      });
    }
    for (const patch of [
      { experiment: randomUUID() },
      { experiment: foreign },
      { counterevidence: experiment },
      { counterevidence: randomUUID() },
      { counterevidence: foreign },
    ]) {
      expect(await issue({ ...command, ...patch })).toMatchObject({ issue: 'state', payload: {} });
    }
    expect(s.state.hash).toBe(original);
    expect(await issue({ target, command: 'rerun compare', run: experiment })).toMatchObject({
      issue: null,
      payload: {
        observed: { view: 'test', classification: 'inconclusive' },
        baseline: e.doc.outcome,
        original: w.capture,
        generation: 1,
        revision: 0,
      },
    });
    const finding = await issue(command);
    expect(finding).toMatchObject({
      issue: null,
      payload: { kind: 'finding', copy: target, fields: command, revision: 0 },
    });
    const mark = s.state.hash;
    expect(await issue({ ...command, counterevidence: finding.id })).toMatchObject({
      issue: 'state',
      payload: {},
    });
    expect(await issue({ command: 'finding list', target })).toMatchObject({
      issue: null,
      payload: { findings: [finding.payload] },
    });
    expect(s.state.hash).toBe(mark);
    expect(writes).toEqual([]);
    expect(unexpected).toEqual([]);
  });
});

it('rejects expired or inconsistent edit decisions before arming a database ticket', async () => {
  for (const fault of ['deadline', 'clock', 'monotonic']) {
    await scenario(async (h) => {
      const { decision, writes, start } = transaction(h);
      if (fault === 'deadline') decision.deadline = decision.approved;
      if (fault === 'clock') decision.approved = Date.now() + 60000;
      if (fault === 'monotonic') decision.monotonic -= 65000;
      await expect(start()).rejects.toMatchObject({ issue: 'expiry' });
      expect(writes).toEqual([]);
      expect(h.w.pending).toBeUndefined();
    });
  }
});
it('Q6 shows missing replacement images and refuses incompatible snapshot provenance before allocating a working copy', async () => {
  await scenario(async (h) => {
    const { s, build, w } = h;
    const { rows, issue, unexpected } = study(h);
    const snap = (change: Partial<restore.Work>) =>
      retain(s, { ...w, ...change }, rows, 'example', randomUUID(), () => {}).id;
    const base = snap({});
    const target = snap({ build, image: build.image });
    const other = snap({ profile: sha('other') });
    const crossed = snap({ image: sha('other') });
    expect(snapshots(s)[2]).toMatchObject({ id: target, build: build.id });
    const mark = s.state.hash;
    expect(await issue({ command: 'checkpoint verify', target })).toMatchObject({
      issue: null,
      payload: { verified: true, application: 'missing-replacement', build: build.id },
    });
    expect(await issue({ command: 'checkpoint compare', target, other: base })).toMatchObject({
      issue: null,
      payload: {
        alignment: 'stable-keys',
        tables: [
          { table: 'orders', changes: [] },
          { table: 'payments', changes: [] },
          { table: 'deliveries', changes: [] },
        ],
      },
    });
    expect(await issue({ command: 'checkpoint compare', target, other })).toMatchObject({
      issue: null,
      payload: { alignment: 'Independent snapshots. No shared capture and schema.', tables: null },
    });
    for (const id of [other, crossed])
      expect(await issue({ command: 'checkpoint restore', target: id })).toMatchObject({
        issue: 'provenance',
        payload: {},
      });
    expect(s.state.hash).toBe(mark);
    expect(s.state.work.size).toBe(1);
    expect(auditSnapshots(s)).toMatchObject({ stored: 4, healthy: true });
    expect(unexpected).toEqual([]);
  });
});
it('Q8 keeps a reviewed pending edit recoverable and reports the old ticket until new facts match', async () => {
  await scenario(async (h) => {
    const { s, w } = h;
    const { model, start, issue, next, id, writes, unexpected } = study(h);
    const target = w.copy;
    await expect(start()).rejects.toMatchObject({ issue: 'facts' });
    const mark = s.state.hash;
    expect(listResources(s)).toMatchObject([{ copy: target, revision: 1, next: 'db reconcile' }]);
    expect(await issue({ command: 'db reconcile', target })).toMatchObject({
      issue: 'receipt-recovery',
      payload: {
        recovery: 'db reconcile',
        residuals: [],
        active: { pendingEdit: id, revision: 1 },
      },
    });
    expect(s.state.hash).toBe(mark);
    model.observed = next;
    expect(await issue({ command: 'db reconcile', target })).toMatchObject({
      issue: null,
      payload: { outcome: 'committed', mutation: id, revision: 1, affected: 1 },
    });
    expect(await issue({ command: 'db history', target })).toMatchObject({
      issue: null,
      payload: { edits: [{ id, kind: 'update', outcome: 'committed' }], pending: null },
    });
    expect(listResources(s)).toMatchObject([{ copy: target, revision: 1, next: 'env inspect' }]);
    expect(writes).toHaveLength(1);
    expect(unexpected).toEqual([]);
  });
});

it('Q6 blocks excessive rows, missing sentinels and mismatched checkout or reservation facts before an import', () => {
  const marker = 'purchase-' + randomUUID(),
    ref = 'hold_' + randomUUID().replaceAll('-', '');
  for (const p of Object.values(projects)) {
    const prefix = p.definition.schema;
    const data: Record<string, string> =
      prefix === 'sales'
        ? {
            orders: marker + '\tpending\t2400',
            payments: marker + '\tsucceeded\tevent184',
            deliveries: marker + '\t1\n' + marker + '\t2',
            consistency_probe: '1',
          }
        : {
            inventory: '77\t8',
            reservations: ref + '\t77\t2\theld',
            adjustments: '1007\t' + ref + '\t-2',
            consistency_probe: '1',
          };
    const columns: Record<string, string> = { ...p.columns, consistency_probe: 'id' };
    const dump = (items: Record<string, string>) =>
      Object.entries(items)
        .map(
          ([name, lines]) =>
            'COPY ' +
            prefix +
            '.' +
            name +
            ' (' +
            columns[name] +
            ') FROM stdin;\n' +
            (lines ? lines + '\n' : '') +
            '\\.',
        )
        .join('\n');
    const parse = (v: Record<string, string>) => readRows(p, dump(v), false);
    const good = parse(data);
    expect([...good.keys()]).toEqual(Object.keys(data));
    for (const field of Object.keys(data)) {
      for (const value of ['', data[field] + 'x', 'a\nb\nc\nd\ne', 'bad value']) {
        expect(() => parse({ ...data, [field]: value })).toThrow(/^facts$/);
      }
    }
    const omitted = { ...data };
    delete omitted.consistency_probe;
    expect(() => parse(omitted)).toThrow(/^facts$/);
    expect(() => readRows(p, dump(data) + '\n' + dump(data), false)).toThrow(/^inventory$/);
    expect(parse(data)).toEqual(good);
  }
});
it('Q8 reports interrupted import only after login revocation, session termination and a zero row witness', async () => {
  await scenario(async ({ s, w, e }) => {
    const head = s.state.hash;
    const rows = new Map([
      ['orders', []],
      ['payments', []],
      ['deliveries', []],
      ['consistency_probe', ['1']],
    ]);
    w.db = sha('import');
    for (const fault of ['cancelled', 'import', 'session', 'rows']) {
      const signal = new AbortController();
      const calls: string[] = [];
      const query = vi.spyOn(postgres, 'query').mockImplementation(async (db, sql, role, stop) => {
        if (db !== w.db) throw Error('scope');
        calls.push(sql);
        if (sql.startsWith('BEGIN;SET LOCAL statement_timeout=5000;')) {
          if (fault === 'cancelled') signal.abort();
          throw Error('acknowledgement lost');
        }
        if (role !== undefined || stop !== undefined) throw Error('cleanup role');
        if (sql.startsWith('select count(*) from pg_stat_activity'))
          return fault === 'session' ? '1' : '0';
        if (sql.startsWith('select (select count(*)')) return fault === 'rows' ? '1' : '0';
        return '';
      });
      try {
        await expect(importRows(w, e.approved, rows, signal.signal)).rejects.toMatchObject({
          issue: fault === 'session' || fault === 'rows' ? 'rollback' : fault,
        });
        expect(query.mock.calls[0]?.[2]).toBe('sample_import');
        expect(query.mock.calls[0]?.[3]).toBe(signal.signal);
        expect(calls).toEqual([
          'BEGIN;SET LOCAL statement_timeout=5000;\nCOPY sales.consistency_probe (id) FROM STDIN;\n1\n\\.\nCOMMIT',
          'ALTER ROLE sample_import NOLOGIN',
          "select pg_terminate_backend(pid,2500) from pg_stat_activity where usename='sample_import'",
          "select count(*) from pg_stat_activity where usename='sample_import'",
          ...(fault === 'session'
            ? []
            : [
                'select ' +
                  [...rows.keys()].map((k) => '(select count(*) from sales.' + k + ')').join('+'),
              ]),
        ]);
      } finally {
        query.mockRestore();
      }
      expect(s.state.hash).toBe(head);
      expect(s.state.work.size).toBe(0);
    }
  });
});
it('Q6 requires ordered original checks and rejects database-only or already promoted work after revalidation', async () => {
  for (const fault of ['receipt', 'database', 'duplicate']) {
    await scenario(async (h) => {
      const { w, s, e } = h;
      if (fault === 'database') {
        w.mode = 'database-only';
        w.image = '';
      }
      const { unexpected, writes } = study(h);
      w.action = 'promote';
      w.promoted = fault === 'duplicate';
      if (fault !== 'receipt')
        w.originalChecks = restore.order.map((name) => ({
          name,
          status:
            w.mode === 'database-only' && ['application', 'smoke'].includes(name)
              ? 'skipped'
              : 'pass',
          ms: 0,
          reason: null,
        }));
      const result = await execute(s, w, e, new AbortController().signal, performance.now());
      const reason = fault === 'receipt' ? 'receipt' : 'authority';
      expect(result).toMatchObject({
        result: 'failed',
        reason,
        phase: 'attention',
        verified: false,
        samplePromoted: false,
      });
      expect(result.checks.map((v) => [v.name, v.status])).toEqual(
        ['isolation', 'read-only-state', 'readiness', 'original-again'].map((name) => [
          name,
          'pass',
        ]),
      );
      expect(result.limitations.includes('image-omitted')).toBe(fault === 'database');
      expect(s.state.work.get(w.copy)).toMatchObject({
        intent: 'receipt',
        result: 'failed',
        reason,
        verified: false,
        promoted: false,
      });
      expect(writes).toEqual([]);
      expect(unexpected).toEqual([]);
    });
  }
});

// Use the actual bounded local socket protocol. Only the Playwright peer and
// provider responses are modeled. Never invoke a real browser or application.
function requestFrame(wire: string, body: object) {
  return new Promise<string>((resolve, reject) => {
    const peer = connect(wire);
    let value = '';
    peer.setTimeout(2000, () => peer.destroy(Error('read timeout')));
    peer.once('error', reject);
    peer.once('connect', () => peer.write(JSON.stringify(body) + '\n'));
    peer.on('data', (chunk: Buffer) => {
      value += chunk.toString();
      if (value.length > 128) peer.destroy(Error('response too large'));
    });
    peer.once('end', () => {
      peer.destroy();
      resolve(value);
    });
    peer.once('close', () => reject(Error('closed before response')));
  });
}
async function enrollment() {
  return reviewTarget({
    project: 'checkout',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    mode: 'local',
    shard: 'study',
    retries: 0,
  });
}
it('Q4 confines preview to a single ready check and refuses crossed attempts, duplicate replies and unsigned handles', async () => {
  const subject = await enrollment();
  await scenario(async ({ s, w, e, calls }) => {
    const { c } = generation(s, w, e);
    c.action = { command: 'app preview', target: w.copy, browser: 'chromium' };
    const version = e.doc.runtime.browser + '.1';
    const local = { ...e, c: { ...e.c, browserVersion: version } };
    const isolate = vi.spyOn(resources, 'isolated').mockResolvedValue(undefined);
    const ready = vi.spyOn(resources, 'probe').mockResolvedValue(true);
    const peer = vi.spyOn(host, 'child').mockRejectedValue(Error('unexpected browser child'));
    const head = s.state.hash;
    for (const fault of [
      'ok',
      'version',
      'retry',
      'project',
      'selector',
      'repeat',
      'begin',
      'handle',
      'key',
      'submit',
      'before',
      'report',
      'join',
      'health',
    ]) {
      const key = {
        project: 'chromium',
        testId: randomUUID(),
        selector: e.approved.selector,
        retry: 0,
        repeat: 0,
        worker: 0,
      } satisfies Key;
      const early = ['version', 'retry', 'project', 'selector', 'repeat'].includes(fault);
      ready.mockClear().mockResolvedValue(fault !== 'health');
      const paths: string[] = [];
      peer.mockImplementationOnce(async (enrolled, dir, wire, _signal, view) => {
        expect(enrolled === subject && view === 'preview').toBe(true);
        paths.push(dir, wire);
        const ask = (body: object) => requestFrame(wire, body);
        const start = { kind: 'begin', key, browser: version };
        const crossed = { ...key, testId: randomUUID() };
        const fields: Record<string, Partial<Key>> = {
          retry: { retry: 1 },
          project: { project: 'other' },
          selector: { selector: 'different' },
          repeat: { repeat: 1 },
        };
        const reply = await ask({
          ...start,
          browser: fault === 'version' ? '9.9.9.9' : version,
          key: { ...key, ...fields[fault] },
        });
        if (early) {
          expect(reply).toBe('error');
          return host.childResult(1, null);
        }
        expect(reply).toMatch(/^ok:[a-f0-9-]{36}$/);
        const handle = reply.slice(3),
          submit = { kind: 'submit', key, handle };
        if (fault === 'begin') expect(await ask(start)).toBe('error');
        if (fault === 'handle')
          expect(await ask({ ...submit, handle: randomUUID() })).toBe('error');
        if (fault === 'key') expect(await ask({ ...submit, key: crossed })).toBe('error');
        expect(await ask(submit)).toBe(fault === 'health' ? 'error' : 'ok:<main>ready</main>');
        if (fault === 'submit') expect(await ask(submit)).toBe('error');
        const before = {
          kind: 'before',
          key,
          handle,
          status: 'passed',
          expected: 'passed',
          remaining: 0,
          manual: false,
        };
        const report = {
          kind: 'report',
          key,
          status: fault === 'join' ? 'failed' : 'passed',
          expected: 'passed',
          attachment: 'excluded',
        };
        expect(await ask(before)).toBe('ok:');
        if (fault === 'before') expect(await ask(before)).toBe('error');
        expect(await ask(report)).toBe('ok:');
        if (fault === 'report') expect(await ask(report)).toBe('error');
        return host.childResult(0, null);
      });
      const observed = await browser(c, w, local, subject, 'preview');
      const status = fault === 'ok' ? 'passed' : fault === 'join' ? 'unknown' : 'missing';
      const classification =
        fault === 'ok' ? 'passed' : fault === 'join' ? 'inconclusive' : 'unable-to-run';
      expect(observed, fault).toMatchObject({
        status,
        classification,
        view: 'preview',
        browser: early ? null : version,
        signature: { observed: 'unknown' },
      });
      expect(paths).toHaveLength(2);
      expect(paths.some((v) => existsSync(v))).toBe(false);
      expect(ready.mock.calls.length).toBe(Number(!early));
    }
    const count = peer.mock.calls.length;
    await expect(browser(c, w, local, subject, 'interact')).rejects.toMatchObject({
      issue: 'authority',
    });
    await expect(
      browser(c, { ...w, mode: 'database-only' }, local, subject, 'preview'),
    ).rejects.toMatchObject({ issue: 'mode' });
    expect(peer.mock.calls.length).toBe(count);
    expect(isolate.mock.calls.length).toBe(count + 1);
    expect(calls).toHaveLength(1);
    expect(s.state.hash).toBe(head);
  });
}, 20000);

it('Q7 distinguishes rejected submissions, duplicate traffic and malformed responses on temporary copies only', async () => {
  const subject = await enrollment();
  await scenario(async ({ s, w, e, calls }) => {
    const version = e.doc.runtime.browser + '.1';
    const local = { ...e, c: { ...e.c, browserVersion: version } };
    const copy = {
      ...w,
      side: 'temporary' as const,
      slot: randomUUID(),
      db: sha('db'),
      app: sha('app'),
    };
    const { c } = generation(s, w, e);
    const head = s.state.hash;
    const isolate = vi.spyOn(resources, 'isolated').mockResolvedValue(undefined);
    const apply = vi.spyOn(resources, 'application').mockResolvedValue(undefined);
    const query = vi.spyOn(postgres, 'query').mockResolvedValue('');
    const child = vi.spyOn(host, 'child').mockRejectedValue(Error('unexpected browser child'));
    const run = vi.mocked(processTools.docker);
    for (const fault of [
      'ok',
      'text',
      'rejected',
      'interactive',
      'invalid',
      'duplicate',
      'interrupted',
    ]) {
      const interactive = fault === 'interactive';
      const rejected = interactive || fault === 'rejected';
      c.action = interactive
        ? { command: 'app interact', target: w.copy, browser: 'chromium' }
        : { command: 'rerun', target: w.copy, browser: 'chromium', from: 'clean' };
      query.mockClear();
      run.mockClear();
      apply.mockClear();
      isolate.mockClear();
      const answer = rejected
        ? 'rejected'
        : fault === 'invalid'
          ? '<invalid>'
          : fault === 'ok'
            ? '<main>confirmed</main>'
            : '<main>pending</main>';
      run.mockResolvedValueOnce('').mockResolvedValueOnce(answer);
      let path = '';
      child.mockImplementationOnce(async (_enrolled, dir, wire) => {
        path = dir;
        const ask = (body: object) => requestFrame(wire, body);
        const key = {
          testId: randomUUID(),
          selector: e.approved.selector,
          project: 'chromium',
          repeat: 0,
          retry: 0,
          worker: 0,
        } satisfies Key;
        const begin = await ask({ kind: 'begin', key, browser: version });
        expect(begin).toMatch(/^ok:[a-f0-9-]{36}$/);
        const handle = begin.slice(3);
        const submit = { kind: 'submit', key, handle };
        expect(await ask(submit)).toBe(
          rejected ? 'ok:<main>rejected</main>' : fault === 'invalid' ? 'error' : 'ok:' + answer,
        );
        if (fault === 'duplicate') expect(await ask(submit)).toBe('error');
        const status =
          fault === 'interrupted'
            ? 'interrupted'
            : fault === 'ok' || interactive
              ? 'passed'
              : 'failed';
        const fields = { key, status, expected: 'passed' };
        expect(await ask({ ...fields, kind: 'before', handle, remaining: 0, manual: false })).toBe(
          'ok:',
        );
        expect(
          await ask({
            ...fields,
            kind: 'report',
            attachment: 'excluded',
            check: status === 'failed' ? 'main-text' : 'unknown',
          }),
        ).toBe('ok:');
        return host.childResult(status === 'passed' ? 0 : 1, null);
      });
      const result = await browser(c, copy, local, subject, interactive ? 'interact' : undefined);
      const classification =
        fault === 'ok'
          ? 'passed'
          : fault === 'text'
            ? 'matching-failure'
            : fault === 'rejected'
              ? 'different-failure'
              : fault === 'interrupted'
                ? 'interrupted'
                : 'unable-to-run';
      expect(result.classification, fault).toBe(classification);
      expect(result.signature.observed).toBe(
        rejected ? 'submit-rejected' : fault === 'text' ? 'main-text' : 'unknown',
      );
      expect(result.view).toBe(interactive ? 'interact' : 'test');
      expect(path).toBeTruthy();
      expect(existsSync(path)).toBe(false);
      expect(isolate.mock.calls.length).toBe(3);
      expect(query.mock.calls.length).toBe(2);
      expect(
        query.mock.calls[0]![1].includes('REVOKE ALL ON sales.consistency_probe FROM sample_app'),
      ).toBe(true);
      expect(apply.mock.calls.length).toBe(1);
      expect(run.mock.calls.length).toBe(2);
      expect(run.mock.calls[0]![0]).toEqual(['stop', '--time', '2', copy.app]);
      expect(run.mock.calls[1]![0].slice(0, 4)).toEqual(['exec', copy.app, 'node', '-e']);
      expect(run.mock.calls[1]![0][4]).toContain(
        "fetch('http://127.0.0.1:3000/submit',{method:'POST'",
      );
      expect(s.state.hash).toBe(head);
    }
    expect(calls).toHaveLength(1);
  });
}, 20000);
it('discloses inherited changes before removing a copy at revision zero', async () => {
  await scenario(async ({ s, w }) => {
    Object.assign(w, { phase: 'running', result: 'complete', revision: 0, dirty: true });
    restore.checkpoint(s, w, 'receipt');
    const api = environments({ home: s.root, provider: 'disposable' });
    try {
      expect(
        await api.preview({ action: 'remove', copy: w.copy, generation: w.generation }),
      ).toMatchObject({ result: 'preview', plan: { dirty: true } });
    } finally {
      api.close();
    }
  });
});
it('Q5 binds promotion to the failed full sample and displays an omitted image only on a database-only preview', async () => {
  await scenario(async ({ s, e, w, calls }) => {
    Object.assign(w, { phase: 'running', result: 'complete', verified: true });
    restore.checkpoint(s, w, 'receipt');
    const api = environments({ home: s.root, provider: 'disposable' });
    const saved = s.state.hash;
    const promote = { action: 'promote', copy: w.copy, generation: w.generation } as const;
    const stop = vi.fn(async () => false);
    try {
      expect(await api.preview(promote)).toMatchObject({ result: 'blocked', reason: 'provenance' });
      // Synthetic post-preflight projections, never eligible fixture originals.
      const inspect = vi.spyOn(eligibility, 'preflight');
      for (const fault of ['partial', 'passing', 'ok']) {
        const model = structuredClone(e);
        if (fault === 'partial') model.doc.completeness = 'partial';
        if (fault === 'passing') model.doc.outcome.status = 'passed';
        inspect.mockResolvedValueOnce(model);
        const review = await api.preview(promote);
        if (fault !== 'ok')
          expect(review).toMatchObject({ result: 'blocked', reason: 'authority' });
        else {
          if (review.result !== 'preview') throw Error('no preview');
          expect(review.plan).toMatchObject({
            action: 'promote',
            copy: w.copy,
            capture: w.capture,
            mode: 'full',
            effect: 'scoped-promote',
            evidenceImage: 'included-and-authenticated',
          });
          expect(await api.apply(review.plan, stop)).toMatchObject({
            result: 'blocked',
            reason: 'approval',
          });
          expect(await api.apply(review.plan, stop)).toMatchObject({
            result: 'blocked',
            reason: 'stale',
          });
        }
      }
      inspect.mockResolvedValueOnce({ ...e, image: '', config: '', manifest: '' });
      const db = await api.preview({
        action: 'restore',
        capture: w.capture,
        mode: 'database-only',
      });
      if (db.result !== 'preview') throw Error('no database preview');
      expect(db.plan).toMatchObject({
        idleMinutes: 0,
        resources: { application: null },
        services: ['postgres'],
        evidenceImage: 'deliberately-omitted',
      });
      expect(db.plan.warnings).toContain('image-omitted');
      expect(await api.apply(db.plan, stop)).toMatchObject({
        result: 'blocked',
        reason: 'approval',
      });
      expect(stop.mock.calls.length).toBe(2);
      expect(inspect.mock.calls.length).toBe(4);
      expect(calls.every((x) => x.startsWith('info ') || x.startsWith('compose '))).toBe(true);
      expect(
        await access(
          { home: s.root, provider: 'disposable' },
          false,
          async (current) => current.state.hash,
        ),
      ).toBe(saved);
      expect(await api.status()).toMatchObject({
        result: 'status',
        copies: [{ copy: w.copy, ready: false, samplePromoted: false }],
      });
    } finally {
      api.close();
    }
  });
});
it('Q8 never stops a busy or inactive generation and refuses a watch that loses its review deadline', async () => {
  await scenario(async ({ s, w, calls }) => {
    Object.assign(w, {
      phase: 'running',
      result: 'complete',
      db: sha('db'),
      app: sha('app'),
      idleMinutes: 1,
      lastActive: Date.now() - 120000,
    });
    restore.checkpoint(s, w, 'receipt');
    const saved = s.state.hash;
    const api = environments({ home: s.root, provider: 'disposable' });
    const abort = new AbortController(),
      deny = vi.fn(async () => false);
    try {
      expect(await api.watch(w.copy, w.generation, deny, abort.signal)).toMatchObject({
        result: 'blocked',
        reason: 'approval',
      });
      expect(deny.mock.calls.length).toBe(1);
      const time = vi.spyOn(Date, 'now');
      try {
        const r = await api.watch(
          w.copy,
          w.generation,
          async (p) => {
            time.mockReturnValue(p.expires);
            return true;
          },
          abort.signal,
        );
        expect(r).toMatchObject({ result: 'blocked', reason: 'expiry' });
      } finally {
        time.mockRestore();
      }
      const inventory = vi.spyOn(resources, 'inventory').mockResolvedValue({ db: true, app: true });
      const query = vi.spyOn(postgres, 'query').mockResolvedValue('1');
      const busy = await api.watch(
        w.copy,
        w.generation,
        async (p) => p.copy === w.copy && p.action === 'idle-stop',
        abort.signal,
      );
      expect(busy).toMatchObject({ result: 'blocked', reason: 'busy' });
      expect(inventory.mock.calls.length).toBe(1);
      expect(query.mock.calls[0]![0]).toBe(w.db);
      expect(query.mock.calls.length).toBe(1);
      expect(query.mock.calls[0]![1]).toContain('pg_stat_activity');
      expect(calls.some((v) => v.startsWith('stop '))).toBe(false);
      expect(await api.status()).toMatchObject({
        result: 'status',
        copies: [{ copy: w.copy, phase: 'running' }],
      });
      abort.abort();
      expect(await api.watch(w.copy, w.generation, deny, abort.signal)).toMatchObject({
        result: 'inactive',
      });
      expect(deny.mock.calls.length).toBe(1);
      expect(
        await access(
          { home: s.root, provider: 'disposable' },
          false,
          async (current) => current.state.hash,
        ),
      ).toBe(saved);
    } finally {
      api.close();
    }
  });
});

// Exercise application study after preflight with a real reviewed checkout.
// This is an in-memory projection only. The admitted fixture stays unchanged.
function checkoutProjection(h: Harness, selection: Awaited<ReturnType<typeof enrollment>>) {
  const { e, w } = h;
  const doc = {
    ...e.doc,
    policy: selection.policy,
    profileDigest: selection.profileDigest,
    attempt: { ...e.doc.attempt, origin: selection.origin },
  };
  w.profile = selection.profileDigest;
  return { ...h, e: { ...e, doc } };
}
it('Q6 refuses stale application provenance and checks prepared image identity before recording a build', async () => {
  const selected = await enrollment();
  await scenario(async (h) => {
    const { s, w, build, calls } = h;
    const mapped = checkoutProjection(h, selected);
    const { issue, writes, unexpected } = study(mapped);
    const plan = { command: 'app prepare', target: w.copy } as const;
    const review = vi.spyOn(profileSource, 'reviewTarget').mockResolvedValue(selected);
    const stage = vi.spyOn(archiveSource, 'prepare').mockRejectedValue(Error('unexpected build'));
    const original = s.state.hash;
    await expect(trusted(h.e)).rejects.toMatchObject({ issue: 'provenance' });
    expect(review).not.toHaveBeenCalled();
    for (const mismatch of [
      { ...selected, profileDigest: sha('foreign profile') },
      {
        ...selected,
        policy: {
          ...selected.policy,
          capture: { ...selected.policy.capture, selector: 'foreign-test' },
        },
      },
      { ...selected, source: Buffer.from('different') },
    ]) {
      review.mockResolvedValueOnce(mismatch);
      expect(await issue(plan)).toMatchObject({ issue: 'provenance', payload: {} });
    }
    expect(stage).not.toHaveBeenCalled();
    const directories: string[] = [];
    for (const image of [h.e.image, build.image]) {
      stage.mockImplementationOnce(async (_subject, path) => {
        directories.push(path);
        return {
          image,
          database: h.e.db,
          manifest: build.manifest,
          config: build.config,
          layers: build.layers,
          bundle: build.bundle,
          daemon: '28.1.0',
          compose: '2.29.0',
          inputs: sha('input'),
        };
      });
      const answer = await issue(plan);
      expect(answer.issue).toBe('image');
      expect(answer.payload).toEqual({});
      expect(s.state.hash).toBe(original);
      expect(s.state.builds.size).toBe(0);
    }
    expect(directories).toHaveLength(2);
    for (const path of directories) expect(existsSync(path)).toBe(false);
    expect(calls.filter((c) => c.startsWith('image '))).toEqual(['image ls -aq --no-trunc']);
    expect(review.mock.calls.map(([request]) => request)).toEqual(Array(5).fill(selected.target));
    expect(writes).toEqual([]);
    expect(unexpected).toEqual([]);
  });
});
it('Q6 compares the approved digest against the selected bundle and returns only fixed application metadata', async () => {
  await scenario(async ({ e, w, build, s, calls }) => {
    if (e.doc.build.state !== 'verified') throw Error('fixture');
    const original = e.doc.build.context;
    const head = s.state.hash;
    const app = sha('container');
    const cmd = vi.mocked(processTools.docker);
    cmd.mockClear();
    expect(build.bundle).not.toBe(original);
    for (const replacement of [false, true]) {
      const source = replacement ? { ...w, app, build, image: build.image } : { ...w, app };
      const expected = replacement ? build.bundle : original;
      cmd
        .mockResolvedValueOnce(replacement ? original : build.bundle)
        .mockResolvedValueOnce(expected);
      await expect(appFiles(source, e)).rejects.toMatchObject({ issue: 'image' });
      expect(await appFiles(source, e)).toEqual({
        file: '/app.cjs',
        digest: expected,
        entry: 'node',
        access: 'digest-only',
        source: e.approved.source,
        scope: 'fixed reviewed application file',
      });
    }
    expect(cmd.mock.calls).toHaveLength(4);
    for (const [args] of cmd.mock.calls) {
      expect(args.slice(0, 4)).toEqual(['exec', app, 'node', '-e']);
      expect(args[4]).toContain('lstatSync');
      expect(args[4]).toContain("createHash('sha256')");
    }
    expect(calls).toHaveLength(1);
    expect(s.state.hash).toBe(head);
  });
});

it('Q6 accepts only completed active copies and keeps unfinished replacements out of service', async () => {
  await scenario(async ({ s, w, e }) => {
    const { c } = generation(s, w, e);
    const available = () => active(s, w.copy);
    expect(available).toThrow(/^state$/);
    for (const patch of [
      { phase: 'stopped' as const },
      { result: 'degraded' as const },
      { slot: randomUUID(), side: 'candidate' as const },
    ]) {
      s.state.work.set(w.copy, { ...w, phase: 'running', result: 'complete', ...patch });
      try {
        expect(available).toThrow(/^state$/);
      } finally {
        s.state.work.delete(w.copy);
      }
    }
    Object.assign(w, { phase: 'running', result: 'complete' });
    restore.checkpoint(s, w, 'receipt');
    const before = structuredClone(available());
    const slot = randomUUID();
    const other = randomUUID();
    const inactive = {
      ...w,
      slot,
      side: 'candidate' as const,
      generation: 2,
      operation: randomUUID(),
      owner: other,
      volume: 'fz15-' + w.copy + '-' + other + '-data',
    };
    restore.checkpoint(s, inactive, 'interrupted');
    expect(available).toThrow(/^busy$/);
    const head = s.state.hash;
    c.action = { command: 'env reconcile', target: w.copy };
    const receipt = s.state.work.get(slot)!;
    delete receipt.side;
    try {
      await expect(reconcile(c)).rejects.toMatchObject({ issue: 'ownership' });
    } finally {
      receipt.side = 'candidate';
    }
    expect(s.state.hash).toBe(head);
    expect(s.state.work.get(w.copy)).toEqual(before);
    const answer = await investigate(c);
    expect(answer).toMatchObject({ issue: null, payload: { removed: 1, active: 1 } });
    expect(available()).toEqual(before);
    expect(residuals(s)).toEqual([]);
  });
});
it('Q8 keeps an orphan visible when cleanup fails before publication and allows an explicit reconciliation without any active copy', async () => {
  await scenario(async (h) => {
    const { s, e, w, build } = h;
    const { c, source } = generation(s, w, e);
    const remove = vi
      .spyOn(resources, 'remove')
      .mockRejectedValueOnce(new restore.RestoreFault('cleanup'));
    await expect(publish(c, { ...source, build })).rejects.toMatchObject({ issue: 'cleanup' });
    const [orphan] = residuals(s, c.id);
    expect(orphan).toMatchObject({
      phase: 'attention',
      side: 'candidate',
      copy: c.id,
      result: 'failed',
      reason: 'image',
    });
    expect(s.state.work.has(c.id)).toBe(false);
    const { c: repair } = generation(s, w, e);
    repair.action = { command: 'env reconcile', target: c.id };
    expect(reviewStudy(s, repair.action, repair.id).details.inactive).toHaveLength(1);
    expect(await investigate(repair)).toMatchObject({
      issue: null,
      payload: { removed: 1, active: null },
    });
    expect(remove.mock.calls.length).toBe(2);
    expect(s.state.work.get(orphan!.slot!)).toMatchObject({
      phase: 'removed',
      owner: orphan!.owner,
      operation: repair.id,
    });
    expect(s.state.work.has(c.id)).toBe(false);
    expect(residuals(s)).toEqual([]);
  });
});
// Stop between startup and the switch. Model only a ready startup
// receipt, then exercise real ownership checks and resource retirement.
it('Q8 retires a cancelled successor only while its slot is still an owned candidate', async () => {
  await scenario(async ({ s, e, w, calls }) => {
    Object.assign(w, { phase: 'running', result: 'complete' });
    restore.checkpoint(s, w, 'receipt');
    const original = structuredClone(s.state.work.get(w.copy));
    const launched = vi.spyOn(engine, 'execute').mockImplementation(async (session, work) => {
      Object.assign(work, { phase: 'running', result: 'complete', verified: true });
      restore.checkpoint(session, work, 'receipt');
      return engine.summary(work);
    });
    const remove = vi.spyOn(resources, 'remove');
    for (const condition of ['ours', 'replaced', 'other-role', 'missing']) {
      const { c, source } = generation(s, w, e);
      let slot = '',
        owner = '',
        head = '';
      c.check = () => {
        const work = residuals(s, w.copy).find((r) => r.operation === c.id);
        if (!work) return;
        slot = work.slot!;
        owner = work.owner;
        head = s.state.hash;
        // A transient view fault must never authorize deleting another owner.
        if (condition === 'replaced') s.state.work.set(slot, { ...work, owner: randomUUID() });
        if (condition === 'other-role') s.state.work.set(slot, { ...work, side: 'temporary' });
        if (condition === 'missing') s.state.work.delete(slot);
        restore.refuse('cancelled');
      };
      const before = remove.mock.calls.length;
      await expect(publish(c, source, w)).rejects.toMatchObject({ issue: 'cancelled' });
      const created = launched.mock.calls.at(-1)![1];
      expect(created).toMatchObject({
        copy: w.copy,
        slot,
        owner,
        revision: 1,
        generation: 2,
        side: 'candidate',
      });
      expect(slot).toBeTruthy();
      expect(s.state.work.get(w.copy)).toEqual(original);
      if (condition === 'ours') expect(remove.mock.calls.length).toBe(before + 1);
      else {
        expect(remove.mock.calls.length).toBe(before);
        expect(s.state.hash).toBe(head);
        s.state.work.set(slot, structuredClone(created));
        const { c: retry } = generation(s, w, e);
        retry.action = { command: 'env reconcile', target: w.copy };
        expect(await investigate(retry)).toMatchObject({
          issue: null,
          payload: { removed: 1, active: 1 },
        });
      }
      expect(s.state.work.get(slot)).toMatchObject({
        phase: 'removed',
        owner,
        intent: 'discarded',
      });
      expect(residuals(s)).toEqual([]);
      expect(active(s, w.copy)).toEqual(original);
    }
    expect(remove.mock.calls.length).toBe(4);
    expect(
      calls.every(
        (call) =>
          call.startsWith('info ') ||
          call.startsWith('ps ') ||
          call.startsWith('volume ls') ||
          call.startsWith('compose version'),
      ),
    ).toBe(true);
  });
});

it('Q4 refuses occupied resource names and incomplete detach receipts before allocating or deleting anything', async () => {
  await scenario(async ({ s, w, calls }) => {
    const before = s.state.hash;
    const docker = vi.mocked(processTools.docker);
    docker.mockClear();
    for (const patch of [{ volumeStamp: 'existing' }, { app: sha('app') }, { db: sha('db') }]) {
      await expect(resources.allocate(s, { ...w, ...patch })).rejects.toMatchObject({
        issue: 'collision',
      });
    }
    await expect(
      resources.application(s, { ...w, mode: 'database-only' }, '0'.repeat(48), false),
    ).rejects.toMatchObject({ issue: 'mode' });
    await expect(resources.application(s, w, '', false)).rejects.toMatchObject({ issue: 'mode' });
    expect(docker.mock.calls).toHaveLength(0);
    docker.mockResolvedValueOnce(w.volume);
    await expect(resources.allocate(s, w)).rejects.toMatchObject({ issue: 'collision' });
    docker.mockResolvedValueOnce('').mockResolvedValueOnce(sha('peer'));
    await expect(resources.allocate(s, w)).rejects.toMatchObject({ issue: 'collision' });
    const name = 'fz15-' + w.copy + '-db';
    docker.mockResolvedValueOnce('').mockResolvedValueOnce('').mockResolvedValueOnce(name);
    await expect(resources.allocate(s, w)).rejects.toMatchObject({ issue: 'collision' });
    for (const patch of [
      { db: sha('attached'), volumeCleared: true },
      { db: '', volumeCleared: false },
    ]) {
      const copy: restore.Work = { ...w, ...patch, detach: 'volume', volumeStamp: 'existing' };
      await expect(resources.remove(s, copy)).rejects.toMatchObject({ issue: 'ownership' });
      expect(copy.volumeStamp).toBe('existing');
      expect(copy.detach).toBe('volume');
    }
    expect(docker.mock.calls.map(([args]) => args[0])).toEqual([
      'volume',
      'volume',
      'ps',
      'volume',
      'ps',
      'ps',
      'info',
      'volume',
      'info',
      'volume',
    ]);
    expect(docker.mock.calls.every(([args]) => args[0] !== 'volume' || args[1] === 'ls')).toBe(
      true,
    );
    expect(s.state.hash).toBe(before);
    expect(s.state.work.size).toBe(0);
    expect(calls.filter((v) => v.startsWith('volume '))).toEqual(['volume ls -q', 'volume ls -q']);
  });
});
it('Q4 rejects malformed disk and machine reports and rejects unsupported daemon reports before checking Compose', async () => {
  await scenario(async ({ s, w, calls }) => {
    const before = s.state.hash;
    const docker = vi.mocked(processTools.docker);
    docker.mockClear();
    const db = sha('db');
    for (const input of ['0', '-5', 'NaN', 'Infinity', '9007199254740991']) {
      docker.mockResolvedValueOnce(input);
      await expect(resources.disk({ ...w, db })).rejects.toMatchObject({ issue: 'capacity' });
    }
    docker.mockResolvedValueOnce('12\t/data');
    expect(await resources.disk({ ...w, db })).toBe(12288);
    expect(
      docker.mock.calls.every(([args]) => args[0] === 'exec' && args[1] === db && args[2] === 'du'),
    ).toBe(true);
    docker.mockClear();
    const valid = {
      ID: 'synthetic',
      DockerRootDir: s.root,
      OSType: 'linux',
      Architecture: 'x86_64',
      ServerVersion: '28.0.0',
      DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']],
    };
    for (const patch of [
      { OSType: 'other' },
      { Architecture: 'other' },
      { ID: '' },
      { DockerRootDir: '' },
      { ServerVersion: '27.0.0' },
      { DriverStatus: [] },
    ]) {
      docker.mockResolvedValueOnce(JSON.stringify({ ...valid, ...patch }));
      await expect(machine(true)).rejects.toMatchObject({
        issue: 'OSType' in patch || 'Architecture' in patch ? 'platform' : 'daemon',
      });
    }
    expect(docker.mock.calls).toHaveLength(6);
    expect(docker.mock.calls.every(([a]) => a.join(' ') === 'info --format {{json .}}')).toBe(true);
    expect(s.state.hash).toBe(before);
    expect(calls).toHaveLength(1);
  });
});

// Exercise the study dispatcher, temporary-copy lifecycle, and signed note
// writer with simulated startup and browser outcomes. No application,
// browser or Docker process is launched by this fixture.
it('Q8 preserves a failed or interrupted child outcome across temporary copy retirement', async () => {
  const selected = await enrollment();
  await scenario(async (h) => {
    const mapped = checkoutProjection(h, selected);
    const { s, w, e, build } = mapped;
    Object.assign(w, {
      build,
      image: build.image,
      revision: 3,
      dirty: true,
      edits: [
        { id: randomUUID(), revision: 3, kind: 'update', outcome: 'committed', at: Date.now() },
      ],
    });
    const { issue, rows, writes, unexpected } = study(mapped);
    const target = w.copy;
    const previous = structuredClone(s.state.work.get(target));
    vi.spyOn(profileSource, 'reviewTarget').mockResolvedValue(selected);
    const marker = rows.get('orders')![0]!.split('\t')[0]!;
    const columns: Record<string, string> = { ...e.approved.columns, consistency_probe: 'id' };
    const archived = readRows(
      e.approved,
      Object.entries({
        orders: marker + '\tpending\t2400',
        payments: marker + '\tsucceeded\tevent184',
        deliveries: marker + '\t1\n' + marker + '\t2',
        consistency_probe: '1',
      })
        .map(
          ([table, data]) =>
            'COPY sales.' + table + ' (' + columns[table] + ') FROM stdin;\n' + data + '\n\\.',
        )
        .join('\n'),
      false,
    );
    const decode = vi.spyOn(database, 'decode').mockResolvedValue(archived);
    const start = vi.spyOn(engine, 'execute').mockImplementation(async (session, work) => {
      Object.assign(work, { phase: 'running', result: 'complete', verified: true });
      restore.checkpoint(session, work, 'receipt');
      return engine.summary(work);
    });
    const observe = vi.spyOn(runner, 'browser').mockRejectedValue(Error('unexpected browser'));
    for (const [kind, classification, reason] of [
      ['clean', 'interrupted', 'cancelled'],
      ['captured', 'unable-to-run', 'provenance'],
      ['current', 'unable-to-run', 'smoke'],
      ['current', 'interrupted', 'cancelled'],
    ] as const) {
      const interact = kind === 'current';
      const view = interact ? 'interact' : 'test';
      const expected =
        kind === 'clean'
          ? new Map<string, string[]>([
              ['orders', []],
              ['payments', []],
              ['deliveries', []],
              ['consistency_probe', ['1']],
            ])
          : interact
            ? rows
            : archived;
      const seed = sha(JSON.stringify([...expected]));
      const probe: Awaited<ReturnType<typeof runner.browser>> = {
        exit:
          classification === 'interrupted'
            ? host.childResult(null, 'SIGTERM')
            : host.childResult(2, null),
        status: 'missing',
        classification,
        signature: {
          version: 1,
          test: e.approved.selector,
          baseline: 'main-text',
          observed: 'unknown',
        },
        browser: null,
        view,
        source: selected.target.revision,
        profile: w.profile,
        build: w.image,
      };
      observe.mockResolvedValueOnce(probe);
      const { c } = generation(s, w, e);
      c.action = Study.parse(
        interact
          ? { command: 'app interact', target, browser: 'chromium' }
          : { command: 'rerun', target, browser: 'chromium', from: kind },
      );
      const plan = reviewStudy(s, c.action, c.id);
      expect(plan.details.destination).toMatchObject({ copy: c.id, generation: 1 });
      const receipt = { ...(await investigate(c)), id: c.id };
      expect(receipt).toMatchObject({
        issue: reason,
        payload: {
          ...probe,
          seed,
          startedFrom: kind,
          owner: receipt.id,
          mutableRevision: 3,
          initialEvidence: e.c.manifest,
          isolated: true,
          retained: false,
          appChanged: true,
          sourceDirty: true,
          parent: { copy: target, generation: 1, revision: 3, operation: receipt.id },
        },
      });
      const candidate = start.mock.calls.at(-1)![1],
        initial = start.mock.calls.at(-1)![5];
      expect(initial).toEqual(expected);
      expect(candidate).toMatchObject({
        copy: receipt.id,
        side: 'temporary',
        build,
        image: build.image,
      });
      const [, observed, , , purpose] = observe.mock.calls.at(-1)!;
      expect(observed.owner).toBe(candidate.owner);
      expect(purpose).toBe(interact ? 'interact' : undefined);
      expect(s.state.notes.get(receipt.id)).toMatchObject({
        kind: 'experiment',
        copy: target,
        generation: 1,
        revision: 3,
        fields: { ...probe, seed },
      });
      expect(s.state.work.get(candidate.slot!)).toMatchObject({
        owner: candidate.owner,
        phase: 'removed',
        intent: 'discarded',
      });
      expect(s.state.work.get(target)).toEqual(previous);
      expect(residuals(s)).toEqual([]);
    }
    expect(start.mock.calls).toHaveLength(4);
    expect(observe.mock.calls).toHaveLength(4);
    expect(decode.mock.calls).toHaveLength(1);
    expect(await issue({ target, command: 'app inspect' })).toMatchObject({
      issue: null,
      payload: { replacement: build, image: build.image, original: e.image },
    });
    expect(await issue({ target, command: 'db history' })).toMatchObject({
      issue: null,
      payload: { edits: w.edits, pending: null },
    });
    expect(writes).toEqual([]);
    expect(unexpected).toEqual([]);
  });
}, 20000);

it('Q8 preserves the active generation and the selected safety policy when a replacement cannot start', async () => {
  await scenario(async (h) => {
    const { s, w, build, calls } = h;
    w.revision = 4;
    w.dirty = true;
    const { issue, rows, writes, unexpected } = study(h);
    const target = w.copy;
    const before = structuredClone(active(s, target));
    commit(s, { type: 'build', build });
    const checkpoint = retain(
      s,
      { ...w, image: build.image, build },
      rows,
      'example',
      randomUUID(),
      () => {},
    );
    for (const action of [
      { command: 'app replace', target, build: build.id },
      { command: 'env reset', target, source: checkpoint.id, loss: 'discard' },
      { command: 'env reset', target, source: 'original', loss: 'safety' },
    ] as const) {
      const original = action.command === 'env reset' && action.source === 'original';
      const outcome = await issue(action);
      expect(outcome.plan.details.destination).toMatchObject({ copy: target, generation: 2 });
      expect(outcome.issue).toBe('startup');
      expect(outcome.payload).toEqual(original ? { safety: outcome.id } : {});
      const attempted = [...s.state.work.values()].filter((item) => item.operation === outcome.id);
      expect(attempted).toMatchObject([
        {
          copy: target,
          generation: 2,
          revision: 5,
          mode: 'full',
          image: original ? w.image : build.image,
          dirty: !original,
          side: 'candidate',
          result: 'failed',
          phase: 'removed',
          reason: original ? 'mode' : 'image',
        },
      ]);
      expect(attempted[0]!.build).toEqual(original ? undefined : build);
      expect(active(s, target)).toEqual(before);
      expect(residuals(s)).toEqual([]);
      expect(s.state.snapshots.has(outcome.id)).toBe(original);
      if (original)
        expect(openSnapshot(s, outcome.id)).toMatchObject({
          snapshot: { source: { copy: target, revision: 4 }, image: w.image, build: null },
          rows,
        });
    }
    expect(calls.filter((cmd) => cmd.startsWith('image ls '))).toHaveLength(2);
    expect(openSnapshot(s, checkpoint.id)).toMatchObject({ snapshot: checkpoint, rows });
    expect(auditSnapshots(s)).toMatchObject({ healthy: true, stored: 2 });
    expect(writes).toEqual([]);
    expect(unexpected).toEqual([]);
  });
});
