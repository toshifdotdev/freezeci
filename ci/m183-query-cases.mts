import {
  defaults,
  parseSelect,
  related,
  statement,
  tables,
  valid,
  validPage,
} from '../frontend/apps/local-ui/src/query.ts';

type Query = ReturnType<typeof defaults>;
type Page = Parameters<typeof validPage>[0];

function check(ok: boolean, code: string) {
  if (!ok) throw new Error(code);
}

function matches(actual: Query | null, expected: Query) {
  return (
    actual?.table === expected.table &&
    actual.fields.join(',') === expected.fields.join(',') &&
    actual.filter?.field === expected.filter?.field &&
    actual.filter?.equals === expected.filter?.equals &&
    actual.direction === expected.direction &&
    actual.limit === expected.limit
  );
}

function roundTrips() {
  for (const [project, table, fields] of [
    ['checkout', 'orders', 'status, amount_cents'],
    ['checkout', 'payments', 'status'],
    ['checkout', 'deliveries', 'delivery'],
    ['reservation', 'inventory', 'sku, available'],
    ['reservation', 'reservations', 'sku, qty, status'],
    ['reservation', 'adjustments', 'entry, delta'],
  ] as const) {
    const query = defaults(table);
    const sql = `SELECT ${fields}\nFROM ${table}\nORDER BY stable_key ASC LIMIT 10`;
    check(valid(query) && statement(query) === sql, 'q-default');
    check(matches(parseSelect(sql, project), query), 'q-roundtrip');
    const other = project === 'checkout' ? 'reservation' : 'checkout';
    check(parseSelect(sql, other) === null, 'q-profile');
  }
  check(!tables('start').length && !tables('workspace').length, 'q-scope');

  const status: Query = {
    ...defaults('orders'),
    fields: ['status'],
    filter: { field: 'status', equals: 'pending_v2-3' },
    direction: 'desc',
    limit: 1,
  };
  const sql =
    "SeLeCt\tSTATUS FROM Orders\r\nWHERE status='pending_v2-3' order by stable_key desc limit 1";
  check(matches(parseSelect(sql.padEnd(384), 'checkout'), status), 'q-whitespace');
  check(parseSelect(sql.padEnd(385), 'checkout') === null, 'q-length');
  for (const equals of ['pending_v2-3', 'retry--pending', 'a'.repeat(48)]) {
    const query: Query = { ...status, filter: { field: 'status', equals } };
    check(matches(parseSelect(statement(query), 'checkout'), query), 'q-status');
  }
  for (const equals of ['0', '-2147483648', '2147483647']) {
    const query: Query = {
      ...defaults('adjustments'),
      filter: { field: 'delta', equals },
      limit: 20,
    };
    check(matches(parseSelect(statement(query), 'reservation'), query), 'q-int');
  }
  for (const equals of ['01', '-0', '1e2', '-2147483649', '2147483648']) {
    const query: Query = { ...defaults('adjustments'), filter: { field: 'delta', equals } };
    check(!valid(query) && parseSelect(statement(query), 'reservation') === null, 'q-int-range');
  }
  const invalid: Query[] = [
    { ...status, fields: [] },
    { ...status, fields: ['status', 'status'] },
    { ...status, fields: ['qty'], filter: null },
    { ...status, fields: ['amount_cents'] },
    { ...status, filter: { field: 'status', equals: 'a'.repeat(49) } },
    { ...status, filter: { field: 'status', equals: 'Pending' } },
    { ...status, limit: 0 },
    { ...status, limit: 1.5 },
    { ...status, limit: 21 },
  ];
  for (const query of invalid)
    check(!valid(query) && parseSelect(statement(query), 'checkout') === null, 'q-invalid');
}

