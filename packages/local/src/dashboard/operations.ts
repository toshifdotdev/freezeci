import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import {
  openDispatch,
  type DispatchRequest,
  type Exposure,
  StorageError,
} from '@freezeci/storage-local';
import type { SupportReport, FieldReport, SelectedReport } from '@freezeci/contracts/v1';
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
type PageRequest = Pick<
  Extract<Wire['Intent'], { action: 'db query' }>,
  'handle' | 'query' | 'pageFrom'
>;
type RunnerIntent = Extract<
  Wire['Intent'],
  { action: 'rerun' | 'finding list' | 'finding record' }
>;
type Pending = {
  runner?: { handle: string; copy: string; generation: number; revision: number };
  history?: {
    value?: Omit<
      Wire['RunHistory'],
      keyof Wire['Projects'] | 'operation' | 'handle' | 'generation' | 'revision'
    >;
    ids: string[];
    historySeal: string;
    expires: number;
    consumed: boolean;
  };
  answered?: { approved: number; monotonic: number };
  database?: {
    handle: string;
    query: Wire['DatabaseQuery'];
    offset: number;
    copy: string;
    generation: number;
    revision: number;
  };
  page?: {
    offer?: FieldReport;
    rows: string[][];
    at: number;
    total: number;
    next: string | null;
    expires: number;
  };
  // Signed page anchors only. Never retain projected values for back navigation.
  trail?: readonly string[];
  continuation?: { next: string | null; expires: number };
  gate: Gate;
  record: Prepared;
  state: Wire['Plan'];
  abort: AbortController;
  until: number;
  completing?: Promise<void>;
  events?: {
    value: Pick<Wire['ServiceEvents'], 'events' | 'at' | 'generation' | 'revision'>;
    expires: number;
  };
  comparison?: {
    detail: Wire['ComparisonResult']['detail'];
    tables: Wire['ComparisonResult']['tables'];
    expires: number;
  };
  projection?: { row: Wire['FactResult']['row']; expires: number };
};

