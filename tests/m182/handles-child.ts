import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync, writeFileSync } from 'node:fs';
import { Envelope, canonical } from '@freezeci/contracts/v1';
import { initialize, library } from '../../packages/storage-local/dist/index.js';
import { withProvider, sha, signature } from '../../packages/storage-local/dist/keys.js';
import { backup, verifyBackup } from '../../packages/storage-local/dist/ledger.js';
import {
  access,
  validate,
  proposeChange,
} from '../../packages/storage-local/dist/developer/plans.js';
import {
  register,
  start,
  get,
  history,
} from '../../packages/storage-local/dist/developer/records.js';

const root = homedir();
assert(/^m182-handles-[A-Za-z0-9]{6}$/.test(basename(root)));
const o = { home: join(root, 'vault'), provider: 'protected-file' as const };
const op = process.argv[2];
const ids = join(root, 'requests');
await withProvider(o.provider, async () => {
  if (op === 'init') {
    const initialized = await initialize(
      o,
      async (item) => item.home === o.home && item.provider === o.provider,
    );
    assert.equal(initialized.initialized, true);
    const p = await proposeChange(
      o,
      {
        command: 'storage limits',
        limits: { capacity: 10000000000, minimumFree: 536870912, days: 12 },
      },
      randomUUID(),
    );
    await access(o, true, async (s) => {
      validate(s, p);
      // This is an internal signed record fixture for a nonexistent capture,
      // never submitted to perform or a resource executor.
      const { signature: original, digest: previous, ...body } = p;
      assert(original && previous);
      const next = {
        ...body,
        action: { command: 'restore', mode: 'database-only', idleMinutes: 0, target: randomUUID() },
      };
      const digest = sha(canonical(next));
      const plan = Envelope.parse({
        ...next,
        digest,
        signature: signature(s.ring.ledger.private, Buffer.from('freezeci.local-plan/1/' + digest)),
      });
      validate(s, plan);
      writeFileSync(ids, JSON.stringify({ plan, grant: randomUUID(), receipt: randomUUID() }), {
        flag: 'wx',
        mode: 0o600,
      });
    });
    return;
  }
  const doc = JSON.parse(readFileSync(ids, 'utf8'));
  const plan = Envelope.parse(doc.plan);
  const grant = String(doc.grant),
    receipt = String(doc.receipt);
  if (op === 'watch') {
    const { watchReceipts, quarantine } = await import('./route-child.ts');
    await watchReceipts(o.home);
    await quarantine(o.home);
    return;
  }
  if (op === 'routes') {
    const { previews } = await import('./route-child.ts');
    await previews(o.home, plan);
    return;
  }
  if (op === 'recover') {
    const store = library(o);
    try {
      assert.deepEqual(await store.recoverKeys(receipt, async (id) => id === receipt), {
        backup: receipt,
        restored: true,
      });
    } finally {
      store.close();
    }
  }
  await access(o, true, async (s) => {
    validate(s, plan);
    const enroll = () => register(s, plan, grant);
    const consume = () => start(s, plan, grant);
    const status = () => {
      const entry = get(s, grant);
      assert(entry?.kind === 'grant');
      return entry.state;
    };
    switch (op) {
      case 'deny-backup':
        assert.throws(() => backup(s, receipt), { reason: 'denied' });
        assert.throws(() => verifyBackup(s, receipt), { reason: 'missing-key' });
        break;
      case 'backup':
        backup(s, receipt);
        break;
      case 'verify':
        assert.deepEqual(verifyBackup(s, receipt), {
          backup: receipt,
          matched: true,
          offsiteCopyVerified: false,
        });
        break;
      case 'wrong-backup':
        assert.throws(() => verifyBackup(s, receipt), { reason: 'locked' });
        break;
      case 'recover':
        assert.equal(history(s).length, 0);
        break;
      case 'deny':
        assert.throws(enroll, { reason: 'denied' });
        assert.equal(history(s).length, 0);
        break;
      case 'enroll':
        assert.equal(enroll().status, 'active');
        assert.equal(status(), 'active');
        break;
      case 'duplicate':
        assert.throws(enroll, { reason: 'conflict' });
        assert.equal(history(s).length, 1);
        break;
      case 'repeat-plan':
        assert.throws(() => register(s, plan, randomUUID()), { reason: 'conflict' });
        assert.equal(history(s).length, 1);
        break;
      case 'mismatch':
        assert.throws(consume, { reason: 'denied' });
        assert.equal(status(), 'active');
        assert.equal(get(s, plan.id), undefined);
        break;
      case 'consume':
        consume();
        assert.equal(status(), 'spent');
        assert.equal(get(s, plan.id)?.kind, 'operation');
        break;
      case 'replay':
        assert.throws(consume, { reason: 'conflict' });
        assert.equal(status(), 'spent');
        assert.equal(history(s).length, 2);
        break;
      default:
        throw Error('unknown scenario');
    }
    assert.equal(s.state.hash, plan.head);
    assert.equal(s.state.work.size + s.state.ops.size + s.state.captures.size, 0);
  });
});
process.stdout.write('verified');
