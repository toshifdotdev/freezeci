// Direct workspace dispatch verification, with real decisions against the
// verified local sample. No browser authority or terminal process is injected.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDispatch, library } from '@freezeci/storage-local';
import { success, failure } from '@freezeci/local';
import { unwrap, type LocalClient } from '@freezeci/sdk';

export async function exerciseDispatch(
  home: string,
  client: LocalClient,
  project: 'checkout' | 'reservation',
  capture: string,
) {
  assert(process.argv[2] === '--workspace-native' && process.env.FREEZECI_M182_LIVE === 'true');
  const store = { home, provider: 'secret-service' as const };
  const log = library(store);
  try {
    const dispatch = await openDispatch(
      store,
      { project, capture },
      {
        success: (id, value) => success('pin', id, value, 'complete'),
        failure: (id, error) => failure('pin', id, error, true),
      },
    );
    const before = await log.list();
    const state = async (pinned: boolean) => {
      assert.deepEqual(
        await log.list(),
        before.map((row) => (row.id === capture ? { ...row, pinned } : row)),
      );
      assert.equal(unwrap(await client.investigations.verify(capture)).status, 'verified');
    };
    const session = randomUUID();
    const pin = { action: 'pin', session, subject: null, sequence: 0 } as const;
    const about = await dispatch.check();
    assert.equal(about.reason, 'ready');
    await state(false);
    const held = await dispatch.prepare(pin);
    const id = held.request.operation;
    assert.equal(held.challenge.owner.target, capture);
    assert.equal(held.challenge.project, project);
    assert.equal(held.challenge.session, session);
    assert.equal(held.challenge.operation, id);
    assert.equal(held.challenge.digest.slice(0, 12), held.request.reference);
    let guards = 0;
    const guard = () => {
      guards++;
    };
    const queued = await held.claim(true, () => {
      assert.equal(held.challenge.effect, 'pin');
      assert(Date.now() < held.challenge.expires);
      guard();
    });
    assert(queued.cancellable && queued.state === 'queued');
    assert.deepEqual(await dispatch.lookup(held.request, session), queued);
    await assert.rejects(dispatch.lookup(held.request, randomUUID()), { reason: 'conflict' });
    await assert.rejects(dispatch.lookup({ ...held.request, plan: randomUUID() }, session), {
      reason: 'conflict',
    });
    assert.equal((await dispatch.check()).reason, 'pending');
    await held.withdraw();
    const abandoned = (await dispatch.read(id)).status;
    assert.equal(abandoned.state, 'abandoned');
    assert.equal(abandoned.receipt?.result, 'cancelled');
    await held.withdraw();
    assert.deepEqual((await dispatch.read(id)).status, abandoned);
    assert.equal((await dispatch.check()).reason, 'ready');
    await state(false);
    const apply = await dispatch.prepare(pin);
    const proof = structuredClone(apply.challenge);
    const approve = () => {
      assert.deepEqual(apply.challenge, proof);
      assert.equal(proof.owner.target, capture);
      assert.equal(proof.session, session);
      assert.equal(proof.operation, apply.request.operation);
      assert.equal(proof.effect, 'pin');
      assert.equal(proof.project, project);
      assert(Date.now() < proof.expires);
      guard();
    };
    await apply.claim(true, approve);
    await apply.start(approve);
    const operation = apply.request.operation;
    const completed = await dispatch.read(operation);
    assert.equal(completed.status.state, 'complete');
    assert.equal(completed.status.receipt?.id, operation);
    assert.equal(completed.status.receipt?.exit, 0);
    assert.deepEqual(
      completed.events.map((e) => e.stage),
      ['authorized', 'finished'],
    );
    assert.equal(unwrap(await client.operations.show(operation)).result?.ok, true);
    assert.deepEqual(await dispatch.lookup(apply.request, session), completed.status);
    assert.equal((await dispatch.check()).reason, 'pinned');
    await state(true);
    await apply.withdraw();
    await assert.rejects(apply.claim(true, approve), { reason: 'conflict' });
    await assert.rejects(dispatch.prepare(pin), { reason: 'conflict' });
    assert.deepEqual(await dispatch.read(operation), completed);
    assert.equal(guards, 3);
    const writes = (await log.operations()).filter(
      (row) => row.action === 'pin' && (row.request === id || row.request === operation),
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0]?.request, operation);
    assert.equal(writes[0]?.status, 'committed');
    const release = unwrap(await client.investigations.unpin(capture));
    assert.deepEqual(release.action, { command: 'unpin', target: capture });
    assert(
      (
        await client.operations.execute(release, {
          decide: async (p) => p.id === release.id && p.digest === release.digest,
        })
      ).ok,
    );
    await state(false);
    assert.equal((await dispatch.check()).reason, 'ready');
    assert.deepEqual(await dispatch.read(operation), completed);
  } finally {
    log.close();
  }
}

