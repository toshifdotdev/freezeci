import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { BASE, Fault, MAX, NODE_VERSION, PLAYWRIGHT_VERSION, POSTGRES } from '@freezeci/contracts';
import type { Archive } from './image.js';
import { initKeys } from './authority.js';
import { reserve, saved, trialPath } from './attempt.js';
import type { Trial } from './attempt.js';
import { openBridge, verifyReady } from './bridge.js';
import {
  allocate,
  checkDaemon,
  freshSecrets,
  inspectImage,
  removeOwned,
  start,
  verifyNetwork,
} from './docker.js';
import { diagnostic, fail, reasonFor, requireApproval, utc } from './errors.js';
import { privateHome } from './privacy.js';
import { encode, ensureDisk, loadPolicy, writeNew, localPath, privateDir } from './files.js';
import { finalize } from './finalize.js';
import type { AttemptSummary, Prestage } from './finalize.js';
import { buildCheckout, prepared, stagedImage } from './image.js';
import { resolveOrigin } from './origin.js';
import { checkSchema, checkTools, initialize } from './postgres.js';
import { execute } from './process.js';

export interface Workspace {
  root: string;
  home: string;
}
export const workspace = (root: string, home?: string): Workspace => ({
  root: resolve(root),
  home: localPath(home ?? join(root, '.m0')),
});
export async function doctor(ws: Workspace) {
  const policy = await loadPolicy(ws.root);
  const tools = await checkDaemon();
  const [base, postgres] = await Promise.all([inspectImage(BASE), inspectImage(POSTGRES)]);
  const require = createRequire(join(ws.root, 'package.json'));
  if (require('@playwright/test/package.json').version !== PLAYWRIGHT_VERSION)
    fail('ENV', 'Playwright version mismatch', 'Install with the frozen lockfile.');
  if (
    process.versions.node !== NODE_VERSION ||
    !['linux', 'win32'].includes(process.platform) ||
    process.arch !== 'x64'
  )
    fail(
      'ENV',
      'Unsupported test host',
      'Use the pinned Node LTS on x64 Linux or a local Windows rehearsal host.',
    );
  await ensureDisk(ws.root, MAX.bundleBytes * 2);
  return {
    tools,
    policy,
    base: base.id,
    postgres: postgres.id,
    node: process.versions.node,
    playwright: PLAYWRIGHT_VERSION,
    host: process.platform,
  };
}
export async function prepare(ws: Workspace, approved: boolean) {
  requireApproval(approved);
  await resolveOrigin(ws.root);
  await doctor(ws);
  const fingerprint = await initKeys(ws.home);
  const build = await buildCheckout(ws.root, ws.home);
  return { fingerprint, build };
}
async function stageImage(home: string, archive: Archive, limit: number): Promise<Prestage> {
  try {
    const bytes = await stagedImage(home, archive, limit);
    return { result: saved(bytes), bytes };
  } catch (error) {
    const reason = reasonFor(error, 'image-mismatch');
    return {
      result: { status: 'failed', reason: reason === 'excluded' ? 'image-mismatch' : reason },
    };
  }
}
export interface RunResult {
  runId: string;
  project: string;
  baseline: boolean;
  fault: Fault;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  playwrightMs: number;
  stageMs: number;
  finalizeMs: number;
  runExit: number | null;
  testStatus: 'not-started' | 'unobserved' | 'finished';
  attempts: AttemptSummary[];
  sourceRemoved: boolean;
  issues: string[];
  imageId: string;
  inputSha256: string;
  origin: Awaited<ReturnType<typeof resolveOrigin>>;
}
export function summary(result: RunResult) {
  const first = result.attempts.find((a) => a.retry === 0);
  const retry = result.attempts.find((a) => a.retry === 1);
  return [
    '### FreezeCI · synthetic PR 184',
    '',
    'Run `' +
      result.runId +
      '` · Playwright ' +
      (result.runExit === null ? result.testStatus : 'exit ' + result.runExit),
    result.sourceRemoved
      ? 'Source removed.'
      : 'Source cleanup unconfirmed for `' + result.project + '`.',
    ...result.issues.map((issue) => 'Issue · ' + issue),
    '',
    'Attempt 0 · ' + (first?.outcome ?? 'unknown') + ' · ' + (first?.capture ?? 'unfinalized'),
    first?.captureId
      ? 'Capture `' + first.captureId + '` · SHA-256 `' + first.manifestSha256 + '`'
      : 'No finalized attempt 0 reference.',
    'Retry 1 · ' + (retry?.outcome ?? 'unknown') + ' · ' + (retry?.capture ?? 'unfinalized'),
    'Local evidence only. No upload receipt. Rerun and restoration have not been verified by this capture.',
    '',
  ].join('\n');
}
const elapsed = (t: number) => Math.round(performance.now() - t);
export async function runTrial(
  ws: Workspace,
  options: { approved: boolean; baseline: boolean; fault: Fault },
): Promise<RunResult> {
  requireApproval(options.approved);
  const startTime = performance.now();
  const startedAt = utc();
  const { root, home } = ws;
  await privateHome(home);
  const fault = Fault.parse(options.fault);
  const origin = await resolveOrigin(root);
  const { policy, tools } = await doctor(ws);
  const { build, archive } = await prepared(root, home);
  const runId = randomUUID();
  const lease = await allocate(home, {
    mode: 'source',
    runId,
    image: build.imageId,
    captureId: null,
  });
  const result: RunResult = {
    runId,
    project: lease.project,
    baseline: options.baseline,
    fault,
    startedAt,
    endedAt: startedAt,
    durationMs: 0,
    playwrightMs: 0,
    stageMs: 0,
    finalizeMs: 0,
    runExit: null,
    testStatus: 'not-started',
    attempts: [],
    sourceRemoved: false,
    issues: [],
    imageId: build.imageId,
    inputSha256: build.inputSha256,
    origin,
  };
  let dir: string | undefined;
  let close: (() => Promise<void>) | undefined;
  try {
    const secrets = freshSecrets();
    const db = await start(lease, secrets, 'postgres');
    await checkTools(db);
    await initialize(db, 'source', secrets);
    await checkSchema(db);
    const app = await start(lease, secrets, 'checkout');
    await verifyNetwork(lease, db, app);
    await verifyReady(app, 'source');
    const bridge = await openBridge(app, runId, 'source');
    close = bridge.close;
    const pair = () => ({ investigationId: randomUUID(), captureId: randomUUID() });
    const trial: Trial = {
      lease,
      db,
      policy,
      origin: bridge.origin,
      baseline: options.baseline,
      fault,
      attempts: [pair(), pair()],
    };
    dir = await reserve(home, trial);
    const testStart = performance.now();
    const require = createRequire(join(root, 'package.json'));
    const cli = require.resolve('@playwright/test/cli');
    result.testStatus = 'unobserved';
    const test = await execute(
      process.execPath,
      [cli, 'test', '--config', 'playwright/config.ts'],
      {
        cwd: root,
        allowNonzero: true,
        timeout: 720_000,
        variables: { FZ_HOME: home, FZ_RUN: runId, FZ_TRACE: policy.trace },
      },
    );
    result.playwrightMs = elapsed(testStart);
    result.runExit = test.code;
    result.testStatus = 'finished';
    // The signed build and effective image have already been checked. Re-read
    // the prepared bytes after the browser exits to avoid keeping an entire
    // image resident during either attempt. The database still exports in-hook.
    const stageStart = performance.now();
    const image = options.baseline
      ? null
      : await stageImage(home, archive, policy.limits.imageBytes);
    result.stageMs = elapsed(stageStart);
    const finalStart = performance.now();
    try {
      result.attempts = await finalize({
        home,
        dir,
        trial,
        build,
        origin,
        tools,
        image,
        runExit: test.code,
      });
      if (result.attempts.length !== 2) result.issues.push('Incomplete attempt receipts');
      if (result.attempts.some((a) => a.capture === 'unfinalized'))
        result.issues.push('Finalization incomplete');
    } catch (error) {
      result.issues.push(diagnostic(error).message);
    }
    result.finalizeMs = elapsed(finalStart);
  } catch (error) {
    const issue = diagnostic(error);
    result.issues.push(issue.message + '. ' + issue.action);
  } finally {
    if (close) await close().catch(() => result.issues.push('Bridge close failed'));
    try {
      await removeOwned(lease);
      result.sourceRemoved = true;
    } catch {
      result.issues.push('Source cleanup incomplete for ' + lease.project);
    }
  }
  result.durationMs = elapsed(startTime);
  result.endedAt = utc();
  try {
    if (!dir) {
      await privateDir(join(home, 'runs'));
      dir = await privateDir(trialPath(home, runId), true);
    }
    await writeNew(join(dir, 'summary.json'), encode(result));
    if (origin.kind === 'github-actions' && process.env.GITHUB_STEP_SUMMARY)
      await appendFile(process.env.GITHUB_STEP_SUMMARY, summary(result));
  } catch {
    result.issues.push('Run summary unavailable');
  }
  return result;
}
