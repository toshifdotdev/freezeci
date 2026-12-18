import type { Wire } from '@freezeci/contracts/descriptor';
type Query = Wire['DatabaseQuery'];
type Table = Query['table'];
type Field = Query['fields'][number];
type Project = Wire['Capabilities']['project'];
// This catalog describes the public sample profiles. Only the host's signed
// snapshot can establish actual rows, live state or permission to read them.
export const columns: Record<Table, Field[]> = {
  orders: ['status', 'amount_cents'],
  payments: ['status'],
  deliveries: ['delivery'],
  inventory: ['sku', 'available'],
  reservations: ['sku', 'qty', 'status'],
  adjustments: ['entry', 'delta'],
};
const sales: Table[] = ['orders', 'payments', 'deliveries'];
const warehouse: Table[] = ['inventory', 'reservations', 'adjustments'];
export const relations: Record<Table, string> = {
  orders: 'Payments and deliveries reference orders.',
  payments: 'Each payment belongs to an order.',
  deliveries: 'Each delivery belongs to an order.',
  inventory: 'Reservations link to inventory by sku.',
  reservations: 'Reservations reference inventory. Adjustments link to reservations.',
  adjustments: 'Each adjustment references a reservation.',
};
export function tables(project: Project) {
  return project === 'checkout' ? sales : project === 'reservation' ? warehouse : [];
}
export function defaults(table: Table): Query {
  return { table, fields: [...columns[table]], filter: null, direction: 'asc', limit: 10 };
}
export function valid(value: Query) {
  const { filter, fields, table } = value;
  return (
    fields.length > 0 &&
    fields.every((f) => columns[table].includes(f)) &&
    new Set(fields).size === fields.length &&
    (!filter || (fields.includes(filter.field) && validValue(filter.field, filter.equals))) &&
    Number.isInteger(value.limit) &&
    value.limit >= 1 &&
    value.limit <= 20
  );
}
function validValue(name: Field | undefined, value: string) {
  return name === 'status'
    ? /^[a-z][a-z0-9_-]{0,47}$/.test(value)
    : /^(?:0|-?[1-9][0-9]{0,9})$/.test(value) &&
        Number(value) >= -2147483648 &&
        Number(value) <= 2147483647;
}

// The comparison projection has a fixed, unmasked field order. The wire
// schema alone cannot tell a status from a number or bind a field to its table.
export function validComparison(
  page: NonNullable<Wire['ComparisonResult']['detail']>,
  summary: Wire['ComparisonResult']['tables'][number],
) {
  const fields = columns[page.table];
  const projected = (row: readonly string[] | null) =>
    !row ||
    (row.length === fields.length && row.every((value, index) => validValue(fields[index], value)));
  if (page.fields.join(',') !== fields.join(',')) return false;
  // Totals cover the whole comparison, even when this page holds only a subset.
  const remaining = {
    added: summary.added,
    removed: summary.removed,
    modified: summary.modified,
    unchanged: page.changesOnly ? 0 : summary.left - summary.removed - summary.modified,
  };
  // Only these two tables expose the whole key. Delivery numbers are
  // scoped to a masked order, so different orders may repeat them.
  const visibleKey = page.table === 'inventory' || page.table === 'adjustments';
  const keys = new Set<string>();
  for (const { before, after } of page.records) {
    if ((!before && !after) || !projected(before) || !projected(after)) return false;
    if ((visibleKey || page.table === 'deliveries') && before && after && before[0] !== after[0])
      return false;
    if (visibleKey) {
      const key = (before ?? after)?.[0];
      if (!key || keys.has(key)) return false;
      keys.add(key);
    }
    const kind = !before
      ? 'added'
      : !after
        ? 'removed'
        : before.every((value, index) => value === after[index])
          ? 'unchanged'
          : 'modified';
    if (--remaining[kind] < 0) return false;
  }
  return true;
}

