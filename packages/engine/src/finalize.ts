import { join } from 'node:path';
import {
  Evidence,
  MAX,
  NODE_VERSION,
  PG_VERSION,
  PLATFORM,
  PLAYWRIGHT_VERSION,
  RELEASE,
  RecipeValue,
  Runtime,
  completeness,
  ordered,
} from '@freezeci/contracts';
import type { AppBuild, Component, Origin, Retry } from '@freezeci/contracts';
import { localSigner } from './authority.js';
import { Report, Stage, saved, stagePath } from './attempt.js';
import type { Trial } from './attempt.js';
import { diagnostic, reasonFor, utc } from './errors.js';
import { encode, json, readBounded, sha256, validated } from './files.js';
import { seal } from './evidence.js';
import type { Parts } from './evidence.js';
import { approvedTrace } from './trace.js';

export type Prestage = { result: Component; bytes?: Buffer };
interface FinalContext {
  home: string;
  dir: string;
  trial: Trial;
  build: AppBuild;
  origin: Origin;
  tools: { docker: string; compose: string };
  image: Prestage | null;
  runExit: number;
}
export interface AttemptSummary {
  retry: Retry;
  chromium: string;
  assertion: boolean;
  marker: string;
  testId: string | null;
  outcome: string;
  capture: 'complete' | 'partial' | 'failed' | 'unfinalized' | 'skipped' | 'disabled';
  captureId: string | null;
  manifestSha256: string | null;
  stateMatches: boolean | null;
  markerVisible: boolean | null;
  markerGone: boolean | null;
  detectedAt: string | null;
  exportMs: number | null;
  cleanupAt: string | null;
  startedAt: string | null;
  ordered: boolean | null;
  storedBytes: number;
  database: string | null;
  image: string | null;
  trace: string | null;
  issue: string | null;
}
function status(component: Component) {
  return component.status === 'saved' ? 'saved' : component.reason;
}
async function readStage(dir: string, trial: Trial, retry: Retry) {
  const stage = stagePath(dir, retry);
  const [body, report] = await Promise.all([
    readBounded(join(stage, 'stage.json'), MAX.manifestBytes),
    readBounded(join(stage, 'report.json'), MAX.manifestBytes),
  ]);
  const observation = validated(Stage, json(body), 'attempt stage');
  const result = validated(Report, json(report), 'Playwright result');
  const a = observation.attempt;
  if (
    a.runId !== trial.lease.runId ||
    a.retry !== retry ||
    result.retry !== retry ||
    a.testId !== result.testId ||
    result.outcome !== observation.outcome ||
    a.captureId !== trial.attempts[retry].captureId ||
    a.investigationId !== trial.attempts[retry].investigationId
  )
    return null;
  return { observation, result };
}
type Joined = NonNullable<Awaited<ReturnType<typeof readStage>>>;

