import type { Work } from '../restore/types.js';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { schema, type PageSelection } from '../lab/explorer.js';
import { dependents, matchesContrast, seedContrast, type Note } from '../lab/state.js';
import {
  type Edit,
  Exchange,
  SupportDestination,
  type SupportReport,
  type FieldReport,
  Study,
  Id,
  Notice,
  Response,
  ContractError,
  canonical,
  type Envelope,
} from '@freezeci/contracts/v1';
import { find, verifyCapture } from '../evidence.js';
import { fail } from '../errors.js';
import { defaults, pending } from '../model.js';
import { transaction, locked } from '../database.js';
import { retention } from '../retention.js';
import { usage } from '../accounting.js';
import { ensureBudget } from '../mutations.js';
import { drift } from '../catalog.js';
import { sha, signature } from '../keys.js';
import { supportMessage } from '../exchange/outgoing.js';
import { profile, projects } from '../restore/profiles.js';
import {
  access,
  proposeChange,
  Rejection,
  perform,
  machine,
  validate,
  type Store,
  type LiveResult,
} from './plans.js';
import {
  get,
  scan,
  capacity,
  exportHold,
  reserveRows,
  put,
  stamp,
  type Activity,
  type Control,
  isControl,
  isLabAction,
  isApplication,
  type LabAction,
  type Dispatch,
  type OwnerStamp,
} from './records.js';
import { projectSnapshot, type Session } from '../ledger.js';
import { projectHistory } from './project-history.js';
import { organization } from './organization.js';
import { presentation } from './presentation.js';
import { free, homePath } from '../files.js';

type Selection = {
  project: keyof typeof projects;
  capture: string;
  history?: true;
  storageSummary?: true;
  field?: Pick<FieldReport, 'file' | 'recipient'>;
  support?: Pick<SupportReport, 'file' | 'recipient'>;
  outgoing?: Extract<Exchange, { command: 'exchange export' }>;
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
  reviewRestore?: true;
  organize?: true;
};
type Scoped = Activity & { owner: OwnerStamp; dispatch: Dispatch };
export type Exposure = {
  operation: string;
  action: Dispatch['action'];
  subject: string | null;
  created: number;
  sequence: number;
  state:
    | 'queued'
    | 'started'
    | 'uncertain'
    | 'denied'
    | 'expired'
    | 'cancelled'
    | 'complete'
    | 'failed'
    | 'abandoned'
    | 'reconciled-retained'
    | 'reconciled-committed'
    | 'reconciled-rolled-back'
    | 'reconciled-published'
    | 'reconciled-aborted'
    | 'reconciled-removed';
  receipt: null | {
    id: string;
    exit: number;
    result: 'complete' | 'cancelled' | 'failed';
    reason: 'none' | 'denied' | 'expired' | 'cancelled' | 'conflict' | 'unavailable';
  };
  cancellable: boolean;
  recoverable: boolean;
};
type NativeOutcome = {
  success: (
    id: string,
    data: LiveResult,
    command?: 'db rows' | 'restore' | Control | LabAction | 'exchange export',
  ) => Response;
  failure: (
    id: string,
    error: unknown,
    command?: 'db rows' | 'restore' | Control | LabAction | 'exchange export',
  ) => Response;
};
export type DispatchRequest = {
  plan: string;
  operation: string;
  submission: string;
  reference: string;
};
type DatabaseRequest = {
  table: string;
  fields: string[];
  direction: 'asc' | 'desc';
  limit: number;
  filter: { field: string; equals: string } | null;
  offset: number;
  cursor?: string;
};
type Intent = {
  from?: 'captured' | 'clean';
  lead?: {
    experiment: string;
    counterevidence: string | null;
    hypothesis: 'seed-sensitive' | 'build-sensitive' | 'intermittent' | 'unresolved';
    review: 'open' | 'inconclusive' | 'supported' | 'contradicted';
    historySeal: string;
  };
  edit?: Edit;
  database?: DatabaseRequest;
  facts?: CopySelection;
  environment?: CopySelection;
  build?: string;
  checkpoint?: {
    selection?: PageSelection;
    id?: string;
    other?: string;
    label?: string;
    loss?: 'safety' | 'discard';
  };
  change?: Parameters<ReturnType<typeof organization>['prepare']>[0];
  action: Dispatch['action'];
  subject: string | null;
  sequence: number;
  session: string;
};
const digest = (value: unknown) => sha(canonical(value));
const lifetime = 300000;

