import { it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { library, initialize, type Command } from '@freezeci/local';
import { ensureBudget } from '../packages/storage-local/dist/mutations.js';
import { session } from '../packages/storage-local/dist/ledger.js';
import { unlock } from '../packages/storage-local/dist/keys.js';
import { verifyCapture } from '../packages/storage-local/dist/evidence.js';
import { sample } from './fixtures/library-sample.ts';

const homes: string[] = [];
const approve = async () => true;
async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'freeze-guard-'));
  homes.push(root);
  const home = join(root, 'lib');
  const opts = { home, provider: 'disposable' as const };
  await initialize(opts, approve);
  const api = library(opts);
  async function apply(v: Command) {
    return api.execute(await api.plan(v), approve);
  }
  async function publish(seed: string) {
    const { input, parts, id } = sample(seed);
    await api.execute(await api.plan(input), approve, parts);
    return id;
  }
  return { api, apply, home, publish };
}
afterEach(() => {
  for (const root of homes.splice(0)) rmSync(root, { recursive: true, force: true });
});
it('reserves enough terminal events before a deletion starts', () => {
  expect(() => ensureBudget(19998, 0, false)).toThrow('quota');
  expect(() => ensureBudget(19992, 0, false)).not.toThrow();
  expect(() => ensureBudget(19994, 1, true)).not.toThrow();
});
it('rejects a wrong signature over an otherwise intact generated original', async () => {
  const { home, api, publish } = await setup();
  const id = await publish('signed');
  await session(
    home,
    'disposable',
    false,
    async (s) => {
      const capture = s.state.captures.get(id)!;
      await expect(verifyCapture(s, { ...capture, signature: '0'.repeat(128) })).rejects.toThrow(
        'untrusted',
      );
    },
    (key) => unlock('disposable', key),
  );
  expect((await api.verify(id)).status).toBe('verified');
});
it('blocks storage under a checkout even outside the current launch directory', async () => {
  const { home, api } = await setup();
  writeFileSync(join(home, '..', '.git'), 'worktree', { mode: 0o600 });
  await expect(api.check()).rejects.toThrow('unsafe');
});
it('prevents capability changes, expiration and stale requests from consuming a claim', async () => {
  const { api } = await setup();
  const fixture = sample();
  const plan = await api.plan(fixture.input);
  expect(plan.details.capabilities.length).toBeGreaterThan(0);
  await expect(
    api.execute(
      { ...plan, details: { ...plan.details, capabilities: [] } },
      approve,
      fixture.parts,
    ),
  ).rejects.toThrow('denied');
  const now = Date.now;
  try {
    Date.now = () => plan.expiresMs;
    await expect(api.execute(plan, approve, fixture.parts)).rejects.toThrow('expired');
  } finally {
    Date.now = now;
  }
  expect(await api.operations()).toHaveLength(0);
});
it('reports zero-length residuals and refuses linked objects', async () => {
  const { home, api } = await setup();
  const path = join(home, 'objects', 'empty');
  writeFileSync(path, '', { mode: 0o600 });
  expect((await api.check()).next).toBe('review');
  linkSync(path, join(home, 'objects', 'copy'));
  await expect(api.check()).rejects.toThrow('unsafe');
});
it('rejects a truncated history even when a matching old hash is substituted', async () => {
  const { home, publish, api } = await setup();
  await publish('one');
  const db = new DatabaseSync(join(home, 'receipts.sqlite'));
  db.exec("DELETE FROM ledger; UPDATE vault SET head=printf('%064d',0)");
  db.close();
  await expect(api.check()).rejects.toThrow('untrusted');
});
it('deduplicates before quota admission and measures both configurable warning transitions', async () => {
  const { api, publish, apply } = await setup();
  await publish('one');
  const limits = {
    capacity: (await api.usage()).physical + 15000,
    minimumFree: 536870912,
    days: 7,
    warning: 88,
    critical: 92,
  };
  await apply({ action: 'limits', limits });
  expect((await api.usage()).warning).toBe('warning');
  await publish('two');
  expect((await api.usage()).warning).toBe('critical');
  expect((await api.usage()).deduplicationSavings).toBe(131079);
});
it('rejects fixture relabeling and competing bodies for one request', async () => {
  const { api } = await setup();
  const a = sample(),
    b = sample('two');
  await expect(api.plan({ ...a.input, fixture: false })).rejects.toThrow('denied');
  b.input.requestId = a.input.requestId;
  const p = await api.plan(a.input),
    q = await api.plan(b.input);
  await api.execute(p, approve, a.parts);
  await expect(api.execute(q, approve, b.parts)).rejects.toThrow('conflict');
  expect(await api.operations()).toHaveLength(1);
  expect((await api.check()).healthy).toBe(true);
});
it('preserves a single valid original across duplicate writer and reader races', async () => {
  const { api } = await setup();
  const a = sample(),
    b = sample();
  const p = await api.plan(a.input),
    q = await api.plan(b.input);
  const results = await Promise.allSettled([
    api.execute(p, approve, a.parts),
    api.execute(q, approve, b.parts),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const bad = results.find((r) => r.status === 'rejected');
  expect(bad?.reason.message).toBe('conflict');
  expect((await api.verify(a.id)).status).toBe('verified');
  expect(await api.list()).toHaveLength(1);
});
it('detects truncated frames, altered tags and substituted payload bytes', async () => {
  const { home, api, publish } = await setup();
  const id = await publish('one');
  const folder = join(home, 'objects');
  const [file, other] = readdirSync(folder);
  const path = join(folder, file!);
  const bytes = readFileSync(path);
  writeFileSync(path, bytes.subarray(1));
  expect((await api.verify(id)).status).toBe('corrupt');
  const wrong = Buffer.from(bytes);
  wrong[wrong.length - 1] = wrong[wrong.length - 1]! ^ 1;
  writeFileSync(path, wrong);
  expect((await api.verify(id)).status).toBe('corrupt');
  writeFileSync(path, readFileSync(join(folder, other!)));
  expect((await api.verify(id)).status).toBe('corrupt');
  writeFileSync(path, bytes);
  expect((await api.verify(id)).status).toBe('verified');
});
