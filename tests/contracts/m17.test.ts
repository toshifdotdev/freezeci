import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { Study, openLocal } from '@freezeci/sdk';
import { classify } from '../../packages/storage-local/dist/lab/browser.js';
import { prepareEdit, editScope } from '../../packages/storage-local/dist/lab/edits.js';
import { projects } from '../../packages/storage-local/dist/restore/profiles.js';
import { hashRows } from '../../packages/storage-local/dist/lab/checkpoints.js';
import { compare, schema } from '../../packages/storage-local/dist/lab/explorer.js';
import { parse } from '../../apps/cli/dist/interface.js';
import { studyRequest } from '../../apps/cli/dist/study.js';
import { display, help } from '../../apps/cli/dist/display.js';
import { Notice } from '@freezeci/sdk';
const id = randomUUID();
describe('Scoped investigations', () => {
  it.each([
    ['main-text', 'main-text', 'failed', 1, 'matching-failure'],
    ['main-text', 'submit-rejected', 'failed', 1, 'different-failure'],
    ['main-text', 'unknown', 'failed', 1, 'inconclusive'],
    ['unknown', 'main-text', 'failed', 1, 'inconclusive'],
    ['unknown', 'unknown', 'passed', 0, 'passed'],
    ['main-text', 'main-text', 'failed', 2, 'inconclusive'],
    ['main-text', 'main-text', 'missing', 1, 'unable-to-run'],
    ['main-text', 'main-text', 'interrupted', 1, 'interrupted'],
  ] as const)(
    'classifies %s vs %s on %s exit %d as %s',
    (base, observed, status, code, expected) => {
      expect(classify(base, observed, { kind: 'exit', code }, status)).toBe(expected);
    },
  );
  it('keeps signals and cancellations distinct from test failures', () => {
    expect(
      classify('main-text', 'main-text', { kind: 'signal', signal: 'SIGTERM' }, 'failed'),
    ).toBe('interrupted');
    expect(classify('main-text', 'main-text', { kind: 'exit', code: 1 }, 'failed', true)).toBe(
      'interrupted',
    );
  });
  it('refuses SQL, arbitrary build inputs and destructive shortcuts', () => {
    for (const v of [
      { command: 'db edit', edit: { kind: 'delete', key: 3, before: 0 } },
      { command: 'db edit', edit: { kind: 'update', before: 0, after: 0, sql: 'unsupported' } },
      { command: 'db rows', query: { table: 'other', limit: 10, direction: 'asc' } },
      { command: 'db rows', query: { table: 'orders', limit: 21, direction: 'asc' } },
      { command: 'app prepare', mount: 'directory' },
      { command: 'app replace', build: 'latest' },
      { command: 'app preview', browser: 'chromium', url: 'unsupported' },
      { command: 'env reset', source: 'original', loss: 'silent' },
      { command: 'rerun', browser: 'chromium', from: 'latest' },
    ])
      expect(Study.safeParse({ ...v, target: id }).success).toBe(false);
  });
  it('matches checked CLI and SDK edit inputs, preserving the actual row key', async () => {
    const client = openLocal();
    try {
      const args = parse(['db', 'edit', id, '--change', 'insert', '--key', '3', '--after', '20']);
      const a = studyRequest(args, id);
      expect(a).toEqual({
        command: 'db edit',
        target: id,
        edit: { kind: 'insert', key: 3, value: 20 },
      });
      if (a.command !== 'db edit') throw Error('missing edit');
      expect(editScope(projects.reservation, a.edit).row).toBe('1003');
      expect(editScope(projects.checkout, a.edit).row).toBe('debug-3');
      const controller = new AbortController();
      controller.abort();
      expect((await client.study.plan(a, { signal: controller.signal })).exit).toBe(130);
      expect(client.capabilities().filter((x) => x.command === 'db edit')[0]?.automation).toBe(
        false,
      );
    } finally {
      client.close();
    }
  });
  it('strictly scopes the one-row edit and masks the primary marker', () => {
    const marker = 'purchase-' + id;
    const before = new Map([
      ['orders', [marker + '\tpending\t2400']],
      ['payments', []],
      ['deliveries', []],
    ]);
    const after = structuredClone(before);
    after.set('orders', [marker + '\tpending\t2402']);
    const profile = projects.checkout;
    const change = prepareEdit(profile, before, { kind: 'update', before: 2400, after: 2402 });
    expect(change.after).toBe(hashRows(after));
    expect(JSON.stringify(compare(profile, before, after))).not.toContain(marker);
    expect(schema(profile).tables[0]!.columns[0]!.masked).toBe(true);
    expect(() => prepareEdit(profile, before, { kind: 'update', before: 2, after: 4 })).toThrow(
      'stale',
    );
  });
  it('shows the exact loss, removal and deletion controls', () => {
    expect(help('env reset')).toContain('--loss safety|discard');
    expect(help('env reconcile')).toContain('exact ID');
    expect(help('db edit')).toContain('--confirm delete-one');
  });
  it('separates elapsed progress from stage duration', () => {
    const n = Notice.parse({
      schema: 'freezeci.progress/1',
      stream: id,
      operation: id,
      stage: 'editing',
      sequence: 1,
      terminal: false,
      result: null,
      elapsedMs: 40,
    });
    const label = display(parse(['db', 'history', id, '--ascii'])).progress(
      { ...n, sequence: 2, stage: 'witness', elapsedMs: 76 },
      n,
    );
    expect(label).toContain('Elapsed 76 ms');
    expect(label).toContain('took 36 ms');
  });
});
