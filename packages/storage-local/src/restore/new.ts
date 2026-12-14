import type { Work } from './model.js';
import type { Evidence } from './eligibility.js';
type RestorePlan = Work & { digest: string; expires: number };
export function freshWork(
  plan: Pick<
    RestorePlan,
    | 'copy'
    | 'generation'
    | 'machine'
    | 'capture'
    | 'manifest'
    | 'mode'
    | 'operation'
    | 'digest'
    | 'action'
    | 'expires'
    | 'idleMinutes'
  >,
  owner: string,
  e: Evidence,
): Work {
  return {
    copy: plan.copy,
    generation: plan.generation,
    machine: plan.machine,
    owner: owner,
    capture: plan.capture,
    manifest: plan.manifest,
    mode: plan.mode,
    operation: plan.operation,
    plan: plan.digest,
    action: plan.action,
    expiry: plan.expires,
    profile: e.doc.profileDigest,
    phase: 'creating',
    intent: 'reserved',
    volume: 'fz15-' + plan.copy + (plan.generation > 1 ? '-' + owner : '') + '-data',
    volumeStamp: '',
    sentinel: '',
    db: '',
    app: '',
    dbCreated: '',
    appCreated: '',
    image: e.image,
    dbImage: e.db,
    sealed: false,
    deleting: false,
    detach: null,
    version: 1,
    decryptMs: 0,
    volumeCleared: false,
    diskBytes: 0,
    idleMinutes: plan.idleMinutes,
    lastActive: Date.now(),
    promoted: false,
    verified: false,
    facts: '',
    schemaDigest: '',
    checks: [],
    originalChecks: [],
    result: null,
    reason: null,
    cache: 'unused',
    elapsedMs: 0,
    verifiedAt: null,
  };
}
