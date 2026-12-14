import assert from 'node:assert/strict';
import {
  copyFileSync,
  constants,
  readFileSync,
  readdirSync,
  unlinkSync,
  appendFileSync,
  mkdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openLocal, unwrap, type Change, type Envelope, type Response } from '@freezeci/sdk';
import { access } from '../../packages/storage-local/dist/developer/plans.js';
import { find, verifyCapture } from '../../packages/storage-local/dist/evidence.js';
import { ordered } from '../../packages/storage-local/dist/restore/types.js';
import { sha } from '../../packages/storage-local/dist/keys.js';
import type { AttemptResult } from '../../packages/storage-local/dist/capture/host.js';
import { decrypt } from '../../packages/storage-local/dist/exchange/age.js';
import { current } from './m15-controls.ts';
import { validate, checked, machine, folder, maximum, project, type Proof } from './m19b-proof.ts';

const e = process.env,
  phase = process.argv[2]!;
const keyRoot = e.XDG_DATA_HOME!,
  home = join(keyRoot, phase === 'wrong' ? 'control' : 'vault');
const options = { home, provider: 'secret-service' as const },
  client = openLocal(options),
  box = home + '.exchange';
const copy = (source: string, file: string) =>
  copyFileSync(source, join(box, file), constants.COPYFILE_EXCL);
const measure = (event: string, start: number) =>
  console.log('M19B ms', event, Math.round(performance.now() - start));
