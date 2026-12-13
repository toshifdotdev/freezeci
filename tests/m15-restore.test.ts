import { expect, it } from 'vitest';
import { projects } from '../packages/storage-local/dist/restore/profiles.js';
import { rows, inventory } from '../packages/storage-local/dist/restore/database.js';
import { capacity } from '../packages/storage-local/dist/restore/eligibility.js';
import {
  guard,
  order,
  ordered,
  type Work,
  type Check,
} from '../packages/storage-local/dist/restore/types.js';
import { idle } from '../packages/storage-local/dist/restore/execute.js';
import { environments } from '@freezeci/local';
const copy = (table: string, data: string) =>
  'COPY sales.' + table + ' FROM stdin;\n' + data + '\n\\.\n';
const id = 'purchase-12345678-1234-4000-8000-123456789abc';
const snapshot =
  copy('orders (marker, status, amount_cents)', id + '\tpending\t2400') +
  copy('payments (marker, status, event_id)', id + '\tsucceeded\tevent184') +
  copy('deliveries (marker, delivery)', id + '\t1\n' + id + '\t2') +
  copy('consistency_probe (id)', '1');
it('accepts only matching rows for this attempt and fact profile', () => {
  expect(rows(projects.checkout, snapshot, false).size).toBe(4);
  expect(() => rows(projects.checkout, snapshot, true)).toThrow('facts');
  expect(() => rows(projects.reservation, snapshot, false)).toThrow('inventory');
});
it.each([
  [snapshot + 'DROP TABLE unrelated;', 'dump'],
  [snapshot.slice(0, -3), 'dump'],
  [snapshot + snapshot, 'inventory'],
  [snapshot.replace('orders', 'payments'), 'inventory'],
  [snapshot.replace('event184', 'event185'), 'facts'],
  [snapshot.replace('2400', '2400\\n'), 'facts'],
  [snapshot.replace('2400', '2400;'), 'facts'],
  [snapshot.replace('pending', 'confirmed'), 'facts'],
  [snapshot.replace('FROM stdin', 'FROM PROGRAM'), 'inventory'],
] as const)('refuses unsupported input %#', (text, reason) => {
  expect(() => rows(projects.checkout, text, false)).toThrow(reason);
});
it('requires a single exact inventory with approved owners', () => {
  const list = [
    'SCHEMA - sales',
    ...['orders', 'payments', 'deliveries', 'consistency_probe'].flatMap((n) => [
      'TABLE sales ' + n,
      'TABLE DATA sales ' + n,
    ]),
    'CONSTRAINT sales orders orders_pkey',
    'CONSTRAINT sales consistency_probe consistency_probe_pkey',
    'FK CONSTRAINT sales payments payments_marker_fkey',
    'FK CONSTRAINT sales deliveries deliveries_marker_fkey',
  ]
    .map((v, i) => i + '; 0 1 ' + v + ' postgres')
    .join('\n');
  inventory(projects.checkout, list);
  for (const bad of [
    list + '\n' + list,
    list.split('\n').slice(1).join('\n'),
    list.replace('postgres', 'stranger'),
    list + '\n0; 0 0 EXTENSION - extra postgres',
  ])
    expect(() => inventory(projects.checkout, bad)).toThrow('inventory');
});
it('requires ordered checks with mode-specific skip rules', () => {
  const checks: Check[] = order.map((name) => ({ name, status: 'pass', ms: 1, reason: null }));
  ordered(checks, 'full');
  expect(() => ordered(checks, 'database-only')).toThrow('receipt');
  expect(() => ordered([...checks].reverse(), 'full')).toThrow('receipt');
  expect(() => ordered(checks.slice(0, -1), 'full')).toThrow('receipt');
  for (const item of checks)
    if (['application', 'smoke'].includes(item.name)) {
      item.status = 'skipped';
      item.reason = 'database-only';
    }
  ordered(checks, 'database-only');
  expect(() => ordered(checks, 'full')).toThrow('receipt');
  checks[0]!.status = 'failed';
  expect(() => ordered(checks, 'database-only')).toThrow('receipt');
});
it('fences idle shutdown and abort at the lifecycle boundary', () => {
  const w = { phase: 'running', idleMinutes: 1, lastActive: 500, expiry: 1 } as Work;
  expect(idle(w, 60499)).toBe(false);
  expect(idle(w, 60500)).toBe(true);
  expect(idle({ ...w, phase: 'starting' }, 60500)).toBe(false);
  expect(idle({ ...w, idleMinutes: 0 }, 60500)).toBe(false);
  expect(() => guard(w, AbortSignal.abort())).toThrow('cancelled');
  expect(() => guard(w, new AbortController().signal)).toThrow('expiry');
});
it('reserves the preflight margin before runtime mutation', () => {
  capacity(4194307, 1, 2);
  expect(() => capacity(4194306, 1, 2)).toThrow('capacity');
});
it('rejects unknown commands and hidden fields even for JavaScript callers', async () => {
  const api = environments({ home: '/does-not-exist', provider: 'disposable' });
  try {
    for (const value of [
      { action: 'anything' },
      {
        action: 'restore',
        capture: '12345678-1234-4000-8000-123456789abc',
        mode: 'full',
        extra: true,
      },
      { action: 'restore', mode: 'auto' },
      { action: 'stop', generation: 0 },
    ]) {
      expect(await api.preview(value as never)).toMatchObject({
        result: 'blocked',
        reason: 'mode',
        ready: false,
      });
    }
  } finally {
    api.close();
  }
});
