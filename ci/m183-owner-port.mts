// Only the disposable owner preview substitutes this file for src/client.ts.
// The real transport in port.ts is a type input only. All records, identifiers,
// observations and decisions below are synthetic and confined to this tab.
import { accepts, descriptor, type Wire } from '@freezeci/contracts/descriptor';
import type { Client } from './port.ts';
export type { Client };

export class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Request refused');
    this.status = status;
  }
}

const setupPath = () => location.pathname === '/start/' || location.pathname === '/projects/';
const paths = new Set([
  '/',
  '/overview/',
  '/investigations/',
  '/investigation/',
  '/evidence/',
  '/restore/',
  '/environments/',
  '/workbench/',
  '/database/',
  '/logs/',
  '/runner/',
  '/storage/',
  '/diagnostics/',
  '/settings/',
]);

export function trusted() {
  return (
    window.top === window &&
    window.isSecureContext &&
    document.visibilityState === 'visible' &&
    location.protocol === 'http:' &&
    location.hostname === '127.0.0.1' &&
    location.href === location.origin + location.pathname &&
    (setupPath() || paths.has(location.pathname)) &&
    !navigator.serviceWorker?.controller
  );
}

function checked<K extends keyof Wire>(key: K, value: Wire[K]): Wire[K] {
  if (!accepts(descriptor.schemas[key], value)) throw new Refused(0);
  return structuredClone(value);
}

// Predictable placeholders only. None can be exchanged for access.
function label(n: number) {
  return (0x4ab82c10 + n * 0x15197).toString(16).padStart(8, '0').slice(-8);
}
function id(n: number) {
  return label(n) + '-0000-4000-8000-' + n.toString(16).padStart(12, '0');
}
const digest = (n: number) => label(n).repeat(8);
const anchor = Date.parse('2026-12-17T10:42:00Z');
const ago = (minutes: number) => anchor - minutes * 60000;
const day = 86400000;
const retentionDays = 7;
const reviewMs = 4000;
const MiB = 1048576;
const pairedAttempt = id(184);
const project: Wire['Projects'] = {
  project: 'checkout',
  source: 'paired',
  scope: digest(1),
  epoch: digest(2),
  checkedAt: anchor,
};

type Attempt = Wire['Investigations']['items'][number];
type Part = Wire['Components']['items'][number];
type Status = Wire['Status'];
type Criteria = Wire['Saved']['views'][number]['criteria'];
const criteria: Criteria = {
  term: null,
  repository: null,
  branch: null,
  revision: null,
  pullRequest: null,
  run: null,
  test: null,
  trust: null,
  completeness: null,
  availability: null,
  pinned: null,
  status: null,
  retention: null,
  from: null,
  through: null,
};
const collection = 'Checkout review';
const savedRevision = digest(3);

function capture(pr: number, branch: string, created: number, retry = 0) {
  const number = pr + retry * 1000;
  const attempt = id(number);
  const pairedCapture = attempt === pairedAttempt;
  const linked = pr === 184;
  const partial = pr === 182;
  const imported = pr === 180;
  const pinned = pr === 183 || pr === 180;
  const status = retry ? 'passed' : pr === 178 ? 'timedOut' : 'failed';
  const manifest = digest(number);
  const items: Part[] = [
    {
      component: id(number * 10),
      role: 'database',
      requiredFor: 'both',
      state: 'present',
      reason: null,
      bytes: 7216 + number,
      sha256: digest(number * 10),
    },
    {
      component: id(number * 10 + 1),
      role: 'image',
      requiredFor: 'full',
      state: imported ? 'omitted' : 'present',
      reason: null,
      bytes: 96714880,
      sha256: digest(21),
    },
    {
      component: id(number * 10 + 2),
      role: 'trace',
      requiredFor: 'optional',
      state: partial ? 'failed' : 'excluded',
      reason: partial ? 'timeout' : 'policy',
      bytes: null,
      sha256: null,
    },
  ];
  const row: Attempt = {
    attempt,
    pairedCapture,
    created,
    pinned,
    retry,
    status,
    repository: '718',
    branch,
    revision: label(pr).repeat(5),
    pullRequest: pr,
    run: String(8100 + pr),
    test: 'checkout-confirms',
    trust: 'verified',
    completeness: partial ? 'partial' : 'complete',
    availability: imported ? 'database-only' : 'original',
    saved: 2,
    relationship: linked ? 'linked' : 'none',
    related: linked
      ? {
          attempt: retry ? pairedAttempt : id(1184),
          status: retry ? 'failed' : 'passed',
          retry: retry ? 0 : 1,
        }
      : null,
    reviewAt: created + retentionDays * day,
  };
  const record: Wire['Investigation'] = {
    ...project,
    attempt,
    manifest,
    created,
    pinned,
    retry,
    status,
    signer: digest(4),
    origin: 'github-actions',
    selection: imported ? 'database-only' : 'original',
    expected: 'passed',
    assertion: retry ? 'matched' : 'mismatch',
    test: 'checkout-confirms',
    completeness: row.completeness,
    reviewAt: row.reviewAt,
    finalized: created + 4900,
    reviewExport: pairedCapture ? 'full' : null,
    reviewRestore: pairedCapture,
    timing: {
      detectedAt: created + 350,
      exportStart: created + 410,
      snapshotAt: created + 620,
      exportEnd: created + 3450,
      cleanupStart: created + 3560,
      cleanupEnd: created + 4610,
      before: true,
      after: false,
      cleanup: 'succeeded',
      writes: 'quiesced',
      order: 'proved',
    },
  };
  return { row, record, items };
}

