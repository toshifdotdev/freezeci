import { z } from 'zod';

export const RELEASE = '0.0.0-m0.1';
export const FIXTURE = 'pr184-v1';
export const POSTGRES =
  'postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73';
export const BASE = 'node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5';
export const PG_VERSION = '17.11';
export const NODE_VERSION = '22.23.2';
export const PLAYWRIGHT_VERSION = '1.66.0';
export const CHROMIUM_VERSION = '160.0.8195.19';
export const PLATFORM = 'linux/amd64';
export const MAX = {
  dumpBytes: 4 * 1024 ** 2,
  traceBytes: 8 * 1024 ** 2,
  imageBytes: 200_000_000,
  bundleBytes: 240_000_000,
  dumpTimeoutMs: 30_000,
  manifestBytes: 64 * 1024,
} as const;

const limit = (max: number) => z.int().min(1).max(max);

// Deliberately closed. A YAML edit cannot opt a second database, hook or destination into M0.
export const Policy = z.strictObject({
  schema: z.literal(1),
  fixture: z.literal(FIXTURE),
  trust: z.literal('local-reviewed-synthetic'),
  isolation: z.literal('disposable-per-run'),
  cleanup: z.literal('owned-after-each'),
  destination: z.literal('local'),
  capture: z.literal('unexpected-failures'),
  trace: z.enum(['synthetic-only', 'excluded']),
  payments: z.literal('in-process-fake'),
  outbound: z.literal('denied'),
  limits: z.strictObject({
    dumpTimeoutMs: limit(MAX.dumpTimeoutMs),
    dumpBytes: limit(MAX.dumpBytes),
    traceBytes: limit(MAX.traceBytes),
    imageBytes: limit(MAX.imageBytes),
    bundleBytes: limit(MAX.bundleBytes),
  }),
});
export type Policy = z.infer<typeof Policy>;

export const Sha = z.string().regex(/^[0-9a-f]{64}$/);
export const Digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const Id = z.uuidv4();
export const Project = z.string().regex(/^fzm0[a-f0-9]{32}$/);
export const Marker = z.string().regex(/^pr184-[a-f0-9]{32}-[01]$/);
export const Retry = z.union([z.literal(0), z.literal(1)]);
export type Retry = z.infer<typeof Retry>;
export function markerFor(runId: string, retry: Retry) {
  return Marker.parse('pr184-' + Id.parse(runId).replaceAll('-', '') + '-' + retry);
}
export const ClockTime = z.iso.datetime({ precision: 3 });
export const Fault = z.enum([
  'none',
  'timeout',
  'disk-full',
  'trace-lost',
  'earlier-cleanup',
  'concurrent',
  'rollback',
  'interrupted',
  'assert-both',
]);
export type Fault = z.infer<typeof Fault>;
export const safeName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9._-]+$/);

export const Origin = z
  .strictObject({
    kind: z.enum(['local', 'github-actions']),
    repository: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/)
      .nullable(),
    checkout: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .nullable(),
    branch: z
      .string()
      .max(180)
      .regex(/^[\w./-]+$/)
      .nullable(),
    providerRun: z
      .string()
      .regex(/^\d{1,24}$/)
      .nullable(),
    workflowAttempt: z.int().positive().nullable(),
    job: safeName,
    matrix: z.null(),
    shard: z.null(),
    pullRequest: z.int().positive().nullable(),
    scenario: z.literal('PR 184'),
  })
  .refine((o) =>
    o.kind === 'local'
      ? o.providerRun === null && o.workflowAttempt === null
      : Boolean(o.repository && o.providerRun && o.checkout && o.workflowAttempt && o.branch),
  );
export type Origin = z.infer<typeof Origin>;
