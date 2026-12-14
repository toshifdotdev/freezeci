import { z } from 'zod';
import { decodeDocument } from '../../v1/json.js';

// No native envelope, authorization material, free-form text or generic payload.
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const requestId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
export const Build = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  contract: digest,
  major: z.literal(1),
  minimumMinor: z.literal(0),
  maximumMinor: z.literal(0),
});
export type Build = z.infer<typeof Build>;

export const Version = z.strictObject({
  schema: z.literal('freezeci.local-web.version/1'),
  build: Build,
  challenge: digest,
});
export type Version = z.infer<typeof Version>;
const failure = { schema: z.literal('freezeci.local-web.problem/1'), requestId };
export const Problem = z.union([
  z.strictObject({
    ...failure,
    reason: z.literal('invalid'),
    retryable: z.literal(false),
    next: z.literal('stop'),
  }),
  z.strictObject({
    ...failure,
    reason: z.literal('incompatible'),
    retryable: z.literal(false),
    next: z.literal('check-installation'),
  }),
  z.strictObject({
    ...failure,
    reason: z.literal('unavailable'),
    retryable: z.literal(true),
    next: z.literal('retry-read'),
  }),
]);
export type Problem = z.infer<typeof Problem>;

// Only a locally observed component may enter this projection.
const attempt = {
  schema: z.literal('freezeci.local-web.attempt/1'),
  attempt: requestId,
  component: requestId,
  observedAt: z.iso.datetime({ precision: 3 }),
  authority: z.literal('local'),
  expected: z.enum(['passed', 'failed', 'skipped']),
  availability: z.enum([
    'unknown',
    'available',
    'missing',
    'inaccessible',
    'corrupt',
    'expired',
    'deleted',
    'excluded',
  ]),
};
export const AttemptSummary = z.union([
  z.strictObject({
    ...attempt,
    status: z.literal('passed'),
    assertion: z.enum(['matched', 'unknown']),
  }),
  z.strictObject({
    ...attempt,
    status: z.literal('failed'),
    assertion: z.enum(['mismatch', 'unknown']),
  }),
  z.strictObject({
    ...attempt,
    status: z.enum(['timedOut', 'interrupted', 'skipped', 'unknown']),
    assertion: z.literal('unknown'),
  }),
]);
export type AttemptSummary = z.infer<typeof AttemptSummary>;

export const versionLimit = 1024;

// Decode bytes before JSON.parse can discard duplicate keys. Keep the failure
// surface uniform. Never return schema errors containing reflected input.
export function negotiate(expected: Build, bytes: Uint8Array): Version | null {
  if (bytes.byteLength > versionLimit) return null;
  try {
    const local = Build.parse(expected);
    const version = Version.parse(decodeDocument(bytes));
    const remote = version.build;
    if (
      local.revision === remote.revision &&
      local.contract === remote.contract &&
      local.major === remote.major &&
      local.minimumMinor === remote.minimumMinor &&
      local.maximumMinor === remote.maximumMinor
    )
      return version;
  } catch {
    return null;
  }
  return null;
}
