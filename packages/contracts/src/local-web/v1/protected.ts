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
const control = z.enum([
  'env stop',
  'env resume',
  'env inspect',
  'env recover',
  'env remove',
  'env idle-stop',
]);
const archive = z.enum([
  'checkpoint verify',
  'checkpoint branch',
  'checkpoint restore',
  'checkpoint remove',
]);
const checkpointLabel = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const application = z.enum(['app logs', 'app inspect', 'app files', 'app preview', 'app prepare']);
const action = z.enum([
  'exchange export',
  'rerun',
  'finding list',
  'finding record',
  'db edit',
  'db reconcile',
  'db query',
  ...application.options,
  'app replace',
  ...archive.options,
  'checkpoint compare',
  'checkpoint create',
  'env duplicate',
  'env reset',
  ...control.options,
  'pin',
  'cancel',
  'reconcile',
  'organize',
  'facts',
  'restore-full',
  'restore-database',
]);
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
  workingCopies: z.boolean(),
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
    'reconciled-retained',
    'reconciled-committed',
    'reconciled-rolled-back',
    'reconciled-removed',
    'reconciled-published',
    'reconciled-aborted',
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
  stage: z.enum([
    'authorized',
    'encrypt',
    'commit',
    'authentication',
    'decryption',
    'archive',
    'database',
    'tools',
    'isolation-before',
    'inventory',
    'import',
    'schema',
    'facts',
    'application',
    'isolation-after',
    'smoke',
    'original-again',
    'readiness',
    'isolation',
    'read-only-state',
    'resume-db',
    'resume-app',
    'stop',
    'removal',
    'safe-stop',
    'browser',
    'rerun',
    'editing',
    'witness',
    'snapshot',
    'switch',
    'retire',
    'finished',
  ]),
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
const Checkpoints = Projects.extend({
  compareRows: z.boolean(),
  items: z
    .array(
      z.strictObject({
        handle: id,
        number: z.int().min(1).max(20),
        label: checkpointLabel,
        generation: z.int().positive(),
        revision: z.int().nonnegative(),
        created: clock,
        bytes: z.int().positive(),
        mode: z.enum(['full', 'database-only']),
        replacement: z.boolean(),
        parent: z.int().min(1).max(20).nullable(),
        ancestor: z.boolean(),
        dependents: z.int().nonnegative(),
      }),
    )
    .max(20),
  more: z.boolean(),
});
const Environments = Projects.extend({
  attempt: id,
  checkpoints: z.boolean(),
  items: z
    .array(
      z.strictObject({
        handle: id,
        number: z.int().min(1).max(20),
        mode: z.enum(['full', 'database-only']),
        generation: z.int().positive(),
        revision: z.int().nonnegative(),
        phase: z.enum([
          'creating',
          'running',
          'stopping',
          'stopped',
          'starting',
          'removing',
          'attention',
        ]),
        modified: z.boolean(),
        verifiedAt: clock.nullable(),
        verified: z.boolean(),
        diskBytes: z.int().nonnegative(),
        lastActive: clock,
        recovery: z.enum(['residual', 'pending-edit', 'attention', 'none']),
        replacement: z.boolean(),
        editDatabase: z.boolean(),
        lastEdit: z
          .strictObject({
            revision: z.int().positive(),
            kind: z.enum(['insert', 'update', 'delete']),
            outcome: z.enum(['committed', 'rolled-back']),
            at: clock,
          })
          .nullable(),
        reviewDatabase: z.boolean(),
        reviewFacts: z.boolean(),
        origin: z.enum(['checkpoint', 'working-copy', 'original']),
        fromGeneration: z.int().positive().nullable(),
        lastAction: z.enum([
          'restore',
          'stop',
          'resume',
          'inspect',
          'remove',
          'recover',
          'promote',
          'idle-stop',
        ]),
        outcome: z.enum(['complete', 'failed', 'cancelled', 'blocked', 'degraded']).nullable(),
        verification: z.strictObject({
          passed: z.int().nonnegative(),
          failed: z.int().nonnegative(),
          skipped: z.int().nonnegative(),
        }),
        reviewRuns: z.boolean(),
        reviewLogs: z.boolean(),
        reviewApplication: z.boolean(),
        prepared: id.nullable(),
        controls: z.array(control).max(6),
        idleMinutes: z.int().min(0).max(1440),
        edits: z.int().nonnegative(),
      }),
    )
    .max(20),
  more: z.boolean(),
});
const byteCount = z.int().nonnegative();
const operationCounts = z.strictObject({
  unknown: byteCount,
  failed: byteCount,
  active: byteCount,
});
const DiagnosticSelection = z.strictObject({
  health: z.boolean(),
  operations: z.boolean(),
  resources: z.boolean(),
  copies: z.boolean(),
});
const Diagnostics = Projects.extend({
  access: z.strictObject({
    sessions: z.int().min(1).max(4),
    idleUntil: clock,
    expires: clock,
    workingCopies: z.boolean(),
  }),
  ...operationCounts.shape,
  reason: Capabilities.shape.reason,
  availableMiB: byteCount.nullable(),
  attention: byteCount.nullable(),
});
const DiagnosticReport = Projects.extend({
  review: reference.nullable(),
  fields: z.strictObject({
    health: Capabilities.shape.reason.nullable(),
    operations: operationCounts.nullable(),
    availableMiB: byteCount.nullable(),
    copiesNeedingAttention: byteCount.nullable(),
  }),
});
const Storage = Projects.extend({
  images: byteCount,
  databases: byteCount,
  logical: byteCount,
  uniquePayload: byteCount,
  deduplicationSavings: byteCount,
  physical: byteCount,
  reserved: byteCount,
  capacity: byteCount,
  minimumFree: byteCount,
  recoveryHeadroom: byteCount,
  available: byteCount,
  diskFree: byteCount,
  workingVolumesLastObserved: byteCount,
  checkpoints: byteCount,
  pinned: byteCount,
  staged: byteCount,
  quarantined: byteCount,
  pendingDeletion: byteCount,
  backup: byteCount,
  totalLibrary: byteCount,
  externalStaging: byteCount,
  residualFiles: byteCount,
  missingOrWrongLength: byteCount,
  transferReservations: byteCount,
  retentionDays: z.int().min(1).max(36500),
  warningPercent: byteCount,
  criticalPercent: byteCount,
});
const StorageSelection = z.strictObject({ target: token, epoch: token });
const Dependencies = Projects.extend({
  reviewAt: clock,
  days: z.int().positive(),
  eligible: z.boolean(),
  pinned: z.boolean(),
  active: byteCount,
  modified: byteCount,
  checkpoints: byteCount,
  pending: z.boolean(),
  integrity: z.enum(['unknown', 'blocked', 'observed']),
  parts: z
    .array(
      z.strictObject({
        role: z.enum(['image', 'database', 'trace', 'log', 'screenshot', 'other']),
        bytes: byteCount,
        present: z.boolean(),
        shared: z.boolean(),
      }),
    )
    .max(32),
  estimate: byteCount,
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
const hypothesis = z.enum(['seed-sensitive', 'build-sensitive', 'intermittent', 'unresolved']);
const conclusion = z.enum(['open', 'inconclusive', 'supported', 'contradicted']);
const reason = z.enum(['main-text', 'submit-rejected', 'unknown']);
const runNumber = z.int().min(1).max(20);
const RunHistory = Projects.extend({
  contrast: z.enum(['supported', 'contradicted']).nullable(),
  operation: id,
  handle: id,
  generation: z.int().positive(),
  revision: z.int().nonnegative(),
  more: z.boolean(),
  otherFindings: z.boolean(),
  runs: z
    .array(
      z.strictObject({
        at: clock,
        generation: z.int().positive(),
        revision: z.int().nonnegative(),
        from: z.enum(['captured', 'clean']),
        changed: z.boolean(),
        dirty: z.boolean(),
        source: runNumber,
        profile: runNumber,
        build: runNumber,
        seed: runNumber,
        classification: z.enum([
          'matching-failure',
          'different-failure',
          'passed',
          'unable-to-run',
          'inconclusive',
          'interrupted',
        ]),
        status: z.enum([
          'passed',
          'failed',
          'timedOut',
          'skipped',
          'interrupted',
          'missing',
          'unknown',
        ]),
        version: z.literal(1),
        baseline: reason,
        observed: reason,
        browser: z.boolean(),
        exit: z.union([
          z.strictObject({ kind: z.literal('exit'), code: z.int().min(0).max(255) }),
          z.strictObject({ kind: z.enum(['signal', 'unknown']) }),
        ]),
      }),
    )
    .max(20),
  findings: z
    .array(
      z.strictObject({
        at: clock,
        run: runNumber,
        other: runNumber.nullable(),
        hypothesis,
        review: conclusion,
      }),
    )
    .max(20),
});
const ServiceEvents = Projects.extend({
  operation: id,
  generation: z.int().positive(),
  revision: z.int().nonnegative(),
  at: clock.nullable(),
  events: z
    .array(
      z.strictObject({
        stage: z.string().regex(/^[a-z][a-z-]{0,31}$/),
        state: z.enum(['pass', 'skipped', 'failed']),
        ms: z.int().nonnegative(),
      }),
    )
    .max(16),
});
const FactRequest = z.strictObject({ operation: id });
const count = z.int().min(0).max(101);
const field = z.enum([
  'status',
  'amount_cents',
  'delivery',
  'sku',
  'available',
  'qty',
  'entry',
  'delta',
]);

const selection = z.strictObject({
  table: z.enum(['orders', 'payments', 'deliveries', 'inventory', 'reservations', 'adjustments']),
  page: z.int().min(1).max(11),
  changesOnly: z.boolean(),
});
const projected = z
  .array(z.string().regex(/^(?:[a-z][a-z0-9_-]{0,47}|-?[0-9]{1,10})$/))
  .min(1)
  .max(3)
  .nullable();
const ComparisonResult = Projects.extend({
  detail: selection
    .extend({
      fields: z.array(field).min(1).max(3),
      total: z.int().min(0).max(202),
      records: z.array(z.strictObject({ join: id, before: projected, after: projected })).max(20),
    })
    .nullable(),
  operation: id,
  tables: z
    .array(
      z.strictObject({
        table: z.enum([
          'orders',
          'payments',
          'deliveries',
          'inventory',
          'reservations',
          'adjustments',
        ]),
        left: count,
        right: count,
        added: count,
        removed: count,
        modified: count,
      }),
    )
    .length(3),
});
const FactResult = Projects.extend({
  operation: id,
  generation: z.int().positive(),
  revision: z.int().nonnegative(),
  row: z.union([
    z.strictObject({
      table: z.literal('orders'),
      at: clock,
      status: z.enum(['pending', 'confirmed']),
      amountCents: z.int().min(0).max(99999),
    }),
    z.strictObject({
      table: z.literal('inventory'),
      at: clock,
      sku: z.int().min(1).max(99999),
      available: z.int().min(0).max(99999),
    }),
  ]),
});
const selectedCopy = {
  handle: id,
  generation: z.int().positive(),
  revision: z.int().nonnegative(),
};
const DatabaseQuery = z.strictObject({
  table: z.enum(['orders', 'payments', 'deliveries', 'inventory', 'reservations', 'adjustments']),
  fields: z.array(field).min(1).max(3),
  direction: z.enum(['asc', 'desc']),
  limit: z.int().min(1).max(20),
  filter: z.strictObject({ field, equals: z.string().regex(/^[a-z0-9_-]{1,48}$/) }).nullable(),
});
const DatabasePage = Projects.extend({
  review: reference.nullable(),
  operation: id,
  ...selectedCopy,
  query: DatabaseQuery,
  at: clock,
  offset: z.int().min(0).max(100),
  total: z.int().min(0).max(101),
  rows: z
    .array(
      z
        .array(z.string().regex(/^(?:[a-z][a-z0-9_-]{0,47}|-?[0-9]{1,10})$/))
        .min(1)
        .max(3),
    )
    .max(20),
});
const QueryResult = z.union([FactResult, DatabasePage]);
const amount = z.int().min(0).max(10000),
  debugKey = z.int().min(3).max(99);
const DatabaseEdit = z.union([
  z.strictObject({ kind: z.literal('update'), before: amount, after: amount }),
  z.strictObject({ kind: z.literal('insert'), key: debugKey, value: amount }),
  z.strictObject({
    kind: z.literal('delete'),
    key: debugKey,
    before: amount,
    confirm: z.literal('delete-one'),
  }),
]);
const Intent = z.union([
  z.strictObject({
    action: z.literal('exchange export'),
    attempt: id,
    target: token,
    epoch: token,
    mode: z.enum(['full', 'database-only']),
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('db edit'),
    edit: DatabaseEdit,
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('db reconcile'),
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('db query'),
    query: DatabaseQuery,
    pageFrom: z.strictObject({ operation: id, move: z.enum(['next', 'previous']) }).nullable(),
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('rerun'),
    from: z.enum(['clean', 'captured']),
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('finding list'),
  }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('finding record'),
    history: id,
    run: runNumber,
    other: runNumber.nullable(),
    hypothesis,
    review: conclusion,
  }),
  z.strictObject({ target: token, epoch: token, ...selectedCopy, action: application }),
  z.strictObject({
    target: token,
    epoch: token,
    ...selectedCopy,
    action: z.literal('app replace'),
    build: id,
  }),
  z.strictObject({
    target: token,
    epoch: token,
    action: z.literal('checkpoint compare'),
    checkpoint: id,
    other: id,
    selection: selection.nullable(),
  }),
  z.strictObject({ target: token, epoch: token, action: archive, checkpoint: id }),
  z.strictObject({
    target: token,
    epoch: token,
    action: z.literal('checkpoint create'),
    ...selectedCopy,
    label: checkpointLabel,
  }),
  z.strictObject({
    target: token,
    epoch: token,
    action: z.literal('env duplicate'),
    ...selectedCopy,
  }),
  z.strictObject({
    target: token,
    epoch: token,
    action: z.literal('env reset'),
    ...selectedCopy,
    checkpoint: id.nullable(),
    loss: z.enum(['safety', 'discard']),
  }),
  z.strictObject({
    action: control,
    target: token,
    epoch: token,
    handle: id,
    generation: z.int().positive(),
    revision: z.int().nonnegative(),
  }),
  z.strictObject({
    action: z.enum(['restore-full', 'restore-database']),
    target: token,
    epoch: token,
    attempt: id,
  }),
  z.strictObject({
    action: z.literal('facts'),
    target: token,
    epoch: token,
    handle: id,
    generation: z.int().positive(),
    revision: z.int().nonnegative(),
  }),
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
  reviewExport: z.enum(['full', 'database-only']).nullable(),
  reviewRestore: z.boolean(),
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
const Configuration = z.strictObject({
  handle: id,
  selector: alias.nullable(),
  days: z.int().min(1).max(36500),
  limit: z.int().min(1).max(240000000),
  timeout: z.int().min(1).max(30000),
  ci: z.enum(['disabled', 'unexpected-failures']),
  trace: z.enum(['approved', 'excluded']),
  retry: z.boolean(),
});
const ConfigurationReview = Configuration.extend({
  scope: token,
  epoch: token,
  checkedAt: clock,
  effect: z.enum(['create', 'replace', 'unchanged', 'patch']),
  policy: token,
  boundary: z.int().min(1).max(30000),
});
export const dto = {
  Configuration,
  ConfigurationReview,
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
  Diagnostics,
  DiagnosticSelection,
  DiagnosticReport,
  Storage,
  StorageSelection,
  Dependencies,
  Overview,
  Environments,
  Checkpoints,
  RunHistory,
  ServiceEvents,
  FactRequest,
  FactResult,
  DatabaseEdit,
  DatabaseQuery,
  DatabasePage,
  QueryResult,
  ComparisonResult,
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
