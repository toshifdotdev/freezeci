import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDispatch } from '@freezeci/storage-local';
import { success, failure } from '@freezeci/local';
import { Envelope, Response, unwrap, type LocalClient, type Study } from '@freezeci/sdk';
import { command } from '../../apps/cli/dist/commands.js';

// Exercise the public CLI router using the instrumented workspace entry.
// This helper never supplies --apply or a terminal. The SDK and the scoped dispatch port below
// receive explicit, command-specific one-use decisions.
export async function studyEvidence(
  client: LocalClient,
  home: string,
  project: 'checkout' | 'reservation',
  capture: string,
  target: string,
  run: string,
) {
  assert(process.argv[2] === '--workspace-native' && process.env.FREEZECI_M182_LIVE === 'true');
  const original = unwrap(await client.investigations.overview(capture));
  const work = unwrap(await client.environments.list());
  assert.equal(work.total, 1);
  assert.equal(work.items[0]?.copy, target);
  const cli = async (...args: string[]) => {
    assert(!args.includes('--apply'));
    const r = await command([...args, '--home', home, '--json', '--non-interactive']);
    assert.equal(r.stderr, '');
    const value = Response.parse(JSON.parse(r.stdout));
    assert.equal(value.exit, r.exit);
    assert(value.ok);
    return value;
  };
  for (const section of ['timing', 'trust', 'components', 'metadata'] as const) {
    const args = section === 'metadata' ? ['--metadata-only'] : ['--section', section];
    const value = await cli('inspect', capture, ...args);
    assert.deepEqual(value.data, unwrap(await client.investigations.section(capture, section)));
  }
  assert.deepEqual(
    (await cli('storage', 'dependencies', capture)).data,
    unwrap(await client.storage.dependencies(capture)),
  );
  const preview = async (action: Study, ...flags: string[]) => {
    const result = await cli(...action.command.split(' '), action.target, ...flags);
    assert.equal(result.status, 'preview');
    const plan = Envelope.parse(result.data);
    assert.deepEqual(plan.action, action);
    assert.equal(plan.id, result.requestId);
    const peer = unwrap(await client.study.plan(action));
    assert.equal(plan.head, peer.head);
    assert.deepEqual(plan.details.source, peer.details.source);
    assert.notEqual(plan.id, peer.id);
  };
  const table = project === 'checkout' ? ('orders' as const) : ('inventory' as const);
  await preview(
    { command: 'db rows', target, query: { table, direction: 'asc', limit: 10 } },
    '--table',
    table,
  );
  await preview(
    { command: 'db edit', target, edit: { kind: 'insert', key: 3, value: 40 } },
    '--change',
    'insert',
    '--key',
    '3',
    '--after',
    '40',
  );
  await preview({ command: 'env reset', target, source: 'original', loss: 'safety' });
  await preview({ command: 'env compare', target, other: 'original' }, '--other', 'original');
  await preview(
    { command: 'rerun', target, from: 'clean', browser: 'chromium' },
    '--from',
    'clean',
  );
  const before = unwrap(await client.study.checkpoints());
  assert.equal(before.total, 0);
  async function execute(action: Study) {
    const plan = unwrap(await client.study.plan(action));
    assert.deepEqual(plan.action, action);
    assert.equal(plan.details.capture, capture);
    const result = await client.study.execute(plan, {
      decide: async (p) => p.id === plan.id && p.digest === plan.digest,
    });
    assert.equal(result.requestId, plan.id);
    assert(result.ok);
    const envelope = result.data as {
      target: string;
      issue: string | null;
      payload: Record<string, unknown>;
    };
    assert.equal(envelope.issue, null);
    assert.equal(envelope.target, action.target);
    const stored = unwrap(await client.operations.show(plan.id));
    if (
      ['finding list', 'finding record', 'checkpoint compare', 'env compare'].includes(
        action.command,
      )
    ) {
      assert.deepEqual(stored.result?.data, { redacted: true });
    }
    return envelope.payload;
  }
  assert.equal((await execute({ command: 'trace status', target })).status, 'excluded');
  assert.equal((await execute({ command: 'app logs', target })).daemon, 'disabled');
  assert.equal((await execute({ command: 'app files', target })).access, 'digest-only');
  assert.deepEqual((await execute({ command: 'db history', target })).edits, []);
  const compare = await execute({ command: 'rerun compare', target, run });
  assert.equal(compare.original, capture);
  const note = {
    command: 'finding record',
    target,
    experiment: run,
    counterevidence: null,
    observation: 'captured-replay',
    hypothesis: 'isolated-observation',
    review: 'inconclusive',
  } as const;
  const item = await execute(note);
  assert.deepEqual(item.fields, note);
  const listed = await execute({ command: 'finding list', target });
  assert.deepEqual(listed.findings, [item]);
  const cp = await execute({ command: 'checkpoint create', target, label: 'before-review' });
  assert.equal(cp.verified, true);
  const first = String(cp.id);
  const second = String(
    (await execute({ command: 'checkpoint create', target, label: 'after-review' })).id,
  );
  assert.notEqual(first, second);
  assert.equal(unwrap(await client.study.checkpoints()).total, 2);
  const pair = { command: 'checkpoint compare', target: first, other: second } as const;
  await preview(pair, '--other', second);
  const aligned = await execute(pair);
  assert.equal(aligned.alignment, 'stable-keys');
  const tables = aligned.tables as { changes: unknown[] }[];
  assert(tables.length > 0 && tables.every((row) => row.changes.length === 0));
  if (project === 'checkout') await compareAsTab(home, client, capture, first, second);
  for (const key of [first, second]) {
    const view = await execute({ command: 'checkpoint show', target: key });
    assert.equal(view.verified, true);
    assert.equal(view.id, key);
    assert.equal(view.application, 'authenticated-archive');
    const removed = await execute({ command: 'checkpoint remove', target: key });
    assert.equal(removed.removed, key);
  }
  assert.deepEqual(unwrap(await client.study.checkpoints()), before);
  const blocked = await client.study.plan({ command: 'app preview', target, browser: 'headed' });
  assert.equal(blocked.problem?.reason, 'unsupported');
  const ready = await execute({ command: 'app preview', target, browser: 'chromium' });
  assert.equal(ready.content, 'ready');
  assert.equal(ready.permission, 'readiness-only');
  assert.deepEqual(unwrap(await client.environments.list()), work);
  assert.deepEqual(unwrap(await client.investigations.overview(capture)), original);
}