// A PID alone is reusable. A missing process is meaningful only on this
// authenticated machine. Unreadable or ambiguous identity is a diagnostic hold.
function birth(pid: number) {
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
  const start = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19];
  if (!start || !/^\d+$/.test(start)) fail('ownership');
  return sha(readFileSync('/proc/sys/kernel/random/boot_id', 'utf8') + '/' + start);
}
function absent(ticket: Dispatch) {
  try {
    return birth(ticket.process) !== ticket.birth;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
function inode(root: string, file: string) {
  const st = lstatSync(join(root, file));
  if (!st.isFile() || st.nlink !== 1) fail('ownership');
  return [st.dev, st.ino];
}
function authority(s: Session, selection: Selection) {
  const capture = find(s, selection.capture);
  const project = projects[selection.project]?.definition.projectId;
  if (
    !project ||
    capture.fixture ||
    capture.imported ||
    capture.project !== project ||
    s.ring.revoked.includes(capture.signer) ||
    !s.ring.public[capture.signer]
  )
    fail('denied');
  const owner = {
    principal: s.principal,
    library: s.id,
    project,
    machine: machine(),
    home: sha(s.root),
    target: capture.id,
    epoch: s.ring.epoch,
    generation: s.ring.epoch,
    revision: s.state.hash,
  };
  const scope = digest([
    'freezeci.owner/1',
    owner.principal,
    owner.library,
    project,
    owner.machine,
    owner.home,
    owner.target,
    capture.policy,
    capture.manifest,
    capture.signer,
  ]);
  const trust = digest([
    scope,
    s.ring.ledger.id,
    s.ring.signer.id,
    owner.epoch,
    s.ring.revoked,
    s.state.limits,
    inode(s.root, 'gate.sqlite'),
    inode(s.root, 'receipts.sqlite'),
  ]);
  const actor = digest(['freezeci.local-actor/1', s.principal, s.id, owner.machine, owner.home]);
  return { owner, scope, trust, actor };
}
type Authority = ReturnType<typeof authority>;
type ReceiptScope = { owner: OwnerStamp; actor: string; scope: string };
function sameOwner(a: OwnerStamp, b: OwnerStamp) {
  return (
    a.principal === b.principal &&
    a.library === b.library &&
    a.project === b.project &&
    a.machine === b.machine &&
    a.home === b.home &&
    a.target === b.target
  );
}
function* rows(s: Session, a: Authority) {
  for (const v of scan(s)) {
    if (
      v.kind === 'operation' &&
      v.dispatch &&
      v.owner &&
      v.dispatch.scope === a.scope &&
      v.dispatch.actor === a.actor &&
      sameOwner(v.owner, a.owner)
    )
      yield v as Scoped;
  }
}
function byId(s: Session, a: ReceiptScope, id: string) {
  const item = get(s, id);
  if (
    item?.kind !== 'operation' ||
    !item.owner ||
    !item.dispatch ||
    item.dispatch.scope !== a.scope ||
    item.dispatch.actor !== a.actor ||
    !sameOwner(item.owner, a.owner)
  )
    fail('unavailable');
  return item as Scoped;
}
function native(s: Session, r: Scoped) {
  const t = r.dispatch;
  if (!t.claim || !t.native) return;
  const entry = s.state.ops.get(t.claim);
  if (
    entry &&
    (entry.action !== 'pin' ||
      entry.digest !== t.native ||
      entry.request.requestId !== r.id ||
      entry.request.target !== r.scope ||
      entry.request.projectId !== r.owner.project ||
      entry.request.principal !== r.owner.principal)
  )
    fail('untrusted');
  return entry;
}
// Cache only within one authenticated read snapshot, never across writes.
function witness(s: Session, owner: OwnerStamp) {
  let fence = -1,
    pinned = false;
  for (const entry of s.state.ops.values()) {
    if (
      entry.request.target === owner.target &&
      entry.request.projectId === owner.project &&
      entry.status === 'committed' &&
      entry.fence > fence &&
      ['pin', 'unpin'].includes(entry.action)
    ) {
      fence = entry.fence;
      pinned = entry.action === 'pin';
    }
  }
  return s.state.pins.has(owner.target) === pinned && drift(s.root, s.state) === 'ok';
}
function restoreMode(action: Dispatch['action']) {
  if (action === 'restore-full') return 'full' as const;
  if (action === 'restore-database') return 'database-only' as const;
  return null;
}
// Only these readers have no durable domain effect. Browser experiments, even
// previews, can write observations. Never resolve them from process death.
function reader(action: Dispatch['action']) {
  return [
    'facts',
    'db query',
    'app logs',
    'app inspect',
    'app files',
    'finding list',
    'checkpoint verify',
    'checkpoint compare',
  ].includes(action);
}
// Follow signed links only. An unrelated recovery of a reused name, a different
// owner or another generation must never release an older operation's hold.
function repairChain(s: Session, scope: ReceiptScope, latest: Scoped) {
  const ids = new Set<string>();
  let current = latest;
  while (true) {
    if (ids.size >= 4096 || ids.has(current.id)) fail('untrusted');
    ids.add(current.id);
    const { repairOf, destination, action } = current.dispatch;
    if (!repairOf) return ids;
    if (action !== 'env recover' || current.command !== action || !destination) fail('untrusted');
    const prior = byId(s, scope, repairOf.operation);
    const d = prior.dispatch.destination;
    if (
      !d ||
      prior.digest !== repairOf.digest ||
      d.plan !== repairOf.plan ||
      d.copy !== destination.copy ||
      d.mode !== destination.mode ||
      d.manifest !== destination.manifest ||
      d.generation !== destination.generation ||
      prior.owner.epoch !== current.owner.epoch ||
      (!restoreMode(prior.dispatch.action) && !isControl(prior.dispatch.action))
    )
      fail('untrusted');
    current = prior;
  }
}
function terminalMatches(row: Scoped, result: Response) {
  const last = row.events.at(-1);
  return (
    last?.terminal === true &&
    last.stage === 'finished' &&
    last.sequence === row.events.length &&
    last.operation === row.id &&
    last.stream === row.id &&
    result.requestId === row.id &&
    canonical(last.result) === canonical(result)
  );
}
function completedRepair(row: Scoped) {
  const result = row.result;
  return (
    row.dispatch.phase === 'settled' &&
    result?.ok === true &&
    result.command === row.command &&
    result.status === 'complete' &&
    result.exit === 0 &&
    terminalMatches(row, result)
  );
}
function confirms(row: Scoped, subject: string) {
  return (
    row.command === 'operation reconcile' &&
    row.dispatch.action === 'reconcile' &&
    row.dispatch.subject === subject &&
    completedRepair(row)
  );
}
function disposition(s: Session, r: Scoped, consistent = () => witness(s, r.owner)) {
  const t = r.dispatch;
  if (t.action === 'exchange export' && (t.phase === 'started' || exportHold(s, r))) {
    if (
      r.command !== t.action ||
      !t.exportBinding ||
      t.resolution ||
      (t.phase === 'started' && (r.result || !absent(t))) ||
      pending(s.state).length ||
      s.state.transfers.size ||
      !consistent()
    )
      return null;
    // A missing file or a dead process cannot prove non-publication. Only the
    // authenticated close event for this operation can settle an interrupted send.
    const closed = s.state.settled.get(r.id);
    if (closed === 'aborted') return 'absent';
    return closed && /^[0-9a-f]{64}$/.test(closed) ? 'committed' : null;
  }
  if (
    (t.action === 'db edit' || t.action === 'db reconcile') &&
    t.mutation &&
    !t.resolution &&
    r.command === t.action &&
    ((t.phase === 'started' && !r.result && absent(t)) ||
      (t.phase === 'settled' && r.result?.status === 'degraded'))
  ) {
    const m = t.mutation,
      w = s.state.work.get(m.copy);
    if (
      !w ||
      w.copy !== m.copy ||
      w.slot ||
      w.pending ||
      w.generation !== m.generation ||
      w.capture !== r.owner.target ||
      w.revision !== m.revision ||
      w.phase !== 'running' ||
      w.result !== 'complete' ||
      !w.sealed ||
      w.deleting ||
      w.detach ||
      (t.action === 'db edit' && m.ticket !== r.id)
    )
      return null;
    const last = w.edits?.at(-1);
    if (
      last?.id !== m.ticket ||
      last.revision !== m.revision ||
      w.intent !== 'mutation-' + last.outcome
    )
      return null;
    return last.outcome === 'committed'
      ? 'committed-edit'
      : last.outcome === 'rolled-back'
        ? 'rolled-back-edit'
        : null;
  }
  const control = isControl(t.action);
  const mode = restoreMode(t.action) ?? (control ? t.destination?.mode : null);
  if (
    mode &&
    t.destination &&
    !t.resolution &&
    r.command === (control ? t.action : 'restore') &&
    ((t.phase === 'started' && !r.result && absent(t)) ||
      (t.phase === 'settled' && r.result?.status === 'degraded'))
  ) {
    // A lost final activity record never authorizes another restore. Only a
    // matching signed work receipt can establish a retained or removed copy.
    const dest = t.destination;
    const w = s.state.work.get(dest.copy);
    if (
      !w ||
      w.slot ||
      w.copy !== dest.copy ||
      w.generation !== dest.generation ||
      w.manifest !== dest.manifest ||
      w.capture !== r.owner.target ||
      w.mode !== mode ||
      w.intent !== 'receipt' ||
      pending(s.state).length ||
      s.state.transfers.size ||
      drift(s.root, s.state) !== 'ok'
    )
      return null;
    if (w.operation !== r.id) {
      // Only a separately approved repair, linked before native start, can
      // witness the final disposition of this exact interrupted generation.
      if (w.action !== 'recover' || w.result !== 'complete' || w.detach || w.pending) return null;
      const head = get(s, w.operation);
      if (
        head?.kind !== 'operation' ||
        head.dispatch?.action !== 'env recover' ||
        !head.dispatch.repairOf ||
        head.dispatch.scope !== t.scope ||
        head.dispatch.actor !== t.actor ||
        !head.owner ||
        !sameOwner(head.owner, r.owner)
      )
        return null;
      const scope = { owner: r.owner, scope: t.scope, actor: t.actor };
      const repair = byId(s, scope, w.operation);
      const d = repair.dispatch;
      if (
        d.phase !== 'settled' ||
        d.destination?.plan !== w.plan ||
        !repairChain(s, scope, repair).has(r.id)
      )
        return null;
      if (d.resolution) {
        // A separately reconciled recovery may itself have lost its final reply.
        const confirmation = byId(s, scope, d.resolution.operation);
        if (
          d.resolution.state !== (w.phase === 'stopped' ? 'restored' : 'removed') ||
          !confirms(confirmation, repair.id)
        )
          return null;
      } else if (!completedRepair(repair)) return null;
      if (w.phase === 'stopped' && w.sealed && !w.deleting) return 'restored';
      return w.phase === 'removed' && w.volumeCleared ? 'removed' : null;
    }
    if (w.action !== (control ? t.action.slice(4) : 'restore') || w.plan !== dest.plan) return null;
    if (control && w.result === 'complete' && !w.detach && !w.pending) {
      if (w.phase === 'stopped' && w.sealed && !w.deleting) return 'restored';
      if (w.phase === 'removed' && w.volumeCleared) return 'removed';
    }
    if (
      w.phase === 'running' &&
      w.result === 'complete' &&
      w.sealed &&
      w.verified &&
      w.verifiedAt !== null &&
      !w.dirty &&
      !w.pending &&
      !w.deleting &&
      !w.detach
    )
      return 'restored';
    if (
      w.phase === 'removed' &&
      w.volumeCleared &&
      (w.result === 'failed' || w.result === 'cancelled')
    )
      return 'removed';
    return null;
  }
  if (
    (restoreMode(t.action) || control || isLabAction(t.action) || t.action === 'exchange export') &&
    !r.result &&
    r.command ===
      (control || isLabAction(t.action) || t.action === 'exchange export' ? t.action : 'restore') &&
    t.phase === 'queued' &&
    (absent(t) || Date.now() >= r.expires)
  )
    return 'absent';
  if (
    reader(t.action) &&
    !r.result &&
    r.command === (t.action === 'facts' ? 'db rows' : t.action) &&
    ((t.phase === 'queued' && (absent(t) || Date.now() >= r.expires)) ||
      (t.phase === 'started' && absent(t)))
  )
    return 'absent';
  if (t.action !== 'pin' || r.result || !['queued', 'started'].includes(t.phase)) return null;
  const entry = native(s, r);
  if (!(absent(t) || (t.phase === 'queued' && Date.now() >= r.expires))) return null;
  if (pending(s.state).length || !consistent()) return null;
  if (t.phase === 'started' && entry?.status === 'committed') return 'committed';
  // The signed claim nonce, not today's head, identifies this particular write.
  // An authenticated abort is safe only for a previously started dispatch.
  if (!entry || (t.phase === 'started' && entry.status === 'aborted')) return 'absent';
  return null;
}
function expose(s: Session, r: Scoped, consistent = () => witness(s, r.owner)): Exposure {
  const t = r.dispatch;
  const answer = r.result;
  const last = r.events.at(-1);
  if (answer && !terminalMatches(r, answer)) fail('untrusted');
  const dest = t.destination;
  const work = dest && s.state.work.get(dest.copy);
  const importing =
    t.phase === 'started' &&
    last?.stage === 'import' &&
    !!restoreMode(t.action) &&
    r.command === 'restore' &&
    !!work &&
    !!dest &&
    work.copy === dest.copy &&
    !work.slot &&
    work.operation === r.id &&
    work.intent === 'import' &&
    work.result === null &&
    work.action === 'restore' &&
    work.mode === restoreMode(t.action) &&
    work.generation === 1 &&
    work.capture === r.owner.target &&
    work.plan === dest.plan &&
    work.manifest === dest.manifest;
  const cancellable =
    (((t.action === 'pin' ||
      t.action === 'exchange export' ||
      !!restoreMode(t.action) ||
      isControl(t.action) ||
      isLabAction(t.action)) &&
      t.phase === 'queued') ||
      importing) &&
    !answer &&
    !r.cancel &&
    Date.now() < r.expires &&
    !absent(t);
  const recoverable = !!disposition(s, r, consistent);
  const base = {
    operation: r.id,
    action: t.action,
    subject: t.subject,
    created: r.created,
    sequence: r.events.length,
    cancellable,
    recoverable,
  };
  if (
    (t.action === 'exchange export' ||
      restoreMode(t.action) ||
      isControl(t.action) ||
      t.action === 'db edit' ||
      t.action === 'db reconcile') &&
    t.resolution
  ) {
    const recovery = byId(
      s,
      { owner: r.owner, actor: t.actor, scope: t.scope },
      t.resolution.operation,
    );
    if (!confirms(recovery, r.id)) fail('untrusted');
    if (t.resolution.state === 'export') {
      const closed = t.resolution.closed;
      if (
        t.action !== 'exchange export' ||
        r.command !== t.action ||
        !t.exportBinding ||
        t.phase !== 'settled' ||
        !answer ||
        answer.ok ||
        s.state.settled.get(r.id) !== closed ||
        (closed !== 'aborted' && !/^[0-9a-f]{64}$/.test(closed))
      )
        fail('untrusted');
      return {
        ...base,
        state: closed === 'aborted' ? 'reconciled-aborted' : 'reconciled-published',
        receipt: { id: recovery.id, exit: 0, result: 'complete', reason: 'none' },
      };
    }
    const state = t.resolution.state;
    if (
      t.action === 'exchange export' ||
      (state === 'committed-edit' || state === 'rolled-back-edit') !==
        (t.action === 'db edit' || t.action === 'db reconcile')
    )
      fail('untrusted');
    const retained = state === 'restored';
    return {
      ...base,
      state:
        state === 'committed-edit'
          ? 'reconciled-committed'
          : state === 'rolled-back-edit'
            ? 'reconciled-rolled-back'
            : retained
              ? 'reconciled-retained'
              : 'reconciled-removed',
      receipt: { id: recovery.id, exit: 0, result: 'complete', reason: 'none' },
    };
  }
  if (
    exportHold(s, r) ||
    ((restoreMode(t.action) || isControl(t.action) || isLabAction(t.action)) &&
      answer?.status === 'degraded')
  )
    return { ...base, state: 'uncertain', receipt: null };
  if (!answer) {
    const state =
      t.phase === 'denied'
        ? 'denied'
        : (cancellable && t.phase === 'queued') ||
            (t.action === 'facts' && t.phase === 'queued' && !absent(t) && Date.now() < r.expires)
          ? 'queued'
          : t.phase === 'started' && !absent(t) && Date.now() < r.expires
            ? 'started'
            : 'uncertain';
    return { ...base, state, receipt: null };
  }
  // A completed isolated test may have a failing child exit. Keep that exit
  // visible without turning the settled operation into a transport failure.
  const ok =
    answer.ok && answer.status === 'complete' && (answer.exit === 0 || t.action === 'rerun');
  if (t.phase === 'denied' || t.phase === 'expired')
    return {
      ...base,
      state: t.phase,
      receipt: { id: r.id, exit: answer.exit, result: 'failed', reason: t.phase },
    };
  if (ok && t.action === 'pin' && (native(s, r)?.status !== 'committed' || !consistent()))
    return { ...base, state: 'uncertain', receipt: null };
  if (t.action === 'pin' && !ok && native(s, r) && native(s, r)?.status !== 'aborted')
    return { ...base, state: 'uncertain', receipt: null };
  const result = ok ? 'complete' : answer.status === 'cancelled' ? 'cancelled' : 'failed';
  return {
    ...base,
    state: t.phase === 'abandoned' ? 'abandoned' : result,
    receipt: {
      id: r.id,
      exit: answer.exit,
      result,
      reason: ok
        ? 'none'
        : result === 'cancelled'
          ? 'cancelled'
          : answer.status === 'conflict'
            ? 'conflict'
            : 'unavailable',
    },
  };
}
function inspect(s: Session, a: Authority, collect = false) {
  let valid: boolean | undefined;
  const consistent = () => (valid ??= witness(s, a.owner));
  const list: Exposure[] = [];
  let busy = false,
    hold = false;
  // Decisions still validate every row, even after a hold. Retain only
  // the two status flags unless the caller explicitly requests the list.
  for (const row of rows(s, a)) {
    const item = expose(s, row, consistent);
    if (item.state === 'queued' || item.state === 'started') busy = true;
    if (item.state === 'uncertain') hold = true;
    if (collect) list.push(item);
  }
  hold ||= pending(s.state).length > 0 || s.state.transfers.size > 0;
  const reason: 'ready' | 'hold' | 'pending' | 'pinned' = hold
    ? 'hold'
    : busy
      ? 'pending'
      : s.state.pins.has(a.owner.target)
        ? 'pinned'
        : 'ready';
  return { list, reason } as const;
}

export function admission(
  input: {
    entries: number;
    sequence: number;
    pending: number;
    disk: number;
    minimum: number;
    reserved: number;
    available: number;
  },
  pin: boolean,
) {
  if (input.entries >= (pin ? 4095 : 4096)) fail('quota');
  // A repair changes only two small SQLite rows. Never require a new payload,
  // catalog rebuild or native log sequence to spend this reserved capacity.
  if (pin && input.available < 1048576) fail('quota');
  if (
    input.disk <
    Math.max(defaults.minimumFree, input.minimum) + input.reserved + (pin ? 5242880 : 1048576)
  )
    fail('reserve');
  if (pin) ensureBudget(input.sequence, input.pending, false);
}
function reserve(s: Session, pin: boolean, existing = false, request?: Scoped, queue = false) {
  const u = usage(s.root, s.state);
  const catalog = pin ? lstatSync(join(s.root, 'catalog.sqlite')).size : 0;
  const receipts = lstatSync(join(s.root, 'receipts.sqlite')).size;
  const { entries, outstanding } = capacity(s, request?.dispatch, queue ? request : undefined);
  if (queue) reserveRows(entries, outstanding, false);
  // Include the prospective queue once. A reconciliation spends its own slot.
  const extra =
    1048576 * Math.max(0, outstanding + Number(pin && !existing && !queue) - Number(!pin));
  if (receipts + extra + (pin ? 2097152 : 1048576) > 268435456 || catalog + 1048576 > 268435456)
    fail('quota');
  admission(
    {
      entries: entries - Number(existing),
      sequence: s.state.seq,
      pending: pending(s.state).length,
      disk: u.diskFree,
      minimum: u.minimumFree,
      reserved: u.reserved + catalog + extra,
      available: u.available,
    },
    pin,
  );
}
function settle(
  s: Session,
  item: Scoped,
  phase: 'settled' | 'cancelled' | 'abandoned' | 'denied' | 'expired',
  recovered = false,
) {
  if (item.result || item.events.at(-1)?.terminal) fail('conflict');
  const interrupted =
    recovered && reader(item.dispatch.action) && item.dispatch.phase === 'started';
  const ok = phase === 'settled';
  const denied = phase === 'denied' || phase === 'expired';
  const result = Response.parse({
    schema: 'freezeci.local/1',
    requestId: item.id,
    command: item.command,
    status: ok ? 'complete' : phase === 'expired' ? 'conflict' : denied ? 'blocked' : 'cancelled',
    ok,
    exit: ok ? 0 : phase === 'expired' ? 6 : denied ? 3 : 130,
    replayed: false,
    data: { recovered, subject: item.dispatch.subject },
    problem: ok
      ? null
      : {
          code: phase === 'expired' ? 'FZ-CONFLICT' : denied ? 'FZ-AUTH' : 'FZ-INT',
          reason: denied ? phase : 'cancelled',
          why: interrupted
            ? 'The reader stopped without a final receipt. Whether the read completed is unknown.'
            : recovered &&
                item.dispatch.action === 'exchange export' &&
                item.dispatch.phase === 'started'
              ? 'The transfer journal confirmed an abort after cleanup.'
              : 'No native effect authorized.',
          changed: 'none',
          original: 'unchanged',
          recovery: false,
          retryable: false,
          next: 'Inspect the protected operation record.',
        },
  });
  item.result = result;
  item.cancel = !ok && !denied;
  item.dispatch.phase = phase;
  item.events.push(
    Notice.parse({
      schema: 'freezeci.progress/1',
      operation: item.id,
      stream: item.id,
      sequence: item.events.length + 1,
      stage: 'finished',
      elapsedMs: Math.max(0, Date.now() - item.created),
      terminal: true,
      result,
    }),
  );
  put(s, item);
}
type CopySelection = { copy: string; generation: number; revision: number };
// One bounded page from the terminal-enrolled capture. Never accept SQL,
// column names, a native cursor or a database identifier from a tab.
function reviewCopy(s: Session, a: Authority, selection: CopySelection) {
  const work = s.state.work.get(selection.copy);
  if (
    !work ||
    work.copy !== selection.copy ||
    work.slot ||
    work.capture !== a.owner.target ||
    work.manifest !== find(s, a.owner.target).manifest ||
    work.generation !== selection.generation ||
    (work.revision ?? 0) !== selection.revision ||
    work.phase !== 'running' ||
    work.result !== 'complete' ||
    !work.verified ||
    work.verifiedAt === null ||
    work.dirty ||
    work.pending ||
    work.build ||
    !work.sealed ||
    work.deleting ||
    work.detach ||
    [...s.state.work.values()].some(
      (row) => row.slot && row.copy === selection.copy && row.phase !== 'removed',
    )
  )
    fail('unavailable');
}
// Only two public synthetic profiles have reviewed column projections. Drop all
// native record hashes, cursors and masked keys before crossing the storage port.
// Pure dispatch projections. These are internal to storage-local and never
// grant access or read a library. Callers must verify ownership separately.
function boundedCount(value: unknown, positive = false) {
  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,4})$/.test(value) ||
    (positive && value === '0')
  )
    fail('untrusted');
  return Number(value);
}
function projectedCell(field: string, value: unknown) {
  if (
    typeof value !== 'string' ||
    (field === 'status'
      ? !/^[a-z][a-z0-9_-]{0,47}$/.test(value)
      : !/^(?:0|-?[1-9][0-9]{0,9})$/.test(value) ||
        Number(value) < -2147483648 ||
        Number(value) > 2147483647)
  )
    fail('untrusted');
  return value;
}
export function projectFacts(data: unknown, target: string, table: 'orders' | 'inventory') {
  const result = data as {
    schema?: string;
    target?: string;
    issue?: unknown;
    payload?: {
      table?: string;
      total?: number;
      next?: unknown;
      asOf?: number;
      items?: { values?: Record<string, string> }[];
    };
  } | null;
  const page = result?.payload;
  if (
    !result ||
    result.schema !== 'freezeci.study/1' ||
    result.target !== target ||
    result.issue !== null ||
    !page ||
    page.table !== table ||
    !Array.isArray(page.items) ||
    page.items.length !== 1 ||
    page.total !== 1 ||
    page.next !== null ||
    typeof page.asOf !== 'number' ||
    !Number.isSafeInteger(page.asOf) ||
    page.asOf < 0 ||
    page.asOf > 8640000000000000
  )
    fail('untrusted');
  const values = page.items[0]?.values;
  if (!values) fail('untrusted');
  const at = page.asOf;
  if (table === 'orders') {
    const status = values.status;
    if ((status !== 'pending' && status !== 'confirmed') || values.marker !== '[masked]')
      fail('untrusted');
    return { table, at, status, amountCents: boundedCount(values.amount_cents) } as const;
  }
  return {
    table,
    at,
    sku: boundedCount(values.sku, true),
    available: boundedCount(values.available),
  } as const;
}

