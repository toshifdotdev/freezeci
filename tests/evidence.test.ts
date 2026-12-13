import { checkedTrial, checkSignedAttempt, passingChecks } from '../scripts/review-records.ts';
import { restoreChecks } from '../packages/engine/dist/restore.js';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { cleanEnvironment, execute } from '../packages/engine/dist/process.js';
import { randomUUID } from 'node:crypto';
import {
  appendFile,
  copyFile,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
  link,
  rename,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BASE,
  Manifest,
  RecipeValue,
  markerFor,
  RELEASE,
  NODE_VERSION,
  PLAYWRIGHT_VERSION,
  PG_VERSION,
} from '@freezeci/contracts';
import {
  encode,
  examine,
  evidencePath,
  fetchCapture,
  initKeys,
  loadPolicy,
  originFrom,
  publicPath,
  preview,
  eligibility,
  restore,
  sha256,
  workspace,
} from '@freezeci/engine';
import { localSigner } from '../packages/engine/dist/authority.js';
import { seal } from '../packages/engine/dist/evidence.js';
import { saved } from '../packages/engine/dist/attempt.js';
import { validateImage } from '../packages/engine/dist/image.js';

const clock = '2026-12-12T20:00:00.000Z';
const parts = {
  database: Buffer.from('PGDMP-test'),
  image: Buffer.from('synthetic-image'),
  trace: Buffer.from('test-trace'),
};
async function sample() {
  const policy = await loadPolicy(process.cwd());
  const runId = randomUUID();
  return Manifest.parse({
    schema: 'freezeci.m0/1',
    attempt: {
      runId,
      captureId: randomUUID(),
      investigationId: randomUUID(),
      project: 'checkout',
      testId: 'abcde12345',
      browser: 'chromium',
      repeat: 0,
      retry: 0,
      marker: markerFor(runId, 0),
    },
    origin: originFrom({}, null, null),
    build: {
      base: BASE,
      imageId: 'sha256:' + 'a'.repeat(64),
      bundleSha256: 'b'.repeat(64),
      dockerfileSha256: 'c'.repeat(64),
      inputSha256: 'd'.repeat(64),
    },
    runtime: {
      platform: 'linux/amd64',
      node: NODE_VERSION,
      playwright: PLAYWRIGHT_VERSION,
      chromium: '160.0.8195.19',
      docker: '29.5.3',
      compose: '5.1.4',
      postgres: PG_VERSION,
      pgDump: PG_VERSION,
      pgRestore: PG_VERSION,
      cli: RELEASE,
      engine: RELEASE,
      adapter: 'postgres-m0.1',
      testHost: 'linux',
    },
    policy,
    policySha256: sha256(encode(policy)),
    timing: {
      clock: 'runner-utc',
      detectedAt: clock,
      exportStartedAt: clock,
      exportEndedAt: clock,
      cleanupStartedAt: clock,
      cleanupEndedAt: clock,
      markerBefore: true,
      markerAfter: false,
      writes: 'fixture-idle',
      writersPaused: false,
      cleanupSucceeded: true,
      snapshotAt: null,
    },
    finalizedAt: clock,
    fault: 'none',
    outcome: 'failed',
    retryOutcome: 'passed',
    runExit: 0,
    requestedExpiry: null,
    retention: 'manual-owner-deletion',
    providerExpiry: null,
    recipe: RecipeValue,
    evidence: {
      database: {
        path: 'checkout.dump',
        result: saved(parts.database),
        required: true,
        sensitivity: 'synthetic-private',
        masking: 'synthetic-only',
      },
      image: {
        path: 'checkout.tar',
        result: saved(parts.image),
        required: true,
        sensitivity: 'synthetic-private',
        masking: 'synthetic-only',
      },
      trace: {
        path: 'trace.zip',
        result: saved(parts.trace),
        required: false,
        sensitivity: 'synthetic-private',
        masking: 'allowlisted-local-browser',
      },
    },
    capture: 'complete',
    limitations: 'committed-snapshot-only; no process, rollback, external or timing replay',
  });
}

