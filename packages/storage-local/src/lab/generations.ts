import { randomUUID } from 'node:crypto';
import type { BuildRef, Lineage, Study } from '@freezeci/contracts/v1';
import type { PageSelection } from './explorer.js';
import type { Session } from '../ledger.js';
import { checkpoint, demand, guard, progress, refuse, type Work } from '../restore/types.js';
import { freshWork } from '../restore/new.js';
import { execute, summary, verifyCurrent } from '../restore/execute.js';
import { inventory, isolated, probe, remove } from '../restore/resources.js';
import { machine, type Evidence } from '../restore/eligibility.js';
import { find, verifyCapture } from '../evidence.js';
import { commit, type Rows } from './checkpoints.js';
export type Context = {
  comparison?: PageSelection;
  s: Session;
  id: string;
  digest: string;
  expires: number;
  editDecision?: { approved: number; monotonic: number; deadline: number; guard?: () => void };
  signal: AbortSignal;
  action: Study;
  check: () => void;
};
export type Input = {
  e: Evidence;
  mode: Work['mode'];
  rows?: Rows;
  build?: BuildRef | null;
  parent: Lineage;
  dirty: boolean;
};
export function residuals(s: Session, id?: string) {
  return [...s.state.work.values()].filter(
    (w) => w.slot && w.phase !== 'removed' && (!id || w.copy === id),
  );
}
export function active(s: Session, id: string, allowPending = false) {
  const w = s.state.work.get(id);
  demand(w && !w.slot && w.phase === 'running' && w.result === 'complete', 'state');
  demand((!w.pending || allowPending) && !residuals(s, id).length, 'busy');
  return structuredClone(w);
}
export async function verifyLive(w: Work, e: Evidence) {
  demand(e.c.manifest === w.manifest && e.doc.profileDigest === w.profile, 'provenance');
  await isolated(w, w.mode === 'full');
  await verifyCurrent(w, e);
  if (w.mode === 'full') demand(await probe(w), 'health');
}
async function retire(c: Context, work: Work) {
  const w = structuredClone(work);
  demand(
    w.slot &&
      w.side &&
      c.s.state.work.get(w.slot)?.owner === w.owner &&
      c.s.state.work.get(w.copy)?.owner !== w.owner,
    'ownership',
  );
  w.operation = c.id;
  w.plan = c.digest;
  w.expiry = c.expires;
  w.action = 'remove';
  w.phase = 'removing';
  w.result = null;
  checkpoint(c.s, w, 'discard-inactive-generation');
  progress.getStore()?.('retire');
  await remove(c.s, w);
  w.verified = false;
  w.result = 'complete';
  checkpoint(c.s, w, 'discarded');
}
export async function reconcile(c: Context) {
  const list = residuals(c.s, c.action.target);
  demand(list.length, 'state');
  for (const w of list) {
    c.check();
    await retire(c, w);
  }
  return { removed: list.length, active: c.s.state.work.get(c.action.target)?.generation ?? null };
}
async function build(c: Context, source: Input, old?: Work, temporary = false) {
  const { s, id, signal } = c,
    { e } = source,
    full = source.mode === 'full';
  c.check();
  const host = await machine(true, full ? 1073741824 : 536870912);
  demand(!old || (old.machine === host && old.mode === source.mode), 'ownership');
  const copy = old?.copy ?? id,
    operation = id;
  if (!old) demand(!s.state.work.has(copy), 'collision');
  const work = freshWork(
    {
      copy,
      operation,
      generation: (old?.generation ?? 0) + 1,
      action: 'restore',
      machine: host,
      capture: e.c.id,
      manifest: e.c.manifest,
      mode: source.mode,
      digest: c.digest,
      expires: c.expires,
      idleMinutes: old?.idleMinutes ?? 30,
    },
    randomUUID(),
    e,
  );
  work.slot = randomUUID();
  work.side = temporary ? 'temporary' : 'candidate';
  work.parent = source.parent;
  work.dirty = source.dirty;
  work.revision = old ? (old.revision ?? 0) + 1 : 0;
  if (source.build) {
    demand(
      source.build.capture === work.capture && source.build.original === e.image && full,
      'image',
    );
    work.build = source.build;
    work.image = source.build.image;
  }
  const result = await execute(s, work, e, signal, performance.now(), source.rows);
  if (!result.ready)
    refuse(signal.aborted ? 'cancelled' : result.phase === 'attention' ? 'cleanup' : 'startup');
  return work;
}
export async function publish(c: Context, source: Input, old?: Work) {
  const next = await build(c, source, old);
  const slot = next.slot!;
  try {
    c.check();
    if (old) {
      await inventory(old);
      await verifyCurrent(old, source.e);
    }
    await verifyLive(next, source.e);
    progress.getStore()?.('switch');
    c.check();
    commit(c.s, { type: 'publish', slot, copy: next.copy, previous: old?.generation ?? 0 });
  } catch (error) {
    // A projection write may fail after a durable switch. Never compensate the active copy.
    const orphan = c.s.state.work.get(slot);
    if (orphan?.side === 'candidate' && orphan.owner === next.owner) await retire(c, orphan);
    throw error;
  }
  const active = c.s.state.work.get(next.copy)!;
  if (old) await retire(c, c.s.state.work.get(slot)!);
  return summary(active);
}
export async function disposable<T>(c: Context, source: Input, fn: (work: Work) => Promise<T>) {
  const work = await build(c, source, undefined, true);
  try {
    c.check();
    guard(work, c.signal);
    return await fn(work);
  } finally {
    await retire(c, work);
    await verifyCapture(c.s, find(c.s, work.capture));
  }
}
