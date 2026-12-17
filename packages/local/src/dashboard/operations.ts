import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import {
  openDispatch,
  type DispatchRequest,
  type Exposure,
  StorageError,
} from '@freezeci/storage-local';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { outcomeOf, failure } from '../outcomes.js';

import { Refusal, type Gate } from './gate.js';
import { openSetup } from './welcome.js';
export { Refusal, type Gate };

type Native = Awaited<ReturnType<typeof openDispatch>>;
type Prepared = Awaited<ReturnType<Native['prepare']>>;
export type Review = Prepared['challenge'];
export type Terminal = (review: Review, signal: AbortSignal) => Promise<boolean>;
function requireGate(gate: Gate) {
  if (gate.signal.aborted || !gate.valid()) throw new Refusal(401);
}
function check(error: unknown): never {
  if (error instanceof Refusal) throw error;
  if (error instanceof StorageError) {
    switch (error.reason) {
      case 'unavailable':
        throw new Refusal(404);
      case 'expired':
      case 'conflict':
      case 'protected':
        throw new Refusal(409);
      case 'revoked':
      case 'denied':
      case 'ownership':
      case 'untrusted':
        throw new Refusal(401);
      case 'reserve':
      case 'quota':
        throw new Refusal(422);
      case 'busy':
        throw new Refusal(429);
    }
  }
  throw new Refusal(503);
}
async function guarded<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (error) {
    return check(error);
  }
}
function binding(value: DispatchRequest) {
  return JSON.stringify([value.operation, value.plan, value.submission, value.reference]);
}
type Pending = {
  gate: Gate;
  record: Prepared;
  state: Wire['Plan'];
  abort: AbortController;
  until: number;
};

