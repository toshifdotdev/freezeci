import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { markerFor, MAX, CHROMIUM_VERSION } from '@freezeci/contracts';
import {
  cleanup,
  copyServices,
  evidencePath,
  examine,
  fetchCapture,
  observe,
  publicPath,
  restore,
  workspace,
} from '@freezeci/engine';
import type { RestoreResult, RunResult, Workspace } from '@freezeci/engine';
import { changeOrder, expectedRows, readRows } from '../packages/engine/dist/postgres.js';
import { ensureDisk, sha256 } from '../packages/engine/dist/files.js';

export function verifyOutcome(run: RunResult, secondFailure = false) {
  assert.equal(run.sourceRemoved, true, 'Source not destroyed');
  assert.equal(run.testStatus, 'finished', 'Playwright result unavailable');
  if (run.fault !== 'interrupted') assert.deepEqual(run.issues, []);
  assert.equal(run.runExit, secondFailure ? 1 : 0, 'Test outcome changed');
  assert.equal(run.attempts.length, 2, 'Playwright receipts missing');
  const [first, retry] = run.attempts;
  assert(first && retry);
  assert.equal(first.testId, retry.testId);
  assert(first.assertion, 'First failure did not reach the expected assertion');
  assert.equal(retry.assertion, secondFailure);
  assert.equal(first.retry, 0);
  assert.equal(retry.retry, 1);
  assert.equal(first.outcome, 'failed');
  assert.equal(retry.outcome, secondFailure ? 'failed' : 'passed');
  for (const a of [first, retry]) {
    assert.equal(a.chromium, CHROMIUM_VERSION);
    assert.equal(a.marker, markerFor(run.runId, a.retry));
    assert(a.stateMatches && a.markerVisible && a.markerGone, 'Marker, state or cleanup mismatch');
    assert(a.cleanupAt && a.startedAt && a.startedAt <= a.cleanupAt);
  }
  assert(
    first.cleanupAt && retry.startedAt && first.cleanupAt <= retry.startedAt,
    'Retry preceded cleanup',
  );
  if (!secondFailure) assert.equal(retry.captureId, null);
  return first;
}

export async function confirmEvidence(ws: Workspace, run: RunResult) {
  const first = verifyOutcome(run);
  assert.equal(run.issues.length, 0);
  assert.equal(first.capture, 'complete', 'Partial or missing capture');
  assert(first.ordered && first.captureId && first.manifestSha256);
  const source = evidencePath(ws.home, first.captureId);
  const key = publicPath(ws.home);
  const { review } = await examine(source, key);
  const m = review.manifest;
  assert.equal(review.manifestSha256, first.manifestSha256);
  assert.equal(m.attempt.runId, run.runId);
  assert.equal(m.assertionReached, true);
  assert.equal(m.retryOutcome, 'passed');
  assert.equal(m.attempt.retry, 0);
  assert.equal(m.build.imageId, run.imageId);
  assert.equal(m.build.inputSha256, run.inputSha256);
  assert.equal(m.timing.snapshotAt, null);
  assert.equal(
    m.timing.writes,
    run.fault === 'concurrent'
      ? 'concurrent'
      : run.fault === 'rollback'
        ? 'rolled-back'
        : 'fixture-idle',
  );
  assert.deepEqual(review.availability, {
    image: 'available',
    trace: 'available',
    database: 'available',
  });
  return { review, key, source, id: first.captureId };
}

export async function independentCopies(
  ws: Workspace,
  run: RunResult,
  receiverHome: string,
  onRestore?: (r: RestoreResult, target: Workspace) => void | Promise<void>,
) {
  const verified = await confirmEvidence(ws, run);
  await ensureDisk(ws.home, MAX.bundleBytes);
  return restoreCopies(ws.root, receiverHome, verified, onRestore);
}

export async function restoreCopies(
  root: string,
  receiverHome: string,
  { review, key, source, id }: Awaited<ReturnType<typeof confirmEvidence>>,
  onRestore?: (r: RestoreResult, target: Workspace) => void | Promise<void>,
) {
  const target = workspace(root, receiverHome);
  const start = performance.now();
  const received = await fetchCapture(target.home, source, key);
  const fetchMs = Math.round(performance.now() - start);
  assert.equal(received.manifestSha256, review.manifestSha256);
  const copies: string[] = [];
  const cleanupTiming = { ms: 0 };
  const open = async () => {
    const result = await restore(target, id, key, true);
    if (result.project && result.status === 'verified') copies.push(result.project);
    await onRestore?.(result, target);
    assert(
      result.project && result.status === 'verified',
      'Restore failed at ' + result.checks.find((c) => c.state === 'fail')?.name,
    );
    assert.equal(result.receiptSaved, true);
    assert.equal(result.manifestSha256, review.manifestSha256);
    assert.equal(result.rerun, 'not-run');
    assert(result.checks.every((c) => c.state === 'pass'));
    return { ...result, project: result.project };
  };
  try {
    const a = await open();
    const b = await open();
    assert.notEqual(a.project, b.project);
    const first = await copyServices(target, a.project);
    const second = await copyServices(target, b.project);
    assert.notEqual(first.db, second.db);
    assert.notEqual(first.app, second.app);
    const marker = review.manifest.attempt.marker;
    const before = (await observe(target, a.project, true)).rows;
    assert(expectedRows(before, marker));
    const originalHash = sha256(JSON.stringify(before));
    await changeOrder(first.db, marker);
    assert.equal((await readRows(first.db)).orders[0]?.status, 'confirmed');
    const untouched = await readRows(second.db);
    assert(expectedRows(untouched, marker));
    assert.equal(sha256(JSON.stringify(untouched)), originalHash);
    const otherPath = join(receiverHome, 'evidence', id);
    for (const path of [source, otherPath]) {
      const after = (await examine(path, key)).review;
      assert.equal(after.manifestSha256, review.manifestSha256);
      assert.deepEqual(after.availability, review.availability);
    }
    return {
      fetchMs,
      cleanupTiming,
      first: a,
      second: b,
      mutatedOnlyFirst: true,
      originalIntact: true,
      verifiedRowsSha256: originalHash,
    };
  } finally {
    const cleanupStart = performance.now();
    const removed = await Promise.allSettled(
      copies.reverse().map((project) => cleanup(target, project, true)),
    );
    cleanupTiming.ms = Math.round(performance.now() - cleanupStart);
    assert(
      removed.every((v) => v.status === 'fulfilled'),
      'Working copy cleanup failed',
    );
  }
}
