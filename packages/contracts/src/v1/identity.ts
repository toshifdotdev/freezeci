import { z } from 'zod';

export const Id = z.uuidv4().refine((s) => s === s.toLowerCase());
export const Label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
export const Hash = z.string().regex(/^[a-f0-9]{64}$/);
export const Timestamp = z.iso
  .datetime({ precision: 3 })
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v);
export const Count = z.int().nonnegative();
const git = z.string().regex(/^[a-f0-9]{40}$/);
const numericId = z.string().regex(/^[1-9][0-9]{0,23}$/);
const local = z.strictObject({
  kind: z.enum(['local', 'manual']),
  authority: z.literal('reported'),
  branch: Label.nullable(),
  runId: Id,
  checkout: git.nullable(),
  dirty: z.boolean().nullable(),
});
const github = z.strictObject({
  kind: z.literal('github-actions'),
  authority: z.literal('runner-reported'),
  branch: Label,
  repositoryId: numericId,
  workflow: Label,
  runId: numericId,
  workflowAttempt: z.int().positive(),
  job: Label,
  matrix: Hash.nullable(),
  shard: Label.nullable(),
  checkout: git,
  dirty: z.literal(false),
  pullRequest: z.int().positive().nullable(),
});
export const Attempt = z
  .strictObject({
    schema: z.literal('freezeci.attempt/1'),
    projectId: Id,
    executionId: Id,
    investigationId: Id,
    captureId: Id,
    origin: z.discriminatedUnion('kind', [local, github]),
    test: Label,
    project: Label,
    browser: Label.nullable(),
    repeat: Count,
    retry: Count,
  })
  .refine((a) => {
    const ids = [a.projectId, a.executionId, a.investigationId, a.captureId];
    if (a.origin.kind !== 'github-actions') ids.push(a.origin.runId);
    return new Set(ids).size === ids.length;
  });
export type Attempt = z.infer<typeof Attempt>;
export const Outcome = z
  .strictObject({
    schema: z.literal('freezeci.outcome/1'),
    status: z.enum(['passed', 'failed', 'timedOut', 'interrupted', 'skipped', 'unknown']),
    expected: z.enum(['passed', 'failed', 'skipped']),
    assertion: z.enum(['matched', 'mismatch', 'unknown']),
  })
  .refine(
    (o) =>
      o.assertion === 'unknown' ||
      (o.assertion === 'matched' ? o.status === 'passed' : o.status === 'failed'),
  );
export type Outcome = z.infer<typeof Outcome>;
export const RunResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exit'), code: z.int().min(0).max(255) }),
  z.strictObject({ kind: z.literal('signal'), signal: z.string().regex(/^SIG[A-Z0-9]{1,15}$/) }),
  z.strictObject({ kind: z.literal('unknown') }),
]);
export type RunResult = z.infer<typeof RunResult>;
