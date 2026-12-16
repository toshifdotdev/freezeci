import { pairedWorkflow } from '../../ci/paired-workflow.mts';
import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { writeSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { library, openDispatch } from '@freezeci/storage-local';
import { failure, success } from '@freezeci/local';
import { Id } from '@freezeci/contracts/v1';

const [home, project, capture, point] = process.argv.slice(2);
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.FREEZECI_M182_LIVE === 'true' &&
    pairedWorkflow(process.env.GITHUB_WORKFLOW_REF) &&
    process.env.GITHUB_SHA === process.env.FREEZECI_APPROVED_SHA &&
    process.env.GITHUB_RUN_ATTEMPT === '1',
);
assert(home && capture && (project === 'checkout' || project === 'reservation'));
const selected = { project: project as 'checkout' | 'reservation', capture: Id.parse(capture) };
const options = { home, provider: 'secret-service' as const };
const outcomes = {
  success: (id: string, data: unknown) => success('pin', id, data, 'complete'),
  failure: (id: string, e: unknown) => failure('pin', id, e, true),
};
const port = () => openDispatch(options, selected, outcomes);
const intent = () => ({
  session: randomUUID(),
  action: 'pin' as const,
  subject: null,
  sequence: 0,
});
const approve = () => {};
const file = join(import.meta.dirname, 'm182-cuts.ts');
const child = (name: string) => [file, options.home, selected.project, selected.capture, name];
const cuts = [
  'journal',
  'queue',
  'start',
  'authorized',
  'claim',
  'commit',
  'receipt',
  'space',
  'display',
] as const;

