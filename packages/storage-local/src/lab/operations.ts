import { canonical, type Study } from '@freezeci/contracts/v1';
import type { Session } from '../ledger.js';
import { find, verifyCapture } from '../evidence.js';
import { sha } from '../keys.js';
import { room } from '../accounting.js';
import { code, demand, progress, refuse, type Work } from '../restore/types.js';
import { machine, preflight, loaded } from '../restore/eligibility.js';
import { decode } from '../restore/database.js';
import { projects } from '../restore/profiles.js';
import { summary } from '../restore/execute.js';
import { commit, forget, openSnapshot, origin, retain, type Rows } from './checkpoints.js';
import {
  active,
  publish,
  reconcile,
  residuals,
  verifyLive,
  type Context,
  type Input,
} from './generations.js';
import { dependents, type Snapshot } from './state.js';
import { browse, compare, schema, snapshot } from './explorer.js';
import { editRows, editScope, reconcileEdit } from './edits.js';
import { experiment, files, prepareBuild } from './application.js';

function meta(v: Snapshot) {
  return {
    id: v.id,
    label: v.label,
    source: v.source,
    capture: v.capture,
    manifest: v.manifest,
    image: v.image,
    build: v.build?.id ?? null,
    mode: v.mode,
    created: v.created,
    bytes: v.bytes,
    omissions: v.omissions,
  };
}
export function resources(s: Session) {
  return [...s.state.work.values()]
    .filter((w) => w.phase !== 'removed')
    .map((w) => ({
      copy: w.copy,
      generation: w.generation,
      phase: w.phase,
      revision: w.revision ?? 0,
      operation: w.operation,
      role: w.side ?? 'active',
      bytes: w.diskBytes,
      ownership: w.sealed ? 'sealed' : 'unconfirmed',
      observed: w.lastActive,
      next: w.slot
        ? 'env reconcile'
        : w.pending
          ? 'db reconcile'
          : w.phase === 'attention'
            ? 'env recover'
            : 'env inspect',
    }));
}
export function snapshots(s: Session) {
  return [...s.state.snapshots.values()].map(meta).reverse();
}
function source(s: Session, a: Study) {
  const archive = a.command.startsWith('checkpoint ') && a.command !== 'checkpoint create';
  const snap = archive ? s.state.snapshots.get(a.target) : undefined;
  if (archive) demand(snap, 'state');
  const residual = a.command === 'env reconcile' ? residuals(s, a.target) : [];
  const work = archive
    ? undefined
    : a.command === 'env reconcile'
      ? residual[0]
      : active(s, a.target, a.command === 'db reconcile');
  demand(snap || work, 'state');
  const original = find(s, (snap ?? work)!.capture);
  const profile = Object.values(projects).find((p) => p.definition.projectId === original.project);
  demand(profile, 'profile');
  return { snap, work, original, profile, residual };
}
function binding(w: Work) {
  return {
    copy: w.copy,
    generation: w.generation,
    revision: w.revision ?? 0,
    manifest: w.manifest,
    mode: w.mode,
    modified: !!w.dirty,
    build: w.build?.id ?? null,
    image: w.image,
    phase: w.phase,
    role: w.side ?? 'active',
    identity: sha(canonical([w.owner, w.db, w.volumeStamp, w.sentinel])),
  };
}
function effect(a: Study) {
  switch (a.command) {
    case 'env reconcile':
      return 'Delete only the listed inactive resources after ownership checks. Preserve the active generation.';
    case 'db reconcile':
      return 'Fence any open ticket and check the recorded transaction. Never repeat the edit.';
    case 'db edit':
      return 'Authorize one temporary edit. Advance the revision before writing. Invalidate verification even on rollback.';
    case 'env reset':
      return (
        (a.loss === 'safety'
          ? 'Save a safety checkpoint first.'
          : 'Discard uncheckpointed changes permanently.') +
        ' Verify replacement before switching and removing the old generation.'
      );
    case 'app prepare':
      return 'Build the reviewed retry variant with no network during build steps. Keep the immutable local image.';
    case 'app replace':
      return 'Copy current rows into a verified generation with the selected build. Retire the previous volume.';
    case 'app preview':
      return 'Read readiness once with isolated headless Chromium. No form submissions.';
    case 'app interact':
      return 'Submit once in a temporary copy using a controlled browser click. Remove only that copy.';
    case 'rerun':
      return 'Run the pinned test in a temporary copy. Permit sample writes there and remove it after the test.';
    case 'checkpoint remove':
      return 'Permanently delete the selected unreferenced checkpoint. Keep original evidence.';
    case 'checkpoint create':
      return 'Save a consistent encrypted database snapshot and signed image and configuration references.';
    case 'checkpoint branch':
    case 'checkpoint restore':
    case 'env duplicate':
      return 'Create a separate persistent working volume. The parent remains unchanged.';
    case 'finding record':
      return 'Append the reviewed finding to local history. No original evidence changes.';
    default:
      return 'Read only the specified scope. Retain a sanitized operation receipt.';
  }
}
export function reviewStudy(s: Session, a: Study, id: string) {
  const { snap, work, original, profile, residual } = source(s, a);
  const second =
    a.command === 'env compare' && a.other !== 'original' ? binding(active(s, a.other)) : null;
  const checkpointId =
    a.command === 'env reset' && a.source !== 'original'
      ? a.source
      : a.command === 'checkpoint compare'
        ? a.other
        : null;
  const other = checkpointId ? s.state.snapshots.get(checkpointId) : null;
  if (checkpointId) demand(other, 'state');
  if (a.command === 'env reset' && other)
    demand(work?.capture === other.capture && work?.mode === other.mode, 'profile');
  if (a.command === 'db reconcile') demand(work?.pending, 'state');
  const build = a.command === 'app replace' ? s.state.builds.get(a.build) : undefined;
  if (a.command === 'app replace')
    demand(build && build.capture === original.id && build.image !== work?.image, 'image');
  if (a.command.startsWith('app ') || a.command === 'rerun') demand(work?.mode === 'full', 'mode');
  if ('browser' in a) demand(a.browser === 'chromium', 'unsupported');
  const create = [
    'app replace',
    'app interact',
    'rerun',
    'env reset',
    'checkpoint branch',
    'checkpoint restore',
    'env duplicate',
  ].includes(a.command);
  return {
    project: original.project,
    details: {
      schema: 'freezeci.study-plan/1',
      operation: id,
      source: work ? binding(work) : meta(snap!),
      capture: original.id,
      profile: profile.selector,
      second,
      other: other ? meta(other) : null,
      effects: effect(a),
      destination: create
        ? {
            copy: a.command === 'env reset' || a.command === 'app replace' ? a.target : id,
            generation:
              a.command === 'env reset' || a.command === 'app replace' ? work!.generation + 1 : 1,
            peakBytes: (snap ?? work)?.mode === 'full' ? 1073741824 : 536870912,
          }
        : null,
      edit: a.command === 'db edit' ? editScope(profile, a.edit) : null,
      pending: work?.pending?.id ?? null,
      build: build ?? null,
      dependents: snap ? dependents(s.state, snap.id) : [],
      inactive: residual.map(binding),
      network: 'private loopback only',
      authorization: 'single owner decision',
      recovery: 'Inspect operation history before any new change.',
    },
  };
}
function material(e: Input['e'], v: Snapshot, rows: Rows): Input {
  demand(
    v.capture === e.c.id &&
      v.profile === e.doc.profileDigest &&
      v.manifest === e.c.manifest &&
      v.image === (v.build?.image ?? e.image),
    'provenance',
  );
  return {
    e,
    mode: v.mode,
    build: v.build,
    parent: { ...v.source, checkpoint: v.id },
    dirty: true,
    rows,
  };
}
async function dispatch(c: Context): Promise<Record<string, unknown>> {
  const { s, id, action: a } = c;
  const { snap, work, original } = source(s, a);
  c.check();
  demand(s.state.seq + 120 < 20000, 'history');
  if (a.command === 'checkpoint remove') {
    forget(s, a.target);
    return { removed: a.target };
  }
  if (a.command !== 'env reconcile') room(s.root, s.state, 0);
  if (a.command === 'env reconcile') return reconcile(c);
  const mode = (snap ?? work)!.mode;
  demand((snap ?? work)!.machine === (await machine()), 'ownership');
  const e = await preflight(s, original.id, mode, 0);
  c.check();
  if (snap) {
    const { rows } = openSnapshot(s, snap.id);
    switch (a.command) {
      case 'checkpoint verify':
      case 'checkpoint show':
        return {
          ...meta(snap),
          verified: true,
          application:
            snap.mode === 'database-only'
              ? 'omitted'
              : snap.build
                ? (await loaded(snap.build))
                  ? 'prepared'
                  : 'missing-replacement'
                : 'authenticated-archive',
          dependents: dependents(s.state, snap.id),
        };

      case 'checkpoint branch':
      case 'checkpoint restore':
        return publish(c, material(e, snap, rows));
      case 'checkpoint compare': {
        const right = openSnapshot(s, a.other);
        await verifyCapture(s, find(s, right.snapshot.capture));
        const aligned =
          snap.profile === right.snapshot.profile && snap.manifest === right.snapshot.manifest;
        return {
          left: meta(snap),
          right: meta(right.snapshot),
          alignment: aligned
            ? 'stable-keys'
            : 'Independent snapshots. No shared capture and schema.',
          tables: aligned ? compare(e.approved, rows, right.rows, c.comparison) : null,
        };
      }
      default:
        refuse('mode');
    }
  }
  const w = work!;
  if (a.command === 'db reconcile') return reconcileEdit(c, w, e.approved);
  await verifyLive(w, e);
  c.check();
  const rows = await snapshot(w, e.approved);
  c.check();
  const current: Input = {
    e,
    mode,
    rows,
    parent: origin(w, id),
    dirty: !!w.dirty,
    build: w.build ?? null,
  };
  switch (a.command) {
    case 'env duplicate':
      return publish(c, current);
    case 'checkpoint create':
      return { ...meta(retain(s, w, rows, a.label, id, c.check)), verified: true };
    case 'env reset': {
      const cp = a.source === 'original' ? null : openSnapshot(s, a.source);
      const input = cp
        ? material(e, cp.snapshot, cp.rows)
        : { e, mode, dirty: false, parent: origin(w, id, null) };
      const safety =
        a.loss === 'safety' ? retain(s, w, rows, 'before-reset', id, c.check).id : null;
      return { ...(await publish(c, input, w)), safety };
    }
    case 'env compare': {
      progress.getStore()?.('comparison');
      if (a.other === 'original')
        return {
          left: binding(w),
          right: { capture: w.capture, at: original.created },
          tables: compare(e.approved, rows, await decode(w, e)),
        };
      const peer = active(s, a.other);
      if (peer.capture !== w.capture) {
        await verifyCapture(s, find(s, peer.capture));
        return {
          left: binding(w),
          right: binding(peer),
          alignment: 'Independent captures. No guaranteed shared keys.',
        };
      }
      await verifyLive(peer, e);
      return {
        left: binding(w),
        right: binding(peer),
        tables: compare(e.approved, rows, await snapshot(peer, e.approved)),
      };
    }
    case 'db schema':
      return schema(e.approved);
    case 'db rows':
    case 'db query':
      return browse(s, w, e.approved, rows, a.query);
    case 'db edit':
      return editRows(c, w, e.approved, rows, a.edit);
    case 'db history':
      return { edits: w.edits ?? [], pending: w.pending?.id ?? null };
    case 'app inspect':
      return {
        image: w.image,
        original: e.image,
        replacement: w.build ?? null,
        checks: w.checks,
        isolated: true,
      };
    case 'app files':
      return files(w, e);
    case 'app logs':
      return {
        daemon: 'disabled',
        events: w.checks.slice(-16),
        observed: w.verifiedAt,
        scope: 'sanitized service checks',
      };
    case 'trace status':
      return { status: 'excluded', reason: 'No approved trace viewer for these profiles.' };
    case 'app prepare':
      return prepareBuild(c, e);
    case 'app replace':
      return publish(c, { ...current, build: s.state.builds.get(a.build)!, dirty: true }, w);
    case 'app preview':
    case 'app interact':
    case 'rerun':
      return experiment(c, w, e, rows);
    case 'rerun compare': {
      const note = s.state.notes.get(a.run);
      demand(
        note?.kind === 'experiment' && note.copy === w.copy && note.fields.view === 'test',
        'state',
      );
      return {
        observed: note.fields,
        baseline: e.doc.outcome,
        original: w.capture,
        at: note.at,
        generation: note.generation,
        revision: note.revision,
      };
    }
    case 'finding record': {
      const r = s.state.notes.get(a.experiment);
      demand(r?.kind === 'experiment' && r.copy === w.copy, 'state');
      if (a.counterevidence) {
        const peer = s.state.notes.get(a.counterevidence);
        demand(
          a.counterevidence !== a.experiment && peer?.kind === 'experiment' && peer.copy === w.copy,
          'state',
        );
      }
      const note = {
        kind: 'finding' as const,
        id,
        copy: w.copy,
        generation: w.generation,
        revision: w.revision ?? 0,
        capture: w.capture,
        at: Date.now(),
        fields: { ...a },
      };
      commit(s, { type: 'note', note });
      return note;
    }
    case 'finding list':
      return {
        findings: [...s.state.notes.values()]
          .filter((n) => n.kind === 'finding' && n.copy === w.copy)
          .slice(-50),
      };
    default:
      refuse('unsupported');
  }
}
export type StudyReceipt = {
  schema: 'freezeci.study/1';
  target: string;
  payload: Record<string, unknown>;
  issue: string | null;
};
export async function investigate(c: Context): Promise<StudyReceipt> {
  const { s, action: a } = c;
  let payload: Record<string, unknown> = {},
    issue: string | null = null;
  try {
    payload = await dispatch(c);
    const run = a.command === 'rerun';
    if (a.command === 'app interact' && payload.classification !== 'passed')
      issue = payload.classification === 'interrupted' ? 'cancelled' : 'smoke';
    if (run && payload.classification === 'unable-to-run') issue = 'provenance';
    if (run && payload.classification === 'interrupted') issue = 'cancelled';
    if (
      !run &&
      ![
        'env reset',
        'app replace',
        'env duplicate',
        'checkpoint restore',
        'checkpoint branch',
        'checkpoint create',
        'checkpoint remove',
        'db edit',
        'db reconcile',
        'env reconcile',
        'finding record',
        'app prepare',
      ].includes(a.command)
    )
      c.check();
  } catch (error) {
    issue = c.signal.aborted ? 'cancelled' : code(error);
    const current = s.state.work.get(c.id) ?? s.state.work.get(a.target);
    const pending = residuals(s).filter((r) => r.copy === a.target || r.copy === c.id);
    if (current?.operation === c.id || pending.length || current?.pending) {
      issue = 'receipt-recovery';
      payload = {
        active: current ? summary(current) : null,
        residuals: pending.map(binding),
        recovery: current?.pending ? 'db reconcile' : 'env reconcile',
      };
    }
    if (a.command === 'env reset' && s.state.snapshots.has(c.id))
      payload = { ...payload, safety: c.id };
    const observation = s.state.notes.get(c.id);
    if (observation?.kind === 'experiment')
      payload = { ...observation.fields, ...payload, retained: pending.length > 0 };
    if (a.command === 'rerun' && !payload.classification)
      payload = { ...payload, classification: c.signal.aborted ? 'interrupted' : 'unable-to-run' };
  }
  return { schema: 'freezeci.study/1', target: a.target, payload, issue };
}
