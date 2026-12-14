import { docker } from '../capture/process.js';
import { query } from '../capture/postgres.js';
import type { Session } from '../ledger.js';
import { find, verifyCapture } from '../evidence.js';
import {
  checkpoint,
  code,
  demand,
  elapsed,
  guard,
  observe,
  ordered,
  refuse,
  type Work,
  type Check,
} from './types.js';
import { ensureImage, loaded, type Evidence } from './eligibility.js';
import {
  application,
  allocate,
  inventory,
  isolated,
  probe,
  disk,
  stop,
  remove,
} from './resources.js';
import { boot, decode, seed, importRows, grant, checkSchema, facts } from './database.js';

function pass(name: string, ms = 0): Check {
  return { name, ms, reason: null, status: 'pass' };
}
export function summary(w: Work) {
  return {
    schema: 'freezeci.environment/1' as const,
    copy: w.copy,
    generation: w.generation,
    revision: w.revision ?? 0,
    modified: !!w.dirty,
    pendingEdit: w.pending?.id ?? null,
    lineage: w.parent ?? null,
    build: w.build?.id ?? null,
    capture: w.capture,
    operation: w.operation,
    mode: w.mode,
    action: w.action,
    phase: w.phase,
    result: w.result,
    reason: w.reason,
    verifiedAt: w.verifiedAt,
    verified: w.verified,
    ready: w.phase === 'running' && w.verified && w.result === 'complete',
    checks: w.checks,
    originalChecks: w.originalChecks,
    elapsedMs: w.elapsedMs,
    cache: w.cache,
    decryptMs: w.decryptMs,
    diskBytes: w.diskBytes,
    persistent: w.phase !== 'removed',
    idleMinutes: w.idleMinutes,
    lastActive: w.lastActive,
    samplePromoted: w.promoted,
    access: 'scoped-probes-only',
    rerun: false,
    limitations: [
      'committed-state-only',
      'no-external-services',
      'trace-unavailable',
      ...(!w.image ? ['image-omitted'] : []),
    ],
    next:
      w.phase === 'attention' || !w.result || w.result === 'degraded'
        ? 'review-recovery'
        : w.phase === 'removed'
          ? 'none'
          : w.phase === 'stopped'
            ? 'resume-or-remove'
            : 'inspect-or-stop',
  };
}
export async function verifyCurrent(w: Work, e: Evidence) {
  demand(w.schemaDigest === (await checkSchema(w, e.approved)), 'schema');
  demand(w.facts === (await facts(w, e.approved)), 'facts');
}
async function verifyOriginal(s: Session, w: Work) {
  const original = find(s, w.capture);
  demand(original.manifest === w.manifest, 'provenance');
  await verifyCapture(s, original);
}
async function health(w: Work) {
  if (w.mode === 'full') demand(await probe(w), 'smoke');
}
async function initial(
  s: Session,
  w: Work,
  e: Evidence,
  signal: AbortSignal,
  material?: Map<string, string[]>,
) {
  const full = w.mode === 'full';
  w.checks.push(
    pass('original', e.verified),
    pass('timing'),
    pass('authority'),
    pass('compatibility'),
  );
  checkpoint(s, w, 'load-image');
  await observe(
    w,
    'archive',
    async () => {
      if (full) {
        if (w.build) {
          demand(w.image === w.build.image && (await loaded(w.build)), 'image');
          w.cache = 'warm';
        } else w.cache = await ensureImage(e);
      }
    },
    false,
  );
  guard(w, signal);
  await observe(w, 'database', () => allocate(s, w));
  checkpoint(s, w, 'initialize');
  await observe(w, 'tools', () => boot(w, true));
  await observe(w, 'isolation-before', () => isolated(w, false));
  guard(w, signal);
  const original = await observe(w, 'inventory', () => decode(w, e));
  const saved = material ?? original;
  checkpoint(s, w, 'import');
  await observe(w, 'import', async () => {
    await seed(w, e);
    guard(w, signal);
    await importRows(w, e.approved, saved, signal);
  });
  await observe(w, 'schema', async () => {
    w.schemaDigest = await checkSchema(w, e.approved);
  });
  await observe(w, 'facts', async () => {
    w.facts = await facts(w, e.approved, saved);
  });
  guard(w, signal);
  await observe(
    w,
    'application',
    async () => {
      if (full) await application(s, w, await grant(w), e.doc.outcome.status === 'passed');
    },
    !full,
  );
  await observe(w, 'isolation-after', async () => {
    await isolated(w, full);
    if (!full) await verifyCurrent(w, e);
  });
  await observe(
    w,
    'smoke',
    async () => {
      if (full) {
        await health(w);
        await verifyCurrent(w, e);
      }
    },
    !full,
  );
  await observe(w, 'original-again', () => verifyOriginal(s, w));
  guard(w, signal);
  ordered(w.checks, w.mode);
  w.diskBytes = await disk(w);
  w.originalChecks = structuredClone(w.checks);
  w.phase = 'running';
  w.verified = true;
  w.verifiedAt = Date.now();
  w.lastActive = Date.now();
}
async function reopen(s: Session, w: Work, e: Evidence, signal: AbortSignal) {
  const full = w.mode === 'full';
  const active = await inventory(w);
  demand(!active.app && !active.db && (!full || (await loaded(w.build ?? e))), 'ownership');
  guard(w, signal);
  checkpoint(s, w, 'resume-db');
  await docker(['start', w.db]);
  await observe(w, 'resume-db', () => boot(w, false));
  await isolated(w, false);
  await verifyCurrent(w, e);
  guard(w, signal);
  if (full)
    await observe(w, 'resume-app', async () =>
      application(s, w, await grant(w), e.doc.outcome.status === 'passed'),
    );
  await verifyRunning(s, w, e);
  w.phase = 'running';
}
async function verifyRunning(s: Session, w: Work, e: Evidence) {
  await observe(w, 'isolation', () => isolated(w, w.mode === 'full'));
  await observe(w, 'read-only-state', () => verifyCurrent(w, e));
  await observe(w, 'readiness', () => health(w));
  await observe(w, 'original-again', () => verifyOriginal(s, w));
  w.diskBytes = await disk(w);
  w.verifiedAt = Date.now();
  w.lastActive = Date.now();
  w.verified = true;
}
export function idle(w: Work, now: number) {
  return w.phase === 'running' && w.idleMinutes > 0 && now - w.lastActive >= w.idleMinutes * 60000;
}
export async function execute(
  s: Session,
  w: Work,
  e: Evidence | undefined,
  signal: AbortSignal,
  begin: number,
  material?: Map<string, string[]>,
) {
  const action = w.action;
  const fresh = action === 'restore';
  const prior = w.phase;
  guard(w, signal);
  if (action === 'idle-stop') {
    demand(idle(w, Date.now()), 'idle');
    await inventory(w);
    demand(
      (await query(
        w.db,
        "select count(*) from pg_stat_activity where backend_type='client backend' and pid<>pg_backend_pid() and state<>'idle'",
      )) === '0',
      'busy',
    );
  }
  if (action === 'stop' || action === 'idle-stop') w.phase = 'stopping';
  if (action === 'resume') w.phase = 'starting';
  if (action === 'remove') {
    w.phase = 'removing';
    w.deleting = true;
  }
  w.result = null;
  w.reason = null;
  w.checks = [];
  checkpoint(s, w, 'approved');
  try {
    guard(w, signal);
    if (fresh && e) await initial(s, w, e, signal, material);
    else if (action === 'resume' && e) await reopen(s, w, e, signal);
    else if (action === 'remove' || action === 'recover') {
      demand(action === 'remove' || prior !== 'removed', 'state');
      if (action === 'recover' && w.originalChecks.length && !w.deleting) {
        await observe(w, 'safe-stop', () => stop(s, w));
        w.phase = 'stopped';
      } else await observe(w, 'removal', () => remove(s, w));
      w.verified = false;
    } else if (action === 'stop' || action === 'idle-stop') {
      await observe(w, 'stop', () => stop(s, w));
      w.phase = 'stopped';
      w.verified = false;
    } else if (e && (action === 'inspect' || action === 'promote')) {
      await verifyRunning(s, w, e);
      if (action === 'promote') {
        guard(w, signal);
        ordered(w.originalChecks, w.mode);
        demand(
          w.mode === 'full' &&
            e.doc.completeness === 'complete' &&
            e.doc.outcome.status === 'failed' &&
            !w.promoted,
          'authority',
        );
        w.promoted = true;
      }
    } else refuse('state');
    if (w.phase === 'running') guard(w, signal);
    w.result = 'complete';
  } catch (error) {
    w.verified = false;
    if (action === 'promote') w.promoted = false;
    w.reason = code(error);
    w.result = signal.aborted || w.reason === 'cancelled' ? 'cancelled' : 'failed';
    if (fresh && Date.now() <= w.expiry + 120000) {
      try {
        await remove(s, w);
      } catch {
        w.phase = 'attention';
      }
    } else {
      w.phase = 'attention';
      if (['resume', 'inspect', 'promote'].includes(action)) {
        try {
          await stop(s, w);
        } catch {
          /* Changed ownership or daemon state must stay visible. */
        }
      }
    }
  }
  w.elapsedMs = elapsed(begin);
  try {
    checkpoint(s, w, 'receipt');
  } catch {
    const saved = s.state.work.get(w.slot ?? w.copy);
    w.reason =
      saved?.operation === w.operation && saved.intent === 'receipt'
        ? 'projection-repair'
        : 'receipt-recovery';
    w.result = 'degraded';
    w.verified = false;
  }
  return summary(w);
}
