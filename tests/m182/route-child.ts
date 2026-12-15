import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, lstatSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { sample } from '../fixtures/library-sample.ts';
import { library } from '../../packages/storage-local/dist/index.js';
import { access } from '../../packages/storage-local/dist/developer/plans.js';
import { push, put, history } from '../../packages/storage-local/dist/developer/records.js';
import { transaction } from '../../packages/storage-local/dist/database.js';
import { sha } from '../../packages/storage-local/dist/keys.js';
import { Notice, Response, type Envelope } from '@freezeci/contracts/v1';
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

// The child receives only the synthetic test vault on its existing
// protected descriptor. The two pending rows are test data, never commands.
export async function watchReceipts(home: string) {
  const o = { home, provider: 'protected-file' as const };
  const api = openService(o);
  const instant = Date.now();
  const [elapsed, open] = [randomUUID(), randomUUID()] as const;
  const before = await access(o, true, async (s) => {
    for (const id of [elapsed, open]) {
      const ended = id === elapsed;
      const created = ended ? instant - 360000 : instant;
      transaction(s.db, () =>
        put(s, {
          kind: 'operation',
          id,
          command: 'storage reconcile',
          digest: sha(id),
          scope: s.id,
          created,
          expires: created + 300000,
          cancel: false,
          events: [],
          result: null,
        }),
      );
      push(
        s,
        Notice.parse({
          schema: 'freezeci.progress/1',
          operation: id,
          stream: id,
          sequence: 1,
          elapsedMs: 0,
          stage: 'authorized',
          terminal: false,
          result: null,
        }),
      );
    }
    return { hash: s.state.hash, history: history(s) };
  });
  const now = Date.now;
  try {
    const missing = randomUUID();
    try {
      const denied = await api.recoverKeys(missing, {
        confirm: async (review) => {
          assert.equal(review.target, missing);
          Date.now = () => review.expires;
          return true;
        },
      });
      assert.equal(denied.problem?.reason, 'expired');
      assert.equal(denied.data, null);
    } finally {
      Date.now = now;
    }
    for (const test of ['expired', 'deadline', 'once', 'close']) {
      const id = test === 'expired' ? elapsed : open;
      const stream = api.watch(id, { follow: test !== 'once' });
      const first = await stream.next();
      assert(!first.done);
      assert.equal(first.value.event?.operation, id);
      assert.equal(first.value.event?.stage, 'authorized');
      assert(first.value.cursor);
      assert.equal(first.value.error, null);
      if (test === 'deadline') Date.now = () => instant + 360000;
      if (test === 'close') api.close();
      try {
        const next = await stream.next();
        if (test === 'once') assert(next.done);
        else {
          assert(!next.done);
          assert.equal(next.value.event, null);
          assert.equal(next.value.cursor, null);
          assert.equal(
            next.value.error?.problem?.reason,
            test === 'close' ? 'cancelled' : 'outcome-unknown',
          );
          assert((await stream.next()).done);
        }
      } finally {
        Date.now = now;
        await stream.return(undefined);
      }
    }
    await access(o, false, async (s) => {
      assert.equal(s.state.hash, before.hash);
      assert.deepEqual(history(s), before.history);
    });
  } finally {
    Date.now = now;
    api.close();
  }
}

// Only the synthetic vault created in this child is in scope. Preserve
// its signed object on a separate inode while testing a bad replacement.
export async function quarantine(home: string) {
  const o = { home, provider: 'protected-file' as const };
  const fixture = sample('service-quarantine', 16);
  const vault = library(o);
  try {
    const proposal = await vault.plan(fixture.input);
    await vault.execute(proposal, async (p) => p.digest === proposal.digest, fixture.parts);
  } finally {
    vault.close();
  }
  const api = openService(o);
  try {
    const initial = await api.verify(fixture.id);
    assert.equal(initial.data?.status, 'verified');
    const health = await api.health();
    assert.equal(health.data?.healthy, true);
    const original = await access(o, false, async (s) => {
      const ref = s.state.captures.get(fixture.id)!.parts.find((p) => p.role === 'manifest')!;
      assert.equal(ref.file, basename(ref.file));
      return join(s.root, 'objects', ref.file);
    });
    const backup = join(homedir(), randomUUID());
    assert.equal(existsSync(backup), false);
    const n = lstatSync(original);
    assert(n.isFile() && n.nlink === 1 && n.size > 0 && n.size < 300000);
    renameSync(original, backup);
    try {
      writeFileSync(original, Buffer.alloc(n.size), { mode: 0o600, flag: 'wx' });
      const replacement = lstatSync(original);
      try {
        const rejected = await api.verify(fixture.id);
        assert.equal(rejected.ok, false);
        assert.equal(rejected.problem?.reason, 'corrupt');
        assert.equal(rejected.data?.status, 'corrupt');
        const page = await api.overview(fixture.id);
        assert.equal(page.problem?.reason, 'corrupt');
        assert.equal(page.data?.manifest, null);
        assert.deepEqual(page.data?.components, []);
        const failed = await api.health();
        assert.equal(failed.problem?.reason, 'incomplete');
        assert.equal(failed.data?.healthy, false);
        assert.deepEqual(failed.data?.quarantine, [{ id: fixture.id, reason: 'corrupt' }]);
      } finally {
        const current = lstatSync(original);
        assert(
          current.isFile() &&
            current.nlink === 1 &&
            current.dev === replacement.dev &&
            current.ino === replacement.ino,
        );
        unlinkSync(original);
      }
    } finally {
      assert.equal(existsSync(original), false);
      const saved = lstatSync(backup);
      assert(saved.ino === n.ino && saved.dev === n.dev && saved.nlink === 1);
      renameSync(backup, original);
    }
    assert.deepEqual((await api.verify(fixture.id)).data, initial.data);
    const after = await api.health();
    assert.equal(after.data?.healthy, true);
    assert.equal(after.data?.head, health.data?.head);
    assert.equal(existsSync(backup), false);
  } finally {
    api.close();
  }
}
