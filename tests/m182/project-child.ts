import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { openLocal, unwrap } from '@freezeci/sdk';

const base = dirname(process.cwd());
assert(/^m182-project-[A-Za-z0-9]{6}$/.test(basename(base)));
assert.equal(process.cwd(), join(base, 'checkout'));
assert.equal(homedir(), join(base, 'home'));
const home = join(homedir(), 'unused');
const client = openLocal({ home });
const project = client.projects;
const path = 'freezeci.yaml';
const options = { selector: 'checkout-confirms', profile: 'checkout-pg17' };
const expected = readFileSync(
  new URL('../../docs/examples/checkout.yaml', import.meta.url),
  'utf8',
);
const legacy = readFileSync(new URL('../../freezeci.yaml', import.meta.url), 'utf8');
const id = /^[a-f0-9-]{36}$/;
try {
  for (const name of ['validate', 'migrate'] as const)
    assert.equal((await project.config(name)).problem?.reason, 'missing-config');
  const proposed = unwrap(await project.init(options));
  assert('yaml' in proposed.data && proposed.data.yaml === expected);
  assert.equal(
    (await project.init(options, { confirm: async () => false })).problem?.reason,
    'cancelled',
  );
  assert(!existsSync(path));
  const suffix = '\nPrivate recovery data retained until explicit removal.';
  let operation = '';
  const saved = await project.init(options, {
    confirm: async (p) => {
      assert.equal(operation, '');
      assert.equal(p.target, './' + path);
      assert.equal(p.action, 'apply');
      assert(id.test(p.operation) && /^[a-f0-9]{64}$/.test(p.digest));
      assert(p.expires > Date.now() && p.summary === proposed.human + suffix);
      operation = p.operation;
      return true;
    },
  });
  assert(saved.ok && id.test(operation));
  assert.equal(readFileSync(path, 'utf8'), expected);
  for (const change of [
    { profile: 'reservation-pg17' },
    { selector: 'another' },
    { trace: true },
    { comparison: true },
    { ci: true },
  ])
    assert.equal((await project.init(change)).problem?.reason, 'conflicting-policy');
  // Syntax validity alone cannot establish that a file describes
  // the application and database selected by project discovery.
  for (const [from, to, config] of [
    ['project: checkout', 'project: other', 'freezeci.identity.yaml'],
    ['service: store', 'service: another-app', 'freezeci.app.yaml'],
    ['service: orders', 'service: another-db', 'freezeci.database.yaml'],
  ] as const) {
    const changed = expected.replace(from, to);
    assert.notEqual(changed, expected);
    writeFileSync(config, changed, { flag: 'wx', mode: 0o600 });
    let decisions = 0;
    const settings = { ...options, config };
    const mismatch = await project.init(settings, {
      confirm: async () => {
        decisions++;
        return false;
      },
    });
    assert.equal(mismatch.problem?.reason, 'conflicting-policy');
    assert.equal(decisions, 0);
    const status = await project.doctor(settings);
    assert.equal(status.problem?.reason, 'unsupported');
    assert.equal(status.data?.exit, 2);
    assert(
      status.data && 'captureReady' in status.data.data && status.data.data.captureReady === false,
    );
    assert('restoreAuthorized' in status.data.data && status.data.data.restoreAuthorized === false);
    assert.equal(readFileSync(config, 'utf8'), changed);
    assert.equal(readFileSync(path, 'utf8'), expected);
  }
  const preview = unwrap(await project.recover(operation));
  assert.deepEqual(preview.data, {
    state: 'rollback',
    operation,
    from: createHash('sha256').update(expected).digest('hex'),
    to: null,
  });
  const refused = await project.recover(operation, {}, { confirm: async () => false });
  assert.equal(refused.problem?.reason, 'cancelled');
  assert.equal(readFileSync(path, 'utf8'), expected);
  let reviewed = false;
  const restored = unwrap(
    await project.recover(
      operation,
      {},
      {
        confirm: async (p) => {
          assert(!reviewed);
          reviewed = true;
          return (
            p.action === 'rollback' &&
            p.operation === operation &&
            p.target === './' + path &&
            p.expires > Date.now() &&
            /^[a-f0-9]{64}$/.test(p.digest) &&
            p.summary === preview.human + suffix
          );
        },
      },
    ),
  );
  assert(reviewed);
  assert('state' in restored.data && restored.data.state === 'restored');
  assert(!existsSync(path));
  writeFileSync(path, legacy, { flag: 'wx', mode: 0o600 });
  assert.equal((await project.config('validate')).problem?.reason, 'legacy');
  const migration = unwrap(await project.config('migrate'));
  assert('preview' in migration.data && migration.data.preview === true);
  assert.equal(readFileSync(path, 'utf8'), legacy);
  assert(!existsSync(home));
} finally {
  client.close();
}
process.stdout.write('verified');
