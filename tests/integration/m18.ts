import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLocal, unwrap, Response, type Envelope } from '@freezeci/sdk';

// Runs only as a copied consumer outside the checkout. Never enroll the
// workflow as a native CI producer. Capture origin stays reported-local.
const env = process.env;
const revision = env.FREEZECI_APPROVED_SHA!;
const paired = env.FREEZECI_M182_LIVE === 'true';
assert(
  env.GITHUB_ACTIONS === 'true' &&
    env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_JOB === 'check' &&
    env.GITHUB_REPOSITORY_ID === '1494777878' &&
    env.GITHUB_ACTOR_ID === '222249489' &&
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_WORKFLOW_REF ===
      (paired
        ? 'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main'
        : 'toshifdotdev/freezeci/.github/workflows/m1-8.yml@refs/heads/main') &&
    env.GITHUB_SHA === revision &&
    /^[a-f0-9]{40}$/.test(revision) &&
    (paired
      ? env.FREEZECI_M182_TIER === 'live' && env.FREEZECI_M18_LIVE === undefined
      : env.FREEZECI_M18_LIVE === 'true'),
);
const fixture = realpathSync(process.cwd());
const install = realpathSync(import.meta.dirname);
assert(install !== fixture && !install.startsWith(fixture + '/'));
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), revision);
const images = () =>
  execFileSync('docker', ['image', 'ls', '-aq', '--no-trunc'], { encoding: 'utf8', timeout: 15000 })
    .trim()
    .split('\n');
const baseline = new Set(images());
assert(realpathSync(fileURLToPath(import.meta.resolve('@freezeci/sdk'))).startsWith(install + '/'));
const cli = join(install, 'node_modules/.bin/freezeci');
const root = mkdtempSync(join(tmpdir(), 'compat-home-'));
const home = join(root, 'vault');
const client = openLocal({ home, provider: 'secret-service' });
async function execute(plan: Envelope) {
  const result = await client.operations.execute(plan, {
    decide: async (p) => p.id === plan.id && p.digest === plan.digest,
  });
  assert.equal(result.requestId, plan.id);
  assert.equal(result.ok, true);
  return result;
}

