/** Recompute the local observations from the retained run reports, restore receipts
 * and both signed originals. No application, database or subprocess is started. */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  AppBuild,
  CHROMIUM_VERSION,
  ClockTime,
  Origin,
  PG_VERSION,
  Version,
  Id,
  Project,
  Sha,
  kinds,
} from '@freezeci/contracts';
import { encode, evidencePath, examine, publicPath, sha256 } from '@freezeci/engine';
import { json, readBounded, safeDir } from '../packages/engine/dist/files.js';
import { checkedTrial, checkSignedAttempt, passingChecks } from './review-records.ts';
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
    origin: Origin,
    setupMs: duration,
    machine: z.object({
      host: z.enum(['linux', 'win32']),
      arch: z.literal('x64'),
      cores: z.int().positive(),
      totalMemory: z.int().positive(),
      freeAtStart: duration,
      dockerResources: z.string().regex(/^\d+ CPU \/ \d+ bytes$/),
    }),
    environment: z.object({
      tools: z.object({ docker: Version, compose: Version }),
      node: Version,
      playwright: Version,
    }),
  })
  .parse(json(await read('inputs.json')));
assert.deepEqual(inputs.build, series.build);

const restored = z.object({
  requestId: Id,
  project: Project,
  captureId: Id,
  manifestSha256: Sha,
  checks: passingChecks,
  mode: z.literal('full'),
  capture: z.literal('complete'),
  availability: z.object({
    image: z.literal('available'),
    database: z.literal('available'),
    trace: z.literal('available'),
  }),
  issue: z.null(),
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
  let captured: ReturnType<typeof checkedTrial> | undefined;
  for (const [file, baseline] of [
    ['off', true],
    ['on', false],
  ] as const) {
    const bytes = await read(pair, file + '.json');
    const tr = checkedTrial(json(bytes), inputs.origin, baseline);
    assert.equal(tr.imageId, series.build.imageId);
    assert.equal(tr.inputSha256, series.build.inputSha256);
    assert(bytes.equals(await read('producer', 'runs', tr.runId, 'summary.json')));
    unique(tr.runId);
    unique(tr.project);
    assert.equal(tr.runId, baseline ? r.offId : r.onId);
    assert.equal(tr.durationMs, baseline ? r.offMs : r.onMs);
    const [first] = tr.attempts;
    testId ??= first.testId;
    assert.equal(first.testId, testId);
    if (!baseline) {
      captured = tr;
      assert.equal(first.captureId, r.capture);
      assert.equal(first.manifestSha256, r.manifestSha256);
      assert.equal(first.storedBytes, r.bytes);
      assert.equal(tr.stageMs, r.stageMs);
      assert.equal(tr.finalizeMs, r.finalizeMs);
      assert.equal(first.exportMs, r.exportMs);
    }
  }
  assert(captured);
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
    checkSignedAttempt(captured, review);
    assert.equal(m.runtime.docker, inputs.environment.tools.docker);
    assert.equal(m.runtime.compose, inputs.environment.tools.compose);
    assert.equal(m.runtime.node, inputs.environment.node);
    assert.equal(m.runtime.playwright, inputs.environment.playwright);
    assert.equal(m.runtime.testHost, inputs.machine.host);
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
    origin: inputs.origin,
    setupMs: inputs.setupMs,
    machine: inputs.machine,
    environment: { ...inputs.environment, chromium: CHROMIUM_VERSION, postgres: PG_VERSION },
    recheckedSignedCopies: series.count * 2,
    verifiedReports: series.count * 2,
    metrics,
    details,
  }),
);
