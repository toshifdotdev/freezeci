import { strict as assert } from 'node:assert';
import { z } from 'zod';
import {
  CHROMIUM_VERSION,
  Check,
  ClockTime,
  Digest,
  Id,
  Marker,
  Origin,
  Project,
  Sha,
  markerFor,
  ordered,
} from '@freezeci/contracts';
import type { examine } from '@freezeci/engine';
import { restoreChecks } from '../packages/engine/dist/restore.js';

const duration = z.int().nonnegative();
const trialAttempt = z.object({
  retry: z.int().min(0).max(1),
  marker: Marker,
  testId: z.string().min(1),
  chromium: z.literal(CHROMIUM_VERSION),
  stateMatches: z.literal(true),
  markerVisible: z.literal(true),
  markerGone: z.literal(true),
  cleanupAt: ClockTime,
  startedAt: ClockTime,
  outcome: z.enum(['passed', 'failed']),
  assertion: z.boolean(),
  ordered: z.boolean().nullable(),
  capture: z.enum(['complete', 'disabled', 'skipped']),
  storedBytes: duration,
  captureId: Id.nullable(),
  manifestSha256: Sha.nullable(),
  exportMs: duration.nullable(),
});
const trial = z.object({
  runId: Id,
  origin: Origin,
  project: Project,
  durationMs: duration,
  stageMs: duration,
  finalizeMs: duration,
  sourceRemoved: z.literal(true),
  runExit: z.literal(0),
  testStatus: z.literal('finished').optional(),
  baseline: z.boolean(),
  fault: z.literal('none'),
  issues: z.array(z.never()),
  imageId: Digest,
  inputSha256: Sha,
  attempts: z.tuple([trialAttempt, trialAttempt]),
});

// This is a proof check for the happy path. A valid partial receipt can be
// inspected by the CLI but must never turn an incomplete CI proof green.
export function checkedTrial(input: unknown, origin: Origin, baseline: boolean) {
  const record = trial.parse(input);
  assert.deepEqual(record.origin, origin);
  // The first local series predates testStatus. Its observed exit remains required.
  if (origin.kind === 'github-actions') assert.equal(record.testStatus, 'finished');
  assert.equal(record.baseline, baseline);
  const [first, retry] = record.attempts;
  assert(first.cleanupAt <= retry.startedAt);
  for (const [i, a] of record.attempts.entries()) {
    assert.equal(a.retry, i);
    assert.equal(a.testId, first.testId);
    assert.equal(a.marker, markerFor(record.runId, i === 0 ? 0 : 1));
    assert.equal(a.outcome, i === 0 ? 'failed' : 'passed');
    assert.equal(a.assertion, i === 0);
    assert(a.startedAt <= a.cleanupAt);
    assert.equal(a.capture, baseline ? 'disabled' : i === 0 ? 'complete' : 'skipped');
    if (baseline || i === 1) {
      assert.equal(a.captureId, null);
      assert.equal(a.manifestSha256, null);
    } else {
      assert(a.ordered && a.captureId && a.manifestSha256 && a.storedBytes > 0);
    }
  }
  return record;
}

export function checkSignedAttempt(
  run: ReturnType<typeof checkedTrial>,
  review: Awaited<ReturnType<typeof examine>>['review'],
) {
  const m = review.manifest;
  const [first] = run.attempts;
  assert(!run.baseline && review.authenticated);
  assert.equal(review.manifestSha256, first.manifestSha256);
  assert.deepEqual(m.origin, run.origin);
  assert.equal(m.attempt.runId, run.runId);
  assert.equal(m.attempt.testId, first.testId);
  assert.equal(m.attempt.retry, 0);
  assert.equal(m.attempt.captureId, first.captureId);
  assert.equal(m.build.imageId, run.imageId);
  assert.equal(m.build.inputSha256, run.inputSha256);
  assert.equal(m.capture, 'complete');
  assert.equal(m.outcome, 'failed');
  assert.equal(m.retryOutcome, 'passed');
  assert.equal(m.runExit, 0);
  assert.equal(m.fault, 'none');
  assert(m.assertionReached && ordered(m.timing));
  assert.equal(m.timing.snapshotAt, null);
  assert.equal(m.timing.writes, 'fixture-idle');
  assert.deepEqual(review.availability, {
    image: 'available',
    database: 'available',
    trace: 'available',
  });
}

export const passingChecks = z
  .array(Check)
  .length(restoreChecks.length)
  .refine(
    (checks) =>
      checks.every((check, i) => check.name === restoreChecks[i] && check.state === 'pass'),
    'Require every restore check once in the recorded order',
  );
