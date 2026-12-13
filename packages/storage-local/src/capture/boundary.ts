import type { Manifest } from '@freezeci/contracts/v1';
import type { Session } from '../ledger.js';
import { store, type BlobRef } from '../objects.js';
import type { Prepared } from './archive.js';
import type { Enrollment } from './profile.js';
import type { Before } from './join.js';
import { verifySource, type Lease, type provision } from './compose.js';
import { clearSource, snapshot } from './postgres.js';
import type { Reservation } from './reserve.js';
import { elapsed, reason, requireCheck, stamp } from './process.js';
export type Services = Awaited<ReturnType<typeof provision>>;
export type Metrics = {
  reserve: number;
  export: number;
  encrypt: number;
  archive: number;
  publication: number;
  finalize: number;
  boundary: number;
};
export function metrics(): Metrics {
  return {
    reserve: 0,
    export: 0,
    encrypt: 0,
    archive: 0,
    publication: 0,
    finalize: 0,
    boundary: 0,
  };
}
export function budget(remaining: number, limits: Enrollment['policy']['limits']) {
  const ms = Math.min(remaining - 5000, limits.boundaryMs, limits.exportMs);
  requireCheck(ms >= 1000, 'timeout');
  return ms;
}
export async function boundary(
  e: Enrollment,
  p: Prepared,
  l: Lease,
  services: Services,
  b: Before,
  m: Metrics,
  writer?: { s: Session; r: Reservation },
) {
  const timing: Manifest['timing'] = {
    clock: 'utc',
    detectedAt: stamp(),
    exportStart: null,
    snapshotAt: null,
    exportEnd: null,
    cleanupStart: null,
    cleanupEnd: null,
    before: null,
    after: null,
    cleanup: 'unknown',
    writes: 'unknown',
    order: 'unproved',
  };
  const start = performance.now();
  let observed: string | null = null;
  let db: BlobRef | undefined,
    issue: string | undefined,
    identity = false;
  try {
    if (writer) {
      const { s, r } = writer;
      const ms = budget(b.remaining, e.policy.limits);
      const abort = AbortSignal.timeout(ms);
      timing.exportStart = stamp();
      await verifySource(l, p, services.db, services.app, abort);
      identity = true;
      db = await snapshot(services.source, abort, async (data, instant) => {
        timing.before = true;
        observed = instant;
        const t = performance.now();
        const result = await store(s.root, s.ring, r.db, data, r.claim.nonce, true);
        m.encrypt = elapsed(t);
        return result;
      });
      timing.exportEnd = stamp();
      m.export = elapsed(start);
    }
  } catch (error) {
    issue = reason(error);
    if (timing.exportStart) timing.exportEnd = stamp();
  } finally {
    timing.cleanupStart = stamp();
    try {
      const cleanupSignal = AbortSignal.timeout(5000);
      await verifySource(l, p, services.db, services.app, cleanupSignal);
      const absent = await clearSource(services.source, cleanupSignal);
      timing.after = !absent;
      timing.cleanup = absent ? 'succeeded' : 'failed';
      if (b.manual) timing.order = 'manual';
      else if (absent && db) timing.order = 'proved';
    } catch {
      timing.cleanup = 'failed';
    }
    timing.cleanupEnd = stamp();
    m.boundary = elapsed(start);
  }
  return { timing, db, issue, identity, observed };
}
