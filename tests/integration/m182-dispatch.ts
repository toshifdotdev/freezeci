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
