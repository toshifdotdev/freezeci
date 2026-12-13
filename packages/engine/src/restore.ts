import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { MAX, POSTGRES, ordered } from '@freezeci/contracts';
import type { Check, Manifest } from '@freezeci/contracts';
import { openBridge, requestApp, verifyReady } from './bridge.js';
import {
  allocate,
  checkDaemon,
  freshSecrets,
  inspectImage,
  ownedResources,
  readLease,
  removeOwned,
  serviceInfo,
  start,
  verifyNetwork,
} from './docker.js';
import type { Lease } from './docker.js';
import { diagnostic, fail, requireApproval, utc } from './errors.js';
import { examine, localReference } from './evidence.js';
import type { AvailabilityMap } from './evidence.js';
import { encode, ensureDisk, privateDir, writeNew } from './files.js';
import { loadCheckout } from './image.js';
import { checkTools, expectedRows, importDatabase, initialize, readRows } from './postgres.js';
import type { Workspace } from './runner.js';
import { initKeys } from './authority.js';

export function eligibility(m: Manifest, availability: AvailabilityMap) {
  if (m.attempt.retry !== 0 || m.outcome !== 'failed')
    fail(
      'RST',
      'Attempt or timing unsupported',
      'Use failed attempt 0 with verified pre-cleanup ordering.',
    );
  if (availability.database !== 'available' || availability.image !== 'available')
    fail(
      'STO',
      'Required evidence missing or corrupt',
      'Inspect component status. Request the approved original before execution.',
    );
  if (!ordered(m.timing))
    fail(
      'RST',
      'Cleanup or snapshot ordering unproven',
      'Review the capture interval and the marker checks.',
    );
  if (availability.trace === 'corrupt' || availability.trace === 'inaccessible')
    fail(
      'STO',
      'Trace integrity uncertain',
      'Quarantine the altered transfer and obtain the approved original.',
    );
}