// Check the decoded response against the same profile used to build the query.
// A receipt reference must never turn a key, a masked column or a second cell
// into a candidate for the separate terminal review.
export function validPage(
  page: Pick<Wire['DatabasePage'], 'query' | 'rows' | 'project' | 'review' | 'offset' | 'total'>,
) {
  const { project, query, offset, total, rows, review } = page;
  if (
    !tables(project).includes(query.table) ||
    !valid(query) ||
    offset > total ||
    offset % query.limit !== 0 ||
    rows.length !== Math.min(query.limit, total - offset)
  )
    return false;
  if (
    review !== null &&
    (query.limit !== 1 ||
      rows.length !== 1 ||
      query.fields.length !== 1 ||
      !['status', 'amount_cents', 'qty', 'delta', 'available'].includes(query.fields[0] ?? ''))
  )
    return false;
  return rows.every(
    (row) =>
      row.length === query.fields.length &&
      row.every((value, i) => {
        const name = query.fields[i];
        if (query.filter && name === query.filter.field && value !== query.filter.equals)
          return false;
        return validValue(name, value);
      }),
  );
}
export function statement(q: Query) {
  const f = q.filter;
  return (
    'SELECT ' +
    q.fields.join(', ') +
    '\nFROM ' +
    q.table +
    (f
      ? '\nWHERE ' + f.field + ' = ' + (f.field === 'status' ? "'" + f.equals + "'" : f.equals)
      : '') +
    '\nORDER BY stable_key ' +
    q.direction.toUpperCase() +
    ' LIMIT ' +
    q.limit
  );
}
// Only this small language is supported. No raw text crosses the API.
export function parseSelect(text: string, project: Project): Query | null {
  if (!text.length || text.length > 384 || /[^a-zA-Z0-9_,= '\r\n\t-]/.test(text)) return null;
  const tokens: string[] = [];
  const scan = /[ \r\n\t]+|[a-zA-Z_][a-zA-Z0-9_]*|-?[0-9]+|'[a-z][a-z0-9_-]{0,47}'|[,=]/y;
  for (let at = 0; at < text.length;) {
    // A quoted status is a single token. Only unquoted -- starts a comment.
    if (text.startsWith('--', at)) return null;
    scan.lastIndex = at;
    const match = scan.exec(text);
    if (!match) return null;
    at = scan.lastIndex;
    if (match[0].startsWith("'") && /[a-z0-9_]/i.test(text[at] ?? '')) return null;
    if (match[0].trim()) tokens.push(match[0].toLowerCase());
  }
  let i = 0;
  function take(token: string) {
    if (tokens[i] !== token) return false;
    i++;
    return true;
  }
  if (!take('select')) return null;
  const fields: Field[] = [];
  do {
    const name = tokens[i++];
    if (!name || fields.length === 3) return null;
    fields.push(name as Field);
  } while (take(','));
  if (!take('from')) return null;
  const table = tables(project).find((t) => t === tokens[i]);
  if (!table) return null;
  i++;
  let filter: Query['filter'] = null;
  if (take('where')) {
    const field = fields.find((f) => f === tokens[i]);
    i++;
    if (!field || !take('=')) return null;
    const literal = tokens[i++];
    if (!literal || literal.startsWith("'") !== (field === 'status')) return null;
    filter = { field, equals: field === 'status' ? literal.slice(1, -1) : literal };
  }
  if (!take('order') || !take('by') || !take('stable_key')) return null;
  const direction = tokens[i++];
  if ((direction !== 'asc' && direction !== 'desc') || !take('limit')) return null;
  const limit = tokens[i++];
  if (!limit || !/^(?:[1-9]|1[0-9]|20)$/.test(limit) || i !== tokens.length) return null;
  const q: Query = { table, fields, filter, direction, limit: Number(limit) };
  return valid(q) ? q : null;
}

export function related(project: Project, query: Query, row: readonly string[]): Query | null {
  if (project !== 'reservation' || !valid(query) || row.length !== query.fields.length) return null;
  const target =
    query.table === 'inventory'
      ? 'reservations'
      : query.table === 'reservations'
        ? 'inventory'
        : null;
  const sku = row[query.fields.indexOf('sku')];
  if (!target || !sku || !/^[1-9][0-9]{0,4}$/.test(sku)) return null;
  const next = defaults(target);
  next.filter = { field: 'sku', equals: sku };
  return next;
}
