import { faults } from './m15-faults.ts';
import { controls, independent, current, sentinel } from './m15-controls.ts';
import { captureSample, environments, initialize, library, type Experiment } from '@freezeci/local';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { docker } from '../../packages/storage-local/dist/capture/process.js';
import { code } from '../../packages/storage-local/dist/restore/types.js';
const phase = process.argv[2],
  root = process.argv[3]!;
const yes = async () => true;
let step = 'start';
async function sample(project: string) {
  const home = join(root, project);
  const options = { home, provider: 'secret-service' as const };
  const ids = join(root, project + '.ids');
  if (phase === 'produce') {
    step = 'init';
    await initialize(options, yes);
    step = 'capture';
    const request = {
      ...options,
      mode: 'ci' as const,
      project,
      shard: project,
      retries: 1,
      enabled: true,
      revision: process.env.FREEZECI_APPROVED_SHA!,
    };
    const trial = await captureSample(
      request,
      async (p) => p.project === project && p.enabled && p.revision === request.revision,
    );
    const [a, b] = trial.attempts;
    assert.deepEqual(trial.child, { kind: 'exit', code: 0 });
    assert.ok(
      a?.status === 'failed' &&
        b?.status === 'passed' &&
        b.record?.comparisonOf === a.id &&
        trial.attempts.every(
          (x) => x.capture === 'complete' && x.cleanup === 'succeeded' && x.disposal === 'verified',
        ),
    );
    const omitted = await captureSample({ ...request, retries: 0, omitImage: true }, yes);
    const third = omitted.attempts[0];
    assert.ok(third?.capture === 'partial' && third.record?.issue === 'omitted');
    writeFileSync(ids, JSON.stringify([a.id, b.id, third.id]), { mode: 0o600 });
    console.log(
      'M15 captured',
      project,
      'failure comparison and explicit omission, producer disposed',
    );
    return;
  }
  assert.equal(phase, 'restore');
  assert.ok(!existsSync('examples/' + project + '/src/live.ts'));
  const [capture, retry, omitted] = JSON.parse(readFileSync(ids, 'utf8')) as [
    string,
    string,
    string,
  ];
  const api = environments(options),
    store = library(options);
  async function act(value: Experiment) {
    step = value.action;
    const start = performance.now();
    const review = await api.preview(value);
    if (review.result !== 'preview') {
      console.log('M15 preview blocked', step, review.reason);
      throw Error('preview');
    }
    const approval = Math.round(performance.now() - start);
    const result = await api.apply(review.plan, yes);
    if (!('copy' in result) || result.result !== 'complete') {
      console.log(
        'M15 operation failed',
        step,
        result.reason,
        'checks' in result ? result.checks.at(-1)?.name : 'preflight',
        'phase' in result ? result.phase : 'none',
      );
      throw Error('apply');
    }
    if (value.action === 'restore' || value.action === 'resume' || value.action === 'stop')
      console.log(
        'M15 timing',
        JSON.stringify({
          project,
          action: value.action,
          mode: result.mode,
          cache: result.cache,
          preview: approval,
          total: Math.round(performance.now() - start),
          apply: result.elapsedMs,
          bytes: result.diskBytes,
          decrypt: result.decryptMs,
          checks: result.checks.map((c) => [c.name, c.ms]),
        }),
      );
    return result;
  }
  try {
    const before = await store.list();
    const full = { action: 'restore', mode: 'full', capture } as const;
    if (project === 'checkout') await controls(options, api, capture, root);
    const a = await act(full);
    assert.ok(a.ready && a.cache === 'cold');
    const b = await act(full);
    assert.ok(b.ready && b.cache === 'warm' && a.copy !== b.copy);
    step = 'independent';
    await independent(options, await current(options, a.copy), await current(options, b.copy));
    const target = { copy: a.copy, generation: a.generation };
    const original = await act({ action: 'inspect', ...target });
    assert.ok(original.ready);
    assert.ok((await act({ action: 'promote', ...target })).samplePromoted);
    const stopped = await act({ action: 'stop', ...target });
    assert.ok(stopped.phase === 'stopped' && !stopped.ready);
    assert.ok((await act({ action: 'resume', ...target })).ready);
    const c = await act({ action: 'restore', capture: omitted, mode: 'database-only' });
    assert.ok(
      c.ready &&
        c.mode === 'database-only' &&
        c.checks.filter((t) => t.status === 'skipped').length === 2,
    );
    const reject = await api.preview({ ...full, capture: omitted });
    assert.ok(reject.result === 'blocked' && reject.reason === 'mode');
    for (const item of [a, b, c]) {
      const res = await act({ action: 'remove', copy: item.copy, generation: item.generation });
      assert.ok(res.phase === 'removed' && !res.ready);
    }
    if (project === 'checkout') {
      step = 'recovery';
      await faults(api, home, capture);
    }
    assert.deepEqual(await store.list(), before);
    assert.equal((await store.verify(capture)).status, 'verified');
    assert.equal((await store.verify(retry)).status, 'verified');
    assert.equal((await store.verify(omitted)).status, 'incomplete');
    console.log(
      'M15 verified',
      project,
      'cold warm database-only stop resume promotion immutable originals and removal',
    );
  } finally {
    api.close();
    store.close();
  }
}
try {
  const verify = phase === 'restore' ? await sentinel(root) : undefined;
  try {
    for (const project of ['checkout', 'reservation']) await sample(project);
  } finally {
    await verify?.();
  }
  if (phase === 'restore') {
    assert.equal(await docker(['ps', '-aq']), '');
    assert.equal(await docker(['volume', 'ls', '-q']), '');
  }
} catch (error) {
  console.log(
    'M15 rejected',
    phase,
    step,
    code(error),
    error instanceof Error ? error.stack?.match(/m15(?:-[a-z]+)?\.ts:\d+/)?.[0] : 'unknown',
  );
  process.exitCode = 1;
}