export interface RestoreResult {
  requestId: string;
  status: 'blocked' | 'failed' | 'verified';
  mode: 'full';
  project: string | null;
  captureId: string | null;
  checks: Check[];
  cache: 'unknown' | 'warm' | 'image-load';
  startedAt: string;
  endedAt: string;
  durationMs: number;
  phases?: { loadMs: number; databaseMs: number; importMs: number };
  capture: Manifest['capture'] | null;
  availability: AvailabilityMap | null;
  manifestSha256: string | null;
  rerun: 'not-run';
  issue: string | null;
  exit: number;
  cleanup: 'not-needed' | 'removed' | 'required';
  receiptSaved: boolean;
}
export const restoreChecks = Object.freeze([
  'producer signature and digests',
  'pre-cleanup evidence',
  'local approval',
  'platform and prerequisites',
  'image archive and exact identity',
  'empty PostgreSQL',
  'native tools and extensions',
  'schema and import',
  'committed rows',
  'running build',
  'isolated network',
  'mock services',
  'HTTP receipt',
  'post-restore evidence',
]);
export async function restore(
  ws: Workspace,
  ref: string,
  keyPath: string,
  approved: boolean,
): Promise<RestoreResult> {
  const startTime = performance.now();
  const startedAt = utc();
  const result: RestoreResult = {
    requestId: randomUUID(),
    status: 'blocked',
    mode: 'full',
    project: null,
    captureId: null,
    checks: [],
    cache: 'unknown',
    startedAt,
    endedAt: startedAt,
    durationMs: 0,
    capture: null,
    availability: null,
    manifestSha256: null,
    rerun: 'not-run',
    issue: null,
    exit: 5,
    cleanup: 'not-needed',
    receiptSaved: false,
  };
  const pass = (reason: string) =>
    result.checks.push({ name: restoreChecks[result.checks.length]!, state: 'pass', reason });
  let lease: Lease | undefined;
  try {
    const source = localReference(ws.home, ref);
    const { review, parts } = await examine(source, keyPath, true);
    const { manifest, availability, manifestSha256 } = review;
    result.capture = manifest.capture;
    result.availability = availability;
    result.manifestSha256 = manifestSha256;
    result.captureId = manifest.attempt.captureId;
    if (!review.authenticated) fail('PERM', 'Producer not authenticated', 'Check the pinned key.');
    pass('Ed25519 signature valid. Current component status recorded separately.');
    eligibility(manifest, availability);
    if (!parts.image || !parts.database)
      fail('STO', 'Required files unavailable', 'Obtain a verified image and database.');
    pass('Marker visible before deletion and absent after cleanup. Snapshot instant unknown.');
    requireApproval(approved);
    pass('Approved on this host.');
    await checkDaemon();
    await inspectImage(POSTGRES);
    await initKeys(ws.home);
    await ensureDisk(ws.home, MAX.bundleBytes);
    pass('Pinned Linux AMD64 database image and local storage available.');
    const phases = { loadMs: 0, databaseMs: 0, importMs: 0 };
    result.cache = await loadCheckout(manifest.build, parts.image, phases);
    delete parts.image;
    pass(manifest.build.imageId);
    lease = await allocate(ws.home, {
      mode: 'restored',
      image: manifest.build.imageId,
      runId: manifest.attempt.runId,
      captureId: manifest.attempt.captureId,
    });
    result.project = lease.project;
    const secrets = freshSecrets();
    const databaseStart = performance.now();
    const db = await start(lease, secrets, 'postgres');
    await initialize(db, 'restored', secrets);
    pass('Fresh project volume and non-superuser importer. No source credential reused.');
    await checkTools(db);
    pass('Exact server, pg_dump and pg_restore versions, UTF8, C locale, plpgsql.');
    const importStart = performance.now();
    await importDatabase(db, parts.database);
    phases.importMs = Math.round(performance.now() - importStart);
    pass('Single-transaction import, schema, constraints and ownership verified.');
    const rows = await readRows(db);
    if (!expectedRows(rows, manifest.attempt.marker))
      fail(
        'RST',
        'Unexpected order, payment or deliveries',
        'Check the source fixture and retry isolation.',
      );
    pass('Approved failed-attempt rows match. No other order or delivery present.');
    phases.databaseMs = Math.round(performance.now() - databaseStart);
    result.phases = phases;
    const app = await start(lease, secrets, 'checkout');
    pass('Running checkout image matches the capture.');
    await verifyNetwork(lease, db, app);
    pass(
      'Two isolated services, no published ports, no default route and denied IPv4/IPv6 probes.',
    );
    await verifyReady(app, 'restored');
    pass('Read-only checkout, simulated provider and disabled external jobs.');
    const path = '/checkout/' + manifest.attempt.marker;
    const response = await requestApp(app, 'GET', path);
    if (
      response.status !== 200 ||
      !response.body.includes('>Payment pending</h1>') ||
      (await requestApp(app, 'POST', path)).status !== 403
    )
      fail('RST', 'Checkout smoke check failed', 'Review the failed order and read-only boundary.');
    pass('HTTP receipt visible and purchase rejected.');
    const after = (await examine(source, keyPath)).review;
    if (
      manifestSha256 !== after.manifestSha256 ||
      JSON.stringify(availability) !== JSON.stringify(after.availability)
    )
      fail(
        'STO',
        'Evidence changed during restore',
        'Discard the copy and check the approved source.',
      );
    pass('Evidence verified again. The original was not modified.');
    result.status = 'verified';
    result.exit = 0;
  } catch (error) {
    const problem = diagnostic(error);
    result.status = lease ? 'failed' : 'blocked';
    result.issue = problem.message + '. ' + problem.action;
    result.exit = problem.exit;
    result.checks.push({
      name: restoreChecks[result.checks.length] ?? 'receipt',
      state: 'fail',
      reason: problem.message,
    });
    for (const name of restoreChecks.slice(result.checks.length))
      result.checks.push({ name, state: 'skipped', reason: 'Earlier check did not pass.' });
    if (lease) {
      try {
        await removeOwned(lease);
        result.cleanup = 'removed';
      } catch {
        result.cleanup = 'required';
      }
    }
  }
  result.durationMs = Math.round(performance.now() - startTime);
  result.endedAt = utc();
  if (approved && result.project !== null) {
    try {
      await privateDir(join(ws.home, 'restores'));
      result.receiptSaved = true;
      await writeNew(join(ws.home, 'restores', result.requestId + '.json'), encode(result));
    } catch {
      result.receiptSaved = false;
    }
  }
  return result;
}

export async function copyServices(ws: Workspace, project: string) {
  await checkDaemon();
  const lease = await readLease(ws.home, project);
  if (lease.mode !== 'restored' || !lease.captureId)
    fail('PERM', 'Not a working copy', 'Select a verified restore.');
  const db = await serviceInfo(lease, 'postgres');
  const app = await serviceInfo(lease, 'checkout');
  await verifyNetwork(lease, db, app);
  return { lease, db, app };
}
export async function observe(ws: Workspace, project: string, approved: boolean) {
  requireApproval(approved);
  const { lease, db } = await copyServices(ws, project);
  return {
    project: lease.project,
    captureId: lease.captureId,
    observedAt: utc(),
    rows: await readRows(db),
    interpretation:
      'Delivery history is evidence for a hypothesis. It does not establish causation.',
  };
}
export async function view(ws: Workspace, project: string, approved: boolean) {
  requireApproval(approved);
  const { lease, app } = await copyServices(ws, project);
  return openBridge(app, lease.runId, 'restored');
}
export async function cleanup(ws: Workspace, project: string, approved: boolean, dryRun = false) {
  if (!dryRun) requireApproval(approved);
  const lease = await readLease(ws.home, project);
  await checkDaemon();
  const resources = await ownedResources(lease);
  if (!dryRun) await removeOwned(lease);
  return { project, resources, dryRun, removed: !dryRun, originalRetained: true };
}
