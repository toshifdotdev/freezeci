import assert from 'node:assert/strict';
import crypto, { randomBytes } from 'node:crypto';
import processes, { spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { captureSample, initialize, library, type SampleOptions } from '@freezeci/local';
import type { Writable } from 'node:stream';
import { CaptureError } from '../../packages/storage-local/dist/capture/process.js';

const approve = async () => true;
const domain = Buffer.from('freezeci.capture/1\0');
// Scoped to this test process. Never expose fault switches to a producer or project.
async function faulted(input: SampleOptions, mode: 'signing' | 'archive' | 'interrupt') {
  const sign = crypto.sign,
    launch = processes.spawn;
  let injected = 0;
  try {
    crypto.sign = new Proxy(sign, {
      apply(fn, receiver, args) {
        const bytes = args[1];
        if (
          mode !== 'archive' &&
          Buffer.isBuffer(bytes) &&
          bytes.subarray(0, domain.length).equals(domain)
        ) {
          injected++;
          if (mode === 'interrupt') process.kill(process.pid, 'SIGKILL');
          throw Error('signing disabled');
        }
        return Reflect.apply(fn, receiver, args);
      },
    });
    processes.spawn = new Proxy(launch, {
      apply(fn, receiver, args) {
        const command = args[1];
        if (
          mode === 'archive' &&
          args[0] === 'docker' &&
          Array.isArray(command) &&
          command.at(-3) === 'image' &&
          command.at(-2) === 'save'
        ) {
          injected++;
          throw new CaptureError('archive');
        }
        return Reflect.apply(fn, receiver, args);
      },
    });
    syncBuiltinESMExports();
    const result = await captureSample(input, approve);
    assert.equal(injected, 1);
    return result;
  } finally {
    crypto.sign = sign;
    processes.spawn = launch;
    syncBuiltinESMExports();
  }
}
function options(root: string, revision: string, shard: string): SampleOptions {
  return {
    project: 'reservation',
    mode: 'ci',
    home: join(root, shard),
    revision,
    shard,
    provider: 'disposable',
    enabled: true,
    retries: 0,
  };
}
async function worker(root: string, phase: string) {
  const input = {
    ...options(root, process.env.FREEZECI_APPROVED_SHA!, 'interrupted'),
    provider: 'headless' as const,
  };
  if (phase === 'init') return initialize(input, approve);
  if (phase === 'interrupt') return faulted(input, 'interrupt');
  assert.equal(phase, 'recover');
  const api = library(input);
  try {
    const before = await api.check();
    assert.equal(before.repair.length, 1);
    assert.equal(before.accounting.residualFiles, 3);
    assert.ok(before.accounting.staged > 0 && before.accounting.reserved > 0);
    assert.equal((await api.list()).length, 0);
    await api.execute(await api.plan({ action: 'reconcile' }), approve);
    const after = await api.check();
    assert.equal(after.repair.length, 0);
    assert.equal(after.accounting.reserved, 0);
    assert.equal(after.accounting.quarantined, before.accounting.staged);
    assert.equal(after.next, 'review');
    assert.equal((await api.list()).length, 0);
    assert.equal(
      (await api.execute(await api.plan({ action: 'reconcile' }), approve)).status,
      'unchanged',
    );
  } finally {
    api.close();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  await worker(process.argv[2]!, process.argv[3]!);
}
async function interruptFramework(input: SampleOptions) {
  const trigger = new AbortController();
  const launch = processes.spawn;
  try {
    processes.spawn = new Proxy(launch, {
      apply(fn, receiver, args) {
        const child = Reflect.apply(fn, receiver, args);
        if (args[0] === process.execPath && args[1]?.[0] === 'node_modules/@playwright/test/cli.js')
          queueMicrotask(() => trigger.abort());
        return child;
      },
    });
    syncBuiltinESMExports();
    const trial = await captureSample(input, approve, trigger.signal);
    assert.equal(trigger.signal.aborted, true);
    assert.deepEqual(trial.child, { kind: 'signal', signal: 'SIGTERM' });
    assert.equal(trial.attempts.length, 0);
    assert.deepEqual(trial.issues, ['framework']);
    assert.equal(trial.physical, 0);
  } finally {
    processes.spawn = launch;
    syncBuiltinESMExports();
  }
}
async function restart(root: string) {
  const secret = randomBytes(32);
  try {
    for (const phase of ['init', 'interrupt', 'recover']) {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), root, phase], {
        env: { ...process.env, TMPDIR: root },
        stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      });
      const done = once(child, 'close');
      (child.stdio[3] as Writable).end(secret);
      const [code, signal] = await done;
      console.log('M13 finalizer', phase, code, signal);
      if (phase === 'interrupt') assert.equal(signal, 'SIGKILL');
      else assert.equal(code, 0);
    }
  } finally {
    secret.fill(0);
  }
}
export async function faults(root: string, revision: string) {
  for (const mode of ['manual', 'archive', 'signing'] as const) {
    const input = options(root, revision, mode);
    await initialize(input, approve);
    const trial =
      mode === 'manual'
        ? await captureSample(
            { ...input, manualCleanup: true },
            async (review) => review.boundary === 'manual',
          )
        : await faulted(input, mode);
    const a = trial.attempts[0];
    console.log(
      'M13 injected',
      mode,
      trial.child.kind,
      trial.issues.join(','),
      a?.capture,
      a?.record?.order,
    );
    assert.deepEqual(trial.child, { kind: 'exit', code: 1 });
    assert.ok(a && a.status === 'failed' && a.cleanup === 'succeeded' && a.disposal === 'verified');
    assert.deepEqual(trial.issues, [mode]);
    const api = library(input);
    try {
      const health = await api.check();
      console.log(
        'M13 fault accounting',
        mode,
        health.accounting.residualFiles,
        health.accounting.reserved,
        health.repair.length,
      );
      assert.equal(health.accounting.reserved, 0);
      assert.equal(health.repair.length, 0);
      if (mode === 'signing') {
        assert.equal(a.capture, 'signing');
        assert.equal(a.record, null);
        assert.equal(health.accounting.residualFiles, 3);
        assert.equal((await api.list()).length, 0);
      } else {
        assert.equal(a.capture, 'partial');
        assert.equal(a.record?.issue, mode);
        assert.equal(a.record?.order, mode === 'manual' ? 'manual' : 'proved');
        const item = await api.verify(a.id);
        assert.equal(item.origin, 'synthetic-application');
        assert.equal(item.status, 'incomplete');
        assert.equal(item.executable, false);
        assert.ok(item.components.some((c) => c.role === 'database'));
        assert.equal(
          item.components.some((c) => c.role === 'image'),
          mode === 'manual',
        );
        assert.equal(health.accounting.residualFiles, 0);
      }
    } finally {
      api.close();
    }
  }
  const terminate = options(root, revision, 'signal');
  await initialize(terminate, approve);
  await interruptFramework({ ...terminate, enabled: false });
  await interruptFramework(terminate);
  const api = library(terminate);
  try {
    assert.equal((await api.check()).healthy, true);
    assert.equal((await api.operations()).length, 0);
  } finally {
    api.close();
  }
  console.log('M13 paired supervised Playwright SIGTERM preserved without an invented attempt');
  await restart(root);
  console.log(
    'M13 manual order, partial image, signing denial and interrupted claim reconciliation verified',
  );
}