export async function finalize(ctx: FinalContext): Promise<AttemptSummary[]> {
  const { trial, dir, home, runExit, image } = ctx;
  const joined = await Promise.all(
    ([0, 1] as const).map((i) => readStage(dir, trial, i).catch(() => null)),
  );
  const results: AttemptSummary[] = [];
  for (const retry of [0, 1] as const) {
    const item = joined[retry];
    if (!item) continue;
    const { observation: s } = item;
    const attempt = s.attempt;
    const summary: AttemptSummary = {
      retry,
      chromium: s.chromium,
      assertion: item.result.assertion,
      marker: attempt.marker,
      testId: attempt.testId,
      outcome: s.outcome,
      capture: trial.baseline ? 'disabled' : 'skipped',
      captureId: null,
      manifestSha256: null,
      stateMatches: s.stateMatches,
      markerVisible: s.testMarkerVisible,
      markerGone: s.markerGone,
      detectedAt: s.timing?.detectedAt ?? null,
      cleanupAt: s.cleanupAt,
      exportMs: s.exportMs,
      startedAt: s.startedAt,
      ordered: s.timing ? ordered(s.timing) : null,
      storedBytes: 0,
      database: null,
      image: null,
      trace: null,
      issue: null,
    };
    results.push(summary);
    if (!s.selected) continue;
    summary.capture = 'unfinalized';
    summary.issue = 'Missing or inconsistent finalization';
    if (
      !s.timing ||
      !s.database ||
      !image ||
      trial.fault === 'interrupted' ||
      s.outcome === 'passed' ||
      s.outcome === 'skipped'
    )
      continue;
    try {
      const parts: Parts = {};
      const limits = trial.policy.limits;
      let remaining = limits.bundleBytes;
      let database = s.database;
      if (database.status === 'saved') {
        try {
          const data = await readBounded(
            join(stagePath(dir, retry), 'checkout.dump'),
            Math.min(remaining, limits.dumpBytes),
          );
          if (data.length !== database.bytes || sha256(data) !== database.sha256)
            database = { status: 'failed', reason: 'unsafe' };
          else {
            parts.database = data;
            remaining -= data.length;
          }
        } catch {
          database = { status: 'failed', reason: 'unavailable' };
        }
      }
      let app = image.result;
      if (app.status === 'saved' && image.bytes) {
        if (image.bytes.length <= remaining) {
          parts.image = image.bytes;
          remaining -= image.bytes.length;
        } else app = { status: 'failed', reason: 'byte-limit' };
      }
      const trace = await collectTrace(ctx, item, parts, remaining);
      const evidence = Evidence.parse({
        database: {
          path: 'checkout.dump',
          required: true,
          sensitivity: 'synthetic-private',
          masking: 'synthetic-only',
          result: database,
        },
        image: {
          path: 'checkout.tar',
          required: true,
          sensitivity: 'synthetic-private',
          masking: 'synthetic-only',
          result: app,
        },
        trace: {
          path: 'trace.zip',
          required: false,
          sensitivity: 'synthetic-private',
          masking: 'allowlisted-local-browser',
          result: trace,
        },
      });
      const capture = completeness(evidence, s.timing);
      const runtime = Runtime.parse({
        ...ctx.tools,
        platform: PLATFORM,
        node: NODE_VERSION,
        playwright: PLAYWRIGHT_VERSION,
        chromium: s.chromium,
        postgres: PG_VERSION,
        pgDump: PG_VERSION,
        pgRestore: PG_VERSION,
        engine: RELEASE,
        cli: RELEASE,
        adapter: 'postgres-m0.1',
        testHost: process.platform,
      });
      const next = retry === 0 ? joined[1] : null;
      const receipt = await seal(
        home,
        {
          schema: 'freezeci.m0/1',
          attempt,
          origin: ctx.origin,
          build: ctx.build,
          runtime,
          policy: trial.policy,
          policySha256: sha256(encode(trial.policy)),
          timing: s.timing,
          assertionReached: item.result.assertion,
          finalizedAt: utc(),
          fault: trial.fault,
          outcome: s.outcome,
          retryOutcome:
            next && next.observation.attempt.testId === attempt.testId ? next.result.outcome : null,
          runExit,
          retention: 'manual-owner-deletion',
          requestedExpiry: null,
          providerExpiry: null,
          recipe: RecipeValue,
          evidence,
          capture,
          limitations: 'committed-snapshot-only; no process, rollback, external or timing replay',
        },
        parts,
        await localSigner(home),
      );
      Object.assign(summary, {
        ...receipt,
        captureId: attempt.captureId,
        capture,
        database: status(database),
        image: status(app),
        trace: status(trace),
        issue: null,
      });
    } catch (error) {
      summary.issue = diagnostic(error).message;
    }
  }
  return results;
}

async function collectTrace(
  ctx: FinalContext,
  item: Joined,
  parts: Parts,
  remaining: number,
): Promise<Component> {
  if (ctx.trial.policy.trace === 'excluded') return { status: 'excluded', reason: 'excluded' };
  if (!item.result.trace || ctx.trial.fault === 'trace-lost')
    return { status: 'failed', reason: 'trace-lost' };
  try {
    const bytes = await approvedTrace(
      ctx.dir,
      item.result.trace,
      ctx.trial.origin,
      item.observation.attempt.marker,
      Math.min(ctx.trial.policy.limits.traceBytes, remaining),
    );
    parts.trace = bytes;
    return saved(bytes);
  } catch (error) {
    const reason = reasonFor(error, 'invalid-attachment');
    return { status: 'failed', reason: reason === 'excluded' ? 'invalid-attachment' : reason };
  }
}