const captures = [
  capture(184, 'payment-webhooks', ago(84), 1),
  capture(184, 'payment-webhooks', ago(85)),
  capture(183, 'confirm-order', anchor - day),
  capture(182, 'retry-payment', anchor - 2 * day),
  capture(180, 'payment-webhooks', anchor - 4 * day),
  capture(179, 'order-summary', anchor - 9 * day),
  capture(178, 'payment-timeout', anchor - 11 * day),
];
const reviewGroup = captures.filter(({ row }) => row.pullRequest === 184);
function findCapture(attempt: string) {
  const result = captures.find(({ row }) => row.attempt === attempt);
  if (!result) throw new Refused(404);
  return result;
}

function matches(row: Attempt, filter: Criteria) {
  const exact = [
    'repository',
    'branch',
    'revision',
    'pullRequest',
    'run',
    'test',
    'trust',
    'completeness',
    'availability',
    'pinned',
    'status',
  ] as const;
  const term = filter.term?.toLowerCase();
  const retention = row.pinned ? 'pinned' : row.reviewAt <= anchor ? 'review' : 'retained';
  return (
    exact.every((key) => filter[key] === null || filter[key] === row[key]) &&
    (filter.from === null || row.created >= filter.from) &&
    (filter.through === null || row.created <= filter.through) &&
    (!filter.retention || filter.retention === retention) &&
    (!term ||
      [row.test, row.run, row.repository, row.branch, row.revision, row.pullRequest].some(
        (v) => v !== null && String(v).toLowerCase().includes(term),
      ))
  );
}