// Reuse the two verified synthetic checkpoints, without taking another copy.
// Database access is a separate permission even when the pair is unchanged.
async function compareAsTab(
  home: string,
  client: LocalClient,
  capture: string,
  first: string,
  second: string,
) {
  assert(process.argv[2] === '--workspace-native' && process.env.FREEZECI_M182_LIVE === 'true');
  const store = { home, provider: 'secret-service' as const };
  const scope = {
    project: 'checkout',
    capture,
    history: true,
    workingCopies: true,
    reviewCheckpoints: true,
  } as const;
  const selected = { table: 'orders', page: 1, changesOnly: false };
  const fields = ['status', 'amount_cents'];
  const session = randomUUID();
  const request = { session, sequence: 0, subject: null, action: 'checkpoint compare' } as const;
  const pair = { id: first, other: second };
  const before = unwrap(await client.study.checkpoints());
  for (const rows of [false, true]) {
    const port = await openDispatch(store, rows ? { ...scope, reviewDatabase: true } : scope, {
      success(id, data, command) {
        assert(command === 'checkpoint compare');
        assert('issue' in data && data.issue === null);
        return success(command, id, data, 'complete');
      },
      failure(id, error, command) {
        assert(command === 'checkpoint compare');
        return failure(command, id, error, true);
      },
    });
    try {
      const { revision } = await port.check();
      assert(port.checkpoints);
      await assert.rejects(
        port.checkpoints(revision, () => false),
        { reason: 'conflict' },
      );
      const page = await port.checkpoints(revision, () => true);
      assert.equal(page.more, false);
      assert.equal(page.compareRows, rows);
      assert.equal(page.items.length, 2);
      assert.deepEqual(new Set(page.items.map((item) => item.id)), new Set([first, second]));
      for (const entry of page.items) {
        assert(!entry.ancestor && !entry.parent && entry.dependents === 0);
        assert.equal(entry.label, entry.id === first ? 'before-review' : 'after-review');
        assert(entry.bytes > 0 && entry.mode === 'full');
      }
      const prior = await port.list();
      const prepare = (checkpoint: NonNullable<Parameters<typeof port.prepare>[0]['checkpoint']>) =>
        port.prepare({ ...request, checkpoint });
      if (!rows) {
        await assert.rejects(prepare({ ...pair, selection: selected }), { reason: 'denied' });
        await assert.rejects(prepare({ ...pair, other: first }), { reason: 'denied' });
        await assert.rejects(prepare({ ...pair, id: randomUUID() }), { reason: 'unavailable' });
      } else {
        for (const patch of [{ page: 0 }, { page: 12 }, { table: 'inventory' }])
          await assert.rejects(prepare({ ...pair, selection: { ...selected, ...patch } }), {
            reason: 'denied',
          });
      }
      assert.deepEqual(await port.list(), prior);
      const plan = await prepare(rows ? { ...pair, selection: selected } : pair);
      const proof = structuredClone(plan.challenge);
      const { operation, reference } = plan.request;
      assert(
        proof.effect === request.action &&
          proof.operation === operation &&
          proof.session === session,
      );
      assert(proof.owner.target === capture && proof.project === scope.project && proof.native);
      assert.equal(proof.recipient, 'requesting-paired-tab');
      assert.equal(proof.digest.slice(0, 12), reference);
      assert.deepEqual(proof.checkpoint?.request, {
        command: request.action,
        target: first,
        other: second,
      });
      assert.deepEqual(proof.checkpoint?.page, rows ? { ...selected, fields } : undefined);
      const guard = () => {
        assert.deepEqual(plan.challenge, proof);
        assert(Date.now() < proof.expires);
      };
      assert.equal((await plan.claim(true, guard)).state, 'queued');
      let deliveries = 0;
      await plan.start(guard, undefined, undefined, (result) => {
        deliveries++;
        assert.deepEqual(
          result.tables.map((item) => item.table),
          ['orders', 'payments', 'deliveries'],
        );
        assert(
          result.tables.every(
            (item) =>
              item.left === item.right &&
              item.modified === 0 &&
              item.removed === 0 &&
              item.added === 0,
          ),
        );
        const { detail } = result;
        if (!rows) {
          assert.equal(detail, null);
          return;
        }
        assert(
          detail && detail.table === selected.table && detail.page === 1 && !detail.changesOnly,
        );
        assert.deepEqual(detail.fields, fields);
        assert(detail.total === 1 && detail.records.length === 1);
        const record = detail.records[0]!;
        assert.deepEqual(Object.keys(record).sort(), ['after', 'before', 'join']);
        assert(
          record.before?.length === fields.length &&
            record.before[0] === 'pending' &&
            record.before[1] === '2400',
        );
        assert.deepEqual(record.after, record.before);
        assert.notEqual(record.join, first);
        assert.notEqual(record.join, second);
      });
      assert.equal(deliveries, 1);
      const stored = unwrap(await client.operations.show(operation));
      assert(stored.result?.ok && JSON.stringify(stored.result.data) === '{"redacted":true}');
      assert.equal(stored.events.filter((event) => event.terminal).length, 1);
      for (const event of stored.events) {
        assert.equal(event.operation, operation);
        if (event.terminal)
          assert(
            event.result?.ok &&
              event.result.requestId === operation &&
              JSON.stringify(event.result.data) === '{"redacted":true}',
          );
        else assert.equal(event.result, null);
      }
      const receipt = await port.lookup(plan.request, session);
      assert.equal(receipt?.state, 'complete');
      assert.equal(receipt?.receipt?.exit, 0);
      await assert.rejects(port.lookup(plan.request, randomUUID()), { reason: 'conflict' });
      await assert.rejects(plan.claim(true, guard), { reason: 'conflict' });
      assert.equal(deliveries, 1);
      assert.deepEqual(unwrap(await client.study.checkpoints()), before);
    } finally {
      port.history?.close();
    }
  }
}
