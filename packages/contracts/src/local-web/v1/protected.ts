import { z } from 'zod';
import { Build, Version } from './index.js';

// This opt-in subpath is deliberately separate from the data-free v1 probe.
const id = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const clock = z.int().nonnegative().max(8640000000000000);
const sequence = z.int().min(0).max(20000);
const reference = z.string().regex(/^[a-f0-9]{12}$/);
const action = z.enum(['pin', 'cancel', 'reconcile']);
const lease = z.strictObject({
  nonces: z.array(token).min(1).max(8),
  now: clock,
  idleUntil: clock,
  expires: clock,
  epoch: token,
  leaseMs: z.int().min(1).max(5000),
});
const Exchange = z.strictObject({
  code: z.string().regex(/^[0-9a-f]{32}$/),
  build: Build,
  challenge: token,
  publicKey: token,
});
const Session = lease.extend({ session: id, bearer: token });
const Capabilities = lease.extend({
  target: token,
  project: z.enum(['checkout', 'reservation']),
  canPin: z.boolean(),
  reason: z.enum(['ready', 'pinned', 'pending', 'hold']),
  views: z.array(id).max(8),
});
const Intent = z.union([
  z.strictObject({ action: z.literal('pin'), target: token, epoch: token }),
  z.strictObject({
    action: z.literal('reconcile'),
    target: token,
    epoch: token,
    operation: id,
    sequence,
  }),
]);
const Cancellation = z.strictObject({ target: token, epoch: token, sequence });
const Plan = z.strictObject({
  plan: id,
  operation: id,
  submission: id,
  reference,
  action,
  subject: id.nullable(),
  decision: z.enum(['waiting', 'approved', 'denied', 'expired', 'consumed']),
  expires: clock,
});
const Submit = z.strictObject({ plan: id, submission: id, operation: id, reference });
const Receipt = z.strictObject({
  id,
  exit: z.int().min(0).max(255),
  result: z.enum(['complete', 'cancelled', 'failed']),
  reason: z.enum(['none', 'denied', 'expired', 'cancelled', 'conflict', 'unavailable']),
});
const Status = z.strictObject({
  operation: id,
  action,
  subject: id.nullable(),
  created: clock,
  sequence,
  state: z.enum([
    'queued',
    'started',
    'uncertain',
    'denied',
    'expired',
    'cancelled',
    'complete',
    'failed',
    'abandoned',
  ]),
  receipt: Receipt.nullable(),
  cancellable: z.boolean(),
  recoverable: z.boolean(),
});
const Page = z.strictObject({ items: z.array(Status).max(50), next: token.nullable() });
const Frame = z.strictObject({
  v: z.literal(1),
  operation: id,
  stream: id,
  sequence: z.int().min(1).max(20000),
  stage: z.enum(['authorized', 'finished']),
  elapsedMs: clock,
  cursor: token,
  terminal: z.boolean(),
  receiptId: id.nullable(),
});
const ResponseProblem = z.strictObject({
  schema: z.literal('freezeci.local-web.problem/1'),
  requestId: id,
  reason: z.enum([
    'invalid',
    'expired',
    'boundary',
    'missing',
    'method',
    'conflict',
    'limit',
    'media',
    'ineligible',
    'busy',
    'unavailable',
  ]),
  retryable: z.boolean(),
  next: z.enum(['stop', 'pair', 'refresh', 'retry-read']),
});
export const dto = {
  Build,
  Version,
  Exchange,
  Session,
  Capabilities,
  Intent,
  Cancellation,
  Plan,
  Submit,
  Status,
  Page,
  Frame,
  ResponseProblem,
};
export type Wire = { [K in keyof typeof dto]: z.infer<(typeof dto)[K]> };