const copy = { handle: id(31), generation: 1, revision: 0 };
const checks: Wire['ServiceEvents']['events'] = [
  { stage: 'isolation-before', state: 'pass', ms: 23 },
  { stage: 'database', state: 'pass', ms: 812 },
  { stage: 'schema', state: 'pass', ms: 63 },
  { stage: 'facts', state: 'pass', ms: 32 },
  { stage: 'application', state: 'pass', ms: 1211 },
  { stage: 'isolation-after', state: 'pass', ms: 17 },
  { stage: 'smoke', state: 'pass', ms: 103 },
];
const primary: Wire['Environments']['items'][number] = {
  ...copy,
  number: 1,
  mode: 'full',
  phase: 'running',
  modified: false,
  verifiedAt: ago(12),
  verified: true,
  diskBytes: 52 * MiB,
  lastActive: ago(1),
  recovery: 'none',
  replacement: false,
  editDatabase: true,
  lastEdit: null,
  reviewDatabase: true,
  reviewFacts: true,
  origin: 'original',
  fromGeneration: null,
  lastAction: 'inspect',
  outcome: 'complete',
  verification: { passed: checks.length, failed: 0, skipped: 0 },
  reviewRuns: true,
  reviewLogs: true,
  reviewApplication: true,
  prepared: id(41),
  controls: ['env inspect', 'env stop'],
  idleMinutes: 30,
  edits: 0,
};
const copies: Wire['Environments']['items'] = [
  primary,
  {
    ...primary,
    number: 2,
    handle: id(32),
    revision: 1,
    origin: 'checkpoint',
    fromGeneration: 1,
    modified: true,
    edits: 1,
    verified: false,
    verifiedAt: ago(46),
    lastActive: ago(32),
    controls: ['env inspect', 'env stop', 'env idle-stop'],
    lastAction: 'restore',
    diskBytes: 54 * MiB,
    lastEdit: { revision: 1, kind: 'update', outcome: 'committed', at: ago(38) },
  },
  {
    ...primary,
    number: 3,
    handle: id(33),
    mode: 'database-only',
    phase: 'stopped',
    lastActive: ago(54),
    lastAction: 'stop',
    verifiedAt: ago(57),
    verified: false,
    prepared: null,
    controls: ['env resume', 'env remove'],
    diskBytes: 44 * MiB,
    verification: { passed: 4, failed: 0, skipped: 3 },
    idleMinutes: 0,
  },
];
const checkpoints: Wire['Checkpoints']['items'] = [
  {
    handle: id(51),
    number: 1,
    label: 'amount-adjusted',
    mode: 'full',
    generation: 1,
    revision: 1,
    created: ago(33),
    bytes: 8510,
    replacement: false,
    parent: 2,
    ancestor: true,
    dependents: 0,
  },
  {
    handle: id(52),
    number: 2,
    label: 'before-edit',
    mode: 'full',
    generation: 1,
    revision: 0,
    created: ago(50),
    bytes: 8492,
    replacement: false,
    parent: null,
    ancestor: false,
    dependents: 2,
  },
];

function receipt(
  index: number | string,
  action: Status['action'],
  created: number,
  state: 'complete' | 'failed' | 'expired' = 'complete',
  exit = 0,
): Status {
  const operation = typeof index === 'number' ? id(index) : index;
  return {
    operation,
    action,
    created,
    state,
    subject: null,
    sequence: state === 'expired' ? 1 : 2,
    cancellable: false,
    recoverable: false,
    receipt:
      state === 'complete'
        ? { id: operation, result: 'complete', reason: 'none', exit }
        : {
            id: operation,
            result: 'failed',
            reason: state === 'expired' ? 'expired' : 'unavailable',
            exit: state === 'expired' ? 6 : 4,
          },
  };
}

// Only these completed example reads have a result. Plans never mint results.
const records = [
  receipt(101, 'db query', ago(1)),
  receipt(102, 'finding list', ago(2)),
  receipt(103, 'app logs', ago(3)),
  receipt(104, 'checkpoint compare', ago(4)),
  receipt(105, 'facts', ago(5)),
  receipt(106, 'app prepare', ago(6)),
  receipt(120, 'db query', ago(7)),
  receipt(121, 'db query', ago(8)),
  receipt(122, 'finding record', ago(9)),
  receipt(107, 'env inspect', ago(12)),
  receipt(108, 'rerun', ago(15)),
  receipt(109, 'rerun', ago(19), 'complete', 1),
  receipt(110, 'rerun', ago(23)),
  receipt(111, 'rerun', ago(27), 'complete', 1),
  receipt(112, 'checkpoint create', ago(33)),
  receipt(113, 'db edit', ago(38)),
  receipt(114, 'checkpoint branch', ago(46)),
  receipt(115, 'checkpoint create', ago(50)),
  receipt(116, 'env stop', ago(54)),
  receipt(117, 'restore-database', ago(57)),
  receipt(118, 'restore-full', ago(65)),
  receipt(119, 'restore-full', ago(73), 'failed'),
];
const operations = {
  unknown: 0,
  failed: records.filter((r) => r.state === 'failed').length,
  active: 0,
};
const runs = [27, 23, 19, 15].map((minutes, i): Wire['RunHistory']['runs'][number] => {
  const clean = i % 2 === 1;
  return {
    at: ago(minutes) + 8000,
    generation: copy.generation,
    revision: copy.revision,
    from: clean ? 'clean' : 'captured',
    changed: false,
    dirty: false,
    source: 1,
    profile: 1,
    build: 1,
    seed: clean ? 2 : 1,
    classification: clean ? 'passed' : 'matching-failure',
    status: clean ? 'passed' : 'failed',
    version: 1,
    baseline: 'main-text',
    observed: clean ? 'unknown' : 'main-text',
    browser: true,
    exit: { kind: 'exit', code: clean ? 0 : 1 },
  };
});

