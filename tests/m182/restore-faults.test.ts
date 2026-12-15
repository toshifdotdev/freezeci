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
      if (!sql.includes("VALUES ('" + c.id + "','" + c.digest + "',1,'open');COMMIT"))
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
        expect(writes[0]).toContain(ticket + " AND status='open' FOR UPDATE");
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
