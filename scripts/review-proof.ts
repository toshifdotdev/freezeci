/** Recompute the local observations from the retained run reports, restore receipts
 * and both signed originals. No application, database or subprocess is started. */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  AppBuild,
  Check,
  CHROMIUM_VERSION,
  ClockTime,
  Id,
  Marker,
  Project,
  Sha,
  kinds,
  markerFor,
  ordered,
} from '@freezeci/contracts';
import { encode, evidencePath, examine, publicPath, sha256 } from '@freezeci/engine';
import { json, readBounded, safeDir } from '../packages/engine/dist/files.js';
import { distribution } from './metrics.ts';

const { values } = parseArgs({ options: { series: { type: 'string' } } });
const experiment = Id.parse(values.series);
const base = await safeDir(join(process.cwd(), '.m0', 'series', experiment));
const read = async (...parts: string[]) => readBounded(join(base, ...parts), 256 * 1024);
const reportBytes = await read('results.json');
const duration = z.int().nonnegative();
const row = z.strictObject({
  n: z.int().positive(),
  offId: Id,
  onId: Id,
  capture: Id,
  manifestSha256: Sha,
  offMs: duration,
  onMs: duration,
  extraMs: z.int(),
  stageMs: duration,
  exportMs: duration,
  finalizeMs: duration,
  bytes: z.int().positive(),
  fetchMs: duration,
  loadMs: duration,
  warmMs: duration,
});
const series = z
  .object({
    experiment: z.literal(experiment),
    startedAt: ClockTime,
    endedAt: ClockTime,
    count: z.int().min(1).max(20),
    build: AppBuild,
    pairs: z.array(row).max(20),
    metrics: z.unknown(),
  })
  .parse(json(reportBytes));
assert.equal(series.pairs.length, series.count);
const inputs = z
  .object({
    experiment: z.literal(experiment),
    startedAt: z.literal(series.startedAt),
    count: z.literal(series.count),
    build: AppBuild,
  })
  .parse(json(await read('inputs.json')));
assert.deepEqual(inputs.build, series.build);

