import assert from 'node:assert/strict';
import { Envelope, Response, unwrap, type LocalClient, type Study } from '@freezeci/sdk';
import { command } from '../../apps/cli/dist/commands.js';

// Exercise the public CLI router using the instrumented workspace entry.
// This helper never supplies --apply or a terminal. Only the SDK below
// receives explicit, command-specific one-use decisions.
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
