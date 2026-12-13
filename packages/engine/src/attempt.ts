import { join } from 'node:path';
import { z } from 'zod';
import {
  Attempt,
  ClockTime,
  Component,
  Fault,
  Id,
  Outcome,
  Policy,
  Retry,
  Timing,
  Version,
  markerFor,
} from '@freezeci/contracts';
import { attest, authenticate, localSigner, publicPath, trustedKey } from './authority.js';
import { HexId, Lease, serviceInfo } from './docker.js';
import { fail, reasonFor, utc } from './errors.js';
import { encode, json, privateDir, readBounded, sha256, validated, writeNew } from './files.js';
import {
  eraseAttempt,
  expectedRows,
  exportDatabase,
  readRows,
  rollBackDelivery,
} from './postgres.js';
import type { ExportResult } from './postgres.js';

const Pair = z.strictObject({ investigationId: Id, captureId: Id });
export const Trial = z
  .strictObject({
    lease: Lease,
    db: HexId,
    policy: Policy,
    origin: z.string().regex(/^http:\/\/127\.0\.0\.1:\d{1,5}$/),
    baseline: z.boolean(),
    fault: Fault,
    attempts: z.tuple([Pair, Pair]),
  })
  .refine(
    (t) =>
      t.lease.mode === 'source' &&
      t.lease.captureId === null &&
      new Set(t.attempts.flatMap((a) => [a.investigationId, a.captureId])).size === 4,
  );
export type Trial = z.infer<typeof Trial>;
export const trialPath = (home: string, id: string) => join(home, 'runs', Id.parse(id));
export const stagePath = (dir: string, retry: Retry) => join(dir, 'attempt-' + Retry.parse(retry));
export async function reserve(home: string, trial: Trial) {
  const root = await privateDir(join(home, 'runs'));
  const dir = await privateDir(join(root, trial.lease.runId), true);
  await privateDir(stagePath(dir, 0), true);
  await privateDir(stagePath(dir, 1), true);
  const bytes = encode(Trial.parse(trial));
  await writeNew(join(dir, 'trial.json'), bytes);
  await writeNew(join(dir, 'trial.sig'), attest(bytes, await localSigner(home)));
  return dir;
}
export async function openTrial(home: string, id: string) {
  const dir = trialPath(home, id);
  const bytes = await readBounded(join(dir, 'trial.json'), 16384);
  authenticate(
    bytes,
    await readBounded(join(dir, 'trial.sig'), 64),
    await trustedKey(publicPath(home)),
  );
  const trial = validated(Trial, json(bytes), 'trial');
  if (trial.lease.runId !== id || (await serviceInfo(trial.lease, 'postgres')) !== trial.db)
    fail('PERM', 'Source isolation unverified', 'Start a fresh checkout.');
  return { dir, trial };
}
export const Stage = z.strictObject({
  attempt: Attempt,
  chromium: Version,
  startedAt: ClockTime,
  outcome: Outcome,
  selected: z.boolean(),
  timing: Timing.nullable(),
  exportMs: z.int().nonnegative().nullable(),
  database: Component.nullable(),
  cleanupAt: ClockTime,
  markerGone: z.boolean().nullable(),
  testMarkerVisible: z.boolean().nullable(),
  stateMatches: z.boolean().nullable(),
});
export type Stage = z.infer<typeof Stage>;
export const Report = z.strictObject({
  retry: Retry,
  testId: z.string().min(1).max(128),
  outcome: Outcome,
  assertion: z.boolean(),
  trace: z.string().max(4096).nullable(),
});
export type Report = z.infer<typeof Report>;

interface Boundary {
  visible: () => Promise<boolean>;
  snapshot: () => Promise<ExportResult>;
  store: (dump: Buffer) => Promise<void>;
  cleanup: () => Promise<void>;
  now: () => string;
  beforeExport: () => Promise<void>;
}
export function saved(bytes: Buffer): Component {
  return { status: 'saved', bytes: bytes.length, sha256: sha256(bytes) };
}