const trialAttempt = z.object({
  retry: z.int().min(0).max(1),
  marker: Marker,
  testId: z.string(),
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
  project: Project,
  durationMs: duration,
  stageMs: duration,
  finalizeMs: duration,
  sourceRemoved: z.literal(true),
  runExit: z.literal(0),
  baseline: z.boolean(),
  fault: z.literal('none'),
  issues: z.array(z.never()),
  imageId: z.literal(series.build.imageId),
  inputSha256: z.literal(series.build.inputSha256),
  attempts: z.tuple([trialAttempt, trialAttempt]),
});
const restored = z.object({
  requestId: Id,
  project: Project,
  captureId: Id,
  manifestSha256: Sha,
  checks: z.array(Check).length(14),
  status: z.literal('verified'),
  receiptSaved: z.literal(true),
  rerun: z.literal('not-run'),
  exit: z.literal(0),
  cache: z.enum(['warm', 'image-load']),
  durationMs: duration,
});
const pairCopies = z.object({
  first: restored,
  second: restored,
  fetchMs: duration,
  verifiedRowsSha256: Sha,
  mutatedOnlyFirst: z.literal(true),
  originalIntact: z.literal(true),
});
const ids = new Set<string>();
const components: Record<string, number[]> = {};
function record(name: string, n: number) {
  (components[name] ??= []).push(n);
}
function unique(id: string) {
  assert(!ids.has(id), 'Reused identity');
  ids.add(id);
}
const key = publicPath(join(base, 'producer'));
let testId: string | undefined;
for (const [index, r] of series.pairs.entries()) {
  assert.equal(r.n, index + 1);
  const pair = 'pair-' + String(r.n).padStart(2, '0');
  assert.deepEqual(json(await read(pair, 'measurements.json')), r);
  for (const [file, baseline] of [
    ['off', true],
    ['on', false],
  ] as const) {
    const bytes = await read(pair, file + '.json');
    const tr = trial.parse(json(bytes));
    assert(bytes.equals(await read('producer', 'runs', tr.runId, 'summary.json')));
    unique(tr.runId);
    unique(tr.project);
    assert.equal(tr.runId, baseline ? r.offId : r.onId);
    assert.equal(tr.baseline, baseline);
    assert.equal(tr.durationMs, baseline ? r.offMs : r.onMs);
    const [first, retry] = tr.attempts;
    testId ??= first.testId;
    assert(first.cleanupAt <= retry.startedAt);
    for (const [i, a] of tr.attempts.entries()) {
      assert.equal(a.retry, i);
      assert.equal(a.testId, testId);
      assert.equal(a.marker, markerFor(tr.runId, i === 0 ? 0 : 1));
      assert.equal(a.outcome, i === 0 ? 'failed' : 'passed');
      assert.equal(a.assertion, i === 0);
      assert(a.startedAt <= a.cleanupAt);
      assert.equal(a.capture, baseline ? 'disabled' : i === 0 ? 'complete' : 'skipped');
      assert.equal(a.captureId, baseline || i === 1 ? null : r.capture);
    }
    if (!baseline) {
      assert(first.ordered);
      assert.equal(first.manifestSha256, r.manifestSha256);
      assert.equal(first.storedBytes, r.bytes);
      assert.equal(tr.stageMs, r.stageMs);
      assert.equal(tr.finalizeMs, r.finalizeMs);
      assert.equal(first.exportMs, r.exportMs);
    }
  }
  assert.equal(r.extraMs, r.onMs - r.offMs);
  unique(r.capture);
  const copies = pairCopies.parse(json(await read(pair, 'copies.json')));
  assert.equal(copies.fetchMs, r.fetchMs);
  for (const [idx, copy] of [copies.first, copies.second].entries()) {
    unique(copy.project);
    unique(copy.requestId);
    assert.equal(copy.cache, idx === 0 ? 'image-load' : 'warm');
    assert.equal(copy.durationMs, idx === 0 ? r.loadMs : r.warmMs);
    assert.equal(copy.captureId, r.capture);
    assert.equal(copy.manifestSha256, r.manifestSha256);
    assert(copy.checks.every((c) => c.state === 'pass'));
    assert.deepEqual(
      restored.parse(json(await read('receiver', 'restores', copy.requestId + '.json'))),
      copy,
    );
  }
  for (const side of ['producer', 'receiver']) {
    const { review, bytes, signature } = await examine(
      evidencePath(join(base, side), r.capture),
      key,
    );
    const m = review.manifest;
    assert(signature && review.authenticated);
    assert.equal(review.manifestSha256, r.manifestSha256);
    assert.deepEqual(m.build, series.build);
    assert.equal(m.attempt.runId, r.onId);
    assert.equal(m.attempt.testId, testId);
    assert.equal(m.attempt.retry, 0);
    assert.equal(m.attempt.captureId, r.capture);
    assert.equal(m.capture, 'complete');
    assert.equal(m.outcome, 'failed');
    assert.equal(m.retryOutcome, 'passed');
    assert.equal(m.runExit, 0);
    assert.equal(m.fault, 'none');
    assert(m.assertionReached && ordered(m.timing));
    assert.equal(m.timing.snapshotAt, null);
    let size = bytes.length + signature.length;
    for (const k of kinds) {
      const item = m.evidence[k].result;
      assert.equal(review.availability[k], 'available');
      assert(item.status === 'saved');
      size += item.bytes;
      if (side === 'producer') record(k + 'Bytes', item.bytes);
    }
    assert.equal(size, r.bytes);
    if (side === 'producer') {
      unique(m.attempt.investigationId);
      record('manifestBytes', bytes.length);
      record('signatureBytes', signature.length);
    }
  }
}
const seriesStats = (
  field: keyof Pick<z.infer<typeof row>, 'extraMs' | 'loadMs' | 'warmMs' | 'bytes'>,
  threshold: number,
  strict = false,
) =>
  distribution(
    series.pairs.map((r) => r[field]),
    threshold,
    strict,
  );
const metrics = {
  overhead: seriesStats('extraMs', 30000, true),
  imageAbsent: seriesStats('loadMs', 300000),
  warm: seriesStats('warmMs', 300000),
  stored: seriesStats('bytes', 250000000, true),
};
assert.deepEqual(series.metrics, metrics);
for (const name of ['offMs', 'onMs', 'stageMs', 'exportMs', 'finalizeMs', 'fetchMs'] as const) {
  components[name] = series.pairs.map((p) => p[name]);
}
const details = Object.fromEntries(
  Object.entries(components).map(([key, values]) => {
    const stats = distribution(values, Number.MAX_SAFE_INTEGER)!;
    return [
      key,
      { min: Math.min(...values), median: stats.median, p95: stats.p95, worst: stats.worst },
    ];
  }),
);
process.stdout.write(
  encode({
    experiment,
    reportSha256: sha256(reportBytes),
    count: series.count,
    startedAt: series.startedAt,
    endedAt: series.endedAt,
    build: series.build,
    recheckedSignedCopies: series.count * 2,
    verifiedReports: series.count * 2,
    metrics,
    details,
  }),
);
