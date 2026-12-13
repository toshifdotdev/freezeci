import { z } from 'zod';
import {
  BASE,
  CHROMIUM_VERSION,
  ClockTime,
  Digest,
  FIXTURE,
  Fault,
  Id,
  Marker,
  MAX,
  NODE_VERSION,
  Origin,
  PG_VERSION,
  PLATFORM,
  PLAYWRIGHT_VERSION,
  POSTGRES,
  Policy,
  RELEASE,
  Retry,
  Sha,
  markerFor,
} from './policy.js';

export const FileNames = {
  database: 'checkout.dump',
  image: 'checkout.tar',
  trace: 'trace.zip',
} as const;
export type Kind = keyof typeof FileNames;
export const kinds = Object.keys(FileNames) as Kind[];
export const Reason = z.enum([
  'missing',
  'timeout',
  'byte-limit',
  'disk-full',
  'unsafe',
  'export-failed',
  'marker-missing',
  'wrong-state',
  'cleanup-unproven',
  'trace-lost',
  'excluded',
  'interrupted',
  'image-mismatch',
  'unavailable',
  'policy',
  'invalid-attachment',
]);
export type Reason = z.infer<typeof Reason>;
const BlobRecord = z.strictObject({
  status: z.literal('saved'),
  bytes: z.int().positive(),
  sha256: Sha,
});
export const Component = z.discriminatedUnion('status', [
  BlobRecord,
  z.strictObject({ status: z.literal('failed'), reason: Reason.exclude(['excluded']) }),
  z.strictObject({ status: z.literal('excluded'), reason: z.literal('excluded') }),
]);
export type Component = z.infer<typeof Component>;

const part = <K extends Kind>(kind: K) =>
  z.strictObject({
    path: z.literal(FileNames[kind]),
    required: z.literal(kind !== 'trace'),
    sensitivity: z.literal('synthetic-private'),
    masking: z.literal(kind === 'trace' ? 'allowlisted-local-browser' : 'synthetic-only'),
    result: Component,
  });
export const Evidence = z.strictObject({
  image: part('image'),
  database: part('database'),
  trace: part('trace'),
});
export type Evidence = z.infer<typeof Evidence>;

export const Outcome = z.enum(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);
export type Outcome = z.infer<typeof Outcome>;
export const Version = z.string().regex(/^\d+\.\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]{1,40})?$/);
export const Runtime = z.strictObject({
  platform: z.literal(PLATFORM),
  node: z.literal(NODE_VERSION),
  playwright: z.literal(PLAYWRIGHT_VERSION),
  chromium: z.literal(CHROMIUM_VERSION),
  docker: Version,
  compose: Version,
  postgres: z.literal(PG_VERSION),
  pgDump: z.literal(PG_VERSION),
  pgRestore: z.literal(PG_VERSION),
  cli: z.literal(RELEASE),
  engine: z.literal(RELEASE),
  adapter: z.literal('postgres-m0.1'),
  testHost: z.enum(['win32', 'linux']),
});
export type Runtime = z.infer<typeof Runtime>;
export const AppBuild = z.strictObject({
  base: z.literal(BASE),
  imageId: Digest,
  bundleSha256: Sha,
  inputSha256: Sha,
  dockerfileSha256: Sha,
});
export type AppBuild = z.infer<typeof AppBuild>;
export const RecipeValue = {
  services: ['postgres', 'checkout'],
  dependsOn: 'postgres-healthy',
  payments: 'in-process-fake',
  port: 'loopback-random',
  network: 'internal',
  volumes: 'fresh',
  application: 'readonly-import',
  health: '/health',
  schema: FIXTURE,
  databaseImage: POSTGRES,
  format: 'pg-custom',
  encoding: 'UTF8',
  locale: 'C',
  extensions: ['plpgsql'],
  tables: ['orders', 'payments', 'deliveries'],
  migrations: false,
  reseed: false,
  outbound: 'denied',
} as const;

