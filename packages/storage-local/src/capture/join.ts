import { z } from 'zod';
import { Outcome } from '@freezeci/contracts/v1';
import { selection } from '@freezeci/core';
import { reject, requireCheck } from './process.js';

export const identity = z.strictObject({
  testId: z.string().regex(/^[a-f0-9-]{8,96}$/),
  retry: z.int().min(0).max(6),
  repeat: z.int().min(0).max(1000),
  worker: z.int().min(0).max(10000),
  project: z.string().max(64),
  selector: z.string().max(96),
});
export type Key = z.infer<typeof identity>;
const status = Outcome.shape.status,
  expected = Outcome.shape.expected;
export const event = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('begin'),
    key: identity,
    browser: z.string().regex(/^\d+(\.\d+){2,3}$/),
  }),
  z.strictObject({ kind: z.literal('submit'), key: identity, handle: z.uuidv4() }),
  z.strictObject({
    kind: z.literal('before'),
    key: identity,
    handle: z.uuidv4(),
    status,
    expected,
    remaining: z.int().nonnegative(),
    manual: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('report'),
    key: identity,
    status,
    expected,
    attachment: z.enum(['excluded', 'unsupported', 'missing', 'invalid']),
  }),
]);
export type Event = z.infer<typeof event>;
export type Report = Extract<Event, { kind: 'report' }>;
export type Before = Extract<Event, { kind: 'before' }>;
export function decision(
  status: Outcome['status'],
  expected: Outcome['expected'],
  parent: boolean,
) {
  if (status === 'interrupted' || status === 'unknown') return 'unjoined';
  if (
    status === 'skipped' ||
    expected === 'skipped' ||
    (status === expected && expected === 'failed')
  )
    return 'skip';
  return selection(
    { schema: 'freezeci.outcome/1', status, expected, assertion: 'unknown' },
    parent && expected === 'passed',
  );
}
export function join(before: Before | undefined, report: Report | undefined) {
  if (!before || !report || report.status === 'unknown') reject('reporter');
  requireCheck(
    JSON.stringify(before.key) === JSON.stringify(report.key) &&
      report.status === before.status &&
      report.expected === before.expected,
    'conflict',
  );
  return Outcome.parse({
    schema: 'freezeci.outcome/1',
    status: report.status,
    expected: report.expected,
    assertion: 'unknown',
  });
}
export function attachment(enabled: boolean, kinds: readonly string[]) {
  if (!enabled) return 'excluded';
  if (!kinds.length) return 'missing';
  return kinds.length === 1 && kinds[0] === 'application/zip' ? 'unsupported' : 'invalid';
}
export function register(reports: Map<string, Report>, next: Report) {
  const key = JSON.stringify(next.key);
  const previous = reports.get(key);
  if (previous && JSON.stringify(previous) !== JSON.stringify(next)) reject('conflict');
  reports.set(key, next);
}