let stage = 'start';
function ok(v: Response) {
  if (v.problem) {
    stage += ' ' + v.problem.reason;
    throw Error();
  }
  return v;
}
async function plan(a: Change) {
  stage = a.command;
  const v = await client.operations.plan(a);
  ok(v);
  return unwrap(v);
}
async function execute(p: Envelope) {
  const v = await client.operations.execute(p, {
    decide: async (review) => review.digest === p.digest,
  });
  const data = ok(v).data as Record<string, unknown>;
  return ('payload' in data ? data.payload : data) as Record<string, unknown>;
}
const apply = async (a: Change) => execute(await plan(a));
const usage = async () => unwrap(await client.storage.usage());
async function empty() {
  const u = await usage();
  assert.equal(u.physical + u.staged + u.reserved + u.residualFiles, 0);
  assert.equal(unwrap(await client.investigations.list()).total, 0);
  await access(options, false, async (s) =>
    assert(
      [...s.state.work.values()].every((w) => w.phase === 'removed') && !s.state.transfers.size,
    ),
  );
}
async function init() {
  ok(await client.storage.initialize({ confirm: async (v) => v.action === 'storage init' }));
  await apply({ command: 'exchange init' });
  await empty();
  return unwrap(await client.exchange.identity());
}
async function original(target: string) {
  return access(options, false, async (s) => {
    const c = find(s, target),
      d = await verifyCapture(s, c);
    assert(
      d.build.state === 'verified' &&
        d.recipe.mode === 'full' &&
        d.attempt.origin.checkout === e.GITHUB_SHA,
    );
    assert(
      d.outcome.status === 'failed' &&
        d.attempt.retry === 0 &&
        d.policy.project === 'checkout' &&
        !d.comparisonOf,
    );
    const t = d.timing;
    assert(
      t.order === 'proved' &&
        t.before &&
        !t.after &&
        t.cleanup === 'succeeded' &&
        t.exportEnd &&
        t.cleanupStart &&
        t.exportEnd <= t.cleanupStart,
    );
    const parts = ['manifest', 'database', 'image'].map((role) => {
      const { component, hash, size } = c.parts.find((p) => p.role === role)!;
      return { role, component, hash, size };
    });
    assert.equal(c.parts.length, 3);
    return {
      producer: c.signer,
      capture: c.id,
      investigation: c.investigation,
      manifest: c.manifest,
      signature: sha(c.signature),
      project: c.project,
      image: d.build.image,
      execution: d.attempt.executionId,
      parts,
    };
  });
}
const library = () => access(options, false, async (s) => sha(s.id));
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 15000 }).trim();
const images = () => docker('image', 'ls', '-aq', '--no-trunc').split('\n');
function quiet() {
  assert.equal(
    docker('ps', '-aq') +
      docker('network', 'ls', '-q', '--filter', 'type=custom') +
      docker('volume', 'ls', '-q'),
    '',
  );
}
function releaseImage(image: string) {
  const exact = 'sha256:' + image;
  assert(
    /^[a-f0-9]{64}$/.test(image) &&
      !readFileSync(join(e.RUNNER_TEMP!, 'fz19b-base'), 'utf8').split('\n').includes(exact),
  );
  if (images().includes(exact)) docker('image', 'rm', exact);
  assert(!images().includes(exact));
}
async function produce() {
  const sender = await init();
  assert(
    sender.producer !== sender.exporter &&
      sender.recipient !== e.PUBLIC_RECIPIENT &&
      sha(e.PUBLIC_RECIPIENT!) === e.RECIPIENT_PIN,
  );
  const revision = e.GITHUB_SHA!,
    run = e.GITHUB_RUN_ID!,
    attempt = e.GITHUB_RUN_ATTEMPT!,
    experiment = e.EXPERIMENT!;
  const start = performance.now();
  const summary = await apply({
    command: 'capture run',
    project: 'checkout',
    revision,
    retries: 1,
    shard: 'handoff',
  });
  measure('captureJourney', start);
  stage = 'attempts';
  const attempts = summary.attempts as (Pick<
    AttemptResult,
    'retry' | 'id' | 'status' | 'cleanup' | 'disposal' | 'capture'
  > & { comparisonOf: string | null })[];
  assert.deepEqual(summary.child, { kind: 'exit', code: 0 });
  assert.deepEqual(summary.issues, []);
  assert.equal(attempts.length, 2);
  const first = attempts.find((a) => a.retry === 0)!,
    retry = attempts.find((a) => a.retry === 1)!;
  assert(first.status === 'failed' && retry.status === 'passed' && retry.comparisonOf === first.id);
  for (const a of attempts)
    assert(a.cleanup === 'succeeded' && a.disposal === 'verified' && a.capture === 'complete');
  const source = await original(first.id);
  await access(options, false, async (s) => {
    const signed = await verifyCapture(s, find(s, first.id));
    const timing = signed.timing;
    assert(timing.exportEnd && timing.exportStart && timing.detectedAt && timing.cleanupStart);
    console.log(
      'M19B capture',
      JSON.stringify({
        detectedToFinal: Date.parse(signed.finalizedAt) - Date.parse(timing.detectedAt),
        snapshot: Date.parse(timing.exportEnd) - Date.parse(timing.exportStart),
        margin: Date.parse(timing.cleanupStart) - Date.parse(timing.exportEnd),
      }),
    );
    const other = await verifyCapture(s, find(s, retry.id));
    assert(
      other.comparisonOf === source.capture &&
        other.attempt.executionId === source.execution &&
        other.attempt.retry === 1 &&
        other.timing.order === 'proved' &&
        other.outcome.status === 'passed' &&
        other.attempt.investigationId !== source.investigation,
    );
  });
  assert.equal(source.producer, sender.producer);
  quiet();
  const file = experiment + '.freezeci';
  const before = performance.now();
  const p = await plan({
    command: 'exchange export',
    target: first.id,
    recipient: e.PUBLIC_RECIPIENT!,
    file,
    selection: 'full',
  });
  const d = p.details;
  assert(
    d.format === 'freezeci.archive/1' &&
      d.restoration === 'full' &&
      d.recipient === e.RECIPIENT_PIN &&
      d.exporter === sender.exporter &&
      d.producer === source.producer &&
      d.manifest === source.manifest,
  );
  assert.deepEqual(d.included, source.parts);
  assert(
    Array.isArray(d.excluded) &&
      ['trace', 'raw logs', 'credentials', 'private keys', 'working copies', 'environment'].every(
        (x) => (d.excluded as string[]).includes(x),
      ),
  );
  assert(Number(d.wireBytes) <= maximum);
  const tick = performance.now();
  const result = await execute(p);
  measure('export', tick);
  measure('exportWithPlan', before);
  assert(result.published && result.wireBytes === d.wireBytes);
  const proof: Proof = {
    revision,
    run,
    attempt,
    experiment,
    recipient: e.RECIPIENT_PIN!,
    vm: machine(),
    library: await library(),
    exporter: sender.exporter,
    ...source,
    retry: retry.id,
    file,
    wire: String(result.wire),
    bytes: Number(result.wireBytes),
    plain: Number(d.plain),
  };
  validate(proof, e, false);
  assert.deepEqual(await original(first.id), source);
  const close = performance.now();
  for (const a of attempts) await apply({ command: 'cleanup', target: a.id });
  await empty();
  releaseImage(proof.image);
  quiet();
  const path = checked(box, proof);
  mkdirSync(folder(), { mode: 0o700 });
  copyFileSync(path, join(folder(), file), constants.COPYFILE_EXCL);
  checked(folder(), proof);
  unlinkSync(path);
  measure('producerCleanup', close);
  appendFileSync(e.GITHUB_OUTPUT!, 'proof=' + JSON.stringify(proof) + '\n');
  console.log('M19B verified failure retry ordering signed full original producer cleanup');
}
function input() {
  const p = JSON.parse(e.PROOF!) as Proof;
  validate(p, e, e.GITHUB_JOB === 'receive');
  assert(!images().includes('sha256:' + p.image));
  quiet();
  checked(folder(), p);
  return p;
}
const adopt = (p: Proof) => ({ command: 'exchange adopt' as const, file: p.file });
async function wrong() {
  const p = input(),
    other = await init();
  assert.notEqual(other.fingerprint, p.recipient);
  copy(checked(folder(), p), p.file);
  checked(box, p);
  const snapshot = () =>
    access(options, false, async (s) => [
      s.state.hash,
      s.state.captures.size,
      s.state.trusted.size,
      s.state.work.size,
    ]);
  const before = await snapshot();
  assert.equal((await client.exchange.plan(adopt(p))).problem?.reason, 'authentication');
  assert.deepEqual(await snapshot(), before);
  await empty();
  unlinkSync(checked(box, p));
  assert(!readdirSync(box).length);
  quiet();
  console.log('M19B verified wrong recipient authentication denied no publication');
}
async function receive() {
  const p = input();
  const {
    revision,
    run,
    attempt,
    experiment,
    recipient,
    vm,
    library: sourceLibrary,
    exporter,
    wire,
    bytes,
    plain,
    file,
    retry,
    ...expected
  } = p;
  assert(revision && run && attempt && experiment && vm && plain && retry);
  const initial = unwrap(await client.exchange.identity());
  assert(
    initial.fingerprint === recipient &&
      initial.recipient === e.PUBLIC_RECIPIENT &&
      !initial.trusted.length,
  );
  assert(
    initial.producer !== p.producer &&
      initial.exporter !== exporter &&
      (await library()) !== sourceLibrary,
  );
  await empty();
  copy(checked(folder(), p), file);
  const local = checked(box, p);
  const a = adopt(p);
  for (const role of ['exporter', 'producer'] as const) {
    stage = 'trust ' + role;
    assert.equal((await client.exchange.plan(a)).problem?.reason, role);
    const start = performance.now();
    await apply({ command: 'exchange trust', role, project, fingerprint: p[role] });
    measure(role + 'Trust', start);
  }
  await access(options, false, async (s) => {
    const clock = performance.now();
    const audit = await decrypt(
      local,
      s.ring,
      () => {},
      async (chunks) => {
        let n = 0;
        for await (const bytes of chunks) n += bytes.length;
        return n;
      },
    );
    assert(audit.answer === p.plain && audit.file.wire === p.wire);
    measure('ageAuthentication', clock);
  });
  const start = performance.now();
  const review = await plan(a);
  measure('preview', start);
  const d = review.details;
  assert(
    d.authenticated === true &&
      d.executable === false &&
      d.action === 'adopt' &&
      d.selection === 'full' &&
      d.capture === p.capture &&
      d.investigation === p.investigation &&
      d.manifest === p.manifest &&
      d.project === project,
  );
  assert(
    d.wire === wire &&
      d.bytes === bytes &&
      d.recipient === recipient &&
      d.exporter === exporter &&
      d.producer === p.producer,
  );
  assert.deepEqual(d.components, p.parts);
  await empty();
  quiet();
  const take = performance.now();
  const receipt = await execute(review);
  measure('adopt', take);
  assert(receipt.action === 'adopt' && receipt.receipt === review.id);
  const target = p.capture;
  assert.deepEqual(await original(target), expected);
  const size = (await usage()).physical;
  const repeat = await apply(a);
  assert(
    repeat.action === 'existing' &&
      repeat.receipt === receipt.receipt &&
      (await usage()).physical === size,
  );
  assert.equal(unwrap(await client.investigations.list()).total, 1);
  quiet();
  const prep = performance.now();
  const request = await plan({ command: 'restore', mode: 'full', target, idleMinutes: 0 });
  const restoring = performance.now();
  await execute(request);
  measure('restore', restoring);
  measure('restoreWithPlan', prep);
  const id = request.scope;
  const work = () => current(options, id);
  const life = async (command: 'env stop' | 'env resume' | 'env remove') =>
    apply({ command, target: id, generation: 1 });
  try {
    const baseline = await work();
    ordered(baseline.checks, 'full');
    assert(
      baseline.cache === 'cold' &&
        baseline.image === 'sha256:' + p.image &&
        !baseline.build &&
        baseline.phase === 'running' &&
        baseline.verified &&
        baseline.result === 'complete' &&
        baseline.capture === target &&
        baseline.manifest === p.manifest,
    );
    assert(baseline.db && baseline.app && baseline.owner && baseline.volume && baseline.sentinel);
    const readyAt = Date.now(),
      download = Number(e.DOWNLOAD_MS);
    assert(download > 0 && download < readyAt);
    console.log(
      'M19B ready',
      JSON.stringify({
        machine: machine(),
        checks: baseline.checks.length,
        downloadToReady: readyAt - download,
        decryptObjects: baseline.decryptMs,
        import: baseline.checks.find((c) => c.name === 'import')!.ms,
      }),
    );
    const edit = performance.now();
    assert.equal((await apply({ command: 'app inspect', target: id })).isolated, true);
    assert.equal(
      (
        await apply({
          command: 'db rows',
          target: id,
          query: { table: 'orders', direction: 'asc', limit: 1 },
        })
      ).total,
      1,
    );
    await apply({
      command: 'db edit',
      target: id,
      edit: { kind: 'update', before: 2400, after: 2402 },
    });
    const updated = await work();
    assert(updated.revision === 1 && !updated.verified && updated.facts !== baseline.facts);
    await life('env stop');
    assert.equal((await work()).phase, 'stopped');
    await life('env resume');
    assert.equal((await work()).facts, updated.facts);
    assert(
      JSON.stringify(
        (await apply({ command: 'env compare', target: id, other: 'original' })).tables,
      ).includes('2402'),
    );
    assert.deepEqual(await original(target), expected);
    assert.equal(unwrap(await client.investigations.verify(target)).status, 'verified');
    checked(box, p);
    checked(folder(), p);
    measure('workingCopy', edit);
  } finally {
    const beforeRemoval = stage;
    const close = performance.now();
    await life('env remove');
    quiet();
    await apply({ command: 'cleanup', target });
    await empty();
    releaseImage(p.image);
    assert.equal(checked(box, p), local);
    unlinkSync(local);
    unlinkSync(checked(folder(), p));
    measure('receiverCleanup', close);
    stage = beforeRemoval;
  }
  console.log(
    'M19B verified preview adoption duplicate cold restore edit stop resume isolation removal',
  );
}
try {
  assert(
    !e.M19B_KEY &&
      e.RUNNER_ENVIRONMENT === 'github-hosted' &&
      /^\/tmp\/fz19b\.[A-Za-z0-9]{8}\/keys$/.test(keyRoot),
  );
  if (phase === 'produce') await produce();
  else if (phase === 'wrong') await wrong();
  else if (phase === 'receive') await receive();
  else throw Error();
} catch (err) {
  const line = err instanceof Error ? err.stack?.match(/m19b(?:-proof)?\.ts:\d+/)?.[0] : undefined;
  console.log('M19B failed', stage, line);
  process.exitCode = 1;
} finally {
  client.close();
}