function controls(work: Work, residual: boolean): Control[] {
  if (residual || work.pending || work.phase === 'removed') return [];
  if (work.phase === 'attention' || !work.result) return ['env recover'];
  if (work.deleting || work.detach || !work.sealed || work.result !== 'complete') return [];
  if (work.phase === 'stopped') return ['env resume', 'env remove'];
  if (work.phase !== 'running') return [];
  const actions: Control[] = ['env stop', 'env inspect'];
  if (work.idleMinutes && Date.now() - work.lastActive >= work.idleMinutes * 60000)
    actions.push('env idle-stop');
  return actions;
}
function verifyControl(s: Session, a: Authority, copy: CopySelection, command: Control) {
  const w = s.state.work.get(copy.copy);
  const residual = [...s.state.work.values()].some(
    (row) => row.slot && row.copy === copy.copy && row.phase !== 'removed',
  );
  if (
    !w ||
    w.slot ||
    w.copy !== copy.copy ||
    w.generation !== copy.generation ||
    (w.revision ?? 0) !== copy.revision ||
    w.capture !== a.owner.target ||
    w.manifest !== find(s, a.owner.target).manifest ||
    !controls(w, residual).includes(command)
  )
    fail('unavailable');
}
function archiveAt(s: Session, a: Authority, id: string) {
  const original = find(s, a.owner.target);
  const row = s.state.snapshots.get(id);
  if (
    !row ||
    row.id !== id ||
    row.capture !== original.id ||
    row.manifest !== original.manifest ||
    row.library !== s.id
  )
    fail('unavailable');
  const visited = new Set([id]);
  let parent = row.source.checkpoint;
  while (parent) {
    const source = s.state.snapshots.get(parent);
    if (
      visited.has(parent) ||
      !source ||
      source.id !== parent ||
      source.capture !== original.id ||
      source.manifest !== original.manifest ||
      source.library !== s.id ||
      source.mode !== row.mode
    )
      fail('untrusted');
    visited.add(parent);
    parent = source.source.checkpoint;
  }
  return row;
}
const pairedColumns = {
  orders: ['status', 'amount_cents'],
  payments: ['status'],
  deliveries: ['delivery'],
  inventory: ['sku', 'available'],
  reservations: ['sku', 'qty', 'status'],
  adjustments: ['entry', 'delta'],
} as const;
function comparisonFields(project: Selection['project'], input: PageSelection) {
  const definition = schema(projects[project]).tables.find((t) => t.table === input.table);
  if (
    !definition ||
    !Number.isInteger(input.page) ||
    input.page < 1 ||
    input.page > 11 ||
    typeof input.changesOnly !== 'boolean' ||
    Object.keys(input).some((k) => !['table', 'page', 'changesOnly'].includes(k))
  )
    fail('denied');
  const fields = pairedColumns[input.table as keyof typeof pairedColumns];
  if (
    !fields ||
    canonical(fields) !== canonical(definition.columns.filter((f) => !f.masked).map((f) => f.field))
  )
    fail('denied');
  return [...fields];
}
export function comparisonTotals(
  value: unknown,
  left: string,
  right: string,
  project: Selection['project'],
  request?: PageSelection,
) {
  type Counts = {
    page?: {
      total: number;
      rows: { before: Record<string, string> | null; after: Record<string, string> | null }[];
    };
    table: string;
    left: number;
    right: number;
    added: number;
    removed: number;
    modified: number;
  };
  const result = value as {
    schema?: string;
    target?: string;
    issue?: unknown;
    payload?: {
      left?: { id?: string };
      right?: { id?: string };
      alignment?: string;
      tables?: Counts[];
    };
  } | null;
  const page = result?.payload;
  const names =
    project === 'checkout'
      ? (['orders', 'payments', 'deliveries'] as const)
      : (['inventory', 'reservations', 'adjustments'] as const);
  if (
    result?.schema !== 'freezeci.study/1' ||
    result.target !== left ||
    result.issue !== null ||
    page?.alignment !== 'stable-keys' ||
    page.left?.id !== left ||
    page.right?.id !== right ||
    !Array.isArray(page.tables) ||
    page.tables.length !== names.length
  )
    fail('untrusted');
  const tables = page.tables;
  const counts = names.map((table) => {
    const entry = tables.find((row) => row?.table === table);
    if (!entry) fail('untrusted');
    const { left, right, added, removed, modified } = entry;
    if (
      ![left, right, added, removed, modified].every(
        (n) => Number.isSafeInteger(n) && n >= 0 && n <= 101,
      ) ||
      left + added !== right + removed ||
      removed + modified > left
    )
      fail('untrusted');
    return { table, left, right, added, removed, modified };
  });
  if (!request) return { tables: counts, detail: null };
  const fields = comparisonFields(project, request);
  const entry = counts.find((t) => t.table === request.table);
  const rows = tables.find((t) => t.table === request.table)?.page;
  const offset = (request.page - 1) * 20;
  if (
    !entry ||
    !rows ||
    !Array.isArray(rows.rows) ||
    rows.total !==
      (request.changesOnly
        ? entry.added + entry.removed + entry.modified
        : entry.left + entry.added) ||
    (offset > 0 && offset >= rows.total) ||
    rows.rows.length !== Math.min(20, rows.total - offset)
  )
    fail('untrusted');
  function values(data: Record<string, string> | null) {
    if (data === null) return null;
    return fields.map((field) => projectedCell(field, data?.[field]));
  }
  // A bounded page cannot spend more of any change category than the
  // complete comparison contains, even when the page length looks right.
  const remaining = {
    added: entry.added,
    removed: entry.removed,
    modified: entry.modified,
    unchanged: request.changesOnly ? 0 : entry.left - entry.removed - entry.modified,
  };
  const visibleKey = entry.table === 'inventory' || entry.table === 'adjustments';
  const keys = new Set<string>();
  const records = rows.rows.map((pair) => {
    const before = values(pair?.before),
      after = values(pair?.after);
    if (!before && !after) fail('untrusted');
    if ((visibleKey || entry.table === 'deliveries') && before && after && before[0] !== after[0])
      fail('untrusted');
    if (visibleKey) {
      const key = (before ?? after)?.[0];
      if (!key || keys.has(key)) fail('untrusted');
      keys.add(key);
    }
    const kind = !before
      ? 'added'
      : !after
        ? 'removed'
        : canonical(before) === canonical(after)
          ? 'unchanged'
          : 'modified';
    if (--remaining[kind] < 0) fail('untrusted');
    return { join: randomUUID(), before, after };
  });
  return {
    tables: counts,
    detail: {
      table: entry.table,
      fields,
      page: request.page,
      changesOnly: request.changesOnly,
      total: rows.total,
      records,
    },
  };
}
function candidate(s: Session, capture: string, image: string) {
  // Only the newest signed local build from this exact capture can be proposed.
  let available: string | null = null;
  for (const [id, build] of s.state.builds) {
    if (build.capture === capture && build.id === id && build.image !== image) available = id;
  }
  return available;
}
function editSummary(
  row: { kind: string; revision: number; at: number; outcome: string } | undefined,
) {
  if (!row) return null;
  const { kind, revision, at, outcome } = row;
  if (
    (kind !== 'update' && kind !== 'insert' && kind !== 'delete') ||
    (outcome !== 'committed' && outcome !== 'rolled-back')
  )
    fail('untrusted');
  return { kind, revision, at, outcome } as const;
}
function databaseCopy(s: Session, a: Authority, copy: CopySelection, recovery = false) {
  const w = s.state.work.get(copy.copy);
  if (
    !w ||
    w.slot ||
    w.copy !== copy.copy ||
    w.generation !== copy.generation ||
    (w.revision ?? 0) !== copy.revision ||
    w.capture !== a.owner.target ||
    w.manifest !== find(s, a.owner.target).manifest ||
    w.phase !== 'running' ||
    w.result !== 'complete' ||
    w.build ||
    w.deleting ||
    w.detach ||
    !w.sealed ||
    Boolean(w.pending) !== recovery ||
    (!recovery &&
      !(w.verified && w.verifiedAt !== null) &&
      !(w.dirty && w.edits?.at(-1)?.revision === copy.revision)) ||
    [...s.state.work.values()].some((r) => r.slot && r.copy === w.copy && r.phase !== 'removed')
  )
    fail('unavailable');
  return w;
}
function databaseRead(s: Session, a: Authority, i: Intent) {
  const copy = i.environment,
    q = i.database;
  if (!copy || !q || i.subject !== null || i.sequence !== 0 || i.checkpoint || i.build)
    fail('denied');
  databaseCopy(s, a, copy);
  const profile = Object.values(projects).find((p) => p.definition.projectId === a.owner.project);
  const definition = profile && schema(profile).tables.find((t) => t.table === q.table);
  if (
    !definition ||
    !Array.isArray(q.fields) ||
    !q.fields.length ||
    q.fields.length > 3 ||
    new Set(q.fields).size !== q.fields.length ||
    !Number.isInteger(q.offset) ||
    q.offset < 0 ||
    q.offset > 100 ||
    q.offset > 0 !== (q.cursor !== undefined) ||
    Object.keys(q).some(
      (k) => !['table', 'fields', 'direction', 'limit', 'filter', 'offset', 'cursor'].includes(k),
    )
  )
    fail('denied');
  for (const field of q.fields) {
    const column = definition.columns.find((c) => c.field === field && !c.masked);
    if (!column) fail('denied');
  }
  if (
    q.filter &&
    (!q.fields.includes(q.filter.field) ||
      (q.filter.field === 'status'
        ? !/^[a-z][a-z0-9_-]{0,47}$/.test(q.filter.equals)
        : !/^(?:0|-?[1-9][0-9]{0,9})$/.test(q.filter.equals) ||
          Number(q.filter.equals) < -2147483648 ||
          Number(q.filter.equals) > 2147483647))
  )
    fail('denied');
  const parsed = Study.safeParse({
    command: 'db query',
    target: copy.copy,
    query: {
      table: q.table,
      direction: q.direction,
      limit: q.limit,
      ...(q.filter ? { filter: q.filter } : {}),
      ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
    },
  });
  if (!parsed.success) fail('denied');
  return parsed.data;
}
export function projectPage(data: unknown, target: string, q: DatabaseRequest) {
  const result = data as {
    schema?: string;
    target?: string;
    issue?: unknown;
    payload?: {
      table: string;
      sort: string;
      items: { values: Record<string, string> }[];
      next: string | null;
      asOf: number;
      total: number;
    };
  } | null;
  const page = result?.payload;
  if (
    result?.schema !== 'freezeci.study/1' ||
    result.target !== target ||
    result.issue !== null ||
    !page ||
    page.table !== q.table ||
    page.sort !== 'stable-key-' + q.direction ||
    !Number.isSafeInteger(page.asOf) ||
    page.asOf < 0 ||
    page.asOf > 8640000000000000 ||
    !Number.isInteger(page.total) ||
    page.total < q.offset ||
    page.total > 101 ||
    !Array.isArray(page.items) ||
    page.items.length !== Math.min(q.limit, page.total - q.offset) ||
    (page.total > q.offset + page.items.length
      ? typeof page.next !== 'string' || !page.next || page.next.length > 512
      : page.next !== null)
  )
    fail('untrusted');
  const rows = page.items.map((item) =>
    q.fields.map((field) => {
      const value = projectedCell(field, item?.values?.[field]);
      if (q.filter?.field === field && value !== q.filter.equals) fail('untrusted');
      return value;
    }),
  );
  return { rows, at: page.asOf, total: page.total, next: page.next };
}
// Field disclosure is a separate, terminal-approved encrypted snapshot. Never
// include record identifiers, hidden sort keys, filters or neighbouring cells.
export function exportField(
  query: Pick<DatabaseRequest, 'table' | 'fields' | 'limit'>,
  rows: readonly string[][],
): FieldReport['fields'] | null {
  const { table, fields, limit } = query;
  const field = fields[0],
    value = rows[0]?.[0];
  if (
    limit !== 1 ||
    fields.length !== 1 ||
    rows.length !== 1 ||
    rows[0]?.length !== 1 ||
    value === undefined ||
    table === 'deliveries'
  )
    return null;
  if (
    field === 'status' &&
    (table === 'payments' || table === 'orders' || table === 'reservations') &&
    /^[a-z][a-z0-9_-]{0,47}$/.test(value)
  )
    return { table, field, value };
  if (!/^(?:0|-?[1-9][0-9]{0,9})$/.test(value)) return null;
  if (
    (table === 'orders' && field === 'amount_cents') ||
    (table === 'inventory' && field === 'available') ||
    (table === 'reservations' && field === 'qty') ||
    (table === 'adjustments' && field === 'delta')
  )
    return { table, field, value };
  return null;
}
export function serviceEvents(
  data: unknown,
  w: Pick<Work, 'checks' | 'verifiedAt'>,
  selection: CopySelection,
) {
  const result = data as {
    schema?: string;
    target?: string;
    issue?: unknown;
    payload?: { daemon?: string; scope?: string; observed?: number | null; events?: unknown };
  } | null;
  const page = result?.payload;
  const checks = w.checks.slice(-16);
  if (
    result?.schema !== 'freezeci.study/1' ||
    result.target !== selection.copy ||
    result.issue !== null ||
    page?.daemon !== 'disabled' ||
    page.scope !== 'sanitized service checks' ||
    page.observed !== w.verifiedAt ||
    (page.observed !== null &&
      (!Number.isSafeInteger(page.observed) ||
        page.observed < 0 ||
        page.observed > 8640000000000000)) ||
    !Array.isArray(page.events) ||
    page.events.length !== checks.length
  )
    fail('untrusted');
  try {
    if (canonical(page.events) !== canonical(checks)) fail('untrusted');
  } catch (error) {
    if (error instanceof ContractError) fail('untrusted');
    throw error;
  }
  const events = checks.map(({ name, status, ms }) => {
    if (
      ![
        'original',
        'timing',
        'authority',
        'compatibility',
        'archive',
        'database',
        'tools',
        'isolation-before',
        'inventory',
        'import',
        'schema',
        'facts',
        'application',
        'isolation-after',
        'smoke',
        'original-again',
        'resume-db',
        'resume-app',
        'isolation',
        'read-only-state',
        'readiness',
        'safe-stop',
        'removal',
        'stop',
      ].includes(name) ||
      !['pass', 'failed', 'skipped'].includes(status) ||
      !Number.isSafeInteger(ms) ||
      ms < 0
    )
      fail('untrusted');
    return { stage: name, state: status, ms };
  });
  return {
    events,
    at: w.verifiedAt,
    generation: selection.generation,
    revision: selection.revision,
  };
}
function isRun(action: string): action is 'rerun' | 'finding record' | 'finding list' {
  return action === 'rerun' || action === 'finding record' || action === 'finding list';
}
function runNotes(s: Session, copy: CopySelection) {
  const w = s.state.work.get(copy.copy);
  if (!w || w.mode !== 'full') fail('unavailable');
  const notes = [...s.state.notes.values()].filter(
    (n) => n.copy === w.copy && n.capture === w.capture,
  );
  const experiments = notes.filter((n) => n.kind === 'experiment' && n.fields.view === 'test');
  const runs = experiments.slice(-20);
  const findings = notes.filter((n) => n.kind === 'finding');
  return {
    w,
    runs,
    more: experiments.length > runs.length,
    findings: findings.slice(-50),
    older: findings.length > 50,
  };
}
function runBinding(s: Session, copy: CopySelection) {
  const { runs, findings, more, older } = runNotes(s, copy);
  return digest({ runs, findings, more, older });
}
function choice<const T extends readonly string[]>(val: unknown, choices: T): T[number] {
  const found = choices.find((x) => x === val);
  if (!found) fail('untrusted');
  return found;
}
// Keep identifiers and signed native payloads on the host. Numbers compare equal
// inputs within one page only and cannot address another copy or another receipt.
function completedReview(
  s: Session,
  a: Authority,
  id: string,
  action: 'rerun' | 'finding record',
  group: readonly Note[] = [],
) {
  const r = get(s, id);
  return (
    r?.kind === 'operation' &&
    r.command === action &&
    r.dispatch?.action === action &&
    r.dispatch.phase === 'settled' &&
    (action === 'rerun' || matchesContrast(r.dispatch.contrast, group)) &&
    r.dispatch.actor === a.actor &&
    r.dispatch.scope === a.scope &&
    !!r.owner &&
    sameOwner(r.owner, a.owner) &&
    r.owner.epoch === a.owner.epoch &&
    expose(s, r as Scoped).state === 'complete' &&
    r.result?.exit ===
      (action === 'rerun' && s.state.notes.get(id)?.fields.status === 'failed' ? 1 : 0)
  );
}
function evaluated(s: Session, a: Authority, group: Note[], manifest: string) {
  const verdict = seedContrast(group, manifest);
  return verdict && group.every((n) => completedReview(s, a, n.id, 'rerun')) ? verdict : null;
}
function latestContrast(s: Session, a: Authority, copy: CopySelection) {
  const { runs, w } = runNotes(s, copy);
  const group = runs.slice(-4),
    start = group[0];
  if (!start || start.generation !== copy.generation || start.revision !== copy.revision)
    return null;
  const decision = evaluated(s, a, group, w.manifest);
  if (!decision) return null;
  // A new page of provisional notes must not reopen an adjudicated group.
  for (const n of s.state.notes.values()) {
    if (
      n.kind === 'finding' &&
      n.copy === w.copy &&
      n.capture === w.capture &&
      n.fields.observation === 'controlled-seed-v1' &&
      n.fields.experiment === start.id &&
      completedReview(s, a, n.id, 'finding record', group)
    )
      return null;
  }
  return decision;
}
// A page uses positions for comparison, never native keys or process details.
export function projectRuns(runs: readonly Note[], manifest: string) {
  if (runs.length > 20 || new Set(runs.map((n) => n.id)).size !== runs.length) fail('untrusted');
  return runs.map((n) => {
    const f = n.fields,
      sig = f.signature as Record<string, unknown> | null,
      exit = f.exit as Record<string, unknown> | null;
    if (
      n.kind !== 'experiment' ||
      f.view !== 'test' ||
      !Number.isSafeInteger(n.at) ||
      n.at < 0 ||
      n.at > 8640000000000000 ||
      !Number.isSafeInteger(n.generation) ||
      n.generation < 1 ||
      !Number.isSafeInteger(n.revision) ||
      n.revision < 0 ||
      (f.browser != null && typeof f.browser !== 'string') ||
      f.initialEvidence !== manifest ||
      f.owner !== n.id ||
      f.isolated !== true ||
      f.mutableRevision !== n.revision ||
      typeof f.appChanged !== 'boolean' ||
      typeof f.sourceDirty !== 'boolean' ||
      sig?.version !== 1 ||
      !exit
    )
      fail('untrusted');
    const group = (field: string) => {
      const key = f[field];
      if (typeof key !== 'string' || !key) fail('untrusted');
      return 1 + runs.findIndex((row) => row.fields[field] === key);
    };
    const kind = choice(exit.kind, ['exit', 'signal', 'unknown']);
    if (
      kind === 'exit' &&
      (typeof exit.code !== 'number' ||
        !Number.isSafeInteger(exit.code) ||
        exit.code < 0 ||
        exit.code > 255)
    )
      fail('untrusted');
    const reason = (value: unknown) => choice(value, ['main-text', 'submit-rejected', 'unknown']);
    return {
      at: n.at,
      generation: n.generation,
      revision: n.revision,
      from: choice(f.startedFrom, ['clean', 'captured']),
      changed: f.appChanged,
      dirty: f.sourceDirty,
      source: group('source'),
      profile: group('profile'),
      build: group('build'),
      seed: group('seed'),
      browser: f.browser != null,
      classification: choice(f.classification, [
        'matching-failure',
        'different-failure',
        'passed',
        'unable-to-run',
        'inconclusive',
        'interrupted',
      ]),
      status: choice(f.status, [
        'passed',
        'failed',
        'timedOut',
        'skipped',
        'interrupted',
        'missing',
        'unknown',
      ]),
      exit: kind === 'exit' ? { kind, code: Number(exit.code) } : { kind },
      version: 1 as const,
      baseline: reason(sig.baseline),
      observed: reason(sig.observed),
    };
  });
}
function runHistory(data: unknown, s: Session, copy: CopySelection, a: Authority) {
  const { w, runs, findings, more, older } = runNotes(s, copy);
  const result = data as {
    schema?: string;
    target?: string;
    issue?: unknown;
    payload?: { findings?: unknown };
  } | null;
  if (
    result?.schema !== 'freezeci.study/1' ||
    result.target !== w.copy ||
    result.issue !== null ||
    !Array.isArray(result.payload?.findings) ||
    canonical(result.payload.findings) !== canonical(findings)
  )
    fail('untrusted');
  const ids = runs.map((n) => n.id);
  const rows = projectRuns(runs, w.manifest);
  const leads = findings.flatMap((n) => {
    const f = n.fields;
    const run = ids.findIndex((id) => id === f.experiment) + 1;
    const other =
      f.counterevidence === null ? null : ids.findIndex((id) => id === f.counterevidence) + 1;
    const adjudicated = f.review === 'supported' || f.review === 'contradicted';
    if (
      !run ||
      other === 0 ||
      other === run ||
      (adjudicated
        ? f.observation !== 'controlled-seed-v1' ||
          other !== run + 3 ||
          f.hypothesis !== 'seed-sensitive' ||
          !completedReview(s, a, n.id, 'finding record', runs.slice(run - 1, other)) ||
          evaluated(s, a, runs.slice(run - 1, other), w.manifest) !== f.review
        : f.observation !== rows[run - 1]!.classification) ||
      !['seed-sensitive', 'build-sensitive', 'intermittent', 'unresolved'].includes(
        String(f.hypothesis),
      ) ||
      (!adjudicated && f.review !== 'open' && f.review !== 'inconclusive')
    )
      return [];
    return [
      {
        at: n.at,
        run,
        other,
        hypothesis: choice(f.hypothesis, [
          'seed-sensitive',
          'build-sensitive',
          'intermittent',
          'unresolved',
        ]),
        review: choice(f.review, ['open', 'inconclusive', 'supported', 'contradicted']),
      },
    ];
  });
  return {
    ids,
    historySeal: runBinding(s, copy),
    contrast: latestContrast(s, a, copy),
    runs: rows,
    more,
    findings: leads.slice(-20),
    otherFindings: older || findings.length !== leads.length || leads.length > 20,
  };
}
function labRequest(s: Session, a: Authority, i: Intent) {
  const command = i.action,
    options = i.checkpoint;
  if (command === 'db edit' || command === 'db reconcile') {
    const copy = i.environment;
    if (!copy || options || i.subject !== null || i.sequence !== 0 || i.build || i.database)
      fail('denied');
    databaseCopy(s, a, copy, command === 'db reconcile');
    const parsed = Study.safeParse({
      command,
      target: copy.copy,
      ...(i.edit ? { edit: i.edit } : {}),
    });
    if (!parsed.success || (i.edit?.kind === 'update' && i.edit.before === i.edit.after))
      fail('denied');
    return parsed.data;
  }
  if (command === 'db query') return databaseRead(s, a, i);
  if (isRun(command)) {
    const copy = i.environment;
    if (!copy || options || i.subject !== null || i.sequence !== 0) fail('denied');
    verifyControl(s, a, copy, 'env inspect');
    const { w, runs } = runNotes(s, copy);
    const target = w.copy;
    if (command === 'rerun')
      return Study.parse({ command, target, from: i.from, browser: 'chromium' });
    if (command === 'finding list') return Study.parse({ command, target });
    const lead = i.lead;
    const note = runs.find((n) => n.id === lead?.experiment);
    if (
      !lead ||
      !note ||
      note.fields.initialEvidence !== w.manifest ||
      note.fields.isolated !== true ||
      (lead.counterevidence !== null &&
        (lead.counterevidence === note.id ||
          !runs.some(
            (n) =>
              n.id === lead.counterevidence &&
              n.fields.initialEvidence === w.manifest &&
              n.fields.isolated === true,
          ))) ||
      lead.historySeal !== runBinding(s, copy) ||
      !['open', 'inconclusive', 'supported', 'contradicted'].includes(lead.review) ||
      !['seed-sensitive', 'build-sensitive', 'intermittent', 'unresolved'].includes(lead.hypothesis)
    )
      fail('denied');
    const decision = lead.review === 'supported' || lead.review === 'contradicted';
    if (
      decision &&
      (lead.hypothesis !== 'seed-sensitive' ||
        note.id !== runs.at(-4)?.id ||
        lead.counterevidence !== runs.at(-1)?.id ||
        latestContrast(s, a, copy) !== lead.review)
    )
      fail('denied');
    return Study.parse({
      command,
      target,
      experiment: note.id,
      counterevidence: lead.counterevidence,
      observation: decision ? 'controlled-seed-v1' : note.fields.classification,
      hypothesis: lead.hypothesis,
      review: lead.review,
    });
  }
  if (isApplication(command)) {
    const copy = i.environment;
    if (!copy || options || i.subject !== null || i.sequence !== 0) fail('denied');
    verifyControl(s, a, copy, 'env inspect');
    const work = s.state.work.get(copy.copy);
    if (!work || work.mode !== 'full') fail('unavailable');
    const target = work.copy;
    if (command === 'app replace') {
      if (!i.build || candidate(s, a.owner.target, work.image) !== i.build) fail('conflict');
      return Study.parse({ command, target, build: i.build });
    }
    if (i.build !== undefined) fail('denied');
    return Study.parse(
      command === 'app preview' ? { command, target, browser: 'chromium' } : { command, target },
    );
  }
  if (!isLabAction(command) || !options || i.subject !== null || i.sequence !== 0) fail('denied');
  const copy = i.environment;
  const archive = options.id === undefined ? undefined : archiveAt(s, a, options.id);
  if (copy) verifyControl(s, a, copy, 'env inspect');
  if (command === 'checkpoint compare') {
    if (
      !archive ||
      copy ||
      !options.other ||
      options.other === archive.id ||
      options.label !== undefined ||
      options.loss !== undefined
    )
      fail('denied');
    const other = archiveAt(s, a, options.other);
    if (other.profile !== archive.profile || other.manifest !== archive.manifest) fail('conflict');
    return Study.parse({ command, target: archive.id, other: other.id });
  }
  if (options.other !== undefined) fail('denied');
  const target = copy?.copy ?? archive?.id;
  const raw =
    command === 'env reset'
      ? { command, target, source: archive?.id ?? 'original', loss: options.loss }
      : command === 'checkpoint create'
        ? { command, target, label: options.label }
        : { command, target };
  const parsed = Study.safeParse(raw);
  if (!parsed.success || canonical(parsed.data) !== canonical(raw)) fail('denied');
  if (command === 'env reset') {
    if (
      !copy ||
      options.label !== undefined ||
      (archive && s.state.work.get(copy.copy)?.mode !== archive.mode)
    )
      fail('denied');
  } else if (command === 'checkpoint create' || command === 'env duplicate') {
    if (
      !copy ||
      archive ||
      options.loss !== undefined ||
      (command === 'env duplicate' && options.label !== undefined)
    )
      fail('denied');
  } else if (copy || !archive || options.loss !== undefined || options.label !== undefined)
    fail('denied');
  if (command === 'checkpoint remove' && archive && dependents(s.state, archive.id).length)
    fail('protected');
  return parsed.data;
}
// A held library may admit a repair only for the single authenticated
// destination that caused the hold. Never accept a browser-supplied predecessor.
function stranded(s: Session, a: Authority, copy: CopySelection, self?: string) {
  verifyControl(s, a, copy, 'env recover');
  if (pending(s.state).length || s.state.transfers.size || !witness(s, a.owner)) fail('conflict');
  const w = s.state.work.get(copy.copy)!;
  const uncertain: Scoped[] = [];
  for (const row of rows(s, a)) {
    if (row.id === self) continue;
    const status = expose(s, row);
    if (status.state === 'queued' || status.state === 'started') fail('busy');
    if (status.state !== 'uncertain') continue;
    const t = row.dispatch;
    if (
      !t.destination ||
      status.recoverable ||
      t.resolution ||
      !(
        (t.phase === 'started' && !row.result && absent(t)) ||
        (t.phase === 'settled' && row.result?.status === 'degraded')
      )
    )
      fail('conflict');
    uncertain.push(row);
  }
  if (!uncertain.length) return null;
  const head = byId(s, a, w.operation);
  const t = head.dispatch,
    dest = t.destination;
  const restoring = restoreMode(t.action);
  if (
    !dest ||
    (!restoring && !isControl(t.action)) ||
    head.command !== (restoring ? 'restore' : t.action) ||
    w.action !== (restoring ? 'restore' : t.action.slice(4)) ||
    dest.copy !== w.copy ||
    dest.mode !== w.mode ||
    dest.generation !== w.generation ||
    dest.manifest !== w.manifest ||
    dest.plan !== w.plan ||
    head.owner.epoch !== a.owner.epoch
  )
    fail('conflict');
  const chain = repairChain(s, a, head);
  if (uncertain.some((row) => !chain.has(row.id))) fail('conflict');
  return { operation: head.id, digest: head.digest, plan: dest.plan };
}
function subjectAt(s: Session, a: Authority, i: Intent) {
  if (isLabAction(i.action)) {
    if (i.action === 'db reconcile' && i.environment) {
      // Only the exact stranded ticket may be fenced while its activity is on hold.
      const w = databaseCopy(s, a, i.environment, true);
      const ticket = w.pending!;
      if (
        ticket.revision !== i.environment.revision ||
        pending(s.state).length ||
        s.state.transfers.size
      )
        fail('conflict');
      for (const row of rows(s, a)) {
        const status = expose(s, row);
        if (status.state === 'queued' || status.state === 'started') fail('busy');
        if (status.state !== 'uncertain') continue;
        const binding = row.dispatch.mutation;
        if (
          !binding ||
          binding.ticket !== ticket.id ||
          binding.copy !== w.copy ||
          binding.revision !== ticket.revision ||
          binding.generation !== w.generation ||
          (row.command === 'db edit'
            ? row.id !== ticket.id || row.digest !== ticket.digest
            : row.command !== 'db reconcile') ||
          (!row.result && !absent(row.dispatch))
        )
          fail('conflict');
      }
    } else if (!['ready', 'pinned'].includes(inspect(s, a).reason)) fail('conflict');
    labRequest(s, a, i);
    return null;
  }
  if (isControl(i.action)) {
    if (!i.environment || i.subject !== null || i.sequence !== 0) fail('conflict');
    if (i.action === 'env recover') {
      stranded(s, a, i.environment);
      return null;
    }
    if (!['ready', 'pinned'].includes(inspect(s, a).reason)) fail('conflict');
    verifyControl(s, a, i.environment, i.action);
    return null;
  }
  if (restoreMode(i.action) || i.action === 'exchange export') {
    if (
      i.subject !== null ||
      i.sequence !== 0 ||
      !['ready', 'pinned'].includes(inspect(s, a).reason)
    )
      fail('conflict');
    return null;
  }
  if (i.action === 'facts') {
    if (
      i.subject !== null ||
      i.sequence !== 0 ||
      !i.facts ||
      !['ready', 'pinned'].includes(inspect(s, a).reason)
    )
      fail('conflict');
    reviewCopy(s, a, i.facts);
    return null;
  }
  if (i.action === 'organize') {
    if (i.subject !== null || i.sequence !== 0 || !i.change) fail('denied');
    const status = inspect(s, a);
    if (status.reason !== 'ready' && status.reason !== 'pinned') fail('conflict');
    if ('attempt' in i.change) {
      const source = find(s, i.change.attempt);
      if (source.fixture || source.project !== a.owner.project || s.state.dead.has(source.id))
        fail('unavailable');
    }
    return null;
  }
  if (i.action === 'pin') {
    if (i.subject !== null || i.sequence !== 0 || inspect(s, a).reason !== 'ready')
      fail('conflict');
    return null;
  }
  if (!i.subject) fail('denied');
  const r = byId(s, a, i.subject);
  const status = expose(s, r);
  if (
    i.sequence !== status.sequence ||
    !(i.action === 'cancel' ? status.cancellable : status.recoverable)
  )
    fail('conflict');
  return {
    id: r.id,
    digest: r.digest,
    ...(r.dispatch.action === 'facts' ? { factsAction: true as const } : {}),
    ...(r.dispatch.action === 'exchange export'
      ? { exportAction: true as const, exportBinding: r.dispatch.exportBinding ?? null }
      : {}),
    ...(r.dispatch.action === 'db query' ||
    r.dispatch.action === 'db edit' ||
    r.dispatch.action === 'db reconcile'
      ? { databaseAction: r.dispatch.action }
      : {}),
    ...(isRun(r.dispatch.action) ? { runAction: r.dispatch.action } : {}),
    ...(isApplication(r.dispatch.action) ? { applicationAction: r.dispatch.action } : {}),
    ...(isLabAction(r.dispatch.action) &&
    !isRun(r.dispatch.action) &&
    !isApplication(r.dispatch.action) &&
    !r.dispatch.action.startsWith('db ')
      ? { checkpointAction: r.dispatch.action }
      : {}),
    ...(r.dispatch.destination
      ? {
          restore: {
            ...r.dispatch.destination,
            command: r.command,
          },
        }
      : {}),
    phase: r.dispatch.phase,
    sequence: r.events.length,
    disposition: disposition(s, r),
    expires: r.expires,
  };
}