function grammar() {
  const from = 'SELECT status FROM orders';
  const order = ' ORDER BY stable_key ASC LIMIT 1';
  const where = from + ' WHERE status';
  for (const [code, text] of [
    ['q-empty', ''],
    ['q-comment', from + order + ' -- ignored'],
    ['q-comment-after-value', where + "='retry--pending'--" + order],
    ['q-comment-before-number', 'SELECT amount_cents FROM orders WHERE amount_cents=--1' + order],
    ['q-multiple', from + order + ';' + from + order],
    ['q-select', 'DELETE FROM orders' + order],
    ['q-field', 'SELECT'],
    ['q-width', 'SELECT status,status,status,status FROM orders' + order],
    ['q-from', 'SELECT status orders' + order],
    ['q-join', from + ' JOIN payments' + order],
    ['q-equals', where + " 'pending'" + order],
    ['q-literal', where + '='],
    ['q-string', where + '=pending' + order],
    ['q-number', "SELECT amount_cents FROM orders WHERE amount_cents='ten'" + order],
    ['q-quote', where + "='pending" + order],
    ['q-adjacent', where + "='pending'" + order.trim()],
    ['q-order', where + "='pending'"],
    ['q-by', from + ' ORDER stable_key ASC LIMIT 1'],
    ['q-key', from + ' ORDER BY status ASC LIMIT 1'],
    ['q-direction', from + ' ORDER BY stable_key LIMIT 1'],
    ['q-limit', from + ' ORDER BY stable_key ASC'],
    ['q-count', from + ' ORDER BY stable_key ASC LIMIT'],
    ['q-trailing', from + order + ' UNION ' + from + order],
  ] as const)
    check(parseSelect(text, 'checkout') === null, code);
}

function pages() {
  const query: Query = {
    ...defaults('orders'),
    filter: { field: 'status', equals: 'pending' },
    limit: 2,
  };
  const page: Page = {
    project: 'checkout',
    query,
    total: 3,
    offset: 2,
    rows: [['pending', '10']],
    review: null,
  };
  check(validPage(page), 'q-tail');
  check(validPage({ ...page, total: 2, rows: [] }), 'q-end');
  check(!validPage({ ...page, project: 'reservation' }), 'q-project');
  const duplicate: Query = { ...query, fields: ['status', 'status'] };
  check(!validPage({ ...page, query: duplicate, rows: [['pending', 'pending']] }), 'q-columns');
  check(!validPage({ ...page, offset: 4, rows: [] }), 'q-overrun');
  check(!validPage({ ...page, offset: 1, total: 2 }), 'q-alignment');
  check(!validPage({ ...page, offset: 0 }), 'q-short');
  check(!validPage({ ...page, rows: [['pending']] }), 'q-row');
  const first: Page = { ...page, offset: 0, rows: [...page.rows, ['pending', '11']] };
  check(validPage(first), 'q-first');
  check(!validPage({ ...first, rows: [...page.rows, ['confirmed', '11']] }), 'q-filter');
  check(!validPage({ ...page, rows: [['pending', 'hidden']] }), 'q-value');
  check(!validPage({ ...page, query: { ...query, filter: null }, rows: [['1', '10']] }), 'q-label');

  // A review reference applies only to a single eligible cell.
  const one: Query = { ...defaults('inventory'), fields: ['available'], limit: 1 };
  const cell: Page = {
    project: 'reservation',
    query: one,
    total: 1,
    offset: 0,
    rows: [['8']],
    review: 'a'.repeat(12),
  };
  check(validPage(cell), 'q-cell');
  check(!validPage({ ...cell, query: { ...one, limit: 2 } }), 'q-cell-limit');
  check(!validPage({ ...cell, total: 0, rows: [] }), 'q-cell-empty');
  check(!validPage({ ...cell, query: { ...one, fields: ['sku'] } }), 'q-cell-key');
  const pair: Page = {
    ...cell,
    query: { ...one, fields: ['available', 'sku'] },
    rows: [['8', '1']],
  };
  check(!validPage(pair) && validPage({ ...pair, review: null }), 'q-cell-pair');
}

function references() {
  const inventory: Query = {
    ...defaults('inventory'),
    fields: ['available', 'sku'],
    direction: 'desc',
    limit: 1,
  };
  const filter = { field: 'sku' as const, equals: '99999' };
  const reservations = { ...defaults('reservations'), filter };
  check(matches(related('reservation', inventory, ['8', '99999']), reservations), 'q-forward');
  const back = related('reservation', reservations, ['99999', '2', 'pending']);
  check(matches(back, { ...defaults('inventory'), filter }), 'q-back');
  check(related('checkout', inventory, ['8', '1']) === null, 'q-link-project');
  check(related('reservation', { ...inventory, limit: 0 }, ['8', '1']) === null, 'q-link-limit');
  check(related('reservation', inventory, ['8', '1', '2']) === null, 'q-link-width');
  check(related('reservation', defaults('adjustments'), ['1', '2']) === null, 'q-link-table');
  check(
    related('reservation', { ...inventory, fields: ['available'] }, ['8']) === null,
    'q-hidden',
  );
  for (const sku of ['-1', '0', '01', '100000', '77\n'])
    check(related('reservation', inventory, ['8', sku]) === null, 'q-sku');
}

export function checkQueries() {
  roundTrips();
  grammar();
  pages();
  references();
}