export async function openDashboard(
  input: {
    home: string;
    project: 'checkout' | 'reservation';
    capture: string;
    history?: true;
    machineSummary?: true;
    organize?: true;
  },
  terminal: Terminal,
  foreground: () => boolean,
) {
  const enrolled = { ...input };
  const native = await openDispatch({ home: enrolled.home, provider: 'secret-service' }, enrolled, {
    success: (id, data) => outcomeOf('pin', id, data),
    failure: (id, error) => failure('pin', id, error, true),
  });
  const pending = new Map<string, Pending>();
  const active = new Set<Promise<void>>();
  let asking = false,
    closed = false,
    hold = false;
  const stopping = new AbortController();
  function schedule(task: Promise<void>) {
    const work: Promise<void> = task
      .catch(() => {
        hold = true;
      })
      .finally(() => active.delete(work));
    active.add(work);
  }
  function alive(p: Pending) {
    return (
      !closed &&
      foreground() &&
      !p.abort.signal.aborted &&
      !p.gate.signal.aborted &&
      p.gate.valid() &&
      Date.now() < p.state.expires &&
      performance.now() < p.until
    );
  }
  function invalidate(p: Pending) {
    if (p.state.decision !== 'approved' && p.state.decision !== 'waiting') return;
    p.abort.abort();
    p.state.decision = 'expired';
    schedule(p.record.claim('expired', () => {}).then(() => {}));
  }
  function revoke(session: string) {
    native.history?.revoke(session);
    const p = pending.get(session);
    if (p) invalidate(p);
    pending.delete(session);
  }
  async function ask(p: Pending) {
    let ok: boolean;
    try {
      ok = (await terminal(p.record.challenge, p.abort.signal)) === true;
    } catch {
      ok = false;
    } finally {
      asking = false;
    }
    if (p.state.decision !== 'waiting') return;
    if (!alive(p)) {
      invalidate(p);
      return;
    }
    if (!ok) {
      p.state.decision = 'denied';
      await p.record.claim(false, () => {});
      return;
    }
    p.state.decision = 'approved';
  }
  const snapshot = (overview = false) =>
    guarded(async () => {
      if (closed || !foreground()) throw new Refusal(401);
      const info = await native.check(overview);
      if (closed || !foreground()) throw new Refusal(401);
      return { ...info, history: !!native.history, reason: hold ? ('hold' as const) : info.reason };
    });
  function guard(p: Pending) {
    if (!alive(p)) throw new Refusal(401);
    if (hold) throw new Refusal(503);
  }
  const current = (g: Gate, plan: string) => {
    requireGate(g);
    const p = pending.get(g.session);
    if (!p || p.state.plan !== plan) throw new Refusal(404);
    if (!alive(p)) invalidate(p);
    return p;
  };
  async function execute(p: Pending) {
    try {
      // A deliberate, visible pre-start cancellation window. Atomic native pins
      // themselves are never interruptible and run through receipt publication.
      await wait(10000, undefined, { signal: AbortSignal.any([p.gate.signal, stopping.signal]) });
      guard(p);
      await p.record.start(() => guard(p));
    } catch {
      // An unstarted reservation may be closed only after a fresh native check.
      // Started work keeps its durable state even when the client is gone.
      await p.record.withdraw();
    }
  }
  return {
    check: snapshot,
    // A history selection can confirm the immutable terminal target, never change it.
    pairedCapture: (capture: string) =>
      !closed && foreground() && !!native.history && capture === enrolled.capture,
    inspect(gate: Gate, revision: string, capture: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history) throw new Refusal(404);
        const result = await native.history.inspect(
          {
            valid: () => !closed && foreground() && !gate.signal.aborted && gate.valid(),
            connected,
          },
          capture,
        );
        requireGate(gate);
        if (closed || !foreground() || result.revision !== revision) throw new Refusal(409);
        return result.record;
      });
    },
    saved(gate: Gate, revision: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        const result = await native.saved(
          revision,
          () => !closed && foreground() && !gate.signal.aborted && gate.valid() && connected(),
        );
        requireGate(gate);
        return result;
      });
    },
    search(
      gate: Gate,
      epoch: string,
      revision: string,
      query: Wire['InvestigationSearch'],
      connected: () => boolean,
    ) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history) throw new Refusal(404);
        const { from, through, limit, cursor, collection, ...fields } = query;
        if (
          (from !== null && through !== null && from > through) ||
          (from !== null && from > 253402300799999) ||
          (through !== null && through > 253402300799999)
        )
          throw new Refusal(422);
        const terms = {
          ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null)),
          ...(from !== null ? { from: new Date(from).toISOString() } : {}),
          ...(through !== null ? { through: new Date(through).toISOString() } : {}),
        };
        const result = await native.history.search({
          session: gate.session,
          epoch,
          terms,
          ...(collection ? { collection } : {}),
          limit,
          cursor,
          valid: () => !closed && foreground() && !gate.signal.aborted && gate.valid(),
          connected,
        });
        requireGate(gate);
        if (closed || !foreground() || result.revision !== revision) throw new Refusal(409);
        return result;
      });
    },
    preferences(gate: Gate, revision: string, draft?: Wire['Draft']) {
      return guarded(() =>
        native.preferences(
          revision,
          () => !closed && foreground() && !gate.signal.aborted && gate.valid(),
          draft,
        ),
      );
    },
    tick() {
      for (const p of pending.values())
        if (!alive(p) && p.state.decision !== 'consumed') invalidate(p);
    },
    revoke,
    preview: (
      gate: Gate,
      action: Wire['Plan']['action'],
      subject: string | null,
      sequence: number,
      change?: Wire['Change'],
    ) =>
      guarded(async () => {
        requireGate(gate);
        if (asking || (pending.size >= 4 && !pending.has(gate.session))) throw new Refusal(429);
        if (closed || hold) throw new Refusal(503);
        asking = true;
        try {
          if (action === 'organize' && !enrolled.organize) throw new Refusal(404);
          revoke(gate.session);
          const start = performance.now();
          const record = await native.prepare({
            session: gate.session,
            action,
            subject,
            sequence,
            ...(change ? { change } : {}),
          });
          requireGate(gate);
          if (closed || hold || !foreground()) throw new Refusal(503);
          const state: Wire['Plan'] = {
            ...record.request,
            action,
            subject,
            decision: 'waiting',
            expires: record.challenge.expires,
          };
          const p = { gate, record, state, abort: new AbortController(), until: start + 300000 };
          pending.set(gate.session, p);
          schedule(ask(p));
          return { ...state };
        } catch (error) {
          asking = false;
          throw error;
        }
      }),
    decision: (g: Gate, plan: string) => ({ ...current(g, plan).state }),
    submit: (g: Gate, request: DispatchRequest) =>
      guarded(async () => {
        requireGate(g);
        const existing = await native.lookup(request, g.session);
        requireGate(g);
        if (existing) return { status: existing, fresh: false };
        const p = current(g, request.plan);
        if (binding(request) !== binding(p.record.request) || p.state.decision !== 'approved')
          throw new Refusal(409);
        guard(p);
        // Synchronous consumption before any await prevents a second claim. On
        // ambiguous persistence the only permitted continuation is a scoped read.
        p.state.decision = 'consumed';
        const status = await p.record.claim(true, () => guard(p));
        if (p.state.action === 'pin') schedule(execute(p));
        return { status, fresh: true };
      }),
    list: () =>
      guarded(async () => {
        const items = await native.list();
        const snapshot = createHash('sha256').update(JSON.stringify(items)).digest('hex');
        return { items, snapshot };
      }),
    read: (operation: string) => guarded(() => native.read(operation)),
    latest: async (operation: string): Promise<Exposure> =>
      (await guarded(() => native.read(operation))).status,
    async close() {
      closed = true;
      stopping.abort();
      native.history?.close();
      for (const id of pending.keys()) revoke(id);
      while (active.size) await Promise.all([...active]);
      if (hold) throw new Refusal(503);
    },
  };
}
type PairedDashboard = Awaited<ReturnType<typeof openDashboard>>;
type Preparation = Omit<Wire['Candidate'], 'scope' | 'epoch' | 'checkedAt'>;
export type Dashboard = Omit<PairedDashboard, 'check'> & {
  check: (overview?: boolean) => Promise<
    | Awaited<ReturnType<PairedDashboard['check']>>
    | {
        trust: string;
        revision: string;
        project: 'start' | 'workspace';
        reason: 'setup';
        observation?: never;
        history: false;
      }
  >;
  discover?: (gate: Gate, request: Wire['Discovery'] | { handle: string }) => Promise<Preparation>;
};
export function openWelcome(
  root: string | undefined,
  foreground: () => boolean,
): Promise<Dashboard> {
  return openSetup(root, foreground);
}
