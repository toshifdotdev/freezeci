import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { freemem, cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  diagnostic,
  doctor,
  encode,
  initKeys,
  requireApproval,
  resolveOrigin,
  runTrial,
  utc,
  workspace,
  writeNew,
} from '@freezeci/engine';
import { buildCheckout } from '../packages/engine/dist/image.js';
import { docker, dockerText } from '../packages/engine/dist/process.js';
import { ensureDisk, json, privateDir } from '../packages/engine/dist/files.js';
import { privateHome } from '../packages/engine/dist/privacy.js';
import { distribution } from './metrics.ts';
import { independentCopies, verifyOutcome } from './rehearsal.ts';

const { values } = parseArgs({
  options: { approve: { type: 'boolean' }, pairs: { type: 'string', default: '20' } },
});
requireApproval(values.approve === true);
const count = z.coerce.number().int().min(1).max(20).parse(values.pairs);
const experiment = randomUUID();
const root = process.cwd();
await privateHome(join(root, '.m0'));
const base = await privateDir(join(root, '.m0', 'series', experiment));
const ws = workspace(root, join(base, 'producer'));
const receiver = join(base, 'receiver');
const startedAt = utc();
const setupStarted = performance.now();
const preflight = async () => {
  let step = 'local storage';
  const stage = (next: string) => {
    step = next;
    console.log(JSON.stringify({ experiment, step, at: utc() }));
  };
  try {
    stage(step);
    await ensureDisk(base, count * 200_000_000 + 600_000_000);
    stage('pinned prerequisites');
    const environment = await doctor(ws);
    const origin = await resolveOrigin(root);
    stage('private signing identity');
    await initKeys(ws.home);
    stage('offline build and image export');
    const build = await buildCheckout(root, ws.home, experiment);
    stage('recording environment');
    const machine = {
      host: process.platform,
      release: release(),
      arch: process.arch,
      cpu: cpus()[0]?.model,
      cores: cpus().length,
      totalMemory: totalmem(),
      freeAtStart: freemem(),
      dockerResources: await dockerText(
        ['info', '--format', '{{.NCPU}} CPU / {{.MemTotal}} bytes'],
        { timeout: 180_000 },
      ),
      network: 'local filesystem, bandwidth unmeasured',
      imagePrerequisites: 'Node and PostgreSQL cached',
    };
    const setupMs = Math.round(performance.now() - setupStarted);
    await writeNew(
      join(base, 'inputs.json'),
      encode({ startedAt, count, environment, origin, machine, build, experiment, setupMs }),
    );
    console.log(JSON.stringify({ experiment, startedAt, count, build, setupMs }));
    return { build, machine };
  } catch (error) {
    const problem = diagnostic(error);
    const record = {
      experiment,
      step,
      startedAt,
      at: utc(),
      issue: problem.message,
      action: problem.action,
      completed: 0,
    };
    await writeNew(join(base, 'setup-stop.json'), encode(record));
    console.error(record);
    throw error;
  }
};
const { build, machine } = await preflight();

async function discardOwnTestImage() {
  // An opt-in benchmark creates this uniquely labelled, untagged image itself. Never
  // force removal, resolve by a tag, remove parent layers or prune a shared cache.
  const identity = json(
    await docker([
      'image',
      'inspect',
      '--format',
      '[{{json .Id}},{{json (index .Config.Labels "io.freezeci.m0.experiment")}},{{json .RepoTags}},{{json .RepoDigests}}]',
      build.imageId,
    ]),
  );
  z.tuple([
    z.literal(build.imageId),
    z.literal(experiment),
    z.array(z.never()).nullable(),
    z.array(z.never()).nullable(),
  ]).parse(identity);
  assert.equal(
    await dockerText([
      'container',
      'ls',
      '--all',
      '--filter',
      'ancestor=' + build.imageId,
      '--quiet',
    ]),
    '',
  );
  await docker(['image', 'rm', '--no-prune', build.imageId]);
  const images = await dockerText(['image', 'ls', '--no-trunc', '--quiet', '--all']);
  assert(!images.split(/\r?\n/).includes(build.imageId), 'Image was still cached');
}
const pairs = [];
const runIds = new Set<string>();
const captureIds = new Set<string>();
for (let n = 1; n <= count; n++) {
  const path = await privateDir(join(base, 'pair-' + String(n).padStart(2, '0')), true);
  try {
    const trial = async (baseline: boolean) => {
      console.log(JSON.stringify({ n, step: baseline ? 'control' : 'capture', at: utc() }));
      const run = await runTrial(ws, { approved: true, baseline, fault: 'none' });
      await writeNew(join(path, baseline ? 'off.json' : 'on.json'), encode(run));
      assert(!runIds.has(run.runId));
      runIds.add(run.runId);
      assert.equal(run.imageId, build.imageId);
      assert.equal(run.inputSha256, build.inputSha256);
      const first = verifyOutcome(run);
      assert.equal(first.capture, baseline ? 'disabled' : 'complete');
      return run;
    };
    const control = await trial(true);
    const capture = await trial(false);
    assert.equal(control.attempts[0]?.testId, capture.attempts[0]?.testId);
    const first = capture.attempts[0]!;
    assert(first.captureId && !captureIds.has(first.captureId));
    captureIds.add(first.captureId);
    await discardOwnTestImage();
    const observation = await independentCopies(ws, capture, receiver, (r) =>
      console.log(
        JSON.stringify({
          n,
          step: 'restore',
          at: utc(),
          cache: r.cache,
          status: r.status,
          durationMs: r.durationMs,
          issue: r.issue,
        }),
      ),
    );
    assert.equal(observation.first.cache, 'image-load');
    assert.equal(observation.second.cache, 'warm');
    await writeNew(join(path, 'copies.json'), encode(observation));
    assert(first.exportMs !== null);
    const row = {
      n,
      offId: control.runId,
      onId: capture.runId,
      capture: first.captureId,
      manifestSha256: first.manifestSha256,
      offMs: control.durationMs,
      onMs: capture.durationMs,
      extraMs: capture.durationMs - control.durationMs,
      stageMs: capture.stageMs,
      exportMs: first.exportMs,
      finalizeMs: capture.finalizeMs,
      bytes: first.storedBytes,
      fetchMs: observation.fetchMs,
      loadMs: observation.first.durationMs,
      warmMs: observation.second.durationMs,
    };
    pairs.push(row);
    await writeNew(join(path, 'measurements.json'), encode(row));
    console.log(JSON.stringify(row));
  } catch (error) {
    const problem = diagnostic(error);
    const record = {
      n,
      at: utc(),
      issue: problem.message,
      action: problem.action,
      completed: pairs.length,
    };
    await writeNew(join(path, 'stop.json'), encode(record));
    console.error(record);
    throw error;
  }
}
const results = {
  experiment,
  startedAt,
  endedAt: utc(),
  count,
  build,
  machine,
  pairs,
  metrics: {
    overhead: distribution(
      pairs.map((x) => x.extraMs),
      30000,
      true,
    ),
    imageAbsent: distribution(
      pairs.map((x) => x.loadMs),
      300000,
    ),
    warm: distribution(
      pairs.map((x) => x.warmMs),
      300000,
    ),
    stored: distribution(
      pairs.map((x) => x.bytes),
      250000000,
      true,
    ),
  },
};
await writeNew(join(base, 'results.json'), encode(results));
console.log(JSON.stringify(results.metrics));
