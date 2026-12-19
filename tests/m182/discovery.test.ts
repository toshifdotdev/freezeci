import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sample } from '../fixtures/library-sample.ts';
import { library, initialize } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { find, verifyCapture, signedSummary } from '../../packages/storage-local/src/evidence.ts';
import { expect, it } from 'vitest';
import {
  DiscoveryIndex,
  type Entry,
} from '../../packages/storage-local/src/developer/discovery.ts';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const project = id(100001);
const now = Date.UTC(2026, 1, 3);
const created = new Date(now - 5000).toISOString();
function example(n: number): Entry {
  return {
    project,
    id: id(n),
    investigation: id(100002),
    created,
    reviewAt: now + 600000,
    repository: null,
    run: null,
    branch: null,
    revision: null,
    pullRequest: null,
    trust: 'verified',
    test: 'checkout',
    pinned: n === 3,
    availability: 'original',
    completeness: 'complete',
    retry: n - 1,
    status: n === 1 ? 'failed' : 'passed',
    saved: 2,
    comparisonOf: n === 1 ? null : id(1),
    manifest: 'a'.repeat(64),
  };
}

it('preserves attempts and resolves equal dates by stable capture identity', () => {
  const index = new DiscoveryIndex(project, 'tab/head', [example(3), example(1), example(2)], now);
  const collection = { name: 'Checkout', revision: 'a'.repeat(64), ids: new Set([id(2), id(3)]) };
  const page = index.search(project, 'tab/head', {}, 1, null, now, collection);
  expect(page.items).toEqual([example(2)]);
  expect(index.search(project, 'tab/head', {}, 1, page.next, now, collection).items).toEqual([
    example(3),
  ]);
  for (const wrong of [
    undefined,
    { ...collection, name: 'Other' },
    { ...collection, revision: 'b'.repeat(64) },
  ]) {
    expect(() => index.search(project, 'tab/head', {}, 1, page.next, now, wrong)).toThrow();
  }
  const first = index.search(project, 'tab/head', { test: 'checkout' }, 2, null, now);
  expect(first.items).toEqual([example(1), example(2)]);
  expect(first.next).toMatch(/^[a-f0-9]{64}$/);
  const last = index.search(project, 'tab/head', { test: 'checkout' }, 2, first.next, now);
  expect(last).toEqual({ items: [example(3)], next: null });
  expect(
    index.search(
      project,
      'tab/head',
      { repository: null, pinned: false, from: created, through: created },
      2,
      null,
      now,
    ).items,
  ).toEqual(first.items);
  expect(index.search(project, 'tab/head', { retention: 'pinned' }, 1, null, now).items).toEqual(
    last.items,
  );
  index.close();
});

it('rejects cross-scope rows, changed filters, stale cursors and lost authority', () => {
  expect(() => new DiscoveryIndex(project, 'a', [{ ...example(1), project: id(4) }], now)).toThrow(
    'denied',
  );
  expect(() => new DiscoveryIndex(project, 'a', [example(1), example(1)], now)).toThrow('conflict');
  const index = new DiscoveryIndex(project, 'a', [example(1), example(2)], now);
  const { next } = index.search(project, 'a', {}, 1, null, now);
  expect(next).toBeTruthy();
  expect(() => index.search(project, 'b', {}, 1, next, now)).toThrow('conflict');
  expect(() => index.search(id(4), 'a', {}, 1, next, now)).toThrow('conflict');
  expect(() => index.search(project, 'a', { pinned: false }, 1, next, now)).toThrow('conflict');
  expect(() => index.search(project, 'a', {}, 2, next, now)).toThrow('conflict');
  expect(() => index.search(project, 'a', {}, 51, null, now)).toThrow('unsupported');
  expect(() => index.search(project, 'a', {}, 1, next, now + 300000)).toThrow('conflict');
  expect(() => index.search(project, 'a', {}, 1, null, now + 600000)).toThrow('conflict');
  index.close();
  expect(() => index.search(project, 'a', {}, 1, null, now)).toThrow('conflict');
});

it('paginates 10,000 synthetic summaries without materializing a ledger or losing ties', () => {
  const rows = Array.from({ length: 10000 }, (_, i) => example(10000 - i));
  const index = new DiscoveryIndex(project, 'scale', rows, now);
  let cursor: string | null = null;
  let count = 0;
  try {
    do {
      const result = index.search(project, 'scale', {}, 10, cursor, now);
      expect(result.items.length).toBe(10);
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(256 * 1024);
      for (const item of result.items) {
        if (item.id !== id(++count)) throw new Error('missing or repeated identity');
      }
      cursor = result.next;
    } while (cursor !== null);
    expect(count).toBe(10000);
    expect(index.search(project, 'scale', { status: 'failed' }, 25, null, now).items).toEqual([
      example(1),
    ]);
    expect(index.search(project, 'scale', { test: 'other' }, 25, null, now)).toEqual({
      items: [],
      next: null,
    });
  } finally {
    index.close();
  }
});

