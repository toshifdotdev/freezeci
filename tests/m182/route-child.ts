import { Response, type Envelope } from '@freezeci/contracts/v1';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { openService } from '@freezeci/local';
import { command, version } from '../../apps/cli/dist/commands.js';

// Caller supplies a single synthetic provider context backed by descriptor 3.
// No grant, confirmation or effect is supplied to command().
export async function previews(home: string, plan: Envelope) {
  const api = openService({ home, provider: 'protected-file' });
  const id = randomUUID(),
    hash = 'c'.repeat(64);
  const read = async (args: string[], reason?: string) => {
    assert(!args.includes('--apply'));
    const output = await command([
      ...args,
      '--provider',
      'protected-file',
      '--home',
      home,
      '--json',
      '--non-interactive',
    ]);
    assert.equal(output.stderr, '');
    const r = Response.parse(JSON.parse(output.stdout));
    assert.equal(r.exit, output.exit);
    assert.equal(r.ok, !reason);
    assert.equal(r.problem?.reason, reason);
    return r;
  };
  try {
    for (const args of [
      ['storage', 'usage'],
      ['storage', 'operations'],
      ['storage', 'retention'],
      ['storage', 'health'],
      ['storage', 'check'],
      ['automation', 'list'],
      ['operation', 'list'],
      ['env', 'list'],
      ['list'],
    ])
      assert.equal((await read(args)).status, 'ok');
    for (const args of [
      ['operation', 'cancel', id],
      ['automation', 'revoke', id],
      ['trust', 'recover', id],
      ['exchange', 'init'],
      ['storage', 'limits', '10000000000', '536870912', '12'],
      ['storage', 'limits', '10000000000', '536870912', '10', '71', '91'],
    ])
      assert.equal((await read(args)).status, 'preview');
    await read(['storage', 'limits', '100', 'bad', '9'], 'usage');
    await read(['trust', 'inspect', hash], 'unavailable');
    const trust = await api.trust();
    assert(trust.data);
    const key = trust.data.signers[0]!;
    assert.deepEqual((await read(['trust', 'inspect', key.fingerprint])).data, key);
    await read(['trust', 'verify-backup', id], 'missing-key');
    await read(['inspect', id, '--section', 'timing', '--metadata-only'], 'usage');
    await read(['compare', id, randomUUID()], 'unavailable');
    const reported = await command(['version', '--json', '--non-interactive']);
    assert.equal(reported.exit, 0);
    assert.equal(reported.stderr, '');
    assert.deepEqual(Response.parse(JSON.parse(reported.stdout)).data, {
      version,
      protocols: ['freezeci.local/1', 'freezeci.progress/1', 'freezeci.local-plan/1'],
    });
    const shell = await command(['completion', 'bash', '--json']);
    assert.equal(shell.exit, 0);
    assert.equal(shell.stderr, '');
    const script = Response.parse(JSON.parse(shell.stdout)).data;
    assert(
      typeof script === 'string' &&
        script.startsWith("complete -W '") &&
        script.endsWith("' freezeci"),
    );
    for (const verb of ['verify', 'pin', 'unpin']) await read([verb, id], 'unavailable');
    for (const mode of ['full', 'database', 'database-only'])
      await read(['restore', id, '--mode', mode], 'unavailable');
    await read(['restore', id, '--mode', 'other'], 'mode');
    await read(['trust', 'revoke', hash], 'untrusted');
    await read(['env', 'reconcile', id], 'state');
    await read(['env', 'watch', id], 'unavailable');
    await read(['operation', 'watch', id], 'unavailable');
    await read(['operation', 'recover', id], 'unavailable');
    await read(['storage', 'recover', id], 'unavailable');
    await read(['storage', 'sweep', id], 'unavailable');
    await read(['env', 'inspect', id], 'unavailable');
    await read(['exchange', 'identity'], 'missing-key');
    for (const action of ['trust', 'revoke'])
      await read(
        ['exchange', action, id, '--role', 'producer', '--fingerprint', hash],
        'missing-key',
      );
    await read(['exchange', 'adopt', 'absent.freezeci'], 'missing-key');
    for (const flags of [
      ['export', id, '--mode', 'full'],
      ['report', id, '--kind', 'log'],
    ])
      await read(
        [
          'exchange',
          ...flags,
          '--file',
          'synthetic.freezeci',
          '--recipient',
          'age1' + 'a'.repeat(58),
        ],
        'destination',
      );
    for (const action of ['capture', 'ci']) {
      await read([action, 'run', 'checkout', '--profile', 'reservation'], 'usage');
      await read([action, 'run', '--revision', '0'.repeat(40)], 'missing-target');
      await read([action, 'run', 'checkout', '--revision', 'incorrect'], 'usage');
    }
    for (const scope of ['capture', 'env', 'study', 'exchange'] as const)
      assert.equal((await api.apply(plan, {}, scope)).problem?.reason, 'denied');
    for (const scope of ['exchange', true] as const)
      assert.equal((await api.plan(plan.action, {}, scope)).problem?.reason, 'denied');
    const abort = new AbortController();
    abort.abort();
    const results = [];
    for await (const value of api.watch(id, { signal: abort.signal, follow: true }))
      results.push(value);
    assert.equal(results.length, 1);
    assert.equal(results[0]?.error?.problem?.reason, 'cancelled');
    const answer = await api.recoverKeys(id, { confirm: async () => false });
    assert.equal(answer.problem?.reason, 'denied');
    assert.equal((await api.activity()).data?.total, 0);
    assert.equal((await api.grants()).data?.total, 0);
  } finally {
    api.close();
  }
}
