import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Id, Notice, Response, canonical, type Envelope } from '@freezeci/contracts/v1';
import { find, verifyCapture } from '../evidence.js';
import { fail } from '../errors.js';
import { defaults, pending } from '../model.js';
import { transaction, locked } from '../database.js';
import { usage } from '../accounting.js';
import { ensureBudget } from '../mutations.js';
import { drift } from '../catalog.js';
import { sha } from '../keys.js';
import { profile, projects } from '../restore/profiles.js';
import {
  access,
  proposeChange,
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
  put,
  stamp,
  type Activity,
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
  machineSummary?: true;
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
    | 'abandoned';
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
  success: (id: string, data: LiveResult) => Response;
  failure: (id: string, error: unknown) => Response;
};
export type DispatchRequest = {
  plan: string;
  operation: string;
  submission: string;
  reference: string;
};
type Intent = {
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
function byId(s: Session, a: Authority, id: string) {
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
function disposition(s: Session, r: Scoped, consistent = () => witness(s, r.owner)) {
  const t = r.dispatch;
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
  if (
    answer &&
    (!last?.terminal ||
      last.sequence !== r.events.length ||
      last.operation !== r.id ||
      last.stream !== r.id ||
      canonical(last.result) !== canonical(answer) ||
      answer.requestId !== r.id)
  )
    fail('untrusted');
  const cancellable =
    t.action === 'pin' &&
    t.phase === 'queued' &&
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
  if (!answer) {
    const state =
      t.phase === 'denied'
        ? 'denied'
        : cancellable
          ? 'queued'
          : t.phase === 'started' && !absent(t) && Date.now() < r.expires
            ? 'started'
            : 'uncertain';
    return { ...base, state, receipt: null };
  }
  const ok = answer.ok && answer.status === 'complete' && answer.exit === 0;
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
  hold ||= pending(s.state).length > 0;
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
function reserve(s: Session, pin: boolean, existing = false, unique?: Dispatch) {
  const u = usage(s.root, s.state);
  const catalog = pin ? lstatSync(join(s.root, 'catalog.sqlite')).size : 0;
  const receipts = lstatSync(join(s.root, 'receipts.sqlite')).size;
  const { entries, outstanding } = capacity(s, unique);
  // Count the same queued pin only once. An exact repair spends its own slot.
  const extra = 1048576 * Math.max(0, outstanding + Number(pin && !existing) - Number(!pin));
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
          why: 'No native effect authorized.',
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
function subjectAt(s: Session, a: Authority, i: Intent) {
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

export async function openDispatch(store: Store, selection: Selection, outcome: NativeOutcome) {
  const o = { ...store },
    pick = { ...selection };
  if (!['checkout', 'reservation'].includes(pick.project) || !Id.safeParse(pick.capture).success)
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
        if (n.stream !== id || n.operation !== id || !['authorized', 'finished'].includes(n.stage))
          fail('untrusted');
        return {
          sequence: n.sequence,
          stage: n.stage as 'authorized' | 'finished',
          elapsedMs: n.elapsedMs,
          terminal: n.terminal,
        };
      });
      return { status, events: events.filter((n) => !n.terminal || !!status.receipt) };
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
    if (
      !Id.safeParse(i.session).success ||
      !['pin', 'cancel', 'reconcile', 'organize'].includes(i.action) ||
      (i.action === 'organize'
        ? !i.change || pick.history !== true || pick.organize !== true
        : i.change !== undefined)
    )
      fail('denied');
    const operation = randomUUID(),
      plan = randomUUID(),
      submission = randomUUID();
    const instant = Date.now();
    const p: Envelope | null =
      i.action === 'pin'
        ? await proposeChange(o, { command: 'pin', target: pick.capture }, operation)
        : null;
    const { a, subject, change } = await snapshot((s) => {
      const a = current(s);
      if (p) {
        validate(s, p);
        if (canonical(a.owner) !== canonical(stamp(p))) fail('denied');
      }
      return {
        a,
        subject: subjectAt(s, a, i),
        change: i.change ? organization(s, a).prepare(i.change) : null,
      };
    });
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
      recipient: 'selected-local-library',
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
      command: i.action === 'pin' ? 'pin' : 'operation ' + i.action,
      created: instant,
      expires,
      events: [],
      cancel: false,
      result: null,
      dispatch: {
        schema: 'freezeci.dispatch/1',
        action: i.action,
        subject: i.subject,
        plan,
        submission: sha(submission),
        binding: digest(request),
        reference: request.reference,
        session: i.session,
        scope: a.scope,
        digest: seal,
        claim: p?.owner ?? null,
        native: p ? String(p.details.digest) : null,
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
      if (digest(subjectAt(s, now, i)) !== digest(subject)) fail('conflict');
    }
    let used = false;
    async function claim(accept: boolean | 'expired', guard: () => void) {
      return locked(o.home, true, () =>
        access(o, true, async (s) =>
          transaction(s.db, () => {
            const scope = current(s);
            if (used || get(s, operation)) fail('conflict');
            const approved = accept === true;
            reserve(s, !approved || !!p || !!change, false, record.dispatch);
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
                settle(s, target, 'cancelled');
              } else if (repair === 'committed') settle(s, target, 'settled', true);
              else if (repair === 'absent') settle(s, target, 'abandoned', true);
              else fail('conflict');
              settle(s, record, 'settled');
            }
            return expose(s, record);
          }),
        ),
      );
    }
    async function start(guard: () => void) {
      if (!used || !p || record.dispatch.phase !== 'queued') fail('denied');
      const signal = new AbortController().signal;
      await perform(
        o,
        p,
        { signal, decide: async (native) => canonical(native) === canonical(p) },
        (data) => outcome.success(operation, data),
        (error) => outcome.failure(operation, error),
        {
          digest: seal,
          start(s, item) {
            const scope = current(s);
            if (
              Date.now() < instant ||
              Date.now() >= expires ||
              item.dispatch?.binding !== record.dispatch.binding ||
              item.dispatch.scope !== scope.scope ||
              item.dispatch.actor !== scope.actor ||
              item.dispatch.session !== i.session ||
              s.state.pins.has(pick.capture)
            )
              fail('conflict');
            reserve(s, true, true);
            guard();
          },
          effect(s) {
            const item = byId(s, current(s), operation);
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
            reserve(s, true, true);
            if (Date.now() < instant || Date.now() >= expires) fail('expired');
          },
        },
      );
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
  return { check, list, read, lookup, prepare, preferences, history, saved };
}
