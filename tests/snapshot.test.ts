import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { markerFor } from '@freezeci/contracts';
import { SnapshotFrame, expectedRows } from '../packages/engine/dist/postgres.js';

const marker = markerFor(randomUUID(), 0);
const event_id = 'evt_pr184';
const snapshot = {
  id: '00000001-000000AB-1',
  rows: {
    orders: [{ marker, amount_cents: 2400, status: 'pending' }],
    payments: [{ marker, status: 'succeeded', event_id }],
    deliveries: [
      { marker, delivery: 1, event_id },
      { marker, delivery: 2, event_id },
    ],
  },
};
const body = JSON.stringify(snapshot).replace('},{', '},\n {');
const frame = Buffer.from(body + '\x1e\n');

it("waits for a record separator instead of treating json_agg's embedded newline as EOF", () => {
  const split = frame.indexOf(10) + 1;
  const reader = new SnapshotFrame();
  expect(split).toBeGreaterThan(0);
  expect(reader.push(frame.subarray(0, split))).toBeNull();
  const decoded = reader.push(frame.subarray(split));
  expect(decoded).toEqual(snapshot);
  expect(expectedRows(decoded!.rows, marker)).toBe(true);
});
it('accepts every two-chunk split before the end marker and a byte-at-a-time stream', () => {
  for (let split = 0; split <= frame.indexOf(30); split++) {
    const reader = new SnapshotFrame();
    expect(reader.push(frame.subarray(0, split))).toBeNull();
    expect(reader.push(frame.subarray(split))).toEqual(snapshot);
  }
  const reader = new SnapshotFrame();
  for (const byte of frame.subarray(0, frame.indexOf(30)))
    expect(reader.push(Buffer.from([byte]))).toBeNull();
  expect(reader.push(Buffer.from([30]))).toEqual(snapshot);
});
it('rejects trailing records, an invalid snapshot id, and oversized or incomplete responses', () => {
  expect(() => new SnapshotFrame().push(Buffer.concat([frame, frame]))).toThrow('FZ-DB');
  expect(() =>
    new SnapshotFrame().push(Buffer.from(body.replace(snapshot.id, 'not-an-id') + '\x1e')),
  ).toThrow('FZ-CFG');
  expect(() => new SnapshotFrame().push(Buffer.alloc(16385))).toThrow('FZ-DB');
  expect(new SnapshotFrame().push(Buffer.from(body))).toBeNull();
});
