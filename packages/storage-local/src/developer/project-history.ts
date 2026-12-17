import { metadata } from './metadata.js';
import { locked } from '../database.js';
import { drift } from '../catalog.js';
import { join } from 'node:path';
import { stat } from '../files.js';
import { sizeOnDisk } from '../objects.js';
import { sha } from '../keys.js';
import { signedSummary } from '../evidence.js';
import { fail, StorageError } from '../errors.js';
import { live, type Capture } from '../model.js';
import type { Session } from '../ledger.js';
import { access, type Store } from './plans.js';
import { DiscoveryIndex, type Entry, type Terms } from './discovery.js';

type Authority = { project: string; head: string; trust: string };
export type Read = {
  session: string;
  epoch: string;
  valid: () => boolean;
  connected?: () => boolean;
  terms: Terms;
  collection?: { name: string; revision: string };
  limit: number;
  cursor: string | null;
};

// This is a presence observation only. Never equate it with payload integrity.
function present(s: Session, c: Capture) {
  return c.parts.every(
    (part) => stat(join(s.root, 'objects', part.file))?.size === sizeOnDisk(part.size),
  );
}
function observe(s: Session, captures: Capture[]) {
  return sha(
    JSON.stringify(
      captures.map((c) => [
        c.id,
        c.parts.map((part) => {
          const file = stat(join(s.root, 'objects', part.file));
          return file ? [file.dev, file.ino, file.ctimeMs, file.size] : null;
        }),
      ]),
    ),
  );
}

// No capture or comparison handle from another project may escape this read.
async function summarize(s: Session, c: Capture, allowed: Set<string>): Promise<Entry> {
  const common = {
    id: c.id,
    project: c.project,
    investigation: c.investigation,
    manifest: c.manifest,
    reviewAt: c.created + c.days * 86400000,
    pinned: s.state.pins.has(c.id),
    completeness: c.completeness,
  };
  try {
    const d = await signedSummary(s, c);
    const origin = d.attempt.origin;
    return {
      ...common,
      saved: d.components.filter((p) => p.result.state === 'saved').length,
      repository: origin.kind === 'github-actions' ? origin.repositoryId : null,
      branch: origin.branch,
      revision: origin.checkout,
      run: origin.runId,
      pullRequest: origin.kind === 'github-actions' ? origin.pullRequest : null,
      test: d.attempt.test,
      retry: d.attempt.retry,
      status: d.outcome.status,
      created: d.createdAt,
      trust: 'verified',
      availability: present(s, c) ? (c.imported?.index.selection ?? 'original') : 'unavailable',
      comparisonOf: d.comparisonOf && allowed.has(d.comparisonOf) ? d.comparisonOf : null,
    };
  } catch (error) {
    if (
      !(error instanceof StorageError) ||
      ![
        'unavailable',
        'untrusted',
        'revoked',
        'corrupt',
        'incomplete',
        'producer',
        'recipient',
        'exporter',
        'authentication',
      ].includes(error.reason)
    )
      throw error;
    return {
      ...common,
      created: new Date(c.created).toISOString(),
      saved: null,
      test: null,
      branch: null,
      revision: null,
      repository: null,
      run: null,
      pullRequest: null,
      retry: null,
      status: 'unknown',
      comparisonOf: null,
      trust: 'unverified',
      availability: 'unavailable',
    };
  }
}

// Construct this capability only when the foreground operator opted in to
// history for this exact project. No permission is inferred from a pin grant.
export function projectHistory(
  store: Store,
  resolve: (s: Session) => Authority,
  members?: (s: Session, key: NonNullable<Read['collection']>) => Set<string>,
) {
  const indexes = new Map<string, DiscoveryIndex>();
  const snapshots = new Map<string, { observed: string; at: number; identity: string }>();
  const active = new Map<string, symbol>();
  let closed = false;
  function revoke(session: string) {
    active.delete(session);
    discard(session);
  }
  function discard(session: string) {
    snapshots.delete(session);
    indexes.get(session)?.close();
    indexes.delete(session);
  }
  function close() {
    closed = true;
    for (const key of indexes.keys()) revoke(key);
  }
  async function search(input: Read) {
    const { session, epoch, valid, limit, cursor, terms } = input;
    if (closed || !valid()) {
      revoke(session);
      fail('revoked');
    }
    if (active.has(session)) fail('busy');
    const readers = new Set([...active.keys(), ...indexes.keys()]);
    if (!readers.has(session) && readers.size >= 4) fail('quota');
    const ticket = Symbol();
    active.set(session, ticket);
    function guard() {
      if (closed || !valid() || active.get(session) !== ticket) fail('revoked');
      if (input.connected && !input.connected()) fail('conflict');
    }
    try {
      const page = await locked(store.home, false, () =>
        access(store, false, async (s) => {
          guard();
          const { project, head, trust } = resolve(s);
          const identity = JSON.stringify([s.id, project, head, trust, session, epoch]);
          const before = Date.now();
          const prior = snapshots.get(session);
          let captures: Capture[] | undefined;
          const read = () =>
            (captures ??= live(s.state).filter((c) => c.project === project && !c.fixture));
          const observation =
            prior && prior.identity === identity && before >= prior.at && before - prior.at < 15000
              ? prior
              : { observed: observe(s, read()), identity, at: before };
          const scope = JSON.stringify([identity, observation.observed]);
          if (drift(s.root, s.state) !== 'ok') fail('catalog');
          let index = indexes.get(session);
          if (!index?.active(project, scope, Date.now())) {
            discard(session);
            if (cursor !== null) fail('conflict');
            const captures = read();
            const allowed = new Set(captures.map((c) => c.id));
            const rows: Entry[] = [];
            for (const c of captures) {
              guard();
              rows.push(await summarize(s, c, allowed));
            }
            guard();
            index = new DiscoveryIndex(project, scope, rows, Date.now());
            indexes.set(session, index);
          }
          snapshots.set(session, observation);
          if (input.collection && !members) fail('unavailable');
          const selected = input.collection
            ? { ...input.collection, ids: members!(s, input.collection) }
            : undefined;
          const result = index.search(project, scope, terms, limit, cursor, Date.now(), selected);
          const end = resolve(s);
          guard();
          if (
            Date.now() - observation.at >= 15000 ||
            end.project !== project ||
            end.head !== head ||
            end.trust !== trust
          )
            fail('conflict');
          const ready = index;
          return {
            ...result,
            items: result.items.map((item) => ({ ...item, ...ready.relation(item) })),
            observedAt: observation.at,
            revision: head,
          };
        }),
      );
      guard();
      return page;
    } catch (error) {
      if (active.get(session) === ticket) discard(session);
      throw error;
    } finally {
      if (active.get(session) === ticket) active.delete(session);
    }
  }
  async function inspect(input: Pick<Read, 'valid' | 'connected'>, id: string) {
    function check() {
      if (closed || !input.valid()) fail('revoked');
      if (input.connected && !input.connected()) fail('conflict');
    }
    check();
    const result = await locked(store.home, false, () =>
      access(store, false, async (s) => {
        check();
        const { project, head, trust } = resolve(s);
        const record = await metadata(s, project, id);
        const current = resolve(s);
        if (current.head !== head || current.project !== project || current.trust !== trust)
          fail('conflict');
        check();
        return { record, revision: head };
      }),
    );
    check();
    return result;
  }
  return { search, inspect, revoke, close };
}
