import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { fresh } from './m19b-key.ts';
import { checked, folder, validate, type Proof } from './m19b-proof.ts';
const e = process.env;
assert(e.GITHUB_JOB === 'rehearse' && e.RUNNER_ENVIRONMENT === 'github-hosted' && !e.M19B_KEY);
const root = '/tmp/fz19b.' + randomBytes(4).toString('hex');
mkdirSync(root, { mode: 0o700 });
const { publicKey, pin, secret } = fresh();
const env: NodeJS.ProcessEnv = {
  ...e,
  EXPERIMENT: 'x' + 'a'.repeat(24),
  PUBLIC_RECIPIENT: publicKey,
  RECIPIENT_PIN: pin,
  GITHUB_OUTPUT: join(root, 'out'),
};
function run(args: string[]) {
  const p = spawnSync('dbus-run-session', ['--', 'bash', 'ci/m19b-session.sh', ...args], {
    env,
    stdio: ['ignore', 'inherit', 'ignore'],
  });
  assert.equal(p.status, 0);
}
try {
  const keys = join(root, 'keys');
  mkdirSync(keys, { mode: 0o700 });
  for (const bad of ['', '0'.repeat(64)]) {
    const check = spawnSync(process.execPath, ['tests/integration/m19b-enroll.ts'], {
      input: secret,
      env: { ...env, XDG_DATA_HOME: keys, RECIPIENT_PIN: bad },
    });
    assert.equal(check.status, 42);
    assert(!existsSync(join(keys, 'vault')));
  }
  console.log('M19B verified enrollment rejected missing and wrong pins before creating vault');
  run(['produce']);
  const output = readFileSync(env.GITHUB_OUTPUT!, 'utf8').trim();
  assert(output.startsWith('proof='));
  env.PROOF = output.slice(6);
  const proof = JSON.parse(env.PROOF) as Proof;
  validate(proof, env, false);
  checked(folder(), proof);
  for (const fault of [
    { attempt: '2' },
    { revision: 'f'.repeat(40) },
    { run: '0' },
    { exporter: proof.producer },
    { recipient: '0'.repeat(64) },
    { bytes: 110000001 },
    { parts: proof.parts.slice(1) },
  ]) {
    assert.throws(() => validate({ ...proof, ...fault }, env, false), assert.AssertionError);
  }
  assert.throws(() => checked(folder(), { ...proof, wire: '0'.repeat(64) }), assert.AssertionError);
  assert.throws(() => validate(proof, env, true), assert.AssertionError);
  console.log('M19B verified pin mismatch receipt mutation and same boot refusal');
  env.DOWNLOAD_MS = String(Date.now());
  run(['wrong']);
  const delivery = spawnSync('bash', ['ci/m19b-secret.sh'], {
    env: { ...env, M19B_KEY: secret.toString().trim() },
    stdio: ['ignore', 'inherit', 'ignore'],
  });
  assert.equal(delivery.status, 0);
} finally {
  secret.fill(0);
  rmSync(root, { recursive: true });
}