// A disposable child only. Identify exact signed-record transitions rather
// than counting incidental SQL statements. No fault interface in the product.
async function worker(name: string) {
  const api = await port();
  const input = intent();
  const forced = process.argv.slice(6);
  const original = crypto.randomUUID;
  if (name === 'same') {
    assert.equal(forced.length, 3);
    assert(forced.every((id) => Id.safeParse(id).success));
    crypto.randomUUID = () =>
      forced.length ? (forced.shift()! as ReturnType<typeof randomUUID>) : original();
    syncBuiltinESMExports();
  }
  const ticket = await api.prepare(input).finally(() => {
    crypto.randomUUID = original;
    syncBuiltinESMExports();
  });
  if (name === 'same') assert.equal(forced.length, 0);
  const id = ticket.request.operation;
  writeSync(1, id + '\n');
  if (name === 'race' || name === 'same') {
    await new Promise<void>((r) => process.stdin.once('data', () => r()));
    process.stdin.pause();
    try {
      await ticket.claim(true, approve);
    } catch (e) {
      assert(e instanceof Error && 'reason' in e && e.reason === 'conflict');
      process.exit(76);
    }
    process.exit(75);
  }
  let seen = false;
  const exec = DatabaseSync.prototype.exec;
  // A read snapshot may show the same record as the preceding transition.
  // It must never trigger a write fault or satisfy a crash boundary.
  const writing = new WeakSet<DatabaseSync>();
  DatabaseSync.prototype.exec = function (sql) {
    let label = '';
    if (
      sql === 'COMMIT' &&
      writing.has(this) &&
      this.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vault'").get()
    ) {
      const data = this.prepare('SELECT data FROM activity WHERE id=?').get(id)?.data;
      if (typeof data === 'string') {
        const value = JSON.parse(data);
        const latest = JSON.parse(
          String(this.prepare('SELECT data FROM ledger ORDER BY seq DESC LIMIT 1').get()?.data),
        );
        if (value.dispatch.phase === 'queued') label = 'queue';
        else if (value.result) label = 'display';
        else if (!value.events.length) label = 'start';
        else if (latest.type === 'claim' && latest.claim.nonce === value.dispatch.claim)
          label = 'claim';
        else if (latest.type === 'finish' && latest.nonce === value.dispatch.claim)
          label = 'commit';
        else label = 'authorized';
        if (
          (name === 'journal' && label === 'queue') ||
          (name === 'receipt' && label === 'display')
        )
          process.exit(74);
        if (name === 'space' && label === 'display') {
          seen = true;
          throw Object.assign(Error('simulated receipt capacity'), { code: 'ENOSPC' });
        }
      }
    }
    exec.call(this, sql);
    if (sql === 'BEGIN IMMEDIATE') writing.add(this);
    if (sql === 'ROLLBACK' || sql === 'COMMIT') writing.delete(this);
    if (label === name) process.exit(74);
  };
  await ticket.claim(true, approve);
  await ticket.start(approve);
  assert(seen && name === 'space');
  // A returned callback with no committed receipt may not settle the view.
  const observation = await api.read(id);
  assert.equal(observation.status.receipt, null);
  assert(!observation.events.some((v) => v.terminal));
  process.exit(74);
}
async function competition(same: boolean) {
  const api = await port();
  const before = await api.list();
  const idsToShare = same ? [randomUUID(), randomUUID(), randomUUID()] : [];
  const workers = [0, 1].map(() => {
    const proc = spawn(process.execPath, [...child(same ? 'same' : 'race'), ...idsToShare], {
      stdio: 'pipe',
      timeout: 30000,
    });
    proc.stderr.resume();
    const closed = new Promise<number | null>((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', resolve);
    });
    const ready = new Promise<string>((resolve, reject) => {
      proc.stdout.once('data', (data) => resolve(String(data).trim()));
      proc.once('close', () => reject(Error('early exit')));
    });
    return { proc, closed, ready };
  });
  try {
    const ids = await Promise.all(workers.map((v) => v.ready));
    assert(ids.every((id) => Id.safeParse(id).success));
    workers.forEach((w) => w.proc.stdin.end('start\n'));
    const status = await Promise.all(workers.map((v) => v.closed));
    assert.deepEqual([...status].sort(), [75, 76]);
    const [win, lose] = [ids[status.indexOf(75)]!, ids[status.indexOf(76)]!];
    if (same) {
      assert.equal(win, idsToShare[0]);
      assert.equal(win, lose);
    } else {
      assert.notEqual(win, lose);
      await assert.rejects(api.read(lose), { reason: 'unavailable' });
    }
    const after = await api.list();
    assert.equal(after.length, before.length + 1);
    assert.equal(after.filter((r) => r.operation === win).length, 1);
    const item = await api.read(win);
    assert(item.status.recoverable && !item.status.receipt);
    const close = await api.prepare({
      ...intent(),
      action: 'reconcile',
      subject: win,
      sequence: item.status.sequence,
    });
    await close.claim(true, approve);
    assert.equal((await api.read(win)).status.state, 'abandoned');
    return win;
  } finally {
    for (const w of workers) if (w.proc.exitCode === null) w.proc.kill('SIGKILL');
    await Promise.allSettled(workers.map((v) => v.closed));
  }
}
async function series() {
  const lib = library(options);
  try {
    const api = await port();
    await assert.rejects(
      openDispatch(
        options,
        { ...selected, project: selected.project === 'checkout' ? 'reservation' : 'checkout' },
        outcomes,
      ),
      { reason: 'denied' },
    );
    assert.equal((await api.check()).reason, 'ready');
    const receipts = async (id: string) =>
      (await lib.operations()).filter((r) => r.action === 'pin' && r.request === id);
    async function effect(action: 'reconcile' | 'unpin') {
      const input = action === 'unpin' ? { action, target: selected.capture } : { action };
      const view = await lib.plan(input);
      assert.equal(view.details.action, action);
      await lib.execute(view, async (v) => v.digest === view.digest && v.nonce === view.nonce);
    }
    const immutable = await lib.list();
    for (const same of [false, true]) {
      const id = await competition(same);
      assert.equal((await receipts(id)).length, 0);
      assert.deepEqual(await lib.list(), immutable);
    }
    for (const name of cuts) {
      console.log('M182 phase cut-' + name);
      assert.equal((await api.check()).reason, 'ready');
      const proc = spawnSync(process.execPath, child(name), {
        encoding: 'utf8',
        timeout: 30000,
        stdio: 'pipe',
      });
      assert.equal(proc.status, 74);
      const id = Id.parse(proc.stdout.trim());
      const applied = ['commit', 'receipt', 'space', 'display'].includes(name);
      if (name === 'journal') {
        await assert.rejects(api.read(id), { reason: 'unavailable' });
        assert.equal((await receipts(id)).length, 0);
        continue;
      }
      let record = await api.read(id);
      if (name === 'claim' || name === 'commit') {
        assert(!record.status.recoverable && !record.status.receipt);
        assert.equal(record.status.state, 'uncertain');
        assert.equal((await api.check()).reason, 'hold');
        await assert.rejects(
          api.prepare({
            ...intent(),
            action: 'reconcile',
            subject: id,
            sequence: record.status.sequence,
          }),
          { reason: 'conflict' },
        );
        await effect('reconcile');
        record = await api.read(id);
      }
      if (name !== 'display') {
        assert.equal(record.status.state, 'uncertain');
        assert(!record.status.receipt && record.status.recoverable);
        assert(!record.events.some((n) => n.terminal));
        assert.equal((await api.check()).reason, 'hold');
        await assert.rejects(api.prepare(intent()), { reason: 'conflict' });
        const decision = {
          ...intent(),
          action: 'reconcile' as const,
          subject: id,
          sequence: record.status.sequence,
        };
        const repair = await api.prepare(decision);
        assert.equal(repair.challenge.subject?.id, id);
        assert.equal(repair.challenge.subject?.disposition, applied ? 'committed' : 'absent');
        const acknowledged = await repair.claim(true, approve);
        assert.equal(acknowledged.state, 'complete');
        await assert.rejects(repair.claim(true, approve), { reason: 'conflict' });
        await assert.rejects(api.prepare(decision), { reason: 'conflict' });
        assert.equal(
          (await api.lookup(repair.request, decision.session))?.operation,
          repair.request.operation,
        );
        await assert.rejects(api.lookup(repair.request, randomUUID()), { reason: 'conflict' });
        await assert.rejects(
          api.lookup({ ...repair.request, submission: randomUUID() }, decision.session),
          { reason: 'conflict' },
        );
      }
      record = await api.read(id);
      assert.equal(record.status.state, applied ? 'complete' : 'abandoned');
      assert.equal(record.status.receipt?.id, id);
      assert.equal(record.events.filter((n) => n.terminal).length, 1);
      const ledger = await receipts(id);
      assert.equal(ledger.length, Number(applied || name === 'claim'));
      assert.deepEqual(
        await lib.list(),
        immutable.map((item) =>
          item.id === selected.capture && applied ? { ...item, pinned: true } : item,
        ),
      );
      assert.equal(ledger.filter((r) => r.status === 'committed').length, Number(applied));
      assert.equal(ledger.filter((r) => r.status === 'aborted').length, Number(name === 'claim'));
      if (applied) {
        assert.equal((await api.check()).reason, 'pinned');
        await effect('unpin');
        assert.equal((await api.read(id)).status.state, 'complete');
      }
      assert.equal((await api.check()).reason, 'ready');
    }
    const cancel = await api.prepare(intent());
    const queued = await cancel.claim(true, approve);
    const action = { ...intent(), action: 'cancel' as const, subject: queued.operation };
    const stop = await api.prepare(action);
    assert(stop.challenge.expires <= cancel.challenge.expires);
    await cancel.withdraw();
    await assert.rejects(stop.claim(true, approve), { reason: 'conflict' });
    assert.equal((await api.read(queued.operation)).status.state, 'abandoned');
    assert.equal((await receipts(queued.operation)).length, 0);
    assert.deepEqual(await lib.list(), immutable);
    console.log('M182 recovery cuts 9 writers 2 races 2 cleanup 1');
  } finally {
    lib.close();
  }
}
if (point) await worker(point);
else await series();
