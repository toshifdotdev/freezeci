import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { seal, sha, unseal, wrapping } from '../keys.js';
import type { Session } from '../ledger.js';
import { fail } from '../errors.js';
import { scan, type OwnerStamp } from './records.js';

type Context = { actor: string; owner: OwnerStamp };
type Change = Wire['Change'];
type View = Wire['Saved']['views'][number];

// Each authorized delta lives inside its signed terminal receipt. One SQLite
// transaction publishes the receipt and the change, including after a restart.
// Removing a view removes it from the projection, not the local audit trail.
export function organization(s: Session, a: Context) {
  const views = new Map<string, View['criteria']>();
  const collections = new Map<string, Set<string>>();
  const domain = 'freezeci.organization/1/' + a.actor + '/' + a.owner.project + '/';
  let revision = sha(domain);
  function apply(change: Change) {
    if (change.revision !== revision) fail('conflict');
    const { name, kind } = change;
    if (kind === 'save-view') {
      const { from, through } = change.criteria;
      if (
        views.has(name) ||
        (from ?? 0) > (through ?? 253402300799999) ||
        (through ?? 0) > 253402300799999
      )
        fail('conflict');
      if (views.size >= 12) fail('quota');
      views.set(name, change.criteria);
    } else if (kind === 'delete-view') {
      if (!views.delete(name)) fail('conflict');
    } else if (kind === 'delete-collection') {
      if (!collections.delete(name)) fail('conflict');
    } else if ('attempt' in change) {
      const members = collections.get(name);
      if (kind === 'add') {
        if (members?.has(change.attempt)) fail('conflict');
        if ((!members && collections.size >= 12) || members?.size === 50) fail('quota');
        collections.set(name, (members ?? new Set<string>()).add(change.attempt));
      } else {
        if (!members || !members.delete(change.attempt)) fail('conflict');
        if (!members.size) collections.delete(name);
      }
    } else fail('unsupported');
  }
  // Row order isn't authority. Reconstruct the revision chain by its
  // authenticated predecessor, rejecting forks, gaps and duplicate edges.
  const links = new Map<string, { change: Change; next: string }>();
  for (const r of scan(s)) {
    if (
      r.kind !== 'operation' ||
      r.dispatch?.action !== 'organize' ||
      !r.owner ||
      r.owner.project !== a.owner.project ||
      r.dispatch.actor !== a.actor ||
      r.dispatch.phase !== 'settled'
    )
      continue;
    if (!r.result?.ok || r.result.requestId !== r.id || !r.dispatch.delta) fail('untrusted');
    const key = wrapping(s.ring, r.owner.epoch);
    try {
      const bytes = unseal(key, Buffer.from(r.dispatch.delta, 'base64'), domain + r.id);
      try {
        const change = dto.Change.parse(JSON.parse(bytes.toString('utf8')));
        if (links.has(change.revision)) fail('untrusted');
        links.set(change.revision, { change, next: sha(domain + r.id + '/' + r.dispatch.digest) });
      } finally {
        bytes.fill(0);
      }
    } finally {
      key.fill(0);
    }
  }
  while (links.size) {
    const edge = links.get(revision);
    if (!edge) fail('untrusted');
    links.delete(revision);
    apply(edge.change);
    revision = edge.next;
  }
  return {
    list: () => ({
      revision,
      views: Array.from(views, ([name, criteria]) => ({ name, criteria })),
      collections: Array.from(collections, ([name, members]) => ({ name, size: members.size })),
    }),
    members(key: { name: string; revision: string }) {
      const found = collections.get(key.name);
      if (key.revision !== revision || !found) fail('conflict');
      return new Set(found);
    },
    prepare(input: Change) {
      const change = dto.Change.parse(input);
      apply(change);
      return change;
    },
    protect(input: Change, operation: string) {
      const key = wrapping(s.ring, a.owner.epoch);
      const bytes = Buffer.from(JSON.stringify(input));
      try {
        return seal(key, bytes, domain + operation).toString('base64');
      } finally {
        bytes.fill(0);
        key.fill(0);
      }
    },
  };
}