let checkoutTarget: string | undefined;
async function journey(project: 'checkout' | 'reservation') {
  console.log('M18 phase live-capture');
  const capture = unwrap(
    await client.captures.plan({ project, revision, retries: 1, shard: 'compat' }),
  );
  assert.deepEqual(capture.action, {
    command: 'capture run',
    project,
    revision,
    retries: 1,
    shard: 'compat',
  });
  const recorded = await execute(capture);
  assert.equal(recorded.exit, 0);
  process.chdir(install);
  assert.equal(realpathSync(process.cwd()), install);
  const { items, total } = unwrap(await client.investigations.list({ project }));
  assert.equal(total, 2);
  const failure = items.find((item) => item.status === 'failed');
  const retry = items.find((item) => item.status === 'passed');
  assert(
    failure && retry && retry.investigation !== failure.investigation && retry.id !== failure.id,
  );
  const target = failure.id;
  const data = recorded.data as { attempts: unknown[]; issues: unknown[] };
  assert.deepEqual(data.issues, []);
  assert.equal(data.attempts.length, 2);
  for (const [index, item] of [failure, retry].entries()) {
    assert(item.origin === 'local' && item.integrity === 'verified' && item.attempt === index);
    assert.equal(item.comparisonOf, index ? target : null);
    assert.deepEqual(data.attempts[index], {
      id: item.id,
      retry: index,
      status: item.status,
      capture: 'complete',
      cleanup: 'succeeded',
      disposal: 'verified',
      comparisonOf: item.comparisonOf,
    });
  }
  const original = unwrap(await client.investigations.overview(target));
  assert(original.integrity === 'verified' && original.observation === 'mismatch');
  const cliRead = Response.parse(
    JSON.parse(
      execFileSync(cli, ['inspect', target, '--home', home, '--json'], { encoding: 'utf8' }),
    ),
  );
  assert(cliRead.ok);
  assert.deepEqual(cliRead.data, original);
  console.log('M18 phase live-restore');
  const restore = () =>
    client.operations.plan({ command: 'restore', target, mode: 'full', idleMinutes: 0 });
  const refused = await client.restores.execute(unwrap(await restore()), {
    decide: async () => false,
  });
  assert.equal(refused.problem?.reason, 'denied');
  assert.equal(unwrap(await client.environments.list()).total, 0);
  const launch = unwrap(await restore());
  let owned: string | undefined;
  assert.deepEqual(launch.action, { command: 'restore', target, mode: 'full', idleMinutes: 0 });
  let detached = false;
  try {
    try {
      await execute(launch);
      const copy = unwrap(await client.environments.list()).items.find(
        (w) => w.copy === launch.scope,
      );
      assert(
        copy?.verified &&
          copy.phase === 'running' &&
          copy.capture === target &&
          copy.generation === 1,
      );
      const replay = await client.restores.execute(launch, { decide: async () => false });
      assert.equal(replay.problem?.reason, 'replayed');
      assert.equal(unwrap(await client.environments.list()).total, 1);
      const action = {
        command: 'rerun',
        target: copy.copy,
        from: 'captured',
        browser: 'chromium',
      } as const;
      const inspect = { command: 'app inspect', target: copy.copy } as const;
      const info = unwrap(await client.study.plan(inspect));
      assert.deepEqual(info.action, inspect);
      const { payload } = (await execute(info)).data as {
        payload: { image: string; original: string };
      };
      assert(payload.image === payload.original && /^sha256:[a-f0-9]{64}$/.test(payload.image));
      assert(!baseline.has(payload.image) && images().includes(payload.image));
      owned = payload.image;
      console.log('M18 phase live-study');
      const unavailable = unwrap(await client.study.plan(action));
      assert.deepEqual(unavailable.action, action);
      const blocked = await client.study.execute(unavailable, {
        decide: async (p) => p.id === unavailable.id && p.digest === unavailable.digest,
      });
      assert(!blocked.ok && blocked.problem?.reason === 'tool' && blocked.exit === 5);
      assert.equal(
        (blocked.data as { payload: { classification: string } }).payload.classification,
        'unable-to-run',
      );
      assert.equal(unwrap(await client.study.resources()).total, 1);
      assert.deepEqual(unwrap(await client.environments.list()).items, [copy]);
      assert.deepEqual(unwrap(await client.investigations.overview(target)), original);
      process.chdir(fixture);
      assert.equal(
        execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        revision,
      );
      const experiment = unwrap(await client.study.plan(action));
      assert.deepEqual(experiment.action, action);
      const result = await execute(experiment);
      const data = result.data as {
        payload: {
          classification: string;
          startedFrom: string;
          retained: boolean;
          isolated: boolean;
        };
      };
      assert.equal(result.exit, 1);
      assert.equal(
        data.payload.classification,
        project === 'checkout' ? 'matching-failure' : 'different-failure',
      );
      assert.equal(data.payload.startedFrom, 'captured');
      assert(data.payload.isolated && data.payload.retained === false);
    } finally {
      console.log('M18 phase live-cleanup');
      process.chdir(install);
      const copy = unwrap(await client.environments.list()).items.find(
        (w) => w.copy === launch.scope,
      );
      if (
        copy &&
        copy.capture === target &&
        copy.generation === 1 &&
        copy.verified &&
        !copy.modified
      ) {
        const action = { command: 'env remove', target: copy.copy, generation: 1 } as const;
        const retire = unwrap(await client.operations.plan(action));
        assert.deepEqual(retire.action, action);
        await execute(retire);
      }
      assert.equal(unwrap(await client.environments.list()).total, 0);
      assert.equal(unwrap(await client.study.resources()).total, 0);
      detached = true;
    }
    assert(owned);
    if (paired) {
      assert.equal(unwrap(await client.investigations.verify(target)).status, 'verified');
      assert.deepEqual(unwrap(await client.investigations.overview(target)), original);
      // The independent checkout principal performs a second capture.
      // Retain the original verified build under custody until both finish.
      assert.deepEqual(new Set(images()), new Set([...baseline, owned]));
      const driver = join(fixture, 'tests/integration/m182.ts');
      assert.equal(realpathSync(driver), driver);
      execFileSync(
        process.execPath,
        [driver, home, project, target, install, ...(checkoutTarget ? [checkoutTarget] : [])],
        { stdio: 'inherit', timeout: 300000 },
      );
      assert.deepEqual(new Set(images()), new Set([...baseline, owned]));
      if (project === 'checkout') checkoutTarget = target;
    }
  } finally {
    if (detached && owned && !baseline.has(owned)) {
      if (images().includes(owned)) {
        if (paired) {
          const info = JSON.parse(
            execFileSync('docker', ['image', 'inspect', owned], {
              timeout: 15000,
              encoding: 'utf8',
              maxBuffer: 1048576,
            }),
          );
          assert.equal(info.length, 1);
          assert.equal(info[0].Id, owned);
          // An untagged pull can still have a named digest reference.
          // Never remove a referenced image or assume missing metadata is empty.
          for (const values of [info[0].RepoTags, info[0].RepoDigests])
            assert(values === null || (Array.isArray(values) && values.length === 0));
        }
        execFileSync('docker', ['image', 'rm', ...(paired ? ['--no-prune'] : []), owned], {
          timeout: 15000,
          stdio: 'pipe',
        });
      }
      const left = new Set(images());
      assert(!left.has(owned));
      if (paired) {
        assert.deepEqual(left, baseline);
        console.log('M182 app inventory', project, 'restored');
      }
    }
  }
  assert.equal(unwrap(await client.investigations.verify(target)).status, 'verified');
  assert.deepEqual(unwrap(await client.investigations.overview(target)), original);
  process.chdir(fixture);
  console.log('M18 verified', project);
}

try {
  unwrap(
    await client.storage.initialize({
      confirm: async (challenge) => challenge.action === 'storage init',
    }),
  );
  await journey('checkout');
  await journey('reservation');
} finally {
  process.chdir(fixture);
  client.close();
  rmSync(root, { recursive: true, force: true });
}
