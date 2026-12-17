import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  Change,
  Envelope,
  canonical,
  Id,
  type Decision,
  type Confirm,
  type Response,
  type Observer,
  type Stage,
  Notice,
} from '@freezeci/contracts/v1';
import { exchange, inspectChange, publicIdentity } from '../exchange/operations.js';
import { retention } from '../retention.js';
import { live, pending } from '../model.js';
import { usage } from '../accounting.js';
import { drift } from '../catalog.js';
import { find } from '../evidence.js';
import { Study, isStudy, isExchange } from '@freezeci/contracts/v1';
import { reviewStudy, investigate } from '../lab/operations.js';
import { code, demand } from '../restore/types.js';
import { restoring } from '../restore/api.js';
import { progress, type Experiment } from '../restore/types.js';
import { projects } from '../restore/profiles.js';
import { origin } from '../capture/profile.js';
import { captureSelected, previewCapture, type SampleOptions } from '../capture/sample.js';
import { propose, claimFor, type Command } from '../authorization.js';
import { execute } from '../mutations.js';
import { authenticated, signature, sha, unlock, type Provider } from '../keys.js';
import { homePath } from '../files.js';
import { session, type Session } from '../ledger.js';
import { locked } from '../database.js';
import { fail } from '../errors.js';
import {
  get,
  isLabAction,
  permission,
  register,
  mark,
  brief,
  start,
  push,
  valid,
  eligible,
  type Permit,
} from './records.js';
export type Store = { home: string; provider: Provider };
export type Run = { decide?: Decision; grant?: string; onEvent?: Observer; signal: AbortSignal };
type Seed = Pick<Envelope, 'id' | 'scope' | 'created' | 'owner'>;
export function access<T>(o: Store, write: boolean, fn: (s: Session) => Promise<T>) {
  const root = homePath(o.home);
  return session(root, o.provider, write, fn, (id) => unlock(o.provider, id));
}
export const machine = () => sha(readFileSync('/etc/machine-id'));
const proof = (digest: string) => Buffer.from('freezeci.local-plan/1/' + digest);
const admin = (a: Change): Command['action'] =>
  a.command === 'cleanup' || a.command === 'storage sweep'
    ? 'remove'
    : (a.command.split(' ').at(-1) as Command['action']);
export const exchangeIdentity = (o: Store) => access(o, false, async (s) => publicIdentity(s));
export const dependencies = (o: Store, id: string) =>
  access(o, false, async (s) => retention(s, find(s, id)));
export const policyView = (o: Store) =>
  access(o, false, async (s) => ({
    ...s.state.limits,
    warning: s.state.limits.warning ?? 80,
    critical: s.state.limits.critical ?? 95,
    unattended: false,
    policy:
      'Days apply to new originals. Review dates never authorize removal. Stopped and modified copies remain protected.',
    total: live(s.state).length,
    limit: 50,
    next: 'Use list and storage dependencies CAPTURE for any remaining results.',
    investigations: live(s.state)
      .slice(0, 50)
      .map((c) => {
        const {
          capture,
          review,
          expired,
          eligible,
          protected: holds,
          logical,
          reclaimable,
        } = retention(s, c);
        return { capture, review, expired, eligible, protected: holds, logical, reclaimable };
      }),
  }));
export const storageHealth = (o: Store) =>
  access(o, false, async (s) => {
    const u = usage(s.root, s.state);
    const operations = pending(s.state).map((x) => ({
      id: x.nonce,
      state: x.status,
      reclaim: x.reclaim,
      expires: x.expires,
    }));
    const transfers = [...s.state.transfers.values()].map((t) => ({
      id: t.id,
      capture: t.capture,
      kind: t.direction,
      temporary: Object.keys(t.files),
      recovery: 'storage recover ' + t.id,
    }));
    const catalog = drift(s.root, s.state);
    return {
      usage: u,
      catalog,
      operations,
      transfers,
      integrity: 'Use storage check for authenticated payload and checkpoint verification.',
      inventoryHealthy:
        catalog === 'ok' &&
        !operations.length &&
        !transfers.length &&
        !u.missingOrWrongLength &&
        !u.residualFiles,
      advice: transfers.length
        ? 'Review exact transfer recovery.'
        : operations.length
          ? 'Review storage reconcile.'
          : u.residualFiles || u.missingOrWrongLength
            ? 'Preserve residuals and inspect library integrity.'
            : u.warning === 'normal'
              ? 'Check retention before manual cleanup.'
              : 'Review protected objects and capacity. No automatic deletion.',
    };
  });