// Exercise the native projection behind a paired tab while a real, sealed
// sample copy exists. Never start a prepared operation in this branch.
export async function refuseCopyActions(
  home: string,
  client: LocalClient,
  project: 'checkout' | 'reservation',
  capture: string,
  copy: string,
  retry: string,
) {
  assert(process.argv[2] === '--workspace-native' && process.env.FREEZECI_M182_LIVE === 'true');
  const store = { home, provider: 'secret-service' as const };
  const unexpected = (): never => {
    throw Error('Refused action reached execution');
  };
  const outcome = { success: unexpected, failure: unexpected };
  const checkpoints = unwrap(await client.study.checkpoints());
  const before = unwrap(await client.environments.list());
  assert.equal(before.total, 1);
  assert(before.items[0]?.copy === copy && before.items[0].verified && !before.items[0].modified);
  const selection = { project, capture, history: true, workingCopies: true } as const;
  const scope = {
    ...selection,
    reviewDatabase: true,
    editDatabase: true,
    reviewApplication: true,
    reviewLogs: true,
    manageCopies: true,
    reviewCheckpoints: true,
    reviewRuns: true,
    reviewFacts: true,
    storageSummary: true,
  } as const;
  const service = await openDispatch(store, scope, outcome);
  const session = randomUUID();
  const environment = { copy, generation: 1, revision: 0 };
  const base = { session, subject: null, sequence: 0 };
  const scoped = { ...base, environment };
  const table = project === 'checkout' ? 'orders' : 'inventory';
  const fields = project === 'checkout' ? ['status', 'amount_cents'] : ['sku', 'available'];
  const database = { table, fields, direction: 'asc' as const, limit: 1, offset: 0, filter: null };
  const read = { ...scoped, action: 'db query' as const, database };
  const edit = {
    ...scoped,
    action: 'db edit' as const,
    edit: { kind: 'insert' as const, key: 3, value: 40 },
  };
  try {
    const initial = await service.check();
    const opened = await service.environments!(initial.revision, () => true);
    assert.equal(opened.items.length, 1);
    assert.equal(opened.items[0]?.verified, true);
    // Library usage spans the vault but the retention projection belongs
    // to the selected attempt only. This fresh copy must show no reclaimable bytes.
    const usage = await service.storage(initial.revision, () => true);
    assert(usage.databases > 0 && usage.images > 0);
    assert.equal(usage.logical, usage.uniquePayload + usage.deduplicationSavings);
    assert.equal(usage.missingOrWrongLength, 0);
    const detail = await service.dependencies(initial.revision, () => true);
    assert.equal(detail.integrity, 'observed');
    assert.equal(detail.active, 1);
    assert.equal(detail.modified, 0);
    assert.equal(detail.eligible, false);
    assert.equal(detail.estimate, 0);
    for (const role of ['database', 'image'])
      assert(detail.parts.some((part) => part.role === role && part.bytes > 0 && part.present));
    for (const part of detail.parts)
      assert.deepEqual(Object.keys(part).sort(), ['bytes', 'present', 'role', 'shared']);
    const history = await service.list();
    // A paired retry must not inherit a failed attempt's copy, even when
    // the project, actor and copy generation are otherwise correct.
    assert.notEqual(retry, capture);
    const other = await openDispatch(store, { ...scope, capture: retry }, outcome);
    try {
      const check = await other.check();
      assert.deepEqual((await other.environments!(check.revision, () => true)).items, []);
      const retryDetail = await other.dependencies(check.revision, () => true);
      assert.equal(retryDetail.active, 0);
      assert.equal(retryDetail.integrity, 'observed');
      const activity = await other.list();
      await assert.rejects(other.prepare(read), { reason: 'unavailable' });
      await assert.rejects(other.prepare(edit), { reason: 'unavailable' });
      assert.deepEqual(await other.list(), activity);
    } finally {
      other.history?.close();
    }
    for (const stale of [
      { ...environment, generation: 2 },
      { ...environment, revision: 1 },
      { ...environment, copy: randomUUID() },
    ]) {
      await assert.rejects(service.prepare({ ...edit, environment: stale }), {
        reason: 'unavailable',
      });
      await assert.rejects(service.prepare({ ...read, environment: stale }), {
        reason: 'unavailable',
      });
    }
    for (const bad of [
      project === 'checkout'
        ? { fields: ['marker'] }
        : { table: 'reservations', fields: ['reference'] },
      { fields: [fields[0]!, fields[0]!] },
      { fields: [] },
      { offset: 1 },
      { filter: { field: 'marker', equals: 'pending' } },
      { table: table === 'orders' ? 'inventory' : 'orders' },
    ])
      await assert.rejects(service.prepare({ ...read, database: { ...database, ...bad } }), {
        reason: 'denied',
      });
    await assert.rejects(
      service.prepare({ ...edit, edit: { kind: 'update', before: 40, after: 40 } }),
      { reason: 'denied' },
    );
    assert.deepEqual(await service.list(), history);
    const intents: Parameters<typeof service.prepare>[0][] = [
      { ...base, action: 'facts', facts: environment },
      read,
      edit,
      { ...scoped, action: 'app logs' },
      { ...scoped, action: 'env stop' },
      { ...scoped, action: 'rerun', from: 'captured' },
      { ...scoped, action: 'checkpoint create', checkpoint: { label: 'before-review' } },
    ];
    const declined = new Set<string>();
    for (const intent of intents) {
      const plan = await service.prepare(intent);
      const { challenge, request } = plan;
      assert.equal(challenge.effect, intent.action);
      assert.equal(challenge.owner.target, capture);
      assert.equal(challenge.session, session);
      assert.equal(challenge.operation, request.operation);
      assert.equal(challenge.digest.slice(0, 12), request.reference);
      assert(!declined.has(request.operation));
      if (intent.action === 'db query') {
        assert.deepEqual(challenge.database?.fields, fields);
        assert.equal(challenge.database?.table, table);
        assert.equal(challenge.database?.copy, copy);
      }
      if (intent.action === 'db edit') {
        assert.equal(challenge.mutation?.copy, copy);
        assert.equal(challenge.mutation?.revision, 0);
        assert.equal(challenge.recipient, 'existing-local-working-copy');
      }
      const denied = await plan.claim(false, unexpected);
      assert.equal(denied.state, 'denied');
      assert.equal(denied.receipt?.reason, 'denied');
      assert.equal(denied.receipt?.id, request.operation);
      assert.equal(denied.receipt?.exit, 3);
      assert.equal(denied.cancellable, false);
      assert.equal(denied.recoverable, false);
      await assert.rejects(service.lookup(request, session), { reason: 'conflict' });
      await assert.rejects(service.lookup(request, randomUUID()), { reason: 'conflict' });
      await assert.rejects(plan.claim(false, unexpected), { reason: 'conflict' });
      await assert.rejects(plan.start(unexpected), { reason: 'denied' });
      await plan.withdraw();
      const entry = await service.read(request.operation);
      assert.deepEqual(entry.status, denied);
      assert.deepEqual(
        entry.events.map((e) => e.stage),
        ['finished'],
      );
      declined.add(request.operation);
    }
    assert.equal((await service.list()).length, history.length + intents.length);
    assert.deepEqual(await service.check(), initial);
    assert.deepEqual(unwrap(await client.environments.list()), before);
    assert.deepEqual(unwrap(await client.study.checkpoints()), checkpoints);
    assert.equal(unwrap(await client.investigations.verify(capture)).status, 'verified');
  } finally {
    service.history?.close();
  }
}