function queryPage(operation: string): Pick<Wire['DatabasePage'], 'query' | 'rows'> {
  const base = { direction: 'asc', limit: 10, filter: null } as const;
  if (operation === id(120))
    return { query: { ...base, table: 'payments', fields: ['status'] }, rows: [['succeeded']] };
  if (operation === id(121))
    return { query: { ...base, table: 'deliveries', fields: ['delivery'] }, rows: [['1'], ['2']] };
  if (operation === id(101))
    return {
      query: { ...base, table: 'orders', fields: ['status', 'amount_cents'] },
      rows: [['pending', '2400']],
    };
  throw new Refused(404);
}

const diskMiB = 12384;
const storage: Wire['Storage'] = {
  ...project,
  images: 568 * MiB,
  databases: 9 * MiB,
  logical: 1152 * MiB,
  uniquePayload: 592 * MiB,
  deduplicationSavings: 560 * MiB,
  physical: 604 * MiB,
  reserved: 0,
  capacity: 1024 * MiB,
  minimumFree: 512 * MiB,
  recoveryHeadroom: 32 * MiB,
  available: 420 * MiB,
  diskFree: diskMiB * MiB,
  workingVolumesLastObserved: copies.reduce((n, c) => n + c.diskBytes, 0),
  checkpoints: 12 * MiB,
  pinned: 105 * MiB,
  staged: 0,
  quarantined: 0,
  pendingDeletion: 0,
  backup: 0,
  totalLibrary: 612 * MiB,
  externalStaging: 0,
  residualFiles: 0,
  missingOrWrongLength: 0,
  transferReservations: 0,
  retentionDays,
  warningPercent: 80,
  criticalPercent: 95,
};

const policy: NonNullable<Wire['Candidate']['policy']> = {
  sources: {
    ci: 'project',
    retry: 'project',
    trace: 'project',
    days: 'project',
    limit: 'project',
    timeout: 'project',
    boundary: 'project',
    mocks: 'project',
  },
  ci: 'unexpected-failures',
  retry: true,
  trace: 'excluded',
  days: retentionDays,
  limit: 240000000,
  timeout: 10000,
  boundary: 30000,
  mocks: 0,
};

async function unavailable(): Promise<never> {
  throw new Refused(403);
}

