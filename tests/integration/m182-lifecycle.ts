import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { unwrap, type Envelope, type LocalClient, type Study } from '@freezeci/sdk';

// Only in the separate workspace journey, after the full copy and its
// application image have been retired. No browser or companion authority.
export async function databaseLifecycle(client: LocalClient, capture: string) {
  assert(process.argv[2] === '--workspace-native' && process.env.FREEZECI_M182_LIVE === 'true');
  const images = () =>
    execFileSync('docker', ['image', 'ls', '-aq', '--no-trunc'], {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 1048576,
    })
      .trim()
      .split('\n')
      .sort();
  const baselineImages = images();
  const original = unwrap(await client.investigations.overview(capture));
  const list = async () => unwrap(await client.environments.list());
  const checkpoints = async () => unwrap(await client.study.checkpoints());
  assert.equal((await list()).total, 0);
  assert.equal((await checkpoints()).total, 0);
  assert.equal(unwrap(await client.study.resources()).total, 0);
  const copies = new Map<string, number>();
  const snapshots = new Set<string>();
  const mode = 'database-only';
  const decision = (plan: Envelope) => ({
    decide: async (p: Envelope) => p.id === plan.id && p.digest === plan.digest,
  });
  async function work(id: string) {
    const row = (await list()).items.find((w) => w.copy === id);
    assert(
      row && row.capture === capture && row.mode === mode && row.generation === copies.get(id),
    );
    assert.equal(row.pendingEdit, null);
    return row;
  }
  async function execute(plan: Envelope) {
    assert.equal(plan.details.capture, capture);
    assert.equal(plan.details.mode, mode);
    assert.equal(plan.details.copy, plan.scope);
    assert(copies.has(plan.scope));
    assert.equal(plan.details.generation, copies.get(plan.scope));
    const result = await client.operations.execute(plan, decision(plan));
    assert.equal(result.requestId, plan.id);
    assert(result.ok);
  }
  async function lifecycle(
    target: string,
    command: 'env inspect' | 'env stop' | 'env resume' | 'env remove',
  ) {
    const { generation } = await work(target);
    const request = { command, target, generation };
    const plan = unwrap(await client.operations.plan(request));
    assert.deepEqual(plan.action, request);
    assert.equal(plan.scope, target);
    await execute(plan);
  }
  async function planFor(action: Study) {
    const plan = unwrap(await client.study.plan(action));
    assert.deepEqual(plan.action, action);
    assert.equal(plan.details.capture, capture);
    assert.equal(plan.scope, action.target);
    assert.equal(plan.details.operation, plan.id);
    if (action.command === 'db edit') {
      const scope = plan.details.edit as Record<string, unknown>;
      assert.equal(scope.table, 'sales.orders');
      assert.equal(scope.field, 'amount_cents');
      assert.equal(scope.expectedRows, 1);
      const edit = action.edit;
      assert.equal(scope.row, edit.kind === 'update' ? 'original' : 'debug-' + edit.key);
      assert.equal(scope.current, edit.kind === 'insert' ? null : edit.before);
      assert.equal(
        scope.proposed,
        edit.kind === 'delete' ? null : edit.kind === 'insert' ? edit.value : edit.after,
      );
    }
    assert.equal(plan.details.pending, null);
    assert.deepEqual(plan.details.inactive, []);
    const source = plan.details.source as Record<string, unknown>;
    assert.equal(source.mode, mode);
    if (action.command.startsWith('checkpoint ') && action.command !== 'checkpoint create') {
      assert(snapshots.has(action.target));
      assert.equal(source.id, action.target);
    } else {
      assert(copies.has(action.target));
      assert.equal(source.copy, action.target);
      assert.equal(source.generation, copies.get(action.target));
    }
    return plan;
  }
  async function rejected(plan: Envelope, issue: 'busy' | 'conflict') {
    const result = await client.study.execute(plan, decision(plan));
    assert(!result.ok);
    assert.equal(result.requestId, plan.id);
    assert.equal(result.problem?.reason, issue);
    assert.deepEqual(result.data, {
      schema: 'freezeci.study/1',
      target: plan.scope,
      issue,
      payload: {},
    });
  }
  async function study(action: Study) {
    const plan = await planFor(action);
    const creates = action.command === 'checkpoint branch' || action.command === 'env duplicate';
    if (creates) {
      assert(!copies.has(plan.id));
      copies.set(plan.id, 1);
    }
    if (
      action.command === 'checkpoint create' ||
      (action.command === 'env reset' && action.loss === 'safety')
    )
      snapshots.add(plan.id);
    if (creates || action.command === 'env reset') {
      const replacing = action.command === 'env reset';
      assert.deepEqual(plan.details.destination, {
        copy: replacing ? action.target : plan.id,
        generation: replacing ? copies.get(action.target)! + 1 : 1,
        peakBytes: 536870912,
      });
    }
    const result = await client.study.execute(plan, decision(plan));
    assert.equal(result.requestId, plan.id);
    assert(result.ok);
    const data = result.data as {
      issue: string | null;
      target: string;
      payload: Record<string, unknown>;
    };
    assert.equal(data.issue, null);
    assert.equal(data.target, action.target);
    if (creates) assert.equal(data.payload.copy, plan.id);
    if (action.command === 'checkpoint create') assert.equal(data.payload.id, plan.id);
    if (action.command === 'env reset') {
      assert.equal(data.payload.copy, action.target);
      assert.equal(data.payload.generation, copies.get(action.target)! + 1);
      if (action.loss === 'safety') assert.equal(data.payload.safety, plan.id);
      copies.set(action.target, Number(data.payload.generation));
    }
    return data.payload;
  }
  const request = { command: 'restore', target: capture, mode, idleMinutes: 0 } as const;
  const restore = unwrap(await client.operations.plan(request));
  assert.deepEqual(restore.action, request);
  assert.deepEqual(restore.details.services, ['postgres']);
  const target = restore.scope;
  copies.set(target, 1);
  const failures: unknown[] = [];
  try {
    await execute(restore);
    const initial = await work(target);
    assert(initial.verified && !initial.modified && initial.phase === 'running');
    assert.deepEqual(
      initial.originalChecks
        .filter((check) => check.status === 'skipped')
        .map((check) => check.name),
      ['application', 'smoke'],
    );
    await lifecycle(target, 'env inspect');
    const app = await client.study.plan({ command: 'app inspect', target });
    assert.equal(app.problem?.reason, 'mode');
    const query = { table: 'orders', direction: 'asc', limit: 1 } as const;
    const rows = { command: 'db rows', target, query } as const;
    const baseline = await study(rows);
    assert.equal(baseline.total, 1);
    assert.equal(baseline.next, null);
    const inserted = await study({
      command: 'db edit',
      target,
      edit: { kind: 'insert', key: 3, value: 40 },
    });
    assert.equal(inserted.outcome, 'committed');
    assert.equal(inserted.affected, 1);
    assert.equal(inserted.revision, 1);
    const changed = await work(target);
    assert(changed.modified && !changed.verified && changed.revision === 1);
    const { edits, pending } = await study({ command: 'db history', target });
    assert.equal(pending, null);
    assert(Array.isArray(edits) && edits.length === 1 && edits[0].id === inserted.mutation);
    const changedPage = await study(rows);
    assert.equal(changedPage.total, 2);
    const cursor = changedPage.next;
    assert(typeof cursor === 'string');
    const next = { ...rows, query: { ...query, cursor } };
    const end = await study(next);
    assert.equal(end.next, null);
    assert.notDeepEqual(end.items, changedPage.items);
    const filter = { field: 'amount_cents', equals: '40' };
    const filtered = await study({
      command: 'db query',
      target,
      query: { ...query, filter, direction: 'desc' },
    });
    assert.equal(filtered.total, 1);
    await lifecycle(target, 'env stop');
    const stopped = await work(target);
    assert(stopped.phase === 'stopped' && !stopped.verified);
    await lifecycle(target, 'env resume');
    const resumed = await work(target);
    assert(resumed.phase === 'running' && resumed.modified && resumed.revision === 1);
    const saved = await study({ command: 'checkpoint create', target, label: 'inserted' });
    const key = String(saved.id);
    assert.equal(
      (await study({ command: 'checkpoint verify', target: key })).application,
      'omitted',
    );
    const branch = String((await study({ command: 'checkpoint branch', target: key })).copy);
    const clone = String((await study({ command: 'env duplicate', target })).copy);
    assert.equal(new Set([target, branch, clone]).size, 3);
    assert.equal((await work(branch)).lineage?.checkpoint, key);
    assert.equal((await work(clone)).lineage?.copy, target);
    const busy = await planFor({ command: 'checkpoint remove', target: key });
    await rejected(busy, 'busy');
    assert.equal((await checkpoints()).total, 1);
    const deleted = await study({
      command: 'db edit',
      target,
      edit: { kind: 'delete', key: 3, before: 40, confirm: 'delete-one' },
    });
    assert.equal(deleted.outcome, 'committed');
    assert.equal(deleted.affected, 1);
    assert.equal(deleted.revision, 2);
    const expired = await planFor(next);
    await rejected(expired, 'conflict');
    assert.deepEqual((await study(rows)).items, baseline.items);
    assert.equal((await study({ ...rows, target: branch })).total, 2);
    const comparison = await study({ command: 'env compare', target, other: clone });
    const tables = comparison.tables as { table: string; changes: unknown[] }[];
    assert.equal(tables.find((t) => t.table === 'orders')?.changes.length, 1);
    assert.deepEqual(
      (await study({ command: 'env compare', target, other: branch })).tables,
      comparison.tables,
    );
    const update = await study({
      command: 'db edit',
      target,
      edit: { kind: 'update', before: 2400, after: 2402 },
    });
    assert.equal(update.revision, 3);
    assert.equal(update.outcome, 'committed');
    const restoreOriginal = await study({
      command: 'env reset',
      target,
      source: 'original',
      loss: 'safety',
    });
    const reset = await work(target);
    assert(reset.generation === 2 && reset.verified && !reset.modified);
    assert.deepEqual((await study(rows)).items, baseline.items);
    const safety = String(restoreOriginal.safety);
    const aligned = await study({ command: 'checkpoint compare', target: key, other: safety });
    assert.equal(aligned.alignment, 'stable-keys');
    type Values = { amount_cents: string; marker: string };
    const pairs = aligned.tables as {
      table: string;
      changes: { before: Values | null; after: Values | null }[];
    }[];
    const orders = pairs.find((t) => t.table === 'orders');
    assert(orders && orders.changes.length === 2);
    assert(
      orders.changes.some(
        ({ before, after }) =>
          before?.marker === '[masked]' &&
          before.amount_cents === '2400' &&
          after?.marker === '[masked]' &&
          after.amount_cents === '2402',
      ),
    );
    assert(
      orders.changes.some(
        ({ before, after }) =>
          before?.marker === '[masked]' && before.amount_cents === '40' && after === null,
      ),
    );
    await study({ command: 'env reset', target, source: key, loss: 'safety' });
    const recovered = await work(target);
    assert(
      recovered.generation === 3 && recovered.modified && recovered.lineage?.checkpoint === key,
    );
    const restored = await study({ command: 'env compare', target, other: branch });
    const result = restored.tables as { changes: unknown[] }[];
    assert(result.length && result.every((t) => t.changes.length === 0));
    assert.equal((await checkpoints()).total, 3);
  } catch (error) {
    failures.push(error);
  }
  try {
    // Never retry an edit or sweep the library. Bind each removal to a known
    // copy, its current expected generation and the original capture.
    const active = await list();
    assert.equal(active.total, active.items.length);
    for (const row of active.items) {
      assert(copies.has(row.copy));
      await lifecycle(row.copy, 'env remove');
    }
    assert.equal((await list()).total, 0);
    assert.equal(unwrap(await client.study.resources()).total, 0);
    const held = await checkpoints();
    assert.equal(held.total, held.items.length);
    for (const item of held.items) {
      assert(snapshots.has(item.id) && item.capture === capture && item.mode === mode);
      const removed = await study({ command: 'checkpoint remove', target: item.id });
      assert.equal(removed.removed, item.id);
    }
    assert.equal((await checkpoints()).total, 0);
    assert.equal(unwrap(await client.storage.usage()).checkpoints, 0);
    assert.deepEqual(unwrap(await client.storage.check()).checkpointHealth, {
      stored: 0,
      missing: 0,
      invalid: 0,
      unowned: 0,
      healthy: true,
    });
    assert.deepEqual(images(), baselineImages);
    assert.equal(unwrap(await client.investigations.verify(capture)).status, 'verified');
    assert.deepEqual(unwrap(await client.investigations.overview(capture)), original);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(failures, 'database lifecycle and retirement failed');
}
