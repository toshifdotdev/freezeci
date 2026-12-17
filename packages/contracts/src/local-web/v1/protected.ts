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
const action = z.enum(['pin', 'cancel', 'reconcile', 'organize']);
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
  project: z.enum(['checkout', 'reservation', 'start', 'workspace']),
  canPin: z.boolean(),
  history: z.boolean(),
  reason: z.enum(['ready', 'pinned', 'pending', 'hold', 'setup']),
  views: z.array(id).max(8),
});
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
const scale = z.enum(['100', '112.5', '125']);
const Presentation = z.strictObject({
  theme: z.enum(['System', 'Carbon', 'Frost']),
  density: z.enum(['Compact', 'Comfortable', 'Spacious']),
  motion: z.enum(['System', 'Standard', 'Reduced']),
  text: scale,
  code: scale,
  log: scale,
  layout: z.enum(['inspection', 'comparison', 'single']),
  split: z.int().min(25).max(75),
  rail: z.boolean(),
});
const Draft = z.strictObject({ revision: token, values: Presentation });
const Preferences = Draft.extend({
  schema: z.literal('freezeci.presentation/1'),
  source: z.enum(['defaults', 'saved']),
  bounds: z.strictObject({
    minSplit: z.literal(25),
    maxSplit: z.literal(75),
    scales: z.literal('100/112.5/125'),
  }),
});
const Diff = Draft.extend({ validation: token, changed: z.array(Presentation.keyof()).max(9) });
const Save = Draft.extend({ validation: token });
const Projects = z.strictObject({
  scope: token,
  epoch: token,
  project: Capabilities.shape.project,
  checkedAt: clock,
  source: z.literal('paired'),
});
const Overview = Projects.extend({
  health: z.enum(['ready', 'unsupported', 'unknown', 'stale', 'unavailable', 'denied']),
  reason: Capabilities.shape.reason,
  disk: z.union([
    z.strictObject({
      status: z.literal('unknown'),
      reason: z.enum(['not-inspected', 'unavailable']),
      source: z.literal('none'),
      checkedAt: clock,
    }),
    z.strictObject({
      status: z.literal('observed'),
      source: z.literal('filesystem'),
      checkedAt: clock,
      availableMiB: z.int().nonnegative(),
    }),
  ]),
  copies: z
    .strictObject({
      source: z.literal('receipts'),
      checkedAt: clock,
      retained: z.int().nonnegative(),
      lastRunning: z.int().nonnegative(),
      attention: z.int().nonnegative(),
    })
    .nullable(),
  activity: z.strictObject({
    source: z.literal('receipts'),
    checkedAt: clock,
    observed: z.int().min(0).max(50),
    more: z.boolean(),
  }),
});
const numericId = z.string().regex(/^[1-9][0-9]{0,23}$/);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
const historyFields = {
  repository: numericId.nullable(),
  branch: label.nullable(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .nullable(),
  pullRequest: z.int().min(1).nullable(),
  run: z.union([id, numericId]).nullable(),
  test: label.nullable(),
};
const historyStates = {
  trust: z.enum(['verified', 'unverified']),
  completeness: z.enum(['complete', 'partial', 'failed']),
  availability: z.enum(['original', 'full', 'database-only', 'unavailable']),
  status: z.enum(['passed', 'failed', 'timedOut', 'interrupted', 'skipped', 'unknown']),
  pinned: z.boolean(),
};
const Criteria = z.strictObject({
  term: label.nullable(),
  ...historyFields,
  trust: historyStates.trust.nullable(),
  completeness: historyStates.completeness.nullable(),
  availability: historyStates.availability.nullable(),
  pinned: historyStates.pinned.nullable(),
  status: historyStates.status.nullable(),
  retention: z.enum(['pinned', 'review', 'retained']).nullable(),
  from: clock.nullable(),
  through: clock.nullable(),
});
const title = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,30}[A-Za-z0-9])?$/);
const keyed = { name: title, revision: token };
const Change = z.union([
  z.strictObject({ ...keyed, kind: z.literal('save-view'), criteria: Criteria }),
  z.strictObject({ ...keyed, kind: z.enum(['delete-view', 'delete-collection']) }),
  z.strictObject({ ...keyed, kind: z.enum(['add', 'remove']), attempt: id }),
]);
const Saved = Projects.extend({
  revision: token,
  views: z.array(z.strictObject({ name: title, criteria: Criteria })).max(12),
  collections: z.array(z.strictObject({ name: title, size: z.int().min(1).max(50) })).max(12),
});
const Intent = z.union([
  z.strictObject({ action: z.literal('organize'), target: token, epoch: token, change: Change }),
  z.strictObject({ action: z.literal('pin'), target: token, epoch: token }),
  z.strictObject({ action: z.literal('pin'), target: token, epoch: token, attempt: id }),
  z.strictObject({
    action: z.literal('reconcile'),
    target: token,
    epoch: token,
    operation: id,
    sequence,
  }),
]);

