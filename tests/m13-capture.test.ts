import { attachment } from '../playwright/live/reporter.js';
import { it, expect } from 'vitest';
import {
  decision,
  join,
  register,
  type Before,
  type Report,
  type Key,
} from '../packages/storage-local/dist/capture/join.js';
import { budget } from '../packages/storage-local/dist/capture/boundary.js';
import { origin, type Target } from '../packages/storage-local/dist/capture/profile.js';
import { ArchiveCheck } from '../packages/storage-local/dist/capture/archive.js';
import { Frame } from '../packages/storage-local/dist/capture/postgres.js';
import { childResult } from '../packages/storage-local/dist/capture/host.js';
const key: Key = {
  testId: 'a0bc9844',
  selector: 'purchase',
  worker: 1,
  retry: 0,
  repeat: 0,
  project: 'chromium',
};
const before: Before = {
  kind: 'before',
  key,
  handle: 'ae36763d-7e7d-402b-a381-a402e7bdc725',
  status: 'failed',
  expected: 'passed',
  remaining: 30000,
  manual: false,
};
const report: Report = {
  kind: 'report',
  key,
  status: 'failed',
  expected: 'passed',
  attachment: 'excluded',
};
it('separates default eligibility, retry comparisons and known timeout boundaries', () => {
  expect(decision('passed', 'passed', false)).toBe('skip');
  expect(decision('failed', 'failed', true)).toBe('skip');
  expect(decision('skipped', 'passed', false)).toBe('skip');
  expect(decision('failed', 'passed', false)).toBe('unexpected');
  expect(decision('timedOut', 'passed', false)).toBe('unexpected');
  expect(decision('interrupted', 'passed', true)).toBe('unjoined');
  expect(decision('unknown', 'passed', false)).toBe('unjoined');
  expect(decision('passed', 'passed', true)).toBe('comparison');
});
it.each([0, 1, 3])(
  'joins %i retries backwards with distinct worker identity and keeps every actual failure',
  (count) => {
    const reports = new Map<string, Report>();
    const inputs = Array.from({ length: count + 1 }, (_, retry) => ({
      ...before,
      key: { ...key, worker: retry + 1, retry },
    }));
    for (const a of [...inputs].reverse()) register(reports, { ...report, key: a.key });
    for (const a of inputs)
      expect(join(a, reports.get(JSON.stringify(a.key))).status).toBe('failed');
    expect(reports.size).toBe(count + 1);
  },
);
it('refuses conflicting, missing and mismatched reports without inventing outcomes', () => {
  const records = new Map<string, Report>();
  register(records, report);
  register(records, report);
  expect(records.size).toBe(1);
  expect(() => register(records, { ...report, status: 'passed' })).toThrow('conflict');
  expect(() => join(before, undefined)).toThrow('reporter');
  expect(() => join(undefined, report)).toThrow('reporter');
  expect(() => join(before, { ...report, status: 'unknown' })).toThrow('reporter');
  for (const change of [
    { repeat: 1 },
    { project: 'other' },
    { testId: 'b0bc9844' },
    { worker: 4 },
    { retry: 4 },
  ])
    expect(() => join(before, { ...report, key: { ...key, ...change } })).toThrow('conflict');
});
it('refuses attachments it cannot independently screen', () => {
  expect(attachment(false, ['application/zip'])).toBe('excluded');
  expect(attachment(true, [])).toBe('missing');
  expect(attachment(true, ['application/zip'])).toBe('unsupported');
  expect(attachment(true, ['text/plain'])).toBe('invalid');
});
it('retains teardown time and never invents process success', () => {
  const limits = { exportMs: 10000, boundaryMs: 30000, captureBytes: 1200000 };
  expect(() => budget(5999, limits)).toThrow('timeout');
  expect(budget(8000, limits)).toBe(3000);
  expect(budget(32000, limits)).toBe(10000);
  expect(childResult(null, null)).toEqual({ kind: 'unknown' });
  expect(childResult(1, null)).toEqual({ kind: 'exit', code: 1 });
  expect(childResult(null, 'SIGTERM')).toEqual({ kind: 'signal', signal: 'SIGTERM' });
});
it('requires the correct protected runner origin and reviewed revision', () => {
  const target: Target = {
    project: 'test',
    revision: 'a'.repeat(40),
    retries: 1,
    mode: 'ci',
    shard: 'first',
  };
  const env = {
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    GITHUB_REPOSITORY: 'toshifdotdev/freezeci',
    GITHUB_REPOSITORY_ID: '1494777878',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_JOB: 'check',
    GITHUB_ACTOR_ID: '222249489',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_SHA: target.revision,
    FREEZECI_APPROVED_SHA: target.revision,
    GITHUB_WORKFLOW_REF: 'toshifdotdev/freezeci/.github/workflows/m1-3.yml@refs/heads/main',
  };
  expect(origin(target, env).kind).toBe('github-actions');
  for (const field of Object.keys(env))
    expect(() => origin(target, { ...env, [field]: 'wrong' })).toThrow('origin');
});
it('accepts every snapshot frame split and rejects trailing bytes, oversize and malformed tar headers', () => {
  const message = Buffer.from('{"snapshot":"x"}\x1e');
  for (let i = 0; i < message.length; i++) {
    const f = new Frame();
    expect(f.feed(message.subarray(0, i))).toBeUndefined();
    expect(f.feed(message.subarray(i))).toEqual({ snapshot: 'x' });
  }
  expect(() => new Frame().feed(Buffer.concat([message, Buffer.from('invalid')]))).toThrow(
    'snapshot',
  );
  expect(() => new Frame().feed(Buffer.alloc(33000))).toThrow('snapshot');
  expect(() => new ArchiveCheck().push(Buffer.alloc(512, 1))).toThrow('archive');
});