async function prepare(
  o: Store,
  s: Session,
  a: Change,
  b: Seed,
  abort?: AbortSignal,
  permit?: Permit,
  editDecision?: { approved: number; monotonic: number; deadline: number; guard?: () => void },
) {
  const { id, scope, owner, created } = b;
  if (isExchange(a) && a.command !== 'storage sweep') {
    const check = () => {
      if (abort?.aborted) fail('cancelled');
      if (Date.now() >= created + 300000) fail('expired');
    };
    const plan = await inspectChange(s, a, id, check);
    return {
      ...plan,
      run: (signal: AbortSignal) =>
        locked(o.home, true, () =>
          access(o, true, async (current) => {
            const envelope = Envelope.parse(b);
            validate(current, envelope);
            const guard = (boundary = false) => {
              check();
              if (boundary) {
                // The transfer journal advances the head after the first effect.
                // Recheck the live tab and approval at the final install boundary.
                if (permit) {
                  if (!permit.beforePublication) fail('denied');
                  permit.beforePublication();
                }
                const fresh = get(current, id);
                if (fresh?.kind !== 'operation' || fresh.digest !== envelope.digest || fresh.cancel)
                  fail('cancelled');
              }
              if (signal.aborted) fail('cancelled');
            };
            const item = get(current, id);
            if (item?.kind !== 'operation' || item.digest !== envelope.digest || item.cancel)
              fail('cancelled');
            if (permit) {
              if (a.command !== 'exchange export') fail('denied');
              guard(true);
              permit.effect(current);
            }
            return exchange(current, a, id, plan.details, guard);
          }),
        ),
    };
  }
  if (a.command === 'storage sweep' && !retention(s, find(s, a.target)).eligible) fail('protected');
  if (isStudy(a.command)) {
    const action = Study.parse(a);
    try {
      const plan = reviewStudy(s, action, id);
      return {
        ...plan,
        run: (signal: AbortSignal) =>
          locked(o.home, true, () =>
            access(o, true, async (current) => {
              const envelope = Envelope.parse(b);
              validate(current, envelope);
              demand(
                canonical(plan.details) === canonical(reviewStudy(current, action, id).details),
                'stale',
              );
              const check = () => {
                const item = get(current, id);
                demand(
                  item?.kind === 'operation' &&
                    item.digest === envelope.digest &&
                    !item.cancel &&
                    !signal.aborted,
                  'cancelled',
                );
                demand(Date.now() >= created && Date.now() < envelope.expires, 'expiry');
                // A reset may write a safety checkpoint before switching generation.
                // Fence the approved source once under this exclusive writer lock.
                if (
                  !isLabAction(action.command) ||
                  [
                    'finding list',
                    'app logs',
                    'app inspect',
                    'app files',
                    'app preview',
                    'checkpoint compare',
                    'db query',
                  ].includes(action.command)
                )
                  permit?.effect(current);
              };
              if (
                isLabAction(action.command) &&
                ![
                  'finding list',
                  'app logs',
                  'app inspect',
                  'app files',
                  'app preview',
                  'checkpoint compare',
                  'db query',
                ].includes(action.command)
              )
                permit?.effect(current);
              return investigate({
                s: current,
                action,
                id,
                digest: envelope.digest,
                signal,
                expires: envelope.expires,
                ...(editDecision ? { editDecision } : {}),
                ...(permit?.comparison ? { comparison: permit.comparison } : {}),
                check,
              });
            }),
          ),
      };
    } catch (error) {
      throw new Rejection(code(error));
    }
  }
  if (a.command === 'capture run' || a.command === 'ci run') {
    const input: SampleOptions = {
      ...o,
      project: a.project,
      revision: a.revision,
      mode: a.command === 'ci run' ? 'ci' : 'local',
      retries: a.retries,
      shard: a.shard,
      enabled: true,
    };
    const { home, ...plan } = await previewCapture(input);
    if (home !== s.root || s.ring.revoked.includes(s.ring.signer.id)) fail('denied');
    const source = input.mode === 'ci' ? origin(input, process.env) : null;
    const details = { ...plan, source, signer: s.ring.signer.id, execution: id };
    return {
      details,
      project: projects[a.project].definition.projectId,
      run: async (signal: AbortSignal) => {
        progress.getStore()?.('capture');
        return captureSelected(
          input,
          async (review) =>
            review.enabled &&
            review.principal === s.principal &&
            review.library === s.id &&
            review.head === s.state.hash &&
            review.epoch === s.ring.epoch &&
            review.signer === details.signer &&
            review.profile === plan.profile &&
            review.policy === plan.policy &&
            review.execution === id &&
            (!source || canonical(source) === canonical(review.source)) &&
            Date.now() < created + 300000,
          signal,
          id,
          created,
        );
      },
    };
  }
  if (a.command === 'restore' || a.command.startsWith('env ')) {
    const intent: Experiment =
      a.command === 'restore'
        ? { action: 'restore', capture: a.target, mode: a.mode, idleMinutes: a.idleMinutes }
        : 'generation' in a
          ? {
              action: a.command.slice(4) as Exclude<Experiment['action'], 'restore'>,
              copy: a.target,
              generation: a.generation,
            }
          : fail('unsupported');
    const api = restoring(
      o,
      { operation: id, copy: scope, issued: created, owner },
      permit?.effect,
    );
    const view = await api.preview(intent);
    if (view.result !== 'preview') {
      api.close();
      throw new Rejection(view.reason);
    }
    return {
      project: view.plan.project,
      details: view.plan,
      run: async (signal: AbortSignal) => {
        try {
          return await api.apply(
            view.plan,
            async (actual) => actual.digest === view.plan.digest,
            signal,
          );
        } finally {
          api.close();
        }
      },
      close: () => api.close(),
    };
  }
  const cmd: Command = {
    action: admin(a),
    requestId: id,
    ...('target' in a ? { target: a.target } : {}),
    ...('limits' in a
      ? {
          limits: {
            capacity: a.limits.capacity,
            minimumFree: a.limits.minimumFree,
            days: a.limits.days,
            ...(a.limits.warning !== undefined ? { warning: a.limits.warning } : {}),
            ...(a.limits.critical !== undefined ? { critical: a.limits.critical } : {}),
          },
        }
      : {}),
  };
  const plan = await propose(s, cmd, { nonce: owner, issued: created });
  return {
    details: plan,
    project: plan.details.project,
    run: async (signal: AbortSignal) => {
      const authorize = await claimFor(plan, async () => true, signal);
      return locked(o.home, true, () =>
        access(o, true, (current) =>
          execute(current, plan, cmd, () => {
            permit?.effect(current);
            return authorize();
          }),
        ),
      );
    },
  };
}
export class Rejection extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}
export function validate(s: Session, p: Envelope) {
  const { digest, signature: seal, ...body } = p;
  if (sha(canonical(body)) !== digest || !authenticated(s.ring.ledger.pub, proof(digest), seal))
    fail('untrusted');
  if (p.home !== sha(s.root) || p.machine !== machine()) fail('denied');
  valid(s, p);
}
function seed(s: Session, a: Change, id: string): Seed {
  const existing = 'generation' in a ? s.state.work.get(a.target) : undefined;
  return {
    id,
    created: Date.now(),
    scope:
      existing?.copy ??
      (a.command === 'restore'
        ? randomUUID()
        : 'target' in a && Id.safeParse(a.target).success
          ? a.target
          : id),
    owner: existing?.owner ?? randomUUID(),
  };
}
export async function proposeChange(o: Store, value: Change, id: string, signal?: AbortSignal) {
  const a = Change.parse(value);
  Id.parse(id);
  return access(o, false, async (s) => {
    if (get(s, id)) fail('conflict');
    const b = seed(s, a, id);
    const prep = await prepare(o, s, a, b, signal);
    prep.close?.();
    const body = {
      schema: 'freezeci.local-plan/1',
      ...b,
      action: a,
      expires: b.created + 300000,
      principal: s.principal,
      library: s.id,
      project: prep.project,
      machine: machine(),
      home: sha(s.root),
      head: s.state.hash,
      epoch: s.ring.epoch,
      details: prep.details,
    };
    const digest = sha(canonical(body));
    return Envelope.parse({
      ...body,
      digest,
      signature: signature(s.ring.ledger.private, proof(digest)),
    });
  });
}
export async function enroll(
  o: Store,
  value: Envelope,
  confirm: Confirm | undefined,
  signal: AbortSignal,
) {
  const p = Envelope.parse(value);
  eligible(p);
  const id = randomUUID();
  await access(o, false, async (s) => {
    validate(s, p);
  });
  const consume = await permission(
    confirm,
    'automation enroll',
    p.id,
    { plan: p, grant: id, uses: 1, handle: 'protected descriptor 5' },
    signal,
    p.expires,
  );
  return locked(o.home, true, () =>
    access(o, true, async (s) => {
      validate(s, p);
      if (signal.aborted) fail('cancelled');
      consume({ plan: p, grant: id, uses: 1, handle: 'protected descriptor 5' });
      return register(s, p, id);
    }),
  );
}
export async function control(
  o: Store,
  action: 'cancel' | 'revoke',
  id: string,
  confirm: Confirm | undefined,
  signal: AbortSignal,
) {
  const snapshot = (s: Session, item: NonNullable<ReturnType<typeof get>>) => ({
    ...brief(item),
    digest: item.digest,
    principal: s.principal,
    library: s.id,
    epoch: s.ring.epoch,
    machine: machine(),
    revision: s.state.hash,
    home: sha(s.root),
    owner: item.kind === 'operation' ? (item.owner ?? null) : item.project,
  });
  const original = await access(o, false, async (s) => {
    const item = get(s, id);
    if (!item) fail('unavailable');
    if ((action === 'cancel') !== (item.kind === 'operation')) fail('denied');
    if (item.kind === 'operation' && item.dispatch) fail('denied');
    return snapshot(s, item);
  });
  const consume = await permission(confirm, action, id, original, signal);
  return access(o, true, async (s) =>
    mark(s, id, action, original.digest, (row) => consume(snapshot(s, row))),
  );
}
export type LiveResult = Awaited<ReturnType<Awaited<ReturnType<typeof prepare>>['run']>>;
export function notify(onEvent: Observer | undefined, event: Notice) {
  try {
    void Promise.resolve(onEvent?.(structuredClone(event))).catch(() => undefined);
  } catch {
    /* Transport loss cannot authorize a repeat. */
  }
}
export async function perform(
  o: Store,
  value: Envelope,
  options: Run,
  resolve: (v: LiveResult) => Response,
  reject: (error: unknown) => Response,
  permit?: Permit,
) {
  const p = Envelope.parse(value);
  const run = { ...options };
  if (!!run.decide === (run.grant !== undefined)) fail('denied');
  if (run.grant !== undefined) {
    Id.parse(run.grant);
    eligible(p);
  }
  await access(o, false, async (s) => {
    const prev = get(s, p.id);
    if (permit) {
      if (
        run.grant !== undefined ||
        prev?.kind !== 'operation' ||
        prev.dispatch?.phase !== 'queued' ||
        prev.digest !== p.digest ||
        prev.dispatch.digest !== permit.digest
      )
        fail('conflict');
    } else if (prev) {
      if (
        prev.kind !== 'operation' ||
        prev.digest !== p.digest ||
        prev.command !== p.action.command
      )
        fail('conflict');
      throw new Rejection('replayed');
    }
    validate(s, p);
  });
  if (run.signal.aborted) fail('cancelled');
  if (run.decide && (await run.decide(structuredClone(p))) !== true)
    fail(run.signal.aborted ? 'cancelled' : 'denied');
  // A web submission can arrive well after the owner answered in the terminal.
  // Carry the original decision time through the queue, never renew it here.
  const editDecision =
    p.action.command === 'db edit'
      ? permit
        ? permit.editDecision
        : { approved: Date.now(), monotonic: performance.now(), deadline: p.expires }
      : undefined;
  if (
    p.action.command === 'db edit' &&
    (!editDecision ||
      editDecision.approved < p.created ||
      editDecision.approved > Date.now() ||
      Date.now() >= Math.min(p.expires, editDecision.deadline, editDecision.approved + 60000))
  )
    fail('expired');
  return access(o, true, async (s) => {
    validate(s, p);
    if (run.signal.aborted) fail('cancelled');
    const prepared = await prepare(o, s, p.action, p, run.signal, permit, editDecision);
    try {
      if (prepared.project !== p.project || canonical(prepared.details) !== canonical(p.details))
        fail('conflict');
      if (run.signal.aborted) fail('cancelled');
      start(s, p, run.grant, permit);
      const stop = new AbortController(),
        signal = AbortSignal.any([stop.signal, run.signal]);
      const timer = setInterval(() => {
        try {
          const r = get(s, p.id);
          if (r?.kind !== 'operation' || r.cancel) stop.abort();
        } catch {
          stop.abort();
        }
      }, 250);
      timer.unref();
      const begin = performance.now();
      let sequence = 0;
      const emit = (stage: Stage, result: Response | null = null) => {
        const event = Notice.parse({
          schema: 'freezeci.progress/1',
          operation: p.id,
          stream: p.id,
          stage,
          sequence: sequence + 1,
          elapsedMs: Math.round(performance.now() - begin),
          terminal: !!result,
          result,
        });
        if (push(s, event)) stop.abort();
        sequence++;
        notify(run.onEvent, event);
      };
      try {
        let answer: Response;
        try {
          emit('authorized');
          const receipt = get(s, p.id);
          if (receipt?.kind !== 'operation' || receipt.cancel || signal.aborted) fail('cancelled');
          const data = await progress.run(emit, () => prepared.run(signal));
          answer = resolve(data);
        } catch (error) {
          answer = reject(error);
        }
        try {
          emit('finished', answer);
        } catch {
          const lost = reject(new Rejection('receipt-recovery'));
          return { ...lost, exit: answer.exit === 0 ? lost.exit : answer.exit, data: answer.data };
        }
        return answer;
      } finally {
        clearInterval(timer);
      }
    } finally {
      prepared.close?.();
    }
  });
}