export function channel(signal: AbortSignal): Client {
  const origin = location.origin;
  const setup = setupPath();
  const scope = setup ? digest(5) : project.scope;
  const epoch = setup ? digest(6) : project.epoch;
  const start = performance.now();
  const now = () => anchor + Math.floor(performance.now() - start);
  const current = () => ({ ...project, checkedAt: now() });
  const leaseMs = 5000;
  let until = 0;
  let closed = false;
  let views: string[] = [];
  const opened = new Set<string>();
  const items = setup ? [] : [...records];
  let selected: Wire['Candidate'] | undefined;
  let serial = 20000;
  let plan: Wire['Plan'] | undefined;
  let pending: Wire['Diff'] | undefined;
  let preferences: Wire['Preferences'] = {
    schema: 'freezeci.presentation/1',
    source: 'defaults',
    revision: digest(7),
    bounds: { minSplit: 25, maxSplit: 75, scales: '100/112.5/125' },
    values: {
      theme: 'System',
      density: 'Comfortable',
      motion: 'System',
      text: '100',
      code: '100',
      log: '100',
      layout: 'inspection',
      split: 65,
      rail: true,
    },
  };

  function ensure() {
    signal.throwIfAborted();
    if (
      closed ||
      !trusted() ||
      setup !== setupPath() ||
      origin !== location.origin ||
      performance.now() >= until
    )
      throw new Refused(401);
  }
  function scoped(target: string, stop?: AbortSignal, discovery = false) {
    ensure();
    stop?.throwIfAborted();
    if (target !== scope || setup !== discovery) throw new Refused(403);
  }
  function operation(id: string) {
    const row = items.find((item) => item.operation === id);
    if (!row) throw new Refused(404);
    return row;
  }
  function result(target: string, key: string, stop: AbortSignal, ...actions: Status['action'][]) {
    scoped(target, stop);
    const row = operation(key);
    if (
      !views.includes(key) ||
      opened.has(key) ||
      row.state !== 'complete' ||
      !actions.includes(row.action)
    )
      throw new Refused(404);
    opened.add(key);
    return row;
  }
  function discard() {
    closed = true;
    until = 0;
    views = [];
    items.length = 0;
    opened.clear();
    selected = plan = pending = undefined;
  }
  signal.addEventListener('abort', discard, { once: true });

  return {
    ensure,
    deadline: () => until,
    epoch: () => epoch,
    // The application also checks nonce readiness before read-only previews.
    // No approval is issued and submit itself always refuses.
    canSubmit: () => !closed && !signal.aborted && performance.now() < until,
    async pair(code) {
      if (until || code !== '0'.repeat(32)) throw new Refused(403);
      until = performance.now() + leaseMs;
      ensure();
    },
    async renew(requested) {
      ensure();
      requested.forEach(operation);
      views = [...requested];
      until = performance.now() + leaseMs;
      const time = now();
      return checked('Capabilities', {
        project: setup ? 'workspace' : 'checkout',
        target: scope,
        epoch,
        history: !setup,
        workingCopies: !setup,
        canPin: !setup,
        reason: setup ? 'setup' : 'ready',
        views,
        now: time,
        idleUntil: time + leaseMs,
        expires: time + leaseMs,
        leaseMs,
        nonces: ['0'.repeat(64), '1'.repeat(64)],
      });
    },
    async close() {
      discard();
    },
    async discover(target, request, stop) {
      scoped(target, stop, true);
      if ('source' in request) {
        const { source } = checked('Discovery', request);
        selected = {
          scope,
          epoch,
          checkedAt: now(),
          handle: id(++serial),
          source,
          name: source === 'workspace' ? 'checkout' : source,
          playwright: true,
          postgres: true,
          supported: true,
          application: source === 'reservation' ? 'inventory' : 'store',
          database: source === 'reservation' ? 'stock' : 'orders',
          config: source === 'workspace' ? 'aligned' : 'sample',
          policy: source === 'workspace' ? policy : null,
        };
      } else if (request.handle !== selected?.handle) throw new Refused(404);
      if (!selected) throw new Refused(404);
      return checked('Candidate', { ...selected, checkedAt: now() });
    },
    async configuration(target, draft, stop) {
      scoped(target, stop, true);
      const next = checked('Configuration', draft);
      if (selected?.source !== 'workspace' || selected.handle !== next.handle)
        throw new Refused(409);
      if (
        next.selector !== null ||
        next.days > policy.days ||
        next.timeout > policy.timeout ||
        next.limit > policy.limit ||
        next.trace !== policy.trace
      )
        throw new Refused(422);
      const same =
        next.days === policy.days &&
        next.timeout === policy.timeout &&
        next.limit === policy.limit &&
        next.ci === policy.ci &&
        next.retry === policy.retry;
      return checked('ConfigurationReview', {
        ...next,
        scope,
        epoch,
        checkedAt: now(),
        boundary: policy.boundary,
        policy: digest(++serial),
        effect: same ? 'unchanged' : next.retry ? 'replace' : 'patch',
      });
    },
    async projects(target, stop) {
      scoped(target, stop);
      return checked('Projects', current());
    },
    async overview(target, stop) {
      scoped(target, stop);
      const base = current();
      const { checkedAt } = base;
      return checked('Overview', {
        ...base,
        health: 'ready',
        reason: 'ready',
        copies: {
          checkedAt,
          source: 'receipts',
          retained: copies.length,
          lastRunning: 2,
          attention: 0,
        },
        disk: { checkedAt, source: 'filesystem', status: 'observed', availableMiB: diskMiB },
        activity: { checkedAt, source: 'receipts', observed: items.length, more: false },
      });
    },
    async saved(target, stop) {
      scoped(target, stop);
      return checked('Saved', {
        ...current(),
        revision: savedRevision,
        views: [
          { name: 'Failed checkouts', criteria: { ...criteria, status: 'failed' } },
          { name: 'Due for review', criteria: { ...criteria, retention: 'review' } },
        ],
        collections: [{ name: collection, size: reviewGroup.length }],
      });
    },
    async search(target, request, stop) {
      scoped(target, stop);
      const filter = checked('InvestigationSearch', request);
      const group = filter.collection;
      if (group && (group.name !== collection || group.revision !== savedRevision))
        throw new Refused(409);
      const rows = (group ? reviewGroup : captures).filter(({ row }) => matches(row, filter));
      const offset =
        filter.cursor === null
          ? 0
          : rows.findIndex(({ record }) => record.manifest === filter.cursor);
      if (offset < 0) throw new Refused(409);
      const next = rows[offset + filter.limit];
      return checked('Investigations', {
        ...current(),
        observedAt: anchor,
        items: rows.slice(offset, offset + filter.limit).map(({ row }) => row),
        next: next?.record.manifest ?? null,
      });
    },
    async investigation(target, attempt, stop) {
      scoped(target, stop);
      return checked('Investigation', { ...findCapture(attempt).record, checkedAt: now() });
    },
    async components(target, attempt, stop) {
      scoped(target, stop);
      const capture = findCapture(attempt);
      return checked('Components', {
        ...current(),
        attempt,
        manifest: capture.record.manifest,
        items: capture.items,
      });
    },
    async component(target, component, stop) {
      scoped(target, stop);
      for (const { record, items } of captures) {
        const part = items.find((entry) => entry.component === component);
        if (part)
          return checked('Component', {
            ...current(),
            ...part,
            attempt: record.attempt,
            manifest: record.manifest,
          });
      }
      throw new Refused(404);
    },
    async environments(target, stop) {
      scoped(target, stop);
      return checked('Environments', {
        ...current(),
        attempt: pairedAttempt,
        checkpoints: true,
        items: copies,
        more: false,
      });
    },
    async checkpoints(target, stop) {
      scoped(target, stop);
      return checked('Checkpoints', {
        ...current(),
        compareRows: true,
        items: checkpoints,
        more: false,
      });
    },
    async list(cursor = '', stop) {
      ensure();
      stop?.throwIfAborted();
      if (cursor) throw new Refused(404);
      return checked('Page', { items, next: null });
    },
    async status(key, stop) {
      ensure();
      stop?.throwIfAborted();
      return checked('Status', operation(key));
    },
    async facts(target, key, stop) {
      const row = result(target, key, stop, 'facts', 'db query');
      const common = {
        ...current(),
        operation: key,
        generation: copy.generation,
        revision: copy.revision,
      };
      if (row.action === 'facts')
        return checked('QueryResult', {
          ...common,
          row: { table: 'orders', at: row.created, status: 'pending', amountCents: 2400 },
        });
      const page = queryPage(key);
      return checked('QueryResult', {
        ...common,
        ...page,
        handle: copy.handle,
        at: row.created,
        review: null,
        offset: 0,
        total: page.rows.length,
      });
    },
    async channels(target, key, stop) {
      result(target, key, stop, 'app logs');
      return checked('ServiceEvents', {
        ...current(),
        operation: key,
        generation: copy.generation,
        revision: copy.revision,
        at: primary.verifiedAt,
        events: checks,
      });
    },
    async comparison(target, key, stop) {
      result(target, key, stop, 'checkpoint compare');
      return checked('ComparisonResult', {
        ...current(),
        operation: key,
        tables: [
          { table: 'orders', left: 1, right: 1, added: 0, removed: 0, modified: 1 },
          { table: 'payments', left: 1, right: 1, added: 0, removed: 0, modified: 0 },
          { table: 'deliveries', left: 2, right: 2, added: 0, removed: 0, modified: 0 },
        ],
        detail: {
          table: 'orders',
          fields: ['status', 'amount_cents'],
          page: 1,
          changesOnly: true,
          total: 1,
          records: [{ join: id(61), before: ['pending', '2400'], after: ['pending', '2402'] }],
        },
      });
    },
    async findings(target, key, stop) {
      result(target, key, stop, 'finding list');
      return checked('RunHistory', {
        ...current(),
        ...copy,
        operation: key,
        runs,
        more: false,
        otherFindings: false,
        contrast: 'supported',
        findings: [{ at: ago(9), run: 1, other: 2, hypothesis: 'seed-sensitive', review: 'open' }],
      });
    },
    async diagnostics(target, stop) {
      scoped(target, stop);
      const base = current();
      return checked('Diagnostics', {
        ...base,
        ...operations,
        reason: 'ready',
        availableMiB: diskMiB,
        attention: 0,
        access: {
          sessions: 1,
          idleUntil: base.checkedAt + 300000,
          expires: base.checkedAt + 1800000,
          workingCopies: true,
        },
      });
    },
    async report(target, fields, stop) {
      scoped(target, stop);
      checked('DiagnosticSelection', fields);
      return checked('DiagnosticReport', {
        ...current(),
        review: null,
        fields: {
          health: fields.health ? 'ready' : null,
          operations: fields.operations ? operations : null,
          availableMiB: fields.resources ? diskMiB : null,
          copiesNeedingAttention: fields.copies ? 0 : null,
        },
      });
    },
    async storage(target, stop) {
      scoped(target, stop);
      return checked('Storage', { ...storage, checkedAt: now() });
    },
    async dependencies(target, stop) {
      scoped(target, stop);
      const { row, items } = findCapture(pairedAttempt);
      return checked('Dependencies', {
        ...current(),
        reviewAt: row.reviewAt,
        days: retentionDays,
        eligible: false,
        pinned: row.pinned,
        active: copies.length,
        modified: 1,
        checkpoints: checkpoints.length,
        pending: false,
        integrity: 'observed',
        estimate: 0,
        parts: items
          .filter((p) => p.state === 'present')
          .map((p) => ({
            role: p.role,
            bytes: p.bytes!,
            present: true,
            shared: p.role === 'image',
          })),
      });
    },
    async preferences(target, stop) {
      scoped(target, stop);
      return checked('Preferences', preferences);
    },
    async validate(target, draft, stop) {
      scoped(target, stop);
      const candidate = checked('Draft', draft);
      if (candidate.revision !== preferences.revision) throw new Refused(409);
      const keys = Object.keys(preferences.values) as (keyof Wire['Presentation'])[];
      pending = {
        ...candidate,
        validation: digest(++serial),
        changed: keys.filter((key) => preferences.values[key] !== candidate.values[key]),
      };
      return checked('Diff', pending);
    },
    async save(target, draft, stop) {
      scoped(target, stop);
      const candidate = checked('Save', draft);
      if (
        !pending ||
        pending.revision !== candidate.revision ||
        pending.validation !== candidate.validation ||
        JSON.stringify(pending.values) !== JSON.stringify(candidate.values)
      )
        throw new Refused(409);
      // Local presentation state lasts only until this pairing ends.
      preferences = {
        ...preferences,
        values: pending.values,
        source: 'saved',
        revision: digest(++serial),
      };
      pending = undefined;
      return checked('Preferences', preferences);
    },
    async preview(body) {
      scoped(body.target);
      const intent = checked('Intent', body);
      if (
        intent.epoch !== epoch ||
        plan ||
        intent.action === 'reconcile' ||
        ('attempt' in intent && intent.attempt !== pairedAttempt) ||
        ('handle' in intent &&
          !copies.some(
            (item) =>
              item.handle === intent.handle &&
              item.revision === intent.revision &&
              item.generation === intent.generation,
          ))
      )
        throw new Refused(409);
      const index = ++serial;
      plan = checked('Plan', {
        plan: id(++serial),
        operation: id(index),
        submission: id(++serial),
        reference: label(index) + '0000',
        action: intent.action,
        subject: null,
        decision: 'waiting',
        expires: now() + reviewMs,
      });
      return structuredClone(plan);
    },
    async decision(previous) {
      ensure();
      if (!plan || plan.plan !== previous.plan) throw new Refused(404);
      if (now() < plan.expires) return structuredClone(plan);
      const expired = checked('Plan', { ...plan, decision: 'expired' });
      items.unshift(receipt(plan.operation, plan.action, plan.expires - reviewMs, 'expired'));
      if (items.length > 50) items.pop();
      plan = undefined;
      return expired;
    },
    cancel: unavailable,
    submit: unavailable,
    watch: unavailable,
  };
}
