import { Id, type Notice } from '@freezeci/contracts/v1';
import { access, type Store, Rejection, machine } from './plans.js';
import { get, history, brief } from './records.js';
import { sha, signature, authenticated } from '../keys.js';
import { find, verifyCapture, inspect } from '../evidence.js';
import { live, type Capture } from '../model.js';
import { fail, problem } from '../errors.js';
import type { Session } from '../ledger.js';
import { summary } from '../restore/execute.js';

export type Filters = { limit?: number; cursor?: string; project?: string };
function cursor(s: Session, binding: string, offset: number) {
  const raw = Buffer.from(
    ['freezeci.cursor/1', s.id, sha(binding), offset, Date.now() + 300000].join('/'),
  );
  return raw.toString('base64url') + '.' + signature(s.ring.ledger.private, raw);
}
function position(s: Session, binding: string, value?: string) {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || value.length > 512 || !/^[\w-]+\.[0-9a-f]{128}$/.test(value))
    throw new Rejection('cursor');
  const [prefix, proof] = value.split('.');
  const raw = Buffer.from(prefix!, 'base64url');
  const fields = raw.toString().split('/');
  if (
    !authenticated(s.ring.ledger.pub, raw, proof!) ||
    raw.toString('base64url') !== prefix ||
    fields[2] !== s.id ||
    fields[3] !== sha(binding) ||
    fields[0] !== 'freezeci.cursor' ||
    fields[1] !== '1' ||
    fields.length !== 6 ||
    !Number.isSafeInteger(Number(fields[4]))
  )
    throw new Rejection('cursor');
  if (Number(fields[5]) <= Date.now() || Number(fields[5]) > Date.now() + 300000)
    throw new Rejection('expired-cursor');
  return Number(fields[4]);
}
export function page<T>(s: Session, rows: T[], scope: string, f: Filters) {
  const limit = f.limit ?? 12;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail('unsupported');
  const binding = JSON.stringify([
    s.state.hash,
    scope,
    f.project ?? null,
    limit,
    sha(JSON.stringify(rows)),
  ]);
  const index = position(s, binding, f.cursor);
  if (index > rows.length) throw new Rejection('cursor');
  return {
    items: rows.slice(index, index + limit),
    total: rows.length,
    next: index + limit < rows.length ? cursor(s, binding, index + limit) : null,
  };
}
async function describe(s: Session, c: Capture) {
  const base = {
    id: c.id,
    investigation: c.investigation,
    projectId: c.project,
    pinned: s.state.pins.has(c.id),
    availability: c.imported?.index.selection ?? 'original',
    adoption: c.imported?.receipt ?? null,
    capture: c.completeness,
    created: new Date(c.created).toISOString(),
    bytes: c.parts.reduce((n, p) => n + p.size, 0),
  };
  try {
    const d = await verifyCapture(s, c);
    return {
      ...base,
      created: d.createdAt,
      adopted: c.imported ? base.created : null,
      project: d.policy.project,
      test: d.attempt.test,
      attempt: d.attempt.retry,
      status: d.outcome.status,
      comparisonOf: d.comparisonOf,
      integrity: 'verified',
      origin: c.imported ? 'imported' : c.fixture ? 'fixture' : d.attempt.origin.kind,
    };
  } catch (error) {
    return {
      ...base,
      project: 'unknown',
      test: 'unavailable',
      attempt: null,
      status: 'unknown',
      comparisonOf: null,
      integrity: problem(error).reason,
      origin: 'unverified',
    };
  }
}
export async function overview(o: Store, id: string) {
  return access(o, false, async (s) => {
    const c = find(s, id),
      item = await describe(s, c);
    if (item.integrity !== 'verified')
      return {
        ...item,
        eligible: 'blocked',
        components: [],
        retries: [],
        cause: 'undetermined',
        observation: 'unavailable',
        signer: null,
        manifest: null,
        timing: 'unverified',
      };
    const d = await verifyCapture(s, c);
    const related = live(s.state).filter((x) => x.id !== id && x.project === c.project);
    const retries = [];
    for (const r of related) {
      const x = await describe(s, r);
      if (x.comparisonOf === id || r.id === item.comparisonOf)
        retries.push({ id: r.id, outcome: x.status, attempt: x.attempt });
    }
    const eligible =
      c.fixture ||
      d.timing.order !== 'proved' ||
      d.recipe.mode === 'absent' ||
      d.attempt.origin.kind === 'manual'
        ? 'blocked'
        : d.recipe.mode === 'full' && c.imported?.index.selection !== 'database-only'
          ? 'preview-full-or-database'
          : 'preview-database-only';
    return {
      ...item,
      observation: d.outcome.assertion,
      cause: 'undetermined',
      retries,
      eligible,
      timing: d.timing.order,
      manifest: c.manifest,
      signer: c.signer,
      components: d.components.map((x) => ({
        role: x.role,
        required: x.requiredFor,
        ...(x.result.state === 'saved'
          ? c.parts.some((part) => part.component === x.id)
            ? { state: 'saved', bytes: x.result.bytes }
            : { state: 'unavailable', reason: 'excluded-by-selection', originalState: 'saved' }
          : x.result),
      })),
    };
  });
}
export function investigations(o: Store, filters: Filters = {}) {
  return access(o, false, async (s) => {
    const all = live(s.state).reverse();
    const items = [];
    for (const c of all) {
      const d = await describe(s, c);
      if (!filters.project || d.project === filters.project || d.projectId === filters.project)
        items.push(d);
    }
    return page(s, items, 'list', filters);
  });
}
import { resources, snapshots } from '../lab/operations.js';
export function checkpoints(o: Store, f: Filters = {}) {
  return access(o, false, async (s) => page(s, snapshots(s), 'checkpoints', f));
}
export function resourceList(o: Store, f: Filters = {}) {
  return access(o, false, async (s) => page(s, resources(s), 'resources', f));
}
export function copies(o: Store, filters: Filters = {}) {
  return access(o, false, async (s) =>
    page(
      s,
      [...s.state.work.values()]
        .reverse()
        .filter((x) => !x.slot && x.phase !== 'removed')
        .map((w) => ({ ...summary(w), ready: false, observation: 'last-receipt' })),
      'env',
      filters,
    ),
  );
}
export function activity(o: Store, kind: 'operation' | 'grant', filters: Filters = {}) {
  return access(o, false, async (s) =>
    page(
      s,
      history(s)
        .filter(
          (x) =>
            x.kind === kind &&
            (filters.project === undefined ||
              (x.kind === 'grant'
                ? x.project === filters.project && x.principal === s.principal
                : x.owner?.project === filters.project &&
                  x.owner.machine === machine() &&
                  x.owner.library === s.id &&
                  x.owner.principal === s.principal &&
                  x.owner.home === sha(s.root))),
        )
        .map(brief),
      kind,
      filters,
    ),
  );
}
export function events(o: Store, id: string, after?: string) {
  return access(o, false, async (s) => {
    const item = get(s, id);
    if (item?.kind !== 'operation') fail('unavailable');
    if (
      item.owner &&
      (item.owner.principal !== s.principal ||
        item.owner.library !== s.id ||
        item.owner.machine !== machine() ||
        item.owner.home !== sha(s.root))
    )
      fail('unavailable');
    const binding = 'watch/' + id + '/' + item.digest + '/' + (item.owner?.project ?? 'legacy');
    const offset = position(s, binding, after);
    if (offset > item.events.length) throw new Rejection('cursor');
    const events: Notice[] = item.events.slice(offset);
    return {
      ...brief(item),
      events,
      cursors: events.map((n) => cursor(s, binding, n.sequence)),
      cursor: cursor(s, binding, item.events.length),
      result: item.result,
    };
  });
}
export function recovery(o: Store, id: string) {
  return access(o, false, async (s) => {
    const row = get(s, Id.parse(id));
    if (row?.kind !== 'operation') fail('unavailable');
    if (s.state.transfers.has(id) || s.state.settled.has(id))
      return { command: 'storage recover' as const, target: id };
    const w = s.state.work.get(row.scope);
    if (w?.pending?.id === id) return { command: 'db reconcile' as const, target: w.copy };
    const inactive = [...s.state.work.values()].find(
      (v) =>
        v.slot &&
        v.phase !== 'removed' &&
        (v.operation === id || v.copy === id || (v.copy === row.scope && w?.operation === id)),
    );
    if (inactive) return { command: 'env reconcile' as const, target: inactive.copy };
    if (w && w.operation === id && (!w.result || w.phase === 'attention'))
      return { command: 'env recover' as const, target: w.copy, generation: w.generation };
    const operation = [...s.state.ops.values()].find((item) => item.request.requestId === id);
    if (operation && ['claimed', 'deleting'].includes(operation.status))
      return { command: 'storage reconcile' as const };
    if (!row.result || row.result.status === 'degraded') throw new Rejection('outcome-unknown');
    throw new Rejection('already-finished');
  });
}
export function inert(o: Store, id: string) {
  return access(o, false, async (s) => inspect(s, find(s, id)));
}