export const Timing = z.strictObject({
  clock: z.literal('runner-utc'),
  detectedAt: ClockTime,
  exportStartedAt: ClockTime.nullable(),
  snapshotAt: z.null(),
  exportEndedAt: ClockTime.nullable(),
  cleanupStartedAt: ClockTime,
  cleanupEndedAt: ClockTime,
  markerBefore: z.boolean().nullable(),
  markerAfter: z.boolean().nullable(),
  writes: z.enum(['fixture-idle', 'concurrent', 'rolled-back', 'already-deleted', 'unknown']),
  writersPaused: z.literal(false),
  cleanupSucceeded: z.boolean(),
});
export type Timing = z.infer<typeof Timing>;
export const Attempt = z
  .strictObject({
    investigationId: Id,
    captureId: Id,
    runId: Id,
    project: z.literal('checkout'),
    testId: z.string().regex(/^[a-f0-9-]{8,128}$/),
    browser: z.literal('chromium'),
    repeat: z.literal(0),
    retry: Retry,
    marker: Marker,
  })
  .refine(
    (a) =>
      a.marker === markerFor(a.runId, a.retry) &&
      new Set([a.investigationId, a.captureId, a.runId]).size === 3,
  );
export type Attempt = z.infer<typeof Attempt>;

export function ordered(t: Timing) {
  return (
    t.exportStartedAt !== null &&
    t.exportEndedAt !== null &&
    t.markerBefore === true &&
    t.markerAfter === false &&
    t.cleanupSucceeded &&
    t.detectedAt <= t.exportStartedAt &&
    t.exportStartedAt <= t.exportEndedAt &&
    t.exportEndedAt <= t.cleanupStartedAt &&
    t.cleanupStartedAt <= t.cleanupEndedAt
  );
}
export function completeness(evidence: Evidence, timing: Timing) {
  const saved = kinds.filter((k) => evidence[k].result.status === 'saved');
  if (!saved.length) return 'failed';
  return ordered(timing) && kinds.every((k) => evidence[k].result.status !== 'failed')
    ? 'complete'
    : 'partial';
}
export const Manifest = z
  .strictObject({
    schema: z.literal('freezeci.m0/1'),
    attempt: Attempt,
    origin: Origin,
    build: AppBuild,
    runtime: Runtime,
    policy: Policy,
    policySha256: Sha,
    timing: Timing,
    assertionReached: z.boolean().optional(),
    finalizedAt: ClockTime,
    fault: Fault,
    outcome: Outcome.exclude(['passed', 'skipped']),
    retryOutcome: Outcome.nullable(),
    runExit: z.int().min(0).max(255),
    retention: z.literal('manual-owner-deletion'),
    requestedExpiry: z.null(),
    providerExpiry: z.null(),
    recipe: z
      .unknown()
      .refine((value) => JSON.stringify(value) === JSON.stringify(RecipeValue))
      .transform(() => RecipeValue),
    evidence: Evidence,
    capture: z.enum(['complete', 'partial', 'failed']),
    limitations: z.literal(
      'committed-snapshot-only; no process, rollback, external or timing replay',
    ),
  })
  .superRefine((m, ctx) => {
    const limits = m.policy.limits;
    const caps = { database: limits.dumpBytes, image: limits.imageBytes, trace: limits.traceBytes };
    let total = 0;
    for (const k of kinds) {
      const c = m.evidence[k].result;
      if (c.status === 'saved') {
        total += c.bytes;
        if (c.bytes > caps[k]) ctx.addIssue({ code: 'custom', message: 'component too large' });
      }
      if ((c.status === 'excluded') !== (k === 'trace' && m.policy.trace === 'excluded'))
        ctx.addIssue({ code: 'custom', message: 'invalid exclusion' });
    }
    if (
      total > limits.bundleBytes ||
      (m.attempt.retry === 1 && m.retryOutcome !== null) ||
      m.timing.cleanupEndedAt > m.finalizedAt ||
      m.capture !== completeness(m.evidence, m.timing)
    )
      ctx.addIssue({ code: 'custom', message: 'inconsistent handoff' });
  });
export type Manifest = z.infer<typeof Manifest>;

export const Check = z.strictObject({
  name: z.string(),
  state: z.enum(['pass', 'fail', 'skipped', 'unknown']),
  reason: z.string(),
});
export type Check = z.infer<typeof Check>;
export const Availability = z.enum([
  'available',
  'missing',
  'corrupt',
  'inaccessible',
  'excluded',
  'unknown',
]);
export type Availability = z.infer<typeof Availability>;

export const stageLimit = MAX.manifestBytes;
