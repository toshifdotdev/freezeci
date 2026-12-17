import { createHmac, randomBytes } from 'node:crypto';
import { Id, Label, Outcome, Timestamp } from '@freezeci/contracts/v1';
import { z } from 'zod';
import { fail } from '../errors.js';
import { seal, secret, sha, unseal } from '../keys.js';

// The storage projection is private to the host. Never use a native identifier,
// index key or search term as a browser navigation handle.
const numberId = z.string().regex(/^[1-9][0-9]{0,23}$/);
const dimensions = {
  repository: numberId.nullable(),
  branch: Label.nullable(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .nullable(),
  pullRequest: z.int().positive().nullable(),
  run: z.union([Id, numberId]).nullable(),
  test: Label.nullable(),
  trust: z.enum(['verified', 'unverified']),
  completeness: z.enum(['complete', 'partial', 'failed']),
  availability: z.enum(['original', 'full', 'database-only', 'unavailable']),
  pinned: z.boolean(),
  status: Outcome.shape.status,
};
export const searchTerms = z
  .strictObject(dimensions)
  .partial()
  .extend({
    term: Label.optional(),
    from: Timestamp.optional(),
    through: Timestamp.optional(),
    retention: z.enum(['pinned', 'review', 'retained']).optional(),
  })
  .refine((f) => !f.from || !f.through || f.from <= f.through);
const entry = z.strictObject({
  ...dimensions,
  id: Id,
  investigation: Id,
  project: Id,
  created: Timestamp,
  retry: z.int().nonnegative().nullable(),
  reviewAt: z.int().nonnegative(),
  saved: z.int().min(0).max(32).nullable(),
  comparisonOf: Id.nullable(),
  manifest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Entry = z.infer<typeof entry>;
export type Terms = z.infer<typeof searchTerms>;
type Order = { created: string; id: string };
type Slot = Order & { box: Buffer; tags: Set<string> };
type Mark = { key: Order; binding: string; expires: number };
function compare(a: Order, b: Order) {
  return a.created !== b.created
    ? a.created > b.created
      ? -1
      : 1
    : a.id === b.id
      ? 0
      : a.id < b.id
        ? -1
        : 1;
}
const fields = Object.keys(dimensions) as (keyof typeof dimensions)[];

// Session-local, disposable encrypted index. Rebuild under authenticated storage
// access on head change. Never install an index or its key on the filesystem.
export class DiscoveryIndex {
  readonly #key = secret();
  readonly #slots: Slot[] = [];
  readonly #positions = new Map<string, Slot>();
  readonly #children = new Map<string, Slot | null>();
  readonly #marks = new Map<string, Mark>();
  readonly #scope: string;
  readonly #created: number;
  #last: number;
  #valid = true;
  #until = Number.POSITIVE_INFINITY;

  constructor(project: string, scope: string, rows: readonly Entry[], now: number) {
    if (!Number.isSafeInteger(now) || now < 0 || !Id.safeParse(project).success || !scope)
      fail('denied');
    this.#last = now;
    this.#created = now;
    this.#scope = sha(JSON.stringify(['freezeci.discovery/1', project, scope]));
    const seen = new Set<string>();
    try {
      for (const row of rows) {
        if (row.project !== project) fail('denied');
        const item = entry.parse(row);
        if (seen.has(item.id)) fail('conflict');
        seen.add(item.id);
        const { id, created, reviewAt } = item;
        const tags = new Set(fields.map((k) => this.#tag(k, item[k])));
        tags.add(
          this.#tag('retention', item.pinned ? 'pinned' : reviewAt <= now ? 'review' : 'retained'),
        );
        if (!item.pinned && reviewAt > now) this.#until = Math.min(this.#until, reviewAt);
        const plain = Buffer.from(JSON.stringify(item));
        try {
          const box = seal(this.#key, plain, JSON.stringify([this.#scope, created, id]));
          const slot = { created, id, tags, box };
          this.#slots.push(slot);
          this.#positions.set(id, slot);
          if (item.comparisonOf)
            this.#children.set(
              item.comparisonOf,
              this.#children.has(item.comparisonOf) ? null : slot,
            );
        } finally {
          plain.fill(0);
        }
      }
      this.#slots.sort(compare);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  #tag(field: string, value: unknown) {
    return createHmac('sha256', this.#key)
      .update(JSON.stringify([field, value]))
      .digest('base64url');
  }
  #read({ created, id, box }: Slot) {
    const bytes = unseal(this.#key, box, JSON.stringify([this.#scope, created, id]));
    try {
      return entry.parse(JSON.parse(bytes.toString()));
    } finally {
      bytes.fill(0);
    }
  }
  // A shared test name or run is never enough to infer a link. Ambiguous
  // reverse links stay unknown rather than choosing an arbitrary retry.
  relation(item: Entry) {
    const unknown = { relationship: 'unknown', related: null } as const;
    if (!this.#valid || item.trust !== 'verified') return unknown;
    const slot = item.comparisonOf
      ? this.#positions.get(item.comparisonOf)
      : this.#children.get(item.id);
    if (!slot)
      return slot === null || item.retry !== 0
        ? unknown
        : ({ relationship: 'none', related: null } as const);
    const peer = this.#read(slot);
    const [original, retry] = item.comparisonOf ? [peer, item] : [item, peer];
    if (
      peer.trust !== 'verified' ||
      peer.id === item.id ||
      peer.test !== item.test ||
      original.retry !== 0 ||
      !retry.retry ||
      original.comparisonOf !== null ||
      retry.comparisonOf !== original.id
    )
      return unknown;
    return {
      relationship: 'linked',
      related: { id: peer.id, retry: peer.retry, status: peer.status },
    } as const;
  }
  active(project: string, scope: string, now: number) {
    if (now < this.#last) this.close();
    else this.#last = now;
    return (
      this.#valid &&
      Number.isSafeInteger(now) &&
      now >= this.#created &&
      now < this.#until &&
      this.#scope === sha(JSON.stringify(['freezeci.discovery/1', project, scope]))
    );
  }
  search(
    project: string,
    scope: string,
    input: Terms,
    limit: number,
    cursor: string | null,
    now: number,
    collection?: { name: string; revision: string; ids: ReadonlySet<string> },
  ) {
    if (!this.active(project, scope, now)) fail('conflict');
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail('unsupported');
    const query = searchTerms.parse(input);
    const binding = sha(
      JSON.stringify([
        this.#scope,
        query,
        limit,
        collection ? [collection.name, collection.revision] : null,
      ]),
    );
    for (const [key, mark] of this.#marks) if (mark.expires <= now) this.#marks.delete(key);
    let left = 0,
      right = this.#slots.length;
    if (cursor !== null) {
      const mark = this.#marks.get(cursor);
      if (!mark || mark.binding !== binding) fail('conflict');
      while (left < right) {
        const middle = (left + right) >>> 1;
        if (compare(this.#slots[middle]!, mark.key) <= 0) left = middle + 1;
        else right = middle;
      }
    }
    const tags = fields.filter((k) => query[k] !== undefined).map((k) => this.#tag(k, query[k]));
    if (query.retention) tags.push(this.#tag('retention', query.retention));
    const term = query.term?.toLowerCase();
    const items: Entry[] = [];
    let next: string | null = null;
    for (let i = left; i < this.#slots.length; i++) {
      const row = this.#slots[i]!;
      if (query.from && row.created < query.from) break;
      if (query.through && row.created > query.through) continue;
      if (collection && !collection.ids.has(row.id)) continue;
      if (!tags.every((t) => row.tags.has(t))) continue;
      const candidate = term ? this.#read(row) : undefined;
      if (
        term &&
        candidate &&
        ![
          candidate.test,
          candidate.run,
          candidate.repository,
          candidate.branch,
          candidate.revision,
          candidate.pullRequest,
        ].some((v) => v !== null && String(v).toLowerCase().includes(term))
      )
        continue;
      if (items.length === limit) {
        if (this.#marks.size >= 128) {
          const oldest = this.#marks.keys().next();
          if (!oldest.done) this.#marks.delete(oldest.value);
        }
        next = randomBytes(32).toString('hex');
        const { created, id } = items.at(-1)!;
        this.#marks.set(next, { binding, key: { created, id }, expires: now + 300000 });
        break;
      }
      items.push(candidate ?? this.#read(row));
    }
    return { items, next };
  }
  close() {
    this.#valid = false;
    this.#key.fill(0);
    for (const row of this.#slots) row.box.fill(0);
    this.#slots.length = 0;
    this.#marks.clear();
    this.#children.clear();
    this.#positions.clear();
  }
}