export async function openDashboard(
  input: {
    home: string;
    project: 'checkout' | 'reservation';
    capture: string;
    history?: true;
    storageSummary?: true;
    machineSummary?: true;
    workingCopies?: true;
    editDatabase?: true;
    reviewDatabase?: true;
    reviewFacts?: true;
    manageCopies?: true;
    reviewCheckpoints?: true;
    reviewRuns?: true;
    reviewLogs?: true;
    reviewApplication?: true;
    field?: Pick<FieldReport, 'recipient' | 'file'>;
    support?: Pick<SupportReport, 'recipient' | 'file'>;
    outgoing?: Extract<import('@freezeci/contracts/v1').Exchange, { command: 'exchange export' }>;
    reviewRestore?: true;
    organize?: true;
  },
  terminal: Terminal,
  foreground: () => boolean,
) {
  const enrolled = { ...input, ...(input.outgoing ? { outgoing: { ...input.outgoing } } : {}) };
  const native = await openDispatch({ home: enrolled.home, provider: 'secret-service' }, enrolled, {
    success: (id, data, command) => outcomeOf(command ?? 'pin', id, data),
    failure: (id, error, command) => failure(command ?? 'pin', id, error, true),
  });
  const pending = new Map<string, Pending>();
  const reading = new Set<Pending>();
  const preparing = new Set<string>();
  const reports = new Map<
    string,
    { gate: Gate; reference: string; until: number; report: SelectedReport }
  >();
  function eligible(item: { gate: Gate; until: number; report: SelectedReport }) {
    return (
      !closed &&
      !hold &&
      foreground() &&
      !item.gate.signal.aborted &&
      item.gate.valid() &&
      performance.now() < item.until &&
      Date.now() >= item.report.checkedAt &&
      Date.now() < item.report.checkedAt + 60000
    );
  }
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
  function discardReview(session: string, revokeSession: boolean) {
    reports.delete(session);
    native.history?.revoke(session);
    const p = pending.get(session);
    if (p) {
      invalidate(p);
      // A new question can supersede a decision, never a committed queue entry.
      // The session's own abort signal still fences the original queue even
      // after its review has been replaced by a cancellation question.
      if (revokeSession || p.state.decision !== 'consumed' || p.state.action === 'facts')
        p.abort.abort();
      delete p.history;
      delete p.events;
      delete p.page;
      delete p.continuation;
      delete p.trail;
      delete p.projection;
      delete p.comparison;
    }
    pending.delete(session);
  }
  function revoke(session: string) {
    for (const p of reading) if (p.gate.session === session) p.abort.abort();
    discardReview(session, true);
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
    if (p.state.action === 'db edit') {
      p.answered = { approved: Date.now(), monotonic: performance.now() };
      p.until = Math.min(p.until, p.answered.monotonic + 60000);
      p.state.expires = Math.min(p.state.expires, p.answered.approved + 60000);
    }
    p.state.decision = 'approved';
  }
  const snapshot = (overview = false) =>
    guarded(async () => {
      if (closed || !foreground()) throw new Refusal(401);
      const info = await native.check(overview);
      if (closed || !foreground()) throw new Refusal(401);
      return {
        ...info,
        history: !!native.history,
        workingCopies: !!native.environments,
        reason: hold ? ('hold' as const) : info.reason,
      };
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
    let unfollow: (() => void) | undefined;
    try {
      if (
        p.state.action === 'finding list' ||
        p.state.action === 'app logs' ||
        p.state.action === 'db query' ||
        p.state.action === 'facts' ||
        p.state.action === 'checkpoint compare'
      ) {
        reading.add(p);
        if (p.state.action !== 'facts')
          await wait(10000, undefined, {
            signal: AbortSignal.any([p.abort.signal, p.gate.signal, stopping.signal]),
          });
        const signal = AbortSignal.any([p.abort.signal, p.gate.signal, stopping.signal]);
        const check = () => {
          guard(p);
          if (signal.aborted) throw new Refusal(401);
        };
        check();
        await p.record.start(
          check,
          signal,
          (row) => {
            check();
            if (pending.get(p.gate.session) !== p) return;
            p.projection = { row, expires: Math.min(p.until, performance.now() + 60000) };
          },
          ({ tables, detail }) => {
            check();
            if (pending.get(p.gate.session) !== p) return;
            p.comparison = {
              detail,
              tables,
              expires: Math.min(p.until, performance.now() + 60000),
            };
          },
          (value) => {
            check();
            if (pending.get(p.gate.session) !== p) return;
            p.events = { value, expires: Math.min(p.until, performance.now() + 60000) };
          },
          (page) => {
            check();
            if (pending.get(p.gate.session) !== p) return;
            p.page = { ...page, expires: Math.min(p.until, performance.now() + 60000) };
          },
          ({ ids, historySeal, ...value }) => {
            check();
            if (pending.get(p.gate.session) !== p) return;
            p.history = {
              historySeal,
              ids,
              value,
              expires: Math.min(p.until, performance.now() + 60000),
              consumed: false,
            };
          },
        );
        return;
      }
      // The pre-start cancellation window also applies to restores. Atomic native pins
      // themselves are never interruptible and run through receipt publication.
      await wait(10000, undefined, { signal: AbortSignal.any([p.gate.signal, stopping.signal]) });
      guard(p);
      await p.record.start((head) => {
        guard(p);
        if (
          head &&
          !unfollow &&
          (p.state.action === 'db edit' || p.state.action === 'exchange export')
        )
          unfollow = p.gate.followWrite?.(head);
      });
    } catch {
      // An unstarted reservation may be closed only after a fresh native check.
      // Started work keeps its durable state even when the client is gone.
      await p.record.withdraw();
    } finally {
      reading.delete(p);
      unfollow?.();
    }
  }
  return {
    check: snapshot,
    support:
      enrolled.support || enrolled.field
        ? {
            mode: enrolled.field ? ('field' as const) : ('support' as const),
            preview(
              gate: Gate,
              revision: string,
              filter: Wire['DiagnosticSelection'],
              connected: () => boolean,
            ) {
              return guarded(async () => {
                requireGate(gate);
                if (!enrolled.support) throw new Refusal(404);
                if (preparing.has(gate.session)) throw new Refusal(429);
                reports.delete(gate.session);
                preparing.add(gate.session);
                try {
                  const until = performance.now() + 60000;
                  const valid = () =>
                    !closed &&
                    !hold &&
                    foreground() &&
                    connected() &&
                    !gate.signal.aborted &&
                    gate.valid() &&
                    performance.now() < until;
                  const report = await native.prepareSupport(revision, valid, {
                    health: filter.health,
                    operations: filter.operations,
                    availableMiB: filter.resources,
                    copiesNeedingAttention: filter.copies,
                  });
                  if (!valid() || reports.size >= 4) throw new Refusal(409);
                  const reference = createHash('sha256')
                    .update(report.proof)
                    .digest('hex')
                    .slice(0, 12);
                  reports.set(gate.session, { gate, report, reference, until });
                  return { review: reference, fields: structuredClone(report.fields) };
                } finally {
                  preparing.delete(gate.session);
                }
              });
            },
            take(reference: string) {
              const matches = [...reports.values()].filter((item) => item.reference === reference);
              if (matches.length !== 1 || !matches[0] || !eligible(matches[0])) return;
              reports.delete(matches[0].gate.session);
              return matches[0].report;
            },
          }
        : undefined,
    // A history selection can confirm the immutable terminal target, never change it.
    exportMode: (capture: string) =>
      !closed && foreground() && !!native.history && capture === enrolled.capture
        ? (enrolled.outgoing?.selection ?? null)
        : null,
    canRestore: (capture: string) =>
      !!enrolled.reviewRestore &&
      !!native.environments &&
      !!native.history &&
      capture === enrolled.capture,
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
    storage(gate: Gate, revision: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history || !enrolled.storageSummary) throw new Refusal(404);
        const valid = () =>
          !closed && foreground() && !gate.signal.aborted && gate.valid() && connected();
        const value = await native.storage(revision, valid);
        if (!valid()) throw new Refusal(401);
        return value;
      });
    },
    dependencies(gate: Gate, revision: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history || !enrolled.storageSummary) throw new Refusal(404);
        const valid = () =>
          !closed && foreground() && !gate.signal.aborted && gate.valid() && connected();
        const value = await native.dependencies(revision, valid);
        if (!valid()) throw new Refusal(401);
        return value;
      });
    },
    checkpoints(gate: Gate, revision: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history || !native.checkpoints) throw new Refusal(404);
        const valid = () =>
          !closed && foreground() && !gate.signal.aborted && gate.valid() && connected();
        const result = await native.checkpoints(revision, valid);
        if (!valid()) throw new Refusal(401);
        return result;
      });
    },
    environments(gate: Gate, revision: string, connected: () => boolean) {
      return guarded(async () => {
        requireGate(gate);
        if (!native.history || !native.environments) throw new Refusal(404);
        const valid = () =>
          !closed && foreground() && !gate.signal.aborted && gate.valid() && connected();
        const result = await native.environments(revision, valid);
        if (!valid()) throw new Refusal(401);
        return { ...result, capture: enrolled.capture };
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
      for (const [id, item] of reports) if (!eligible(item)) reports.delete(id);
      for (const p of pending.values()) {
        if (p.history && performance.now() >= p.history.expires) delete p.history;
        if (p.events && performance.now() >= p.events.expires) delete p.events;
        if (p.page && performance.now() >= p.page.expires) {
          delete p.page;
          delete p.trail;
        }
        if (p.continuation && performance.now() >= p.continuation.expires) {
          delete p.continuation;
          delete p.trail;
        }
        if (p.comparison && performance.now() >= p.comparison.expires) delete p.comparison;
        if (p.projection && performance.now() >= p.projection.expires) delete p.projection;
        if (!alive(p)) {
          invalidate(p);
          p.abort.abort();
          delete p.history;
          delete p.events;
          delete p.page;
          delete p.continuation;
          delete p.trail;
          delete p.projection;
          delete p.comparison;
        }
      }
    },
    revoke,
    preview: (
      gate: Gate,
      action: Wire['Plan']['action'],
      subject: string | null,
      sequence: number,
      change?: Wire['Change'],
      selected?: { copy: string; generation: number; revision: number },
      checkpoint?: {
        selection?: Pick<
          NonNullable<Wire['ComparisonResult']['detail']>,
          'table' | 'page' | 'changesOnly'
        >;
        id?: string;
        other?: string;
        label?: string;
        loss?: 'safety' | 'discard';
      },
      build?: string,
      browse?: PageRequest,
      edit?: Wire['DatabaseEdit'],
      runner?: RunnerIntent,
    ) =>
      guarded(async () => {
        requireGate(gate);
        if (asking || (pending.size >= 4 && !pending.has(gate.session))) throw new Refusal(429);
        if (closed || hold) throw new Refusal(503);
        asking = true;
        try {
          if (
            (action === 'restore-full' || action === 'restore-database') &&
            (!enrolled.reviewRestore || !enrolled.workingCopies || !enrolled.history)
          )
            throw new Refusal(404);
          if (
            action === 'exchange export' &&
            (!enrolled.outgoing ||
              !enrolled.history ||
              enrolled.outgoing.target !== enrolled.capture)
          )
            throw new Refusal(404);
          const mutation = action === 'db edit' || action === 'db reconcile';
          if (
            (action === 'db edit' ? !edit : edit !== undefined) ||
            (mutation &&
              (!selected ||
                !enrolled.history ||
                !enrolled.workingCopies ||
                !enrolled.reviewDatabase ||
                !enrolled.editDatabase))
          )
            throw new Refusal(404);
          let database: Pending['database'];
          let trail: readonly string[] = [];
          if (action === 'db query') {
            if (
              !selected ||
              !browse ||
              !enrolled.history ||
              !enrolled.workingCopies ||
              !enrolled.reviewDatabase
            )
              throw new Refusal(404);
            const { pageFrom, query, handle } = browse;
            if (pageFrom !== null) {
              const prior = pending.get(gate.session),
                ticket = prior?.continuation,
                source = prior?.database;
              if (
                !prior ||
                !ticket ||
                !source ||
                !pageFrom ||
                !prior.trail ||
                prior.state.operation !== pageFrom.operation ||
                prior.trail.length * query.limit !== source.offset ||
                performance.now() >= ticket.expires ||
                source.handle !== handle ||
                source.copy !== selected.copy ||
                source.generation !== selected.generation ||
                source.revision !== selected.revision ||
                JSON.stringify(query) !== JSON.stringify(source.query)
              )
                throw new Refusal(409);
              guard(prior);
              if (pageFrom.move === 'previous' && prior.trail.length > 0)
                trail = prior.trail.slice(0, -1);
              else if (pageFrom.move === 'next' && ticket.next)
                trail = [...prior.trail, ticket.next];
              else throw new Refusal(409);
            }
            const offset = trail.length * query.limit;
            if (trail.length > 100 || offset > 100) throw new Refusal(409);
            database = { ...selected, handle, query: structuredClone(query), offset };
          } else if (browse) throw new Refusal(404);
          if (action === 'app logs' && !enrolled.reviewLogs) throw new Refusal(404);
          const run =
            action === 'rerun' || action === 'finding record' || action === 'finding list';
          if (
            run
              ? !selected ||
                !runner ||
                runner.action !== action ||
                runner.generation !== selected.generation ||
                runner.revision !== selected.revision ||
                !enrolled.reviewRuns ||
                !enrolled.history ||
                !enrolled.workingCopies
              : runner !== undefined
          )
            throw new Refusal(404);
          let lead: Parameters<Native['prepare']>[0]['lead'];
          if (runner?.action === 'finding record') {
            const previous = pending.get(gate.session),
              history = previous?.history,
              source = previous?.runner;
            if (
              !previous ||
              !history?.consumed ||
              !source ||
              previous.state.operation !== runner.history ||
              performance.now() >= history.expires ||
              source.handle !== runner.handle ||
              source.copy !== selected?.copy ||
              source.generation !== runner.generation ||
              source.revision !== runner.revision ||
              runner.other === runner.run
            )
              throw new Refusal(409);
            guard(previous);
            const experiment = history.ids[runner.run - 1],
              counterevidence = runner.other === null ? null : history.ids[runner.other - 1];
            if (!experiment || counterevidence === undefined) throw new Refusal(409);
            lead = {
              historySeal: history.historySeal,
              experiment,
              counterevidence,
              hypothesis: runner.hypothesis,
              review: runner.review,
            };
          }
          const application = action.startsWith('app ');
          if (
            (application &&
              (!selected ||
                !enrolled.reviewApplication ||
                !enrolled.history ||
                !enrolled.workingCopies)) ||
            (action === 'app replace' ? !build : build !== undefined)
          )
            throw new Refusal(404);
          const facts = action === 'facts' ? selected : undefined;
          const study =
            action.startsWith('checkpoint ') ||
            action === 'env duplicate' ||
            action === 'env reset';
          if (
            study
              ? !checkpoint ||
                (checkpoint.selection &&
                  (!enrolled.reviewDatabase || action !== 'checkpoint compare')) ||
                !enrolled.reviewCheckpoints ||
                !enrolled.history ||
                !enrolled.workingCopies
              : !!checkpoint
          )
            throw new Refusal(404);
          const environment =
            run ||
            mutation ||
            database ||
            application ||
            action.startsWith('env ') ||
            action === 'checkpoint create'
              ? selected
              : undefined;
          if (
            !study &&
            action.startsWith('env ') &&
            (!environment || !enrolled.manageCopies || !enrolled.history || !enrolled.workingCopies)
          )
            throw new Refusal(404);
          if (action === 'facts' && (!enrolled.reviewFacts || !enrolled.workingCopies || !facts))
            throw new Refusal(404);
          if (action === 'organize' && !enrolled.organize) throw new Refusal(404);
          discardReview(gate.session, false);
          const start = performance.now();
          const cursor = trail.at(-1);
          const record = await native.prepare({
            session: gate.session,
            action,
            subject,
            sequence,
            ...(change ? { change } : {}),
            ...(facts ? { facts } : {}),
            ...(checkpoint ? { checkpoint } : {}),
            ...(environment ? { environment } : {}),
            ...(edit ? { edit } : {}),
            ...(database
              ? {
                  database: {
                    ...database.query,
                    offset: database.offset,
                    ...(cursor ? { cursor } : {}),
                  },
                }
              : {}),
            ...(runner?.action === 'rerun' ? { from: runner.from } : {}),
            ...(lead ? { lead } : {}),
            ...(build ? { build } : {}),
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
          const p = {
            gate,
            record,
            state,
            ...(runner && selected ? { runner: { ...selected, handle: runner.handle } } : {}),
            ...(database ? { database, trail } : {}),
            abort: new AbortController(),
            until: start + 300000,
          };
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
        const status = p.answered
          ? await p.record.claim(true, () => guard(p), p.answered)
          : await p.record.claim(true, () => guard(p));
        if (
          p.state.action === 'finding list' ||
          p.state.action === 'app logs' ||
          p.state.action === 'db query' ||
          p.state.action === 'facts' ||
          p.state.action === 'checkpoint compare'
        ) {
          p.completing = execute(p);
          schedule(p.completing);
        } else if (
          p.state.action === 'exchange export' ||
          p.state.action === 'rerun' ||
          p.state.action === 'finding record' ||
          p.state.action === 'pin' ||
          p.state.action === 'restore-full' ||
          p.state.action === 'restore-database' ||
          p.state.action.startsWith('db ') ||
          p.state.action.startsWith('app ') ||
          p.state.action.startsWith('checkpoint ') ||
          p.state.action.startsWith('env ')
        )
          schedule(execute(p));
        return { status, fresh: true };
      }),
    takeHistory(g: Gate, operation: string) {
      requireGate(g);
      const p = pending.get(g.session);
      if (
        !p?.history?.value ||
        !p.runner ||
        p.history.consumed ||
        p.state.action !== 'finding list' ||
        p.state.operation !== operation ||
        p.state.decision !== 'consumed' ||
        performance.now() >= p.history.expires
      )
        throw new Refusal(404);
      guard(p);
      p.history.consumed = true;
      const { handle, generation, revision } = p.runner;
      const value = p.history.value;
      // A new finding only needs the authenticated run IDs and their history seal.
      delete p.history.value;
      return { ...value, handle, generation, revision };
    },
    takeEvents(g: Gate, operation: string) {
      requireGate(g);
      const p = pending.get(g.session);
      if (
        !p?.events ||
        p.state.action !== 'app logs' ||
        p.state.operation !== operation ||
        p.state.decision !== 'consumed' ||
        performance.now() >= p.events.expires
      )
        throw new Refusal(404);
      guard(p);
      const { value } = p.events;
      delete p.events;
      return value;
    },
    takePage(g: Gate, operation: string) {
      requireGate(g);
      const p = pending.get(g.session);
      if (
        !p?.database ||
        !p.page ||
        p.state.action !== 'db query' ||
        p.state.operation !== operation ||
        p.state.decision !== 'consumed' ||
        performance.now() >= p.page.expires
      )
        throw new Refusal(404);
      guard(p);
      const { offset, query, generation, revision, handle } = p.database;
      const { rows, total, at, next, expires, offer } = p.page;
      delete p.page;
      p.continuation = { next, expires };
      let review: string | null = null;
      if (offer && enrolled.field && reports.size < 4) {
        review = createHash('sha256').update(offer.proof).digest('hex').slice(0, 12);
        reports.set(g.session, { gate: g, report: offer, reference: review, until: expires });
      }
      return { offset, query, handle, generation, revision, rows, total, at, review };
    },
    takeComparison: (g: Gate, operation: string) => {
      requireGate(g);
      const p = pending.get(g.session);
      if (
        !p ||
        !p.comparison ||
        p.state.action !== 'checkpoint compare' ||
        p.state.operation !== operation ||
        p.state.decision !== 'consumed' ||
        performance.now() >= p.comparison.expires
      )
        throw new Refusal(404);
      guard(p);
      const { tables, detail } = p.comparison;
      delete p.comparison;
      return { tables, detail };
    },
    takeFacts: (g: Gate, operation: string) => {
      requireGate(g);
      const p = pending.get(g.session);
      const selection = p?.record.challenge.facts;
      if (
        !p ||
        !selection ||
        p.state.action !== 'facts' ||
        p.state.operation !== operation ||
        p.state.decision !== 'consumed' ||
        !p.projection ||
        performance.now() >= p.projection.expires
      )
        throw new Refusal(404);
      guard(p);
      const { row } = p.projection;
      delete p.projection;
      return { row, generation: selection.generation, revision: selection.revision };
    },
    list: () =>
      guarded(async () => {
        const items = await native.list();
        const snapshot = createHash('sha256').update(JSON.stringify(items)).digest('hex');
        return { items, snapshot };
      }),
    read: (operation: string) => guarded(() => native.read(operation)),
    latest: async (operation: string): Promise<Exposure> => {
      const { status } = await guarded(() => native.read(operation));
      // The signed terminal event can precede publication of its transient projection.
      if (
        (status.action === 'finding list' ||
          status.action === 'app logs' ||
          status.action === 'db query' ||
          status.action === 'facts' ||
          status.action === 'checkpoint compare') &&
        status.state === 'complete'
      ) {
        for (const p of pending.values()) if (p.state.operation === operation) await p.completing;
      }
      return status;
    },
    async close() {
      closed = true;
      reports.clear();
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
        workingCopies: false;
      }
  >;
  configuration?: (
    gate: Gate,
    request: Wire['Configuration'],
  ) => Promise<Omit<Wire['ConfigurationReview'], 'scope' | 'epoch' | 'checkedAt'>>;
  discover?: (gate: Gate, request: Wire['Discovery'] | { handle: string }) => Promise<Preparation>;
};
export function openWelcome(
  root: string | undefined,
  foreground: () => boolean,
): Promise<Dashboard> {
  return openSetup(root, foreground);
}