describe('immutable, bounded, authenticated local handoff', () => {
  let parent: string, root: string, dir: string, receiver: string, key: string, m: Manifest;
  beforeAll(async () => {
    parent = await mkdtemp(join(tmpdir(), 'fz-test-'));
    root = join(parent, 'home');
    await initKeys(root);
    key = publicPath(root);
  });
  beforeEach(async () => {
    receiver = join(root, 'receiver-' + randomUUID());
    m = await sample();
    await seal(root, m, parts, await localSigner(root));
    dir = evidencePath(root, m.attempt.captureId);
  });
  afterAll(async () => {
    await rm(parent, { recursive: true, force: true });
  });
  it('separates a signed attempt from incomplete, stale or mismatched proof receipts', async () => {
    const origin: Manifest['origin'] = {
      ...m.origin,
      kind: 'github-actions',
      repository: 'sample/checkout',
      checkout: 'a'.repeat(40),
      branch: 'main',
      providerRun: '1209',
      workflowAttempt: 2,
      job: 'handoff',
    };
    const sampleRun = { ...m, origin, assertionReached: true };
    const signed = await seal(receiver, sampleRun, parts, await localSigner(root));
    const { review } = await examine(evidencePath(receiver, m.attempt.captureId), key);
    const attempt = {
      retry: 0,
      marker: m.attempt.marker,
      testId: m.attempt.testId,
      chromium: m.runtime.chromium,
      stateMatches: true,
      markerVisible: true,
      markerGone: true,
      cleanupAt: clock,
      startedAt: clock,
      outcome: 'failed',
      assertion: true,
      ordered: true,
      capture: 'complete',
      captureId: m.attempt.captureId,
      manifestSha256: signed.manifestSha256,
      storedBytes: signed.storedBytes,
      exportMs: 1,
    };
    const retry = {
      ...attempt,
      retry: 1,
      marker: markerFor(m.attempt.runId, 1),
      outcome: 'passed',
      assertion: false,
      ordered: null,
      capture: 'skipped',
      captureId: null,
      manifestSha256: null,
      storedBytes: 0,
      exportMs: null,
    };
    const input = {
      runId: m.attempt.runId,
      origin,
      project: 'fzm0' + '1'.repeat(32),
      durationMs: 5,
      stageMs: 1,
      finalizeMs: 1,
      sourceRemoved: true,
      runExit: 0,
      testStatus: 'finished',
      baseline: false,
      fault: 'none',
      issues: [],
      imageId: m.build.imageId,
      inputSha256: m.build.inputSha256,
      attempts: [attempt, retry],
    };
    const run = checkedTrial(input, origin, false);
    expect(() => checkSignedAttempt(run, review)).not.toThrow();
    for (const change of [
      { origin: { ...origin, workflowAttempt: 1 } },
      { testStatus: undefined },
      { sourceRemoved: false },
      { issues: ['finalization failed'] },
      { attempts: [attempt] },
      { attempts: [{ ...attempt, capture: 'partial' }, retry] },
      { attempts: [attempt, { ...retry, captureId: attempt.captureId }] },
      { attempts: [attempt, { ...retry, testId: 'other-test' }] },
    ])
      expect(() => checkedTrial({ ...input, ...change }, origin, false)).toThrow();
    expect(() => checkSignedAttempt(run, { ...review, authenticated: false })).toThrow();
    expect(() =>
      checkSignedAttempt(run, {
        ...review,
        availability: { ...review.availability, trace: 'missing' },
      }),
    ).toThrow();
    expect(() =>
      checkSignedAttempt(run, {
        ...review,
        manifest: { ...review.manifest, origin: { ...origin, job: 'another' } },
      }),
    ).toThrow();
  });

  it('requires each of the fourteen restore checks once in order', () => {
    const checks = restoreChecks.map((name) => ({ name, state: 'pass', reason: 'ok' }));
    expect(checks).toHaveLength(14);
    expect(passingChecks.safeParse(checks).success).toBe(true);
    expect(passingChecks.safeParse(checks.slice(1)).success).toBe(false);
    expect(passingChecks.safeParse([checks[1], ...checks.slice(1)]).success).toBe(false);
    expect(passingChecks.safeParse([...checks].reverse()).success).toBe(false);
    expect(
      passingChecks.safeParse([{ ...checks[0], state: 'skipped' }, ...checks.slice(1)]).success,
    ).toBe(false);
  });
  it('shows only a fingerprint when a schema is unsupported', async () => {
    const body = encode({
      schema: 'unknown',
      secret: 'do-not-echo',
      components: [{ path: 'bad' }],
    });
    await writeFile(join(dir, 'manifest.json'), body);
    const result = await preview(dir);
    expect(result).toEqual({
      authenticated: false,
      compatibility: 'unsupported-or-invalid',
      manifestSha256: sha256(body),
      rerun: 'not-run',
    });
    await expect(examine(dir, key)).rejects.toThrow('FZ-CFG');
  });
  it.each(['checkout.dump', 'checkout.tar'])(
    'refuses a truncated transfer before reserving the receiver ID for %s',
    async (file) => {
      await unlink(join(dir, file));
      await expect(fetchCapture(receiver, dir, key)).rejects.toThrow('FZ-STO');
      await writeFile(join(dir, file), file.endsWith('.tar') ? parts.image : parts.database);
      const local = await fetchCapture(receiver, dir, key);
      expect(local.authenticated).toBe(true);
      expect(local.availability.image).toBe('available');
    },
  );
  it('keeps explicitly excluded traces distinct from missing attachments', async () => {
    const policy = { ...m.policy, trace: 'excluded' as const };
    const excluded = Manifest.parse({
      ...m,
      attempt: { ...m.attempt, captureId: randomUUID() },
      policy,
      policySha256: sha256(encode(policy)),
      evidence: {
        ...m.evidence,
        trace: { ...m.evidence.trace, result: { status: 'excluded', reason: 'excluded' } },
      },
    });
    await seal(
      root,
      excluded,
      { database: parts.database, image: parts.image },
      await localSigner(root),
    );
    const { review } = await examine(evidencePath(root, excluded.attempt.captureId), key);
    expect(review.availability.trace).toBe('excluded');
    expect(review.manifest.capture).toBe('complete');
    expect(() => eligibility(review.manifest, review.availability)).not.toThrow();
  });
  it('blocks invalid dry runs without creating a working copy', async () => {
    await unlink(join(dir, 'checkout.dump'));
    for (const action of ['fetch', 'restore']) {
      const result = await execute(
        process.execPath,
        [
          'apps/cli/dist/index.js',
          action,
          dir,
          '--dry-run',
          '--json',
          '--home',
          receiver,
          '--trust-key',
          key,
        ],
        { allowNonzero: true, timeout: 60_000 },
      );
      expect(result.code).toBe(4);
      expect(result.output.toString()).toContain('FZ-STO');
    }
  }, 140_000);
  it('receives independently and refuses to overwrite either receipt', async () => {
    const local = await fetchCapture(receiver, dir, key);
    const copy = evidencePath(receiver, m.attempt.captureId);
    const original = (await examine(dir, key)).review;
    expect(local).toEqual(original);
    await expect(fetchCapture(receiver, dir, key)).rejects.toThrow();
    await expect(seal(root, m, parts, await localSigner(root))).rejects.toThrow();
    await appendFile(join(copy, 'checkout.dump'), 'changed');
    expect((await examine(copy, key)).review.availability.database).toBe('corrupt');
    expect((await examine(dir, key)).review).toEqual(original);
  });
  it('rejects a signed attempt substituted at a different capture ID', async () => {
    const wrong = evidencePath(root, randomUUID());
    await rename(dir, wrong);
    await expect(examine(wrong, key)).rejects.toThrow('FZ-PERM');
  });
  it('refuses an unsigned extra even at an approved filename', async () => {
    const changed = Manifest.parse({
      ...m,
      attempt: { ...m.attempt, captureId: randomUUID() },
      capture: 'partial',
      evidence: {
        ...m.evidence,
        trace: { ...m.evidence.trace, result: { status: 'failed', reason: 'trace-lost' } },
      },
    });
    await seal(
      root,
      changed,
      { image: parts.image, database: parts.database },
      await localSigner(root),
    );
    const changedDir = evidencePath(root, changed.attempt.captureId);
    await writeFile(join(changedDir, 'trace.zip'), parts.trace);
    await expect(examine(changedDir, key)).rejects.toThrow('FZ-PERM');
  });
  it('does not authorize from a checksum or an unrelated producer key', async () => {
    await initKeys(receiver);
    const untrusted = await examine(dir, undefined, true);
    expect(untrusted.review.authenticated).toBe(false);
    expect(untrusted.parts).toEqual({});
    await expect(fetchCapture(receiver, dir, publicPath(receiver))).rejects.toThrow('FZ-PERM');
    const result = await restore(workspace(root, receiver), dir, publicPath(receiver), true);
    expect(result.status).toBe('blocked');
    expect(result.project).toBeNull();
    expect(result.exit).toBe(3);
  });
  it('denies execution without local approval even after a verified transfer', async () => {
    const result = await restore(workspace(root, receiver), dir, key, false);
    expect(result).toMatchObject({
      status: 'blocked',
      exit: 3,
      project: null,
      receiptSaved: false,
      rerun: 'not-run',
    });
    expect(result.checks.find((c) => c.name === 'local approval')?.state).toBe('fail');
    expect(result.checks.at(-1)?.state).toBe('skipped');
  });
  it('does not trust a modified manifest even when checksums are unchanged', async () => {
    await writeFile(join(dir, 'manifest.json'), encode({ ...m, runExit: 1 }));
    await expect(examine(dir, key)).rejects.toThrow('FZ-PERM');
  });
  it('rejects a receiver whose publisher was killed before the signature write', async () => {
    const recipient = join(root, 'interrupted');
    const child = fork(
      join(process.cwd(), 'tests', 'fixtures', 'interrupted-publisher.ts'),
      [dir, key, recipient],
      {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv: [],
        env: cleanEnvironment(),
        windowsHide: true,
      },
    );
    const exited = once(child, 'exit');
    try {
      const [message] = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(45_000) }),
        exited,
      ]);
      expect(message).toBe('signature-pending');
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    expect((await examine(recipient, undefined)).review.finalization).toBe('unfinalized');
    const blocked = await restore(workspace(root, receiver), recipient, key, true);
    expect(blocked).toMatchObject({ status: 'blocked', exit: 4, project: null, rerun: 'not-run' });
  });
  it('leaves interrupted writes unfinalized', async () => {
    await unlink(join(dir, 'manifest.sig'));
    await expect(examine(dir, key)).rejects.toThrow('FZ-STO');
    expect((await examine(dir, undefined)).review.finalization).toBe('unfinalized');
  });
  it.each(['checkout.dump', 'checkout.tar', 'trace.zip'])(
    'keeps historical status when %s disappears',
    async (file) => {
      await unlink(join(dir, file));
      const { review } = await examine(dir, key);
      expect(review.manifest.capture).toBe('complete');
      expect(Object.values(review.availability)).toContain('missing');
      if (file !== 'trace.zip') {
        const result = await restore(workspace(root, receiver), dir, key, true);
        expect(result).toMatchObject({ exit: 4, status: 'blocked', project: null });
      }
    },
  );
  it('blocks unexpected paths and hard links', async () => {
    await copyFile(join(dir, 'trace.zip'), join(dir, '.env'));
    await expect(examine(dir, key)).rejects.toThrow('FZ-PERM');
    await unlink(join(dir, '.env'));
    await link(join(dir, 'trace.zip'), join(root, 'alias'));
    await expect(examine(dir, key)).rejects.toThrow('FZ-PERM');
  });
  it('rejects incomplete transfers, corruption and invalid archives', async () => {
    const path = join(dir, 'checkout.tar');
    await writeFile(path, (await readFile(path)).subarray(1));
    await expect(fetchCapture(receiver, dir, key)).rejects.toThrow('FZ-STO');
    await expect(validateImage(parts.image, m.build)).rejects.toThrow('FZ-PERM');
  });
  it('rejects unsafe recipes and false success', () => {
    for (const patch of [
      { schema: 'freezeci.m0/2' },
      { origin: { ...m.origin, accessToken: 'sentinel' } },
      { runtime: { ...m.runtime, chromium: '160.0.0.1' } },
      { runtime: { ...m.runtime, platform: 'linux/arm64' } },
      { runtime: { ...m.runtime, pgRestore: '16.1' } },
      { recipe: { ...m.recipe, extensions: ['unavailable'] } },
      { recipe: { ...m.recipe, privileged: true } },
      { attempt: { ...m.attempt, marker: markerFor(m.attempt.runId, 1) } },
      { evidence: { ...m.evidence, image: { ...m.evidence.image, path: '../checkout.tar' } } },
      {
        evidence: {
          ...m.evidence,
          database: { ...m.evidence.database, result: { status: 'failed', reason: 'timeout' } },
        },
      },
      { timing: { ...m.timing, markerAfter: true } },
    ])
      expect(Manifest.safeParse({ ...m, ...patch }).success).toBe(false);
  });
});
