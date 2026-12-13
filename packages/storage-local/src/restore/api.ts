import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { Id, Request, fingerprint } from '@freezeci/contracts/v1';
import { challenge, consent } from '@freezeci/trust';
import { locked } from '../database.js';
import { session, type Session } from '../ledger.js';
import { sha, unlock, type Provider } from '../keys.js';
import { find } from '../evidence.js';
import { drift } from '../catalog.js';
import { code, demand, elapsed, refuse, type Work, type Experiment } from './types.js';
import { machine, preflight } from './eligibility.js';
import { execute, summary, idle } from './execute.js';

const input = z.union([
  z.strictObject({
    action: z.literal('restore'),
    capture: Id,
    mode: z.enum(['full', 'database-only']),
    idleMinutes: z.int().min(0).max(1440).optional(),
  }),
  z.strictObject({
    action: z.enum(['inspect', 'remove', 'stop', 'resume', 'idle-stop', 'recover', 'promote']),
    copy: Id,
    generation: z.int().positive(),
  }),
]);
function prepare(input: Experiment, s: Session) {
  if (input.action === 'restore') return;
  const w = s.state.work.get(input.copy);
  demand(w && w.generation === input.generation && w.phase !== 'removed', 'stale');
  switch (input.action) {
    case 'stop':
      demand(
        w.phase === 'running' || (w.phase === 'attention' && w.originalChecks.length > 0),
        'state',
      );
      break;
    case 'resume':
      demand(w.phase === 'stopped' && w.result === 'complete', 'state');
      break;
    case 'recover':
      demand(w.phase === 'attention' || !w.result, 'state');
      break;
    case 'remove':
      break;
    case 'promote':
      demand(
        w.phase === 'running' &&
          w.result === 'complete' &&
          !w.promoted &&
          w.mode === 'full' &&
          w.verified,
        'authority',
      );
      break;
    case 'idle-stop':
      demand(idle(w, Date.now()), 'idle');
      break;
    default:
      demand(w.phase === 'running' && w.result === 'complete', 'state');
  }
  return w;
}
async function preparePlan(
  s: Session,
  intent: Experiment,
  seed: { operation: string; copy: string; owner: string; issued: number },
) {
  const old = prepare(intent, s);
  const live = ['restore', 'resume', 'inspect', 'promote'].includes(intent.action);
  const mode = intent.action === 'restore' ? intent.mode : old!.mode;
  const c = find(s, intent.action === 'restore' ? intent.capture : old!.capture);
  const peak = live ? (mode === 'full' ? 1073741824 : 536870912) : 0;
  const host = await machine(live, peak);
  demand(!old || (old.machine === host && old.manifest === c.manifest), 'ownership');
  demand(drift(s.root, s.state) === 'ok' && s.state.seq + (live ? 64 : 16) < 20000, 'history');
  const evidence = live ? await preflight(s, c.id, mode, peak) : undefined;
  if (intent.action === 'promote')
    demand(
      evidence?.doc.completeness === 'complete' && evidence.doc.outcome.status === 'failed',
      'authority',
    );
  const { operation, copy, issued, owner } = seed;
  const generation = old?.generation ?? 1;
  const idleMinutes = intent.action === 'restore' ? (intent.idleMinutes ?? 0) : old!.idleMinutes;
  const details = {
    schema: 'freezeci.environment-plan/1' as const,
    operation,
    copy,
    generation,
    capture: c.id,
    investigation: c.investigation,
    attempt: c.attempt,
    manifest: c.manifest,
    signer: c.signer,
    producer: c.producer ? sha(c.producer.key) : null,
    project: c.project,
    policy: c.policy,
    action: intent.action,
    mode,
    issued,
    expires: issued + 300000,
    principal: s.principal,
    library: s.id,
    authority: s.state.hash,
    machine: host,
    epoch: s.ring.epoch,
    resourceScope: sha(owner),
    previous: old?.phase ?? null,
    idleMinutes,
    peakBytes: peak,
    resources: {
      database: { memoryBytes: 402653184, cpuMilli: 1000, pids: 96 },
      application: mode === 'full' ? { memoryBytes: 201326592, cpuMilli: 1000, pids: 96 } : null,
    },
    evidenceImage: evidence
      ? evidence.image
        ? 'included-and-authenticated'
        : 'deliberately-omitted'
      : 'history-only',
    storage: 'dedicated-plaintext-docker-volume',
    diskBytes: old?.diskBytes ?? 0,
    services: mode === 'full' ? ['postgres', 'application'] : ['postgres'],
    network: 'loopback-only-private-namespace',
    ports: [],
    access: 'exec-read-probes-only',
    rerun: false,
    authenticated: live ? 'all-included-components' : 'signed-ownership-history',
    compatible: !!evidence,
    identity: evidence?.doc.policy.project ?? null,
    retry: evidence?.doc.attempt.retry ?? null,
    warnings: [
      'trace-unavailable',
      ...(evidence && !evidence.image ? ['image-omitted'] : []),
      'trusted-local-daemon',
      'unpublished-cache-may-remain',
      ...(mode === 'database-only' ? ['application-skipped'] : []),
    ],
    effect:
      intent.action === 'recover' && old?.originalChecks.length && !old.deleting
        ? 'preserve-volume-and-stop'
        : intent.action === 'recover' || intent.action === 'remove'
          ? 'destroy-exact-working-generation'
          : intent.action === 'restore'
            ? 'persist-until-explicit-removal'
            : 'scoped-' + intent.action,
    compensation: ['inspect', 'promote', 'resume'].includes(intent.action)
      ? 'stop-exact-generation-on-failed-revalidation-preserve-volume'
      : 'unpublished-resources-only-within-two-minutes-after-expiry',
    recovery: 'review-ownership-before-discard',
    original: 'immutable',
  };
  const req = Request.parse({
    schema: 'freezeci.request/1',
    principal: s.principal,
    projectId: c.project,
    kind:
      intent.action === 'remove' || intent.action === 'recover'
        ? 'remove'
        : intent.action === 'inspect'
          ? 'inspect'
          : intent.action === 'restore' || intent.action === 'resume'
            ? 'restore'
            : 'edit',
    requestId: operation,
    target: copy,
    generation,
    revision: s.state.seq,
    mode: intent.action === 'restore' || intent.action === 'resume' ? mode : null,
    inputDigest: await fingerprint(details),
    policyDigest: c.policy,
    machine: host,
  });
  const body = { ...details, request: req };
  return { plan: { ...body, digest: await fingerprint(body) }, evidence, old };
}
export type RestorePlan = Awaited<ReturnType<typeof preparePlan>>['plan'];
type Saved = {
  intent: Experiment;
  plan: RestorePlan;
  seed: { operation: string; copy: string; owner: string; issued: number };
};
export type Approval = (plan: RestorePlan) => Promise<boolean>;
function blocked(error: unknown) {
  const reason = code(error);
  return {
    result: reason === 'cancelled' ? ('cancelled' as const) : ('blocked' as const),
    reason,
    ready: false as const,
  };
}
export function environments(options: { home: string; provider: Provider }) {
  return restoring(options);
}
export function restoring(options: { home: string; provider: Provider }, binding?: Saved['seed']) {
  const { home, provider } = options;
  let key: Buffer | undefined,
    closed = false;
  const plans = new Map<string, Saved>();
  async function access<T>(write: boolean, fn: (s: Session) => Promise<T>) {
    return locked(home, write, () => {
      demand(!closed, 'authority');
      return session(home, provider, write, fn, (id) => {
        if (provider === 'secret-service' || provider === 'disposable') return unlock(provider, id);
        key ??= unlock(provider, id);
        return Buffer.from(key);
      });
    });
  }
  async function preview(value: Experiment) {
    try {
      const parsed = input.safeParse(value);
      demand(parsed.success, 'mode');
      const intent = parsed.data as Experiment;
      return await access(false, async (s) => {
        const seed = binding ?? {
          operation: randomUUID(),
          copy: intent.action === 'restore' ? randomUUID() : intent.copy,
          owner: intent.action === 'restore' ? randomUUID() : prepare(intent, s)!.owner,
          issued: Date.now(),
        };
        const { plan } = await preparePlan(s, intent, seed);
        demand(plans.size < 64, 'busy');
        plans.set(plan.operation, { intent, seed, plan });
        return { result: 'preview' as const, plan: structuredClone(plan) };
      });
    } catch (error) {
      return blocked(error);
    }
  }
  async function apply(
    value: RestorePlan,
    approve: Approval,
    signal: AbortSignal = new AbortController().signal,
  ) {
    const start = performance.now();
    try {
      const chosen = structuredClone(value);
      const known = plans.get(chosen.operation);
      demand(known, 'stale');
      plans.delete(chosen.operation);
      const { seed, intent, plan } = known;
      demand(JSON.stringify(plan) === JSON.stringify(chosen), 'stale');
      const token = await challenge({
        schema: 'freezeci.change/1',
        action: 'apply',
        operation: plan.operation,
        principal: sha(plan.principal),
        workspace: sha(plan.library),
        inputs: plan.digest,
        issuedMs: plan.issued,
        expiresMs: plan.expires,
      });
      if (signal.aborted) refuse('cancelled');
      demand((await approve(structuredClone(plan))) === true, 'approval');
      const accept = consent(token, 'yes', Date.now, signal);
      return await access(true, async (s) => {
        demand(s.state.hash === plan.authority && s.id === plan.library, 'stale');
        const { plan: now, evidence: e, old } = await preparePlan(s, intent, seed);
        demand(now.digest === plan.digest, 'stale');
        demand(Date.now() >= plan.issued && Date.now() < plan.expires, 'expiry');
        demand(!signal.aborted, 'cancelled');
        accept(token.digest);
        const w: Work = old
          ? structuredClone(old)
          : {
              copy: plan.copy,
              generation: plan.generation,
              machine: plan.machine,
              owner: seed.owner,
              capture: plan.capture,
              manifest: plan.manifest,
              mode: plan.mode,
              operation: plan.operation,
              plan: plan.digest,
              action: plan.action,
              expiry: plan.expires,
              profile: e!.doc.profileDigest,
              phase: 'creating',
              intent: 'reserved',
              volume: 'fz15-' + plan.copy + '-data',
              volumeStamp: '',
              sentinel: '',
              db: '',
              app: '',
              dbCreated: '',
              appCreated: '',
              image: e!.image,
              dbImage: e!.db,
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
        w.operation = plan.operation;
        w.decryptMs = e?.decrypt ?? 0;
        w.plan = plan.digest;
        w.action = plan.action;
        w.expiry = plan.expires;
        return execute(s, w, e, signal, start);
      });
    } catch (error) {
      return blocked(error);
    }
  }
  async function status() {
    try {
      return await access(false, async (s) => ({
        result: 'status' as const,
        copies: [...s.state.work.values()].map((w) => ({
          ...summary(w),
          ready: false,
          observation: 'last-receipt' as const,
        })),
      }));
    } catch (error) {
      return blocked(error);
    }
  }
  async function watch(copy: string, generation: number, approve: Approval, signal: AbortSignal) {
    const begin = performance.now();
    while (!signal.aborted && !closed) {
      const current = await status();
      if (current.result !== 'status') return current;
      const w = current.copies.find((x) => x.copy === copy && x.generation === generation);
      if (!w || w.phase !== 'running' || !w.idleMinutes) break;
      if (Date.now() - w.lastActive >= w.idleMinutes * 60000) {
        const review = await preview({ action: 'idle-stop', copy, generation });
        if (review.result === 'preview') return apply(review.plan, approve, signal);
        if (review.reason !== 'idle') return review;
      }
      await delay(2000, undefined, { signal }).catch(() => undefined);
    }
    return { result: 'inactive' as const, elapsedMs: elapsed(begin) };
  }
  return {
    preview,
    apply,
    status,
    watch,
    close() {
      plans.clear();
      key?.fill(0);
      closed = true;
    },
  };
}