/** The same callback owns export and deletion. Failure of evidence handling is never a test assertion. */
export async function atBoundary(selected: boolean, fault: Fault, b: Boundary) {
  const detectedAt = b.now();
  let markerBefore: boolean | null = null;
  let markerAfter: boolean | null = null;
  let testMarkerVisible: boolean | null;
  let exportStartedAt: string | null = null;
  let exportEndedAt: string | null = null;
  let exportMs: number | null = null;
  let exportClock: number | undefined;
  let database: Component | null = null;
  let cleanupStartedAt: string;
  let cleanupEndedAt: string;
  let cleanupSucceeded = false;
  try {
    testMarkerVisible = await b.visible().catch(() => null);
    if (selected) {
      try {
        await b.beforeExport();
        exportStartedAt = b.now();
        exportClock = performance.now();
        const result = await b.snapshot();
        markerBefore = result.visible;
        if (result.correct && result.dump) {
          await b.store(result.dump);
          database = saved(result.dump);
        } else
          database = {
            status: 'failed',
            reason: result.visible ? 'wrong-state' : 'marker-missing',
          };
      } catch (error) {
        const reason = reasonFor(error, 'export-failed');
        database = { status: 'failed', reason: reason === 'excluded' ? 'export-failed' : reason };
      } finally {
        exportEndedAt = b.now();
        if (exportClock !== undefined) exportMs = Math.round(performance.now() - exportClock);
      }
    }
  } finally {
    cleanupStartedAt = b.now();
    try {
      await b.cleanup();
      markerAfter = await b.visible();
      cleanupSucceeded = !markerAfter;
    } catch {
      /* reported independently by the fixture */
    }
    cleanupEndedAt = b.now();
  }
  const timing: Timing | null = selected
    ? {
        clock: 'runner-utc',
        detectedAt,
        markerBefore,
        markerAfter,
        exportStartedAt,
        exportEndedAt,
        snapshotAt: null,
        cleanupStartedAt,
        cleanupEndedAt,
        cleanupSucceeded,
        writersPaused: false,
        writes:
          fault === 'earlier-cleanup'
            ? 'already-deleted'
            : fault === 'concurrent'
              ? 'concurrent'
              : fault === 'rollback'
                ? 'rolled-back'
                : 'fixture-idle',
      }
    : null;
  return {
    timing,
    database,
    exportMs,
    cleanupAt: cleanupEndedAt,
    markerGone: markerAfter === null ? null : !markerAfter,
    testMarkerVisible,
    cleanupSucceeded,
  };
}

export async function finishAttempt(
  trial: Trial,
  dir: string,
  identity: { testId: string; retry: Retry; chromium: string; outcome: Outcome; startedAt: string },
) {
  const { retry, testId, outcome, startedAt, chromium } = identity;
  const runId = trial.lease.runId;
  const marker = markerFor(runId, retry);
  const stage = stagePath(dir, retry);
  const selected = !trial.baseline && outcome !== 'passed' && outcome !== 'skipped';
  const cleanup = () => eraseAttempt(trial.db, marker);
  let stateMatches: boolean | null = null;
  const { cleanupSucceeded, ...observed } = await atBoundary(selected, trial.fault, {
    visible: async () => {
      const rows = await readRows(trial.db);
      stateMatches ??= expectedRows(rows, marker);
      return rows.orders.some((row) => row.marker === marker);
    },
    beforeExport: async () => {
      if (trial.fault === 'earlier-cleanup') await cleanup();
      if (trial.fault === 'rollback') await rollBackDelivery(trial.db, marker);
    },
    snapshot: () => exportDatabase(trial.db, marker, trial.policy.limits, trial.fault),
    store: async (dump) => {
      if (trial.fault === 'disk-full')
        throw Object.assign(new Error('write failed'), { code: 'ENOSPC' });
      await writeNew(join(stage, 'checkout.dump'), dump);
    },
    cleanup,
    now: utc,
  });
  try {
    const attempt: Attempt = {
      ...trial.attempts[retry],
      runId,
      project: 'checkout',
      browser: 'chromium',
      testId,
      retry,
      repeat: 0,
      marker,
    };
    await writeNew(
      join(stage, 'stage.json'),
      encode(
        Stage.parse({ attempt, startedAt, outcome, chromium, selected, stateMatches, ...observed }),
      ),
    );
  } catch {
    /* Missing staging is diagnosed by the runner even if the disk cannot accept a receipt. */
  }
  if (!cleanupSucceeded) fail('DB', 'Synthetic cleanup failed', 'Do not reuse this source.');
}