function fresh(s: Session) {
  const v = s.db.prepare('SELECT head,expected FROM vault WHERE id=?').get(s.id);
  if (!v || v.head !== s.state.hash || v.expected !== sha(JSON.stringify(s.ring))) fail('conflict');
}

// The CLI omits disabled grants. Reject other runtime values before the
// selection reaches either capability projection or native plan preparation.
const optIns = [
  'history',
  'storageSummary',
  'machineSummary',
  'workingCopies',
  'editDatabase',
  'reviewDatabase',
  'reviewFacts',
  'manageCopies',
  'reviewCheckpoints',
  'reviewRuns',
  'reviewLogs',
  'reviewApplication',
  'reviewRestore',
  'organize',
] as const satisfies readonly (keyof Selection)[];
export async function openDispatch(store: Store, selection: Selection, outcome: NativeOutcome) {
  const o = { ...store },
    pick = structuredClone(selection);
  if (
    optIns.some((key) => pick[key] !== undefined && pick[key] !== true) ||
    (pick.editDatabase && !pick.reviewDatabase) ||
    (pick.reviewLogs && !pick.reviewApplication)
  )
    fail('denied');
  if (
    pick.outgoing !== undefined &&
    (pick.history !== true ||
      !Exchange.safeParse(pick.outgoing).success ||
      pick.outgoing.command !== 'exchange export' ||
      pick.outgoing.target !== pick.capture)
  )
    fail('denied');
  if (!['checkout', 'reservation'].includes(pick.project) || !Id.safeParse(pick.capture).success)
    fail('denied');
  if (
    pick.field !== undefined &&
    (!pick.reviewDatabase ||
      !pick.history ||
      !pick.workingCopies ||
      pick.outgoing ||
      pick.support ||
      !SupportDestination.safeParse(pick.field).success)
  )
    fail('denied');
  if (
    pick.support !== undefined &&
    (!pick.history || pick.outgoing || !SupportDestination.safeParse(pick.support).success)
  )
    fail('denied');
  const initial = await access(o, false, async (s) => {
    const a = authority(s, pick);
    const doc = await verifyCapture(s, find(s, pick.capture));
    if (
      doc.attempt.origin.kind !== 'local' ||
      doc.policy.project !== pick.project ||
      (await profile(doc)) !== projects[pick.project]
    )
      fail('denied');
    fresh(s);
    return a;
  });
  function current(s: Session) {
    fresh(s);
    const a = authority(s, pick);
    if (a.trust !== initial.trust) fail('revoked');
    return a;
  }
  const snapshot = <T>(project: (s: Session) => T) =>
    projectSnapshot(homePath(o.home), o.provider, project);
  // Only report local aggregate counts. A receipt cannot attest to a running
  // container, its current generation or the identity of a Docker daemon.
  function observation(s: Session, project: string) {
    let availableMiB: number | null = null;
    try {
      availableMiB = Math.floor(free(s.root) / 1048576);
    } catch {
      /* unavailable volume */
    }
    let retained = 0,
      lastRunning = 0,
      attention = 0;
    for (const work of s.state.work.values()) {
      if (work.slot || work.phase === 'removed') continue;
      const source = s.state.captures.get(work.capture);
      if (
        !source ||
        source.fixture ||
        source.project !== project ||
        source.manifest !== work.manifest ||
        s.state.dead.has(source.id) ||
        s.ring.revoked.includes(source.signer) ||
        !s.ring.public[source.signer]
      )
        continue;
      retained++;
      if (work.phase === 'running') lastRunning++;
      if (work.phase === 'attention') attention++;
    }
    return { availableMiB, retained, lastRunning, attention };
  }
  // Project counts and copy details are independent grants. Bind this view to
  // the exact launch capture, not every original that happens to match a query.
  const checkpoints =
    pick.history === true && pick.workingCopies === true && pick.reviewCheckpoints === true
      ? (revision: string, valid: () => boolean) =>
          snapshot((s) => {
            const a = current(s);
            if (!valid() || a.owner.revision !== revision) fail('conflict');
            const rows = [...s.state.snapshots.values()]
              .filter((row) => row.capture === a.owner.target)
              .sort((x, y) => y.created - x.created || x.id.localeCompare(y.id));
            const page = rows.slice(0, 20);
            const items = page.map(({ id }, index) => {
              const row = archiveAt(s, a, id);
              const parent = page.findIndex((x) => x.id === row.source.checkpoint);
              return {
                id,
                number: index + 1,
                label: row.label,
                generation: row.source.generation,
                revision: row.source.revision,
                created: row.created,
                bytes: row.bytes,
                mode: row.mode,
                replacement: !!row.build,
                parent: parent < 0 ? null : parent + 1,
                ancestor: !!row.source.checkpoint,
                dependents: dependents(s.state, id).length,
              };
            });
            if (!valid()) fail('revoked');
            return {
              items,
              more: rows.length > items.length,
              compareRows: pick.reviewDatabase === true,
            };
          })
      : undefined;
  const environments =
    pick.history === true && pick.workingCopies === true
      ? (revision: string, valid: () => boolean) =>
          snapshot((s) => {
            const scope = current(s);
            if (!valid() || scope.owner.revision !== revision) fail('conflict');
            const capture = find(s, pick.capture);
            const residuals = new Set<string>();
            const copies = [];
            for (const [key, work] of s.state.work) {
              if (
                work.phase === 'removed' ||
                work.capture !== capture.id ||
                work.manifest !== capture.manifest
              )
                continue;
              if (work.slot) {
                residuals.add(work.copy);
                continue;
              }
              if (work.copy !== key) fail('untrusted');
              copies.push({ ...work, phase: work.phase });
            }
            copies.sort((a, b) => b.lastActive - a.lastActive || a.copy.localeCompare(b.copy));
            const items = copies.slice(0, 20).map((w, index) => {
              const recovery = residuals.has(w.copy)
                ? ('residual' as const)
                : w.pending
                  ? ('pending-edit' as const)
                  : w.phase === 'attention' || !w.result || w.deleting || w.detach
                    ? ('attention' as const)
                    : ('none' as const);
              return {
                copy: w.copy,
                number: index + 1,
                mode: w.mode,
                generation: w.generation,
                revision: w.revision ?? 0,
                phase: w.phase,
                modified: w.dirty === true,
                verifiedAt: w.verifiedAt,
                verified:
                  w.phase === 'running' &&
                  w.result === 'complete' &&
                  w.verified === true &&
                  w.verifiedAt !== null &&
                  w.sealed &&
                  !w.dirty &&
                  recovery === 'none',
                diskBytes: w.diskBytes,
                lastActive: w.lastActive,
                recovery,
                replacement: !!w.build,
                editDatabase: pick.editDatabase === true && pick.reviewDatabase === true,
                lastEdit: pick.editDatabase ? editSummary(w.edits?.at(-1)) : null,
                reviewDatabase: pick.reviewDatabase === true,
                reviewFacts: pick.reviewFacts === true,
                origin: w.parent?.checkpoint
                  ? ('checkpoint' as const)
                  : w.parent
                    ? ('working-copy' as const)
                    : ('original' as const),
                fromGeneration: w.parent?.generation ?? null,
                lastAction: w.action,
                outcome: w.result,
                verification: {
                  passed: w.checks.filter((v) => v.status === 'pass').length,
                  failed: w.checks.filter((v) => v.status === 'failed').length,
                  skipped: w.checks.filter((v) => v.status === 'skipped').length,
                },
                reviewRuns: pick.reviewRuns === true,
                reviewLogs: pick.reviewLogs === true && pick.reviewApplication === true,
                reviewApplication: pick.reviewApplication === true,
                prepared:
                  pick.reviewApplication && w.mode === 'full'
                    ? candidate(s, capture.id, w.image)
                    : null,
                controls: pick.manageCopies === true ? controls(w, residuals.has(w.copy)) : [],
                idleMinutes: w.idleMinutes,
                edits: w.edits?.length ?? 0,
              };
            });
            if (!valid()) fail('revoked');
            return { checkpoints: !!checkpoints, items, more: copies.length > items.length };
          })
      : undefined;
  function check(overview = false) {
    return snapshot((s) => {
      const a = current(s);
      return {
        trust: a.trust,
        revision: a.owner.revision,
        project: pick.project,
        reason: inspect(s, a).reason,
        ...(overview === true && pick.history === true && pick.machineSummary === true
          ? { observation: observation(s, a.owner.project) }
          : {}),
      };
    });
  }
  const list = () => snapshot((s) => inspect(s, current(s), true).list);
  const read = (id: string) =>
    snapshot((s) => {
      const r = byId(s, current(s), id);
      const status = expose(s, r);
      const events = r.events.map((n) => {
        if (
          n.stream !== id ||
          n.operation !== id ||
          !(
            ['authorized', 'finished'].includes(n.stage) ||
            (r.dispatch.action === 'exchange export' &&
              (n.stage === 'encrypt' || n.stage === 'commit')) ||
            (r.dispatch.action === 'facts' && ['authentication', 'decryption'].includes(n.stage)) ||
            (isControl(r.dispatch.action) &&
              [
                'authentication',
                'decryption',
                'original-again',
                'readiness',
                'isolation',
                'read-only-state',
                'resume-db',
                'resume-app',
                'stop',
                'removal',
                'safe-stop',
              ].includes(n.stage)) ||
            (r.dispatch.action === 'db edit' && ['editing', 'witness'].includes(n.stage)) ||
            (r.dispatch.action === 'rerun' && ['browser', 'rerun'].includes(n.stage)) ||
            (r.dispatch.action === 'app preview' && n.stage === 'browser') ||
            (isLabAction(r.dispatch.action) &&
              [
                'snapshot',
                'switch',
                'retire',
                'stop',
                'removal',
                'safe-stop',
                'isolation',
                'readiness',
                'read-only-state',
              ].includes(n.stage)) ||
            ((restoreMode(r.dispatch.action) || isLabAction(r.dispatch.action)) &&
              [
                'authentication',
                'decryption',
                'archive',
                'database',
                'tools',
                'isolation-before',
                'inventory',
                'import',
                'schema',
                'facts',
                'application',
                'isolation-after',
                'smoke',
                'original-again',
              ].includes(n.stage))
          )
        )
          fail('untrusted');
        return {
          sequence: n.sequence,
          stage: n.stage as
            | 'authorized'
            | 'encrypt'
            | 'commit'
            | 'authentication'
            | 'decryption'
            | 'finished'
            | 'archive'
            | 'database'
            | 'tools'
            | 'isolation-before'
            | 'inventory'
            | 'import'
            | 'schema'
            | 'facts'
            | 'application'
            | 'isolation-after'
            | 'smoke'
            | 'original-again'
            | 'readiness'
            | 'isolation'
            | 'read-only-state'
            | 'resume-db'
            | 'resume-app'
            | 'stop'
            | 'removal'
            | 'browser'
            | 'editing'
            | 'witness'
            | 'snapshot'
            | 'switch'
            | 'retire'
            | 'safe-stop',
          elapsedMs: n.elapsedMs,
          terminal: n.terminal,
        };
      });
      return { status, events: events.filter((n) => !n.terminal || status.receipt?.id === id) };
    });
  function existing(s: Session, a: Authority, request: DispatchRequest, session: string) {
    const previous = get(s, request.operation);
    if (
      previous?.kind !== 'operation' ||
      !previous.owner ||
      !previous.dispatch ||
      previous.dispatch.scope !== a.scope ||
      previous.dispatch.actor !== a.actor ||
      !sameOwner(previous.owner, a.owner)
    )
      return;
    const item = byId(s, a, request.operation);
    if (
      item.dispatch.session !== session ||
      item.dispatch.binding !== digest(request) ||
      ['denied', 'expired'].includes(item.dispatch.phase)
    )
      fail('conflict');
    return expose(s, item);
  }
  const lookup = (request: DispatchRequest, session: string) =>
    snapshot((s) => existing(s, current(s), request, session));
  async function prepare(intent: Intent) {
    const i = structuredClone(intent);
    const mode = restoreMode(i.action);
    const control = isControl(i.action) ? i.action : undefined;
    const env = i.environment;
    const study = isLabAction(i.action) ? i.action : undefined;
    const disclosure = i.action === 'exchange export' ? pick.outgoing : undefined;
    if (
      i.action === 'exchange export' &&
      Object.keys(i).some((key) => !['session', 'sequence', 'subject', 'action'].includes(key))
    )
      fail('denied');
    if (
      i.action === 'exchange export' &&
      (!disclosure ||
        !pick.history ||
        disclosure.target !== pick.capture ||
        disclosure.command !== i.action)
    )
      fail('denied');
    if (
      !Id.safeParse(i.session).success ||
      (!control &&
        !disclosure &&
        !study &&
        ![
          'pin',
          'cancel',
          'reconcile',
          'organize',
          'facts',
          'restore-full',
          'restore-database',
        ].includes(i.action)) ||
      (i.action === 'app replace' ? !Id.safeParse(i.build).success : i.build !== undefined) ||
      (isRun(i.action) && (!pick.reviewRuns || !env || !pick.history || !pick.workingCopies)) ||
      (i.action === 'rerun' ? i.from !== 'captured' && i.from !== 'clean' : i.from !== undefined) ||
      (i.action === 'finding record' ? !i.lead : i.lead !== undefined) ||
      (i.action === 'app logs' && !pick.reviewLogs) ||
      (isApplication(i.action) &&
        (!pick.reviewApplication || !env || !pick.history || !pick.workingCopies)) ||
      (i.action === 'db query'
        ? !i.database || !pick.reviewDatabase || !env || !pick.history || !pick.workingCopies
        : i.database !== undefined) ||
      (i.action === 'db edit' ? !i.edit : i.edit !== undefined) ||
      ((i.action === 'db edit' || i.action === 'db reconcile') &&
        (!pick.editDatabase ||
          !pick.reviewDatabase ||
          !env ||
          !pick.history ||
          !pick.workingCopies)) ||
      (study && !isRun(study) && !study.startsWith('db ') && !isApplication(i.action)
        ? !i.checkpoint ||
          !pick.reviewCheckpoints ||
          !pick.history ||
          !pick.workingCopies ||
          (i.checkpoint.selection !== undefined &&
            (!i.checkpoint.selection ||
              i.action !== 'checkpoint compare' ||
              !pick.reviewDatabase)) ||
          Object.keys(i.checkpoint).some(
            (k) => !['id', 'other', 'label', 'loss', 'selection'].includes(k),
          )
        : i.checkpoint !== undefined) ||
      (control || (study && env)
        ? !env ||
          (control && pick.manageCopies !== true) ||
          pick.workingCopies !== true ||
          pick.history !== true ||
          !Id.safeParse(env.copy).success ||
          !Number.isSafeInteger(env.generation) ||
          env.generation < 1 ||
          !Number.isSafeInteger(env.revision) ||
          env.revision < 0 ||
          Object.keys(env).some((k) => !['copy', 'generation', 'revision'].includes(k))
        : env !== undefined) ||
      (mode &&
        (pick.reviewRestore !== true || pick.workingCopies !== true || pick.history !== true)) ||
      (i.action === 'facts'
        ? !i.facts ||
          !pick.history ||
          !pick.workingCopies ||
          !pick.reviewFacts ||
          !Id.safeParse(i.facts.copy).success ||
          !Number.isSafeInteger(i.facts.generation) ||
          i.facts.generation < 1 ||
          !Number.isSafeInteger(i.facts.revision) ||
          i.facts.revision < 0 ||
          Object.keys(i.facts).some((k) => !['copy', 'generation', 'revision'].includes(k))
        : i.facts !== undefined) ||
      (i.action === 'organize'
        ? !i.change || pick.history !== true || pick.organize !== true
        : i.change !== undefined)
    )
      fail('denied');
    const operation = randomUUID(),
      plan = randomUUID(),
      submission = randomUUID();
    const instant = Date.now();
    const table = pick.project === 'checkout' ? ('orders' as const) : ('inventory' as const);
    const selection = i.facts;
    const factsRead = selection
      ? ({
          command: 'db rows',
          target: selection.copy,
          query: { table, limit: 1, direction: 'asc' },
        } as const)
      : null;
    const changeRequest = study
      ? await snapshot((s) => {
          const scope = current(s);
          subjectAt(s, scope, i);
          return labRequest(s, scope, i);
        })
      : undefined;
    if (mode || control || disclosure || selection)
      await snapshot((s) => subjectAt(s, current(s), i));
    const p: Envelope | null =
      mode || control || changeRequest || disclosure
        ? await proposeChange(
            o,
            disclosure ??
              changeRequest ??
              (control && env
                ? { command: control, target: env.copy, generation: env.generation }
                : { command: 'restore', target: pick.capture, mode: mode!, idleMinutes: 0 }),
            operation,
          ).catch((error: unknown) => {
            if (error instanceof Rejection) {
              if (error.reason === 'capacity') fail('reserve');
              if (error.reason === 'busy') fail('busy');
              if (['authority', 'ownership', 'revoked', 'untrusted'].includes(error.reason))
                fail('denied');
              fail('unavailable');
            }
            throw error;
          })
        : i.action === 'pin'
          ? await proposeChange(o, { command: 'pin', target: pick.capture }, operation)
          : factsRead
            ? await proposeChange(o, structuredClone(factsRead), operation)
            : null;
    const { a, subject, change, historySeal, contrastIds, repairOf } = await snapshot((s) => {
      const a = current(s);
      if (p) {
        validate(s, p);
        // A valid signature alone does not bind a proposal to this tab's request.
        if (p.id !== operation) fail('denied');
        if (i.action === 'pin' && (p.action.command !== 'pin' || p.action.target !== pick.capture))
          fail('denied');
        if (
          disclosure &&
          (canonical(p.action) !== canonical(disclosure) ||
            p.scope !== pick.capture ||
            p.details.capture !== pick.capture ||
            p.details.recipient !== sha(disclosure.recipient) ||
            p.details.restoration !== disclosure.selection ||
            p.details.format !== 'freezeci.archive/1')
        )
          fail('denied');
        if (
          study &&
          (p.action.command !== study ||
            p.details.schema !== 'freezeci.study-plan/1' ||
            p.details.capture !== pick.capture ||
            p.details.operation !== operation ||
            p.scope !== changeRequest?.target ||
            canonical(p.action) !== canonical(labRequest(s, a, i)))
        )
          fail('denied');
        if (
          control &&
          env &&
          (p.action.command !== control ||
            p.details.capture !== pick.capture ||
            p.scope !== env.copy ||
            p.details.copy !== env.copy ||
            p.details.generation !== env.generation ||
            p.details.operation !== operation ||
            p.details.action !== control.slice(4) ||
            (p.details.mode !== 'full' && p.details.mode !== 'database-only') ||
            p.details.authority !== a.owner.revision)
        )
          fail('denied');
        if (
          mode &&
          (p.action.command !== 'restore' ||
            p.action.mode !== mode ||
            p.action.target !== pick.capture ||
            p.action.idleMinutes !== 0 ||
            p.details.copy !== p.scope ||
            p.details.generation !== 1 ||
            p.details.capture !== pick.capture ||
            p.details.operation !== operation ||
            p.details.compatible !== true ||
            p.details.mode !== mode ||
            p.details.authority !== a.owner.revision ||
            p.details.action !== 'restore' ||
            s.state.work.has(p.scope))
        )
          fail('denied');
        if (
          selection &&
          (canonical(p.action) !== canonical(factsRead) ||
            p.details.capture !== a.owner.target ||
            p.scope !== selection.copy)
        )
          fail('denied');
        if (
          canonical(a.owner) !==
          canonical(
            selection || control || study
              ? { ...stamp(p), target: a.owner.target, generation: p.epoch }
              : stamp(p),
          )
        )
          fail('denied');
      }
      const repairOf = control === 'env recover' && env ? stranded(s, a, env) : null;
      if (repairOf && !pick.reviewRestore) {
        const chain = repairChain(s, a, byId(s, a, repairOf.operation));
        for (const id of chain) if (byId(s, a, id).command === 'restore') fail('denied');
      }
      return {
        a,
        historySeal:
          (study === 'finding list' || study === 'finding record') && env
            ? runBinding(s, env)
            : null,
        contrastIds:
          study === 'finding record' &&
          env &&
          (i.lead?.review === 'supported' || i.lead?.review === 'contradicted')
            ? runNotes(s, env)
                .runs.slice(-4)
                .map((n) => n.id)
            : null,
        repairOf,
        subject: subjectAt(s, a, i),
        change: i.change ? organization(s, a).prepare(i.change) : null,
      };
    });
    if (
      subject?.exportAction &&
      (!pick.outgoing || !pick.history || subject.exportBinding !== digest(pick.outgoing))
    )
      fail('denied');
    if (subject?.factsAction && (!pick.reviewFacts || !pick.history || !pick.workingCopies))
      fail('denied');
    if (subject?.databaseAction && subject.databaseAction !== 'db query' && !pick.editDatabase)
      fail('denied');
    if (subject?.databaseAction && (!pick.reviewDatabase || !pick.workingCopies || !pick.history))
      fail('denied');
    if (subject?.runAction && (!pick.reviewRuns || !pick.history || !pick.workingCopies))
      fail('denied');
    if (subject?.applicationAction === 'app logs' && !pick.reviewLogs) fail('denied');
    if (
      subject?.applicationAction &&
      (!pick.reviewApplication || !pick.workingCopies || !pick.history)
    )
      fail('denied');
    if (
      subject?.checkpointAction &&
      (!pick.reviewCheckpoints || !pick.history || !pick.workingCopies)
    )
      fail('denied');
    if (
      subject?.restore &&
      (!(subject.restore.command === 'restore' ? pick.reviewRestore : pick.manageCopies) ||
        !pick.workingCopies ||
        !pick.history)
    )
      fail('denied');
    const expires = Math.min(
      instant + lifetime,
      p?.expires ?? Number.MAX_SAFE_INTEGER,
      i.action === 'cancel' ? subject!.expires : Number.MAX_SAFE_INTEGER,
    );
    const actor = a.actor;
    const details = {
      schema: 'freezeci.web-decision/1',
      ...a,
      actor,
      instant,
      expires,
      operation,
      plan,
      submission,
      ...(disclosure && p
        ? {
            disclosure: {
              ...p.details,
              approval:
                'One encrypted local archive for this recipient only. No delivery or automatic deletion.',
            },
          }
        : {}),
      ...(mode && p
        ? {
            restore: {
              mode,
              copy: p.scope,
              generation: 1,
              manifest: p.details.manifest,
              signer: p.details.signer,
              peakBytes: p.details.peakBytes,
              storage: p.details.storage,
              network: p.details.network,
              services: p.details.services,
              resources: p.details.resources,
              warnings: p.details.warnings,
              effect: p.details.effect,
              compensation: p.details.compensation,
              original: p.details.original,
              idleMinutes: 0,
            },
          }
        : {}),
      ...(control && env && p
        ? {
            environment: {
              ...env,
              action: control,
              ...(repairOf ? { repairOf } : {}),
              mode: p.details.mode,
              previous: p.details.previous,
              dirty: p.details.dirty === true,
              effect: p.details.effect,
              network: p.details.network,
              original: p.details.original,
              storage: p.details.storage,
              diskBytes: p.details.diskBytes,
              peakBytes: p.details.peakBytes,
              services: p.details.services,
              compensation: p.details.compensation,
              manifest: p.details.manifest,
              impact:
                control === 'env remove' || control === 'env recover'
                  ? 'May permanently discard the selected local volume and working changes.'
                  : 'Connections and in-memory changes may be lost.',
            },
          }
        : {}),
      ...(study && isRun(study) && p
        ? {
            run: {
              historySeal,
              ...(contrastIds
                ? {
                    orderedRuns: contrastIds,
                    reviewer: actor,
                    question:
                      'Does switching to the clean seed prevent this assertion failure in two captured / clean pairs? The first and last IDs delimit all four runs.',
                  }
                : {}),
              request: p.action,
              source: p.details.source,
              profile: p.details.profile,
              destination: p.details.destination,
              network: p.details.network,
              effects: p.details.effects,
              recovery: p.details.recovery,
              scope:
                study === 'rerun'
                  ? 'Pinned test and current build, headless Chromium. Only the selected seed. Edited rows excluded. Inspect cleanup separately.'
                  : study === 'finding list'
                    ? 'Disclose the last 20 local test observations and up to 20 linked findings, including local owner decisions once. No raw IDs, content or keys.'
                    : contrastIds
                      ? 'Append a local reviewer decision for this exact contrast. No general cause or independent validation is established.'
                      : 'Append only a provisional label tied to the selected observation. No confirmation or evidence change.',
            },
          }
        : {}),
      ...(study && isApplication(study) && p
        ? {
            application: {
              action: study,
              request: p.action,
              source: p.details.source,
              build: p.details.build,
              destination: p.details.destination,
              network: p.details.network,
              effects: p.details.effects,
              recovery: p.details.recovery,
              disclosure:
                study === 'app logs'
                  ? 'Verify live services and read approved tables locally. Return the last 16 recorded check names, states, durations and verification time once to this tab. No daemon output.'
                  : 'The host verifies live services and reads the approved synthetic tables. Only the operation outcome is sent back. No application document or row values.',
              impact:
                study === 'app replace'
                  ? 'Retire the previous volume after switching. In-flight work and connections are lost.'
                  : study === 'app prepare'
                    ? 'Retain a local image for a separate replacement decision.'
                    : 'Read-only inspection of this working copy.',
            },
          }
        : {}),
      ...(study === 'db query' && i.database && env
        ? {
            database: {
              ...env,
              table: i.database.table,
              fields: i.database.fields,
              filter: i.database.filter,
              order: i.database.direction,
              offset: i.database.offset,
              limit: i.database.limit,
              ...(pick.field
                ? {
                    disclosure:
                      'A single non-key field with limit 1 may be held for up to one minute for a separate terminal export decision. No export is approved by this read.',
                  }
                : {}),
              continuation: i.database.cursor ? digest(i.database.cursor) : null,
            },
          }
        : {}),
      ...((study === 'db edit' || study === 'db reconcile') && p && env
        ? {
            mutation: {
              ...env,
              action: study,
              source: p.details.source,
              edit: p.details.edit,
              pending: p.details.pending,
              effects: p.details.effects,
              window:
                study === 'db edit'
                  ? 'One use. At most 60 seconds after approval, limited by preview and native expiry. No automatic retry.'
                  : 'Recovery only. No DML replay.',
            },
          }
        : {}),
      ...(study && !isRun(study) && !study.startsWith('db ') && !isApplication(study) && p
        ? {
            checkpoint: {
              request: p.action,
              source: p.details.source,
              other: p.details.other,
              effects: p.details.effects,
              network: p.details.network,
              destination: p.details.destination,
              dependents: p.details.dependents,
              recovery: p.details.recovery,
              ...(i.checkpoint?.selection
                ? {
                    page: {
                      ...i.checkpoint.selection,
                      fields: comparisonFields(pick.project, i.checkpoint.selection),
                    },
                  }
                : {}),
              notice: i.checkpoint?.selection
                ? 'Read both approved snapshots. Send table totals and one page of up to 20 aligned record pairs, only the listed fields, once to this tab. No masked keys, export or edits.'
                : study === 'checkpoint compare'
                  ? 'Read both approved snapshots locally. Send only table counts and change totals once to the requesting tab. Never send row values or keys.'
                  : 'Only approved committed rows and application references are captured. Memory, connections and uncommitted changes are excluded.',
            },
          }
        : {}),
      recipient: disclosure
        ? 'terminal-selected-offline-recipient'
        : study === 'finding list' ||
            study === 'app logs' ||
            study === 'db query' ||
            study === 'checkpoint compare'
          ? 'requesting-paired-tab'
          : study
            ? study === 'db edit' ||
              study === 'db reconcile' ||
              study === 'env reset' ||
              study === 'app replace'
              ? 'existing-local-working-copy'
              : p?.details.destination
                ? 'new-local-working-copy'
                : 'selected-local-library'
            : control
              ? 'existing-local-working-copy'
              : mode
                ? 'new-local-working-copy'
                : selection
                  ? 'requesting-paired-tab'
                  : 'selected-local-library',
      ...(selection
        ? {
            facts: {
              ...selection,
              verification: 'verify live copy including the app when present',
              inspection: 'snapshot all approved synthetic relations locally',
              disclosure: 'one projected row to this tab only',
              table,
              limit: 1,
              fields: table === 'orders' ? ['status', 'amount_cents'] : ['sku', 'available'],
            },
          }
        : {}),
      effect: i.action,
      ...(change ? { change } : {}),
      subject,
      session: i.session,
      native: p?.digest ?? null,
      resources: [pick.capture],
    };
    const seal = digest(details);
    const request = { operation, plan, submission, reference: seal.slice(0, 12) };
    const challenge = {
      ...details,
      digest: seal,
      reference: request.reference,
      project: pick.project,
    };
    const record: Scoped = {
      kind: 'operation',
      id: operation,
      owner: a.owner,
      scope: pick.capture,
      digest: p?.digest ?? seal,
      command:
        disclosure?.command ??
        study ??
        (control
          ? control
          : mode
            ? 'restore'
            : selection
              ? 'db rows'
              : i.action === 'pin'
                ? 'pin'
                : 'operation ' + i.action),
      created: instant,
      expires,
      events: [],
      cancel: false,
      result: null,
      dispatch: {
        schema: 'freezeci.dispatch/1',
        ...((mode || control) && p
          ? {
              destination: {
                copy: p.scope,
                mode: p.details.mode === 'full' ? ('full' as const) : ('database-only' as const),
                generation: env?.generation ?? 1,
                plan: String(p.details.digest),
                manifest: String(p.details.manifest),
              },
            }
          : {}),
        ...((study === 'db edit' || study === 'db reconcile') && env && p
          ? {
              mutation: {
                copy: env.copy,
                generation: env.generation,
                revision: env.revision + Number(study === 'db edit'),
                ticket: study === 'db edit' ? operation : Id.parse(p.details.pending),
              },
            }
          : {}),
        action: i.action,
        subject: i.subject,
        plan,
        submission: sha(submission),
        binding: digest(request),
        ...(disclosure ? { exportBinding: digest(disclosure) } : {}),
        ...(repairOf ? { repairOf } : {}),
        ...(contrastIds
          ? { contrast: { version: 1 as const, orderedRuns: [...contrastIds] } }
          : {}),
        reference: request.reference,
        session: i.session,
        scope: a.scope,
        digest: seal,
        claim: selection || mode || control || study || disclosure ? null : (p?.owner ?? null),
        native:
          p && !selection && !mode && !control && !study && !disclosure
            ? String(p.details.digest)
            : null,
        process: process.pid,
        birth: birth(process.pid),
        actor,
        instant,
        phase: 'queued',
      },
    };
    function ensure(s: Session) {
      const now = current(s);
      if (now.owner.revision !== a.owner.revision || Date.now() < instant || Date.now() >= expires)
        fail('expired');
      if (p) validate(s, p);
      if (historySeal && runBinding(s, env!) !== historySeal) fail('conflict');
      if (digest(subjectAt(s, now, i)) !== digest(subject)) fail('conflict');
      if (control === 'env recover' && env && digest(stranded(s, now, env)) !== digest(repairOf))
        fail('conflict');
    }
    let used = false;
    let decision: { approved: number; monotonic: number; deadline: number } | undefined;
    async function claim(
      accept: boolean | 'expired',
      guard: () => void,
      answer?: { approved: number; monotonic: number },
    ) {
      const stamp = answer && { ...answer };
      const write = () =>
        access(o, true, async (s) =>
          transaction(s.db, () => {
            const scope = current(s);
            if (used || get(s, operation)) fail('conflict');
            const approved = accept === true;
            reserve(s, !approved || !!p || !!change, false, record, approved && !!p);
            const organizer = approved && change ? organization(s, scope) : undefined;
            if (approved && change && organizer) {
              // A different approval can commit while this tab is deciding.
              // Persist known non-effects so a lost response can be reconciled.
              if (
                organizer.list().revision !== change.revision ||
                scope.owner.revision !== a.owner.revision ||
                !['ready', 'pinned'].includes(inspect(s, scope).reason)
              ) {
                guard();
                used = true;
                settle(s, record, 'expired');
                return expose(s, record);
              }
              organizer.prepare(change);
            }
            if (approved) {
              ensure(s);
              guard();
              if (study === 'db edit') {
                const now = Date.now(),
                  tick = performance.now();
                if (
                  !stamp ||
                  !Number.isSafeInteger(stamp.approved) ||
                  stamp.approved < instant ||
                  stamp.approved > now ||
                  !Number.isFinite(stamp.monotonic) ||
                  stamp.monotonic > tick ||
                  tick - stamp.monotonic >= 60000 ||
                  Math.abs(now - stamp.approved - (tick - stamp.monotonic)) >= 1000
                )
                  fail('expired');
                const deadline = Math.min(stamp.approved + 60000, expires);
                if (now >= deadline) fail('expired');
                decision = { ...stamp, deadline };
                record.expires = deadline;
              }
            }
            used = true;
            if (!approved) {
              settle(s, record, accept === 'expired' ? 'expired' : 'denied');
            } else if (change) {
              record.dispatch.delta = organizer!.protect(change, operation);
              if (Date.now() >= expires) fail('expired');
              guard();
              settle(s, record, 'settled');
            } else if (p) put(s, record);
            else {
              const target = byId(s, scope, i.subject!);
              const repair = disposition(s, target);
              if (i.action === 'cancel') {
                if (!expose(s, target).cancellable || Date.now() >= expires) fail('expired');
                guard();
                if (subject?.phase === 'started') {
                  if (!subject.restore || target.events.at(-1)?.stage !== 'import')
                    fail('conflict');
                  // Acknowledge a signed cancellation request only. The importer
                  // owns rollback, cleanup and its independent final receipt.
                  target.cancel = true;
                  put(s, target);
                } else settle(s, target, 'cancelled');
              } else if (exportHold(s, target) && (repair === 'committed' || repair === 'absent')) {
                guard();
                // The original signed terminal error remains intact. Only the
                // separate reconciliation attests to the exact journal close.
                target.dispatch.resolution = {
                  operation,
                  state: 'export',
                  closed: s.state.settled.get(target.id)!,
                };
                put(s, target);
              } else if (
                repair === 'committed-edit' ||
                repair === 'rolled-back-edit' ||
                repair === 'restored' ||
                repair === 'removed'
              ) {
                guard();
                target.dispatch.resolution = { operation, state: repair };
                target.dispatch.phase = 'settled';
                put(s, target);
              } else if (repair === 'committed') settle(s, target, 'settled', true);
              else if (repair === 'absent') settle(s, target, 'abandoned', true);
              else fail('conflict');
              settle(s, record, 'settled');
            }
            return expose(s, record);
          }),
        );
      // The importing process holds the library gate. This branch writes
      // only the independent activity journal inside BEGIN IMMEDIATE.
      if (i.action === 'cancel' && subject?.phase === 'started' && subject.restore) return write();
      return locked(o.home, true, write);
    }
    async function start(
      guard: (ownHead?: () => string) => void,
      abort?: AbortSignal,
      deliver?: (result: ReturnType<typeof projectFacts>) => void,
      compare?: (result: ReturnType<typeof comparisonTotals>) => void,
      deliverEvents?: (result: ReturnType<typeof serviceEvents>) => void,
      deliverPage?: (result: ReturnType<typeof projectPage> & { offer?: FieldReport }) => void,
      deliverHistory?: (result: ReturnType<typeof runHistory>) => void,
    ) {
      if (!used || !p || record.dispatch.phase !== 'queued') fail('denied');
      const signal =
        (selection ||
          study === 'finding list' ||
          study === 'app logs' ||
          study === 'db query' ||
          study === 'checkpoint compare') &&
        abort
          ? abort
          : new AbortController().signal;
      const result = await perform(
        o,
        p,
        { signal, decide: async (native) => canonical(native) === canonical(p) },
        (data) =>
          disclosure
            ? outcome.success(operation, data, disclosure.command)
            : selection
              ? outcome.success(operation, data, 'db rows')
              : study
                ? outcome.success(operation, data, study)
                : mode
                  ? outcome.success(operation, data, 'restore')
                  : control
                    ? outcome.success(operation, data, control)
                    : outcome.success(operation, data),
        (error) =>
          disclosure
            ? outcome.failure(operation, error, disclosure.command)
            : selection
              ? outcome.failure(operation, error, 'db rows')
              : study
                ? outcome.failure(operation, error, study)
                : mode
                  ? outcome.failure(operation, error, 'restore')
                  : control
                    ? outcome.failure(operation, error, control)
                    : outcome.failure(operation, error),
        {
          digest: seal,
          ...(disclosure
            ? {
                beforePublication() {
                  guard();
                  if (Date.now() < instant || Date.now() >= expires) fail('expired');
                },
              }
            : {}),
          ...(i.checkpoint?.selection ? { comparison: i.checkpoint.selection } : {}),
          ...(decision ? { editDecision: { ...decision, guard } } : {}),
          start(s, item) {
            const scope = current(s);
            if (
              Date.now() < instant ||
              Date.now() >= expires ||
              (study === 'db edit' &&
                (!decision ||
                  item.expires !== decision.deadline ||
                  Date.now() >= decision.deadline)) ||
              item.dispatch?.binding !== record.dispatch.binding ||
              item.dispatch.scope !== scope.scope ||
              item.dispatch.actor !== scope.actor ||
              item.dispatch.session !== i.session ||
              (i.action === 'pin' && s.state.pins.has(pick.capture)) ||
              (mode &&
                (item.dispatch.action !== i.action ||
                  item.digest !== p.digest ||
                  s.state.work.has(p.scope)))
            )
              fail('conflict');
            if (
              disclosure &&
              (item.dispatch?.action !== disclosure.command ||
                item.command !== disclosure.command ||
                item.digest !== p.digest ||
                item.dispatch.binding !== record.dispatch.binding ||
                item.dispatch.exportBinding !== digest(disclosure) ||
                canonical(p.action) !== canonical(disclosure))
            )
              fail('denied');
            if (
              study &&
              (item.dispatch.action !== study ||
                item.command !== study ||
                item.digest !== p.digest ||
                item.dispatch.binding !== record.dispatch.binding ||
                (historySeal && runBinding(s, env!) !== historySeal) ||
                canonical(p.action) !== canonical(labRequest(s, scope, i)))
            )
              fail('denied');
            if (control && env) {
              if (
                item.dispatch.action !== control ||
                item.digest !== p.digest ||
                item.command !== control ||
                item.dispatch.binding !== record.dispatch.binding
              )
                fail('denied');
              if (
                control === 'env recover' &&
                (digest(item.dispatch.repairOf ?? null) !== digest(repairOf) ||
                  digest(stranded(s, scope, env, operation)) !== digest(repairOf))
              )
                fail('conflict');
              verifyControl(s, scope, env, control);
            }
            if (selection) {
              if (
                item.dispatch.action !== 'facts' ||
                item.command !== 'db rows' ||
                item.digest !== p.digest
              )
                fail('denied');
              reviewCopy(s, scope, selection);
            }
            reserve(s, true, true);
            guard();
          },
          effect(s) {
            const scope = current(s);
            const item = byId(s, scope, operation);
            if (
              item.dispatch.phase !== 'started' ||
              item.dispatch.digest !== seal ||
              item.result ||
              item.cancel ||
              item.dispatch.session !== i.session ||
              s.state.hash !== a.owner.revision ||
              Date.now() < instant ||
              Date.now() >= expires
            )
              fail('conflict');
            // The authenticated activity may have changed since start. Bind every
            // effect, including pins and one-row reads, to this approved request.
            if (item.dispatch.binding !== record.dispatch.binding) fail('denied');
            if (
              disclosure &&
              (item.dispatch?.action !== disclosure.command ||
                item.command !== disclosure.command ||
                item.digest !== p.digest ||
                item.dispatch.exportBinding !== digest(disclosure) ||
                canonical(p.action) !== canonical(disclosure))
            )
              fail('denied');
            if (
              study &&
              (item.dispatch.action !== study ||
                item.command !== study ||
                item.digest !== p.digest ||
                (historySeal && runBinding(s, env!) !== historySeal) ||
                canonical(p.action) !== canonical(labRequest(s, scope, i)))
            )
              fail('denied');
            if (control && env) {
              if (
                item.dispatch.action !== control ||
                item.digest !== p.digest ||
                item.command !== control
              )
                fail('denied');
              if (
                control === 'env recover' &&
                (digest(item.dispatch.repairOf ?? null) !== digest(repairOf) ||
                  digest(stranded(s, scope, env, operation)) !== digest(repairOf))
              )
                fail('conflict');
              verifyControl(s, scope, env, control);
            }
            if (selection) {
              if (
                item.command !== 'db rows' ||
                item.dispatch.action !== 'facts' ||
                item.digest !== p.digest
              )
                fail('denied');
              reviewCopy(s, scope, selection);
              guard();
            } else {
              if (
                i.action === 'pin' &&
                (item.dispatch.action !== 'pin' ||
                  item.command !== 'pin' ||
                  item.digest !== p.digest ||
                  item.scope !== pick.capture ||
                  item.dispatch.claim !== p.owner ||
                  item.dispatch.native !== String(p.details.digest))
              )
                fail('denied');
              if (
                mode &&
                (item.dispatch.action !== i.action ||
                  item.command !== 'restore' ||
                  item.digest !== p.digest ||
                  item.dispatch.actor !== scope.actor ||
                  p.action.command !== 'restore' ||
                  p.action.mode !== mode ||
                  s.state.work.has(p.scope))
              )
                fail('denied');
              reserve(s, true, true);
              if (mode || control || study || disclosure) {
                guard();
                // Only the exact, started writer may follow its own ledger
                // commits under the exclusive lock until perform returns.
                if (decision || disclosure) guard(() => s.state.hash);
              }
            }
            if (Date.now() < instant || Date.now() >= expires) fail('expired');
          },
        },
      );
      // A completed native read is not permission to disclose its output to a
      // different tab. Recheck the exact approved request and redacted receipt.
      const disclosureScope = (s: Session) => {
        const scope = current(s);
        const row = byId(s, scope, operation);
        if (
          row.dispatch.session !== i.session ||
          row.dispatch.action !== i.action ||
          row.dispatch.binding !== record.dispatch.binding ||
          row.dispatch.digest !== seal ||
          row.command !== p.action.command ||
          row.digest !== p.digest ||
          scope.owner.revision !== a.owner.revision ||
          expose(s, row).state !== 'complete' ||
          canonical(row.result?.data) !== canonical({ redacted: true })
        )
          fail('conflict');
        return scope;
      };
      if (
        (study === 'finding list' ||
          study === 'app logs' ||
          study === 'checkpoint compare' ||
          study === 'db query') &&
        result.ok &&
        result.status === 'complete' &&
        result.exit === 0 &&
        !signal.aborted
      ) {
        const totals = await snapshot((s) => {
          const scope = disclosureScope(s);
          if (canonical(labRequest(s, scope, i)) !== canonical(p.action)) fail('conflict');
          guard();
          if (study === 'finding list') {
            if (runBinding(s, env!) !== historySeal) fail('conflict');
            return runHistory(result.data, s, env!, scope);
          }
          if (study === 'app logs')
            return serviceEvents(result.data, s.state.work.get(p.scope)!, env!);
          if (study === 'db query') {
            const query = i.database!;
            const page = projectPage(result.data, p.scope, query);
            if (pick.field) {
              const fields = exportField(query, page.rows);
              if (fields) {
                const report: Omit<FieldReport, 'proof'> = {
                  command: 'exchange report',
                  kind: 'field',
                  target: pick.capture,
                  ...pick.field,
                  request: randomUUID(),
                  checkedAt: Date.now(),
                  fields,
                };
                return {
                  ...page,
                  offer: {
                    ...report,
                    proof: signature(s.ring.ledger.private, supportMessage(s, report)),
                  },
                };
              }
            }
            return page;
          }
          return comparisonTotals(
            result.data,
            p.scope,
            i.checkpoint!.other!,
            pick.project,
            i.checkpoint?.selection,
          );
        });
        guard();
        if ('runs' in totals) deliverHistory?.(totals);
        else if ('events' in totals) deliverEvents?.(totals);
        else if ('tables' in totals) compare?.(totals);
        else deliverPage?.(totals);
        return;
      }
      if (
        !selection ||
        !result.ok ||
        result.exit !== 0 ||
        result.status !== 'complete' ||
        signal.aborted
      )
        return;
      const projection = await snapshot((s) => {
        const scope = disclosureScope(s);
        reviewCopy(s, scope, selection);
        guard();
        return projectFacts(result.data, selection.copy, table);
      });
      guard();
      deliver?.(projection);
    }
    async function withdraw() {
      if (!used || !p) return;
      await locked(o.home, true, () =>
        access(o, true, async (s) =>
          transaction(s.db, () => {
            const item = byId(s, current(s), operation);
            if (
              item.dispatch.digest !== seal ||
              item.dispatch.phase !== 'queued' ||
              item.result ||
              native(s, item)
            )
              return;
            settle(s, item, 'abandoned');
          }),
        ),
      );
    }
    return {
      challenge: structuredClone(challenge),
      request: structuredClone(request),
      claim,
      start,
      withdraw,
    };
  }
  function preferences(
    revision: string,
    valid: () => boolean,
    draft?: Parameters<typeof presentation>[3],
  ) {
    return snapshot((s) => {
      const identity = current(s);
      return presentation(
        s,
        identity.actor,
        () => {
          if (!valid()) fail('revoked');
          if (current(s).owner.revision !== revision) fail('conflict');
        },
        draft,
      );
    });
  }
  const history =
    pick.history === true
      ? projectHistory(
          o,
          (s) => {
            const { owner, trust } = current(s);
            return { project: owner.project, head: owner.revision, trust };
          },
          pick.organize === true ? (s, key) => organization(s, current(s)).members(key) : undefined,
        )
      : undefined;
  // A22 is a distinct terminal opt-in. The summary spans the library, the
  // dependency projection always stays bound to the launch capture.
  function accounting<T>(
    revision: string,
    valid: () => boolean,
    read: (s: Session, a: Authority) => T,
  ) {
    return snapshot((s) => {
      if (!history || !pick.storageSummary) fail('denied');
      const a = current(s);
      if (!valid() || a.owner.revision !== revision) fail('conflict');
      const fields = read(s, a);
      if (!valid()) fail('revoked');
      return fields;
    });
  }
  function prepareSupport(
    revision: string,
    valid: () => boolean,
    selected: Record<keyof SupportReport['fields'], boolean>,
  ) {
    return snapshot((s) => {
      if (!pick.support || !history || !valid()) fail('denied');
      const a = current(s);
      if (a.owner.revision !== revision) fail('conflict');
      const { reason, list } = inspect(s, a, true);
      if (reason !== 'ready' && reason !== 'pinned') fail('conflict');
      const machine =
        pick.machineSummary && (selected.availableMiB || selected.copiesNeedingAttention)
          ? observation(s, a.owner.project)
          : undefined;
      const fields = {
        health: selected.health ? reason : null,
        operations: selected.operations
          ? {
              unknown: list.filter((r) => r.state === 'uncertain').length,
              failed: list.filter((r) => r.state === 'failed').length,
              active: list.filter((r) => r.state === 'queued' || r.state === 'started').length,
            }
          : null,
        availableMiB: selected.availableMiB ? (machine?.availableMiB ?? null) : null,
        copiesNeedingAttention: selected.copiesNeedingAttention
          ? (machine?.attention ?? null)
          : null,
      };
      if (!Object.values(fields).some((v) => v !== null) || !valid()) fail('denied');
      const report: Omit<SupportReport, 'proof'> = {
        command: 'exchange report',
        kind: 'support',
        ...pick.support,
        target: pick.capture,
        checkedAt: Date.now(),
        request: randomUUID(),
        fields,
      };
      return { ...report, proof: signature(s.ring.ledger.private, supportMessage(s, report)) };
    });
  }
  function storage(revision: string, valid: () => boolean) {
    return accounting(revision, valid, (s) => {
      let images = 0,
        databases = 0;
      const u = usage(s.root, s.state, (role, size) => {
        if (role === 'image') images += size;
        else if (role === 'database') databases += size;
      });
      return {
        images,
        databases,
        logical: u.logical,
        uniquePayload: u.uniquePayload,
        deduplicationSavings: u.deduplicationSavings,
        physical: u.physical,
        reserved: u.reserved,
        capacity: u.capacity,
        minimumFree: u.minimumFree,
        recoveryHeadroom: u.recoveryHeadroom,
        available: u.available,
        diskFree: u.diskFree,
        workingVolumesLastObserved: u.workingVolumesLastObserved,
        checkpoints: u.checkpoints,
        pinned: u.pinned,
        staged: u.staged,
        quarantined: u.quarantined,
        pendingDeletion: u.pendingDeletion,
        backup: u.backup,
        totalLibrary: u.totalLibrary,
        externalStaging: u.externalStaging,
        residualFiles: u.residualFiles,
        missingOrWrongLength: u.missingOrWrongLength,
        transferReservations: u.transferReservations,
        retentionDays: s.state.limits.days,
        warningPercent: u.warningPercent,
        criticalPercent: u.criticalPercent,
      };
    });
  }
  function dependencies(revision: string, valid: () => boolean) {
    return accounting(revision, valid, (s, a) => {
      const capture = find(s, a.owner.target);
      const detail = retention(s, capture);
      const status = inspect(s, a).reason;
      const clear = drift(s.root, s.state) === 'ok' && detail.objects.every((o) => o.present);
      const pending =
        detail.reservations.length > 0 ||
        detail.transfers.length > 0 ||
        status === 'pending' ||
        status === 'hold';
      const eligible = clear && !pending && detail.eligible;
      const type = (
        role: string,
      ): 'image' | 'database' | 'trace' | 'screenshot' | 'log' | 'other' =>
        role === 'image' ||
        role === 'database' ||
        role === 'trace' ||
        role === 'screenshot' ||
        role === 'log'
          ? role
          : ('other' as const);
      return {
        reviewAt: detail.review,
        days: capture.days,
        eligible,
        pinned: s.state.pins.has(capture.id),
        active: detail.work.length,
        modified: detail.work.filter((w) => w.dirty || w.editPending).length,
        checkpoints: detail.checkpoints.length,
        pending,
        integrity: clear ? ('observed' as const) : ('blocked' as const),
        parts: detail.objects.map((item) => ({
          role: type(item.role),
          bytes: item.bytes,
          present: item.present,
          shared: item.other.length > 0,
        })),
        estimate: eligible ? detail.reclaimable : 0,
      };
    });
  }
  function saved(revision: string, valid: () => boolean) {
    return snapshot((s) => {
      if (!history || pick.organize !== true) fail('unavailable');
      const a = current(s);
      if (!valid() || a.owner.revision !== revision) fail('conflict');
      const list = organization(s, a).list();
      if (!valid()) fail('revoked');
      return list;
    });
  }
  return {
    check,
    list,
    read,
    lookup,
    prepare,
    preferences,
    storage,
    prepareSupport,
    dependencies,
    history,
    saved,
    environments,
    checkpoints,
  };
}
