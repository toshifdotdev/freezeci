import type { BuildRef, Lineage } from '@freezeci/contracts/v1';
import type { Work } from '../restore/model.js';
type State = ReturnType<typeof studyState> & {
  work: Map<string, Work>;
  dead: Set<string>;
  captures: ReadonlyMap<string, unknown>;
};
import { fail } from '../errors.js';
export type Snapshot = {
  schema: 'freezeci.checkpoint/1';
  id: string;
  label: string;
  library: string;
  source: Lineage;
  capture: string;
  manifest: string;
  machine: string;
  image: string;
  build: BuildRef | null;
  mode: 'full' | 'database-only';
  profile: string;
  facts: string;
  configuration: string;
  created: number;
  bytes: number;
  digest: string;
  epoch: number;
  seal: string;
  omissions: string[];
};
export type Note = {
  id: string;
  copy: string;
  generation: number;
  revision: number;
  capture: string;
  at: number;
  kind: 'finding' | 'experiment' | 'mutation';
  fields: Record<string, unknown>;
};
export type StudyEvent =
  | { type: 'publish'; slot: string; copy: string; previous: number }
  | { type: 'retain'; snapshot: Snapshot }
  | { type: 'forget'; id: string }
  | { type: 'build'; build: BuildRef }
  | { type: 'note'; note: Note };
export function studyState() {
  return {
    snapshots: new Map<string, Snapshot>(),
    builds: new Map<string, BuildRef>(),
    notes: new Map<string, Note>(),
  };
}
export function dependents(s: State, id: string) {
  return [
    ...[...s.work.values()]
      .filter((w) => w.phase !== 'removed' && w.parent?.checkpoint === id)
      .map((w) => w.copy),
    ...[...s.snapshots.values()].filter((v) => v.source.checkpoint === id).map((v) => v.id),
  ];
}
// A signed ledger row commits both sides of the switch. Before it the candidate
// is invisible. Afterwards only the previous physical generation is disposable.
export function reduceStudy(s: State, e: StudyEvent, checking: boolean) {
  switch (e.type) {
    case 'publish': {
      const next = s.work.get(e.slot),
        old = s.work.get(e.copy);
      if (
        !next ||
        next.slot !== e.slot ||
        next.side !== 'candidate' ||
        next.copy !== e.copy ||
        next.result !== 'complete' ||
        !next.verified ||
        next.phase !== 'running' ||
        (old?.generation ?? 0) !== e.previous ||
        next.generation !== e.previous + 1 ||
        (old &&
          (old.phase === 'removed' ||
            old.capture !== next.capture ||
            old.machine !== next.machine ||
            old.owner === next.owner ||
            old.pending))
      )
        fail('conflict');
      if (!checking) {
        const active = { ...next };
        delete active.slot;
        delete active.side;
        s.work.set(e.copy, active);
        if (old) s.work.set(e.slot, { ...old, slot: e.slot, side: 'retired' });
        else s.work.delete(e.slot);
      }
      return;
    }
    case 'retain': {
      const v = e.snapshot;
      if (
        s.snapshots.has(v.id) ||
        !s.captures.has(v.capture) ||
        s.dead.has(v.capture) ||
        (v.source.checkpoint && !s.snapshots.has(v.source.checkpoint))
      )
        fail('conflict');
      if (!checking) s.snapshots.set(v.id, v);
      return;
    }
    case 'forget':
      if (!s.snapshots.has(e.id) || dependents(s, e.id).length) fail('pinned');
      if (!checking) s.snapshots.delete(e.id);
      return;
    case 'build':
      if (s.builds.has(e.build.id)) fail('conflict');
      if (!checking) s.builds.set(e.build.id, e.build);
      return;
    case 'note':
      if (s.notes.has(e.note.id)) fail('conflict');
      if (!checking) s.notes.set(e.note.id, e.note);
      return;
  }
}
