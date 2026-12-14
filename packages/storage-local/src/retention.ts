import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { sha } from './keys.js';
import { stat } from './files.js';
import { sizeOnDisk } from './objects.js';
import { live, pending, type Capture } from './model.js';
import { fail } from './errors.js';
import type { Session } from './ledger.js';

export function custody(root: string, file: string) {
  const path = join(root, 'objects', file);
  if (!stat(path)) fail('incomplete');
  const st = lstatSync(path, { bigint: true });
  return sha([st.dev, st.ino, st.birthtimeNs, st.ctimeNs, st.size].join('/'));
}
export function retention(s: Session, c: Capture) {
  const state = s.state;
  const work = [...state.work.values()]
    .filter((w) => w.capture === c.id && w.phase !== 'removed')
    .map((w) => ({
      copy: w.copy,
      generation: w.generation,
      owner: w.owner,
      phase: w.phase,
      side: w.side ?? 'current',
      dirty: !!w.dirty,
      parent: w.parent?.checkpoint ?? null,
      editPending: !!w.pending,
      volumeBytesLastObserved: w.diskBytes,
    }));
  const checkpoints = [...state.snapshots.values()]
    .filter((v) => v.capture === c.id)
    .map((v) => ({
      id: v.id,
      bytes: v.bytes,
      source: v.source.copy,
      parent: v.source.checkpoint ?? null,
    }));
  const transfers = [...state.transfers.keys()];
  const reservations = pending(state).map((o) => o.nonce);
  const refs = live(state).filter((q) => q.id !== c.id);
  const objects = c.parts.map((p) => {
    const other = refs.filter((q) => q.parts.some((x) => x.file === p.file)).map((q) => q.id);
    const bytes = sizeOnDisk(p.size);
    const present = stat(join(s.root, 'objects', p.file))?.size === bytes;
    return {
      role: p.role,
      component: p.component,
      bytes,
      other,
      present,
      reclaimable: present && !other.length ? bytes : 0,
    };
  });
  const reasons: string[] = [];
  if (state.pins.has(c.id)) reasons.push('pinned');
  if (work.length) reasons.push('working-copy');
  if (work.some((w) => w.dirty || w.editPending)) reasons.push('modified-or-pending');
  if (checkpoints.length) reasons.push('checkpoint');
  if (transfers.length || reservations.length) reasons.push('operation');
  if (objects.some((p) => !p.present)) reasons.push('missing-or-wrong-length');
  const review = c.created + c.days * 86400000;
  const expired = Date.now() >= review;
  return {
    capture: c.id,
    investigation: c.investigation,
    owner: s.principal,
    review,
    expired,
    eligible: expired && !reasons.length,
    protected: reasons,
    work,
    checkpoints,
    reservations,
    transfers,
    imported: c.imported?.receipt ?? null,
    objects,
    logical: c.parts.reduce((n, p) => n + p.size, 0),
    reclaimable: reasons.some((reason) => reason !== 'missing-or-wrong-length')
      ? 0
      : objects.reduce((n, x) => n + x.reclaimable, 0),
  };
}