const InvestigationSearch = Criteria.extend({
  collection: z.strictObject(keyed).nullable(),
  limit: z.int().min(1).max(50),
  cursor: token.nullable(),
});
const Investigations = Projects.extend({
  observedAt: clock,
  items: z
    .array(
      z.strictObject({
        ...historyFields,
        ...historyStates,
        attempt: id,
        pairedCapture: z.boolean(),
        saved: z.int().min(0).max(32).nullable(),
        relationship: z.enum(['unknown', 'none', 'linked']),
        related: z
          .strictObject({
            attempt: id,
            status: historyStates.status,
            retry: z.int().nonnegative().nullable(),
          })
          .nullable(),
        created: clock,
        retry: z.int().nonnegative().nullable(),
        reviewAt: clock,
      }),
    )
    .max(50),
  next: token.nullable(),
});
const Investigation = Projects.extend({
  attempt: id,
  manifest: token,
  signer: token,
  origin: z.enum(['local', 'manual', 'github-actions']),
  selection: z.enum(['original', 'full', 'database-only']),
  timing: z.strictObject({
    detectedAt: clock,
    exportStart: clock.nullable(),
    snapshotAt: clock.nullable(),
    exportEnd: clock.nullable(),
    cleanupStart: clock.nullable(),
    cleanupEnd: clock.nullable(),
    before: z.boolean().nullable(),
    after: z.boolean().nullable(),
    cleanup: z.enum(['succeeded', 'failed', 'unknown']),
    writes: z.enum(['quiesced', 'concurrent', 'unknown']),
    order: z.enum(['proved', 'unproved', 'manual']),
  }),
  retry: z.int().nonnegative(),
  test: label,
  status: historyStates.status,
  expected: z.enum(['passed', 'failed', 'skipped']),
  assertion: z.enum(['matched', 'mismatch', 'unknown']),
  created: clock,
  finalized: clock,
  completeness: historyStates.completeness,
  pinned: z.boolean(),
  reviewAt: clock,
});
const componentFields = {
  component: id,
  role: z.enum(['database', 'image', 'trace', 'log', 'screenshot']),
  requiredFor: z.enum(['both', 'full', 'optional']),
  state: z.enum(['present', 'missing', 'corrupt', 'omitted', 'failed', 'excluded']),
  reason: z
    .enum(['timeout', 'limit', 'unsafe', 'interrupted', 'missing', 'source-changed', 'policy'])
    .nullable(),
  bytes: z.int().min(1).max(200000000).nullable(),
  sha256: token.nullable(),
};
const Components = Projects.extend({
  attempt: id,
  manifest: token,
  items: z.array(z.strictObject(componentFields)).min(2).max(32),
});
const Component = Projects.extend({ attempt: id, manifest: token, ...componentFields });
const Discovery = z.strictObject({ source: z.enum(['workspace', 'checkout', 'reservation']) });
const alias = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const setting = z.enum(['project', 'default']);
const Candidate = z.strictObject({
  scope: token,
  epoch: token,
  checkedAt: clock,
  handle: id,
  source: Discovery.shape.source,
  name: alias.nullable(),
  playwright: z.boolean(),
  postgres: z.boolean(),
  application: alias.nullable(),
  database: alias.nullable(),
  supported: z.boolean(),
  config: z.enum(['absent', 'aligned', 'legacy', 'conflict', 'sample']),
  policy: z
    .strictObject({
      sources: z.strictObject({
        ci: setting,
        retry: setting,
        trace: setting,
        days: setting,
        limit: setting,
        timeout: setting,
        boundary: setting,
        mocks: setting,
      }),
      boundary: z.int().min(1).max(30000),
      mocks: z.int().min(0).max(12),
      days: z.int().min(1).max(36500),
      ci: z.enum(['unexpected-failures', 'disabled']),
      trace: z.enum(['excluded', 'approved']),
      retry: z.boolean(),
      limit: z.int().min(1).max(240000000),
      timeout: z.int().min(1).max(30000),
    })
    .nullable(),
});
export const dto = {
  Discovery,
  Candidate,
  Investigation,
  Components,
  Component,
  InvestigationSearch,
  Change,
  Saved,
  Investigations,
  Presentation,
  Draft,
  Preferences,
  Diff,
  Save,
  Projects,
  Overview,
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
