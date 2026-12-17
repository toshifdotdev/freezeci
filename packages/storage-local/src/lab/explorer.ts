import { type Browse, canonical } from '@freezeci/contracts/v1';
import type { Session } from '../ledger.js';
import { sha, authenticated, signature } from '../keys.js';
import type { Profile } from '../restore/profiles.js';
import { demand, refuse, type Work } from '../restore/types.js';
import { query } from '../capture/postgres.js';
import { hashRows, type Rows } from './checkpoints.js';
import { fail } from '../errors.js';
const hidden = new Set(['marker', 'event_id', 'reference', 'ref']);
const stable: Record<string, string[]> = {
  orders: ['marker'],
  payments: ['marker', 'event_id'],
  deliveries: ['marker', 'delivery'],
  inventory: ['sku'],
  reservations: ['reference'],
  adjustments: ['entry'],
};
export function schema(p: Profile) {
  const sales = p.definition.schema === 'sales';
  return {
    name: p.definition.schema,
    tables: Object.entries(p.columns).map(([table, columns]) => ({
      table,
      key: stable[table]!,
      primary: p.pk.includes(table),
      columns: columns.split(', ').map((field) => ({
        field,
        masked: hidden.has(field),
        type: ['marker', 'reference', 'ref', 'event_id', 'status'].includes(field)
          ? 'text'
          : 'integer',
      })),
    })),
    relationships: sales
      ? ['payments.marker -> orders.marker', 'deliveries.marker -> orders.marker']
      : ['reservations.sku -> inventory.sku', 'adjustments.ref -> reservations.reference'],
  };
}
// One bounded, read-only PostgreSQL snapshot across all four approved relations.
// Use profile constants for identifiers. Compare user filters only after masking.
export async function snapshot(w: Work, p: Profile) {
  const entries = Object.entries({ ...p.columns, consistency_probe: 'id' });
  const projections = entries.map(
    ([table, columns]) =>
      "(select coalesce(json_agg(row_to_json(r)), '[]') from (select " +
      columns +
      ' from ' +
      p.definition.schema +
      '.' +
      table +
      ' limit 102) r)',
  );
  const output = await query(
    w.db,
    'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL statement_timeout=3000;select json_build_array(' +
      projections.join(',') +
      ');COMMIT',
    'sample_reader',
  );
  const values: unknown = JSON.parse(output);
  demand(Array.isArray(values) && values.length === entries.length, 'facts');
  const rows: Rows = new Map();
  for (const [i, [table, columns]] of entries.entries()) {
    const list: unknown = values[i];
    demand(Array.isArray(list) && list.length <= 101, 'facts');
    rows.set(
      table,
      list
        .map((row) =>
          columns
            .split(', ')
            .map((field) => {
              const item: unknown = row[field];
              demand(
                (typeof item === 'string' || Number.isSafeInteger(item)) &&
                  /^[a-z0-9_-]{1,64}$/.test(String(item)),
                'facts',
              );
              return String(item);
            })
            .join('\t'),
        )
        .sort(),
    );
  }
  demand(hashRows(rows) === w.facts, 'facts');
  return rows;
}
type RecordRow = Record<string, string>;
function records(p: Profile, rows: Rows, table: string) {
  const def = schema(p).tables.find((t) => t.table === table);
  if (!def) refuse('profile');
  const result = new Map<string, RecordRow>();
  for (const row of rows.get(table) ?? []) {
    const parts = row.split('\t'),
      data: RecordRow = {};
    const raw: RecordRow = {};
    for (const [i, { field, masked }] of def.columns.entries()) {
      raw[field] = parts[i]!;
      data[field] = masked ? '[masked]' : parts[i]!;
    }
    const key = sha(canonical(def.key.map((k) => raw[k])));
    demand(!result.has(key), 'facts');
    result.set(key, data);
  }
  return result;
}
export function browse(s: Session, w: Work, p: Profile, rows: Rows, q: Browse) {
  const { cursor, ...opts } = q,
    def = schema(p).tables.find((t) => t.table === q.table);
  demand(
    def && (!q.filter || def.columns.some((f) => f.field === q.filter!.field && !f.masked)),
    'permissions',
  );
  const scope = sha(
    canonical({
      opts,
      copy: w.copy,
      generation: w.generation,
      revision: w.revision ?? 0,
      digest: w.facts,
      owner: s.principal,
      library: s.id,
    }),
  );
  const sign = (key: string, time: number) =>
    Buffer.from(['freezeci.rows/1', scope, key, time].join('/'));
  let after = '';
  if (cursor) {
    const [key, until, proof, ...rest] = cursor.split('.');
    if (
      rest.length ||
      !key ||
      !until ||
      !proof ||
      !/^\d{13}$/.test(until) ||
      !authenticated(s.ring.ledger.pub, sign(key, Number(until)), proof) ||
      Number(until) <= Date.now()
    )
      fail('conflict');
    after = key;
  }
  const data = [...records(p, rows, q.table)]
    .filter(([, item]) => !q.filter || item[q.filter.field] === q.filter.equals)
    .sort(([a], [b]) => a.localeCompare(b));
  if (q.direction === 'desc') data.reverse();
  const at = after ? data.findIndex(([k]) => k === after) + 1 : 0;
  demand(!after || at > 0, 'stale');
  const items = data
    .slice(at, at + q.limit)
    .map(([key, values]) => ({ record: key.slice(0, 16), values }));
  const end = at + items.length,
    token = data[end - 1]?.[0],
    expires = Date.now() + 300000;
  const next =
    token && end < data.length
      ? [token, expires, signature(s.ring.ledger.private, sign(token, expires))].join('.')
      : null;
  return {
    table: q.table,
    sort: 'stable-key-' + q.direction,
    items,
    total: data.length,
    next,
    asOf: Date.now(),
  };
}
export type PageSelection = { table: string; page: number; changesOnly: boolean };
export function compare(p: Profile, a: Rows, b: Rows, selection?: PageSelection) {
  return schema(p).tables.map(({ table }) => {
    const left = records(p, a, table),
      right = records(p, b, table);
    const keys = new Set([...left.keys(), ...right.keys()]);
    const differences = [...keys].flatMap((key) => {
      const before = left.get(key) ?? null,
        after = right.get(key) ?? null;
      return canonical(before) === canonical(after)
        ? []
        : [{ record: key.slice(0, 16), before, after }];
    });
    // Keys never leave this function on the paired projection. Pagination is
    // over the verified union, after alignment and optional change filtering.
    function project() {
      if (!selection || selection.table !== table) return {};
      const ordered = [...keys]
        .sort()
        .filter(
          (key) =>
            !selection.changesOnly ||
            canonical(left.get(key) ?? null) !== canonical(right.get(key) ?? null),
        );
      const offset = (selection.page - 1) * 20;
      demand(
        Number.isInteger(selection.page) &&
          offset >= 0 &&
          offset <= 200 &&
          (!offset || offset < ordered.length),
        'stale',
      );
      return {
        page: {
          total: ordered.length,
          rows: ordered.slice(offset, offset + 20).map((key) => ({
            before: left.get(key) ?? null,
            after: right.get(key) ?? null,
          })),
        },
      };
    }
    // Aggregate the full aligned set before bounding row detail.
    return {
      table,
      left: left.size,
      right: right.size,
      added: differences.filter((d) => d.before === null).length,
      removed: differences.filter((d) => d.after === null).length,
      modified: differences.filter((d) => d.before !== null && d.after !== null).length,
      ...project(),
      changes: differences.slice(0, 20),
      limit: 20,
    };
  });
}