it('preserves signed history after payload loss and still rejects full verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'discovery-'));
  const store = { home: join(root, 'private'), provider: 'disposable' as const };
  try {
    const yes = async () => true;
    await initialize(store, yes);
    const api = library(store);
    const { id, input, parts } = sample('discovery');
    await api.execute(await api.plan(input), yes, parts);
    await access(store, false, async (s) => {
      const c = find(s, id);
      const before = await verifyCapture(s, c);
      const part = c.parts.find((p) => p.role !== 'manifest')!;
      unlinkSync(join(s.root, 'objects', part.file));
      const summary = await signedSummary(s, c);
      expect(summary.outcome).toEqual(before.outcome);
      expect(summary.attempt).toEqual(before.attempt);
      await expect(verifyCapture(s, c)).rejects.toMatchObject({ reason: 'unavailable' });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('withholds ambiguous, untrusted and incompatible retry comparisons in either direction', () => {
  const base = example(1);
  const retry = example(2);
  const unknown = { relationship: 'unknown', related: null };
  const variants: [Entry, Entry][] = [
    [base, { ...retry, trust: 'unverified' }],
    [{ ...base, trust: 'unverified' }, retry],
    [base, { ...retry, test: 'reservation' }],
    [{ ...base, retry: 1 }, retry],
    [base, { ...retry, retry: 0 }],
    [{ ...base, comparisonOf: retry.id }, retry],
  ];
  for (const [left, right] of variants) {
    const index = new DiscoveryIndex(project, 'pairs', [left, right], now);
    try {
      expect(index.relation(left)).toEqual(unknown);
      expect(index.relation(right)).toEqual(unknown);
    } finally {
      index.close();
    }
  }
  const self = { ...example(4), comparisonOf: id(4) };
  const index = new DiscoveryIndex(project, 'ambiguous', [base, retry, example(3), self], now);
  try {
    expect(index.relation(base)).toEqual(unknown);
    expect(index.relation(self)).toEqual(unknown);
    expect(index.relation(retry)).toMatchObject({
      relationship: 'linked',
      related: { id: base.id },
    });
  } finally {
    index.close();
  }
  expect(index.relation(retry)).toEqual(unknown);
});

it('uses inclusive time bounds and rejects old cursors after clock rollback', () => {
  const newest = { ...example(1), created: new Date(now - 1).toISOString() };
  const oldest = { ...example(3), created: new Date(now - 10000).toISOString() };
  const index = new DiscoveryIndex(project, 'dates', [oldest, newest, example(2)], now);
  try {
    expect(
      index.search(project, 'dates', { from: created, through: created }, 3, null, now).items,
    ).toEqual([example(2)]);
    const first = index.search(project, 'dates', {}, 1, null, now + 10);
    expect(first.items).toEqual([newest]);
    expect(first.next).toBeTruthy();
    expect(() => index.search(project, 'dates', {}, 1, first.next, now + 9)).toThrow('conflict');
    expect(() => index.search(project, 'dates', {}, 1, first.next, now + 11)).toThrow('conflict');
  } finally {
    index.close();
  }
});

it('only links signed comparisons and binds substring search to its own cursor', () => {
  const base = example(1);
  const retry = { ...example(2), comparisonOf: base.id, status: 'passed' as const };
  const orphan = { ...example(3), comparisonOf: null };
  const index = new DiscoveryIndex(project, 'links', [base, retry, orphan], now);
  try {
    const page = index.search(project, 'links', { term: 'CheCk' }, 1, null, now);
    expect(page.items).toEqual([base]);
    expect(index.relation(base)).toEqual({
      relationship: 'linked',
      related: { id: retry.id, status: 'passed', retry: 1 },
    });
    expect(index.relation(retry)).toMatchObject({
      related: { id: base.id, status: 'failed', retry: 0 },
    });
    expect(index.relation(orphan)).toEqual({ relationship: 'unknown', related: null });
    expect(() => index.search(project, 'links', { term: 'other' }, 1, page.next, now)).toThrow();
    expect(index.search(project, 'links', { term: 'other' }, 1, null, now).items).toEqual([]);
  } finally {
    index.close();
  }
});
