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

export type ContrastLink = { version: 1; orderedRuns: readonly string[] };
export function matchesContrast(link: ContrastLink | undefined, notes: readonly Note[]) {
  return (
    !!link &&
    link.version === 1 &&
    Array.isArray(link.orderedRuns) &&
    link.orderedRuns.length === 4 &&
    notes.length === 4 &&
    notes.every((note, i) => note.id === link.orderedRuns[i])
  );
}

// A narrow, versioned contrast. Neither the browser nor a similarity label
// supplies the observations. The caller additionally verifies all receipts.
export function seedContrast(notes: readonly Note[], manifest: string) {
  const first = notes[0];
  if (!first || notes.length !== 4 || new Set(notes.map((n) => n.id)).size !== 4) return null;
  const anchor = first.fields;
  const stable = ['profile', 'source', 'browser', 'build'] as const;
  const captured = anchor.seed,
    clean = notes[1]?.fields.seed;
  if (
    !manifest ||
    !captured ||
    !clean ||
    captured === clean ||
    typeof captured !== 'string' ||
    typeof clean !== 'string' ||
    typeof anchor.appChanged !== 'boolean' ||
    stable.some((k) => typeof anchor[k] !== 'string' || !anchor[k])
  )
    return null;
  const test = (anchor.signature as Record<string, unknown> | null)?.test;
  if (typeof test !== 'string' || !test) return null;
  let passed: boolean | undefined;
  for (const [i, n] of notes.entries()) {
    const f = n.fields,
      exit = f.exit as Record<string, unknown> | null,
      sig = f.signature as Record<string, unknown> | null;
    const baseline = i % 2 === 0;
    if (
      n.kind !== 'experiment' ||
      n.copy !== first.copy ||
      n.capture !== first.capture ||
      n.generation !== first.generation ||
      n.revision !== first.revision ||
      f.owner !== n.id ||
      f.initialEvidence !== manifest ||
      f.view !== 'test' ||
      f.isolated !== true ||
      f.mutableRevision !== n.revision ||
      f.sourceDirty !== false ||
      f.appChanged !== anchor.appChanged ||
      f.startedFrom !== (baseline ? 'captured' : 'clean') ||
      f.seed !== (baseline ? captured : clean) ||
      stable.some((k) => f[k] !== anchor[k]) ||
      exit?.kind !== 'exit' ||
      sig?.version !== 1 ||
      sig.test !== test ||
      sig.baseline !== 'main-text'
    )
      return null;
    const match =
      f.classification === 'matching-failure' &&
      f.status === 'failed' &&
      sig.observed === sig.baseline &&
      exit.code === 1;
    const pass = f.classification === 'passed' && f.status === 'passed' && exit.code === 0;
    if (baseline ? !match : !match && !pass) return null;
    if (!baseline) {
      if (passed !== undefined && passed !== pass) return null;
      passed = pass;
    }
  }
  return passed ? ('supported' as const) : ('contradicted' as const);
}
