import { it, expect } from 'vitest';
import fc from 'fast-check';
import { Notice, eventReader, ContractError, Diagnostic, diagnostic } from '@freezeci/contracts/v1';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import {
  accepts,
  decode,
  instruction,
  reasons,
  transcript,
} from '@freezeci/contracts/local-web/v1/codec';
import * as browser from '../../frontend/packages/contracts/dist/descriptor.js';
import { protocol, hostDescriptor, operations } from '../../scripts/m182/spec.ts';
import type { paths, components } from '../../frontend/packages/contracts/dist/protocol.js';
import { appearance } from './fixture.ts';
import { randomUUID } from 'node:crypto';

type Schema = components['schemas'];
type Equal<A, B> = [A, B, keyof A, keyof B] extends [B, A, keyof B, keyof A] ? true : false;
type Checked = { [N in keyof Wire]: Equal<Wire[N], Schema[N]> }[keyof Wire];
const compile: false extends Checked ? never : true = true;
type Submit = paths['/local/v1/operations']['post'];
const parity: Equal<Submit['responses'][202]['content']['application/json'], Wire['Status']> = true;
const negative: Extract<keyof paths, '/local/v1/approve'> extends never ? true : false = true;
const descriptor = hostDescriptor('a'.repeat(40));
const raw = (value: string) => new TextEncoder().encode(value);
const key = '7'.repeat(64);
const lease = { nonces: [key], now: 1, idleUntil: 2, expires: 3, epoch: key, leaseMs: 5000 };
const id = randomUUID();
const status = {
  operation: id,
  action: 'pin',
  subject: null,
  created: 0,
  sequence: 0,
  state: 'queued',
  receipt: null,
  cancellable: true,
  recoverable: false,
} as const;
const version = { build: descriptor.build, challenge: key };
const prefs = appearance();
const scoped = {
  scope: key,
  epoch: key,
  project: 'checkout',
  checkedAt: 1,
  source: 'paired',
} as const;
const draft = { revision: key, values: prefs.values };
const part = {
  component: randomUUID(),
  role: 'database',
  requiredFor: 'both',
  state: 'present',
  reason: null,
  bytes: 128,
  sha256: key,
} as const;
const vectors: Wire = {
  Change: { kind: 'add', name: 'Checkout review', attempt: id, revision: key },
  Diagnostics: {
    ...scoped,
    access: { sessions: 1, idleUntil: 2, expires: 3, workingCopies: false },
    unknown: 0,
    failed: 0,
    active: 0,
    attention: null,
    availableMiB: null,
    reason: 'ready',
  },
  DiagnosticSelection: { health: true, resources: false, operations: false, copies: false },
  DiagnosticReport: {
    review: null,
    ...scoped,
    fields: { health: 'ready', operations: null, availableMiB: null, copiesNeedingAttention: null },
  },
  Storage: {
    ...scoped,
    images: 0,
    databases: 0,
    logical: 0,
    uniquePayload: 0,
    deduplicationSavings: 0,
    physical: 0,
    reserved: 0,
    capacity: 10000000000,
    minimumFree: 0,
    recoveryHeadroom: 0,
    available: 0,
    diskFree: 0,
    workingVolumesLastObserved: 0,
    checkpoints: 0,
    pinned: 0,
    staged: 0,
    quarantined: 0,
    pendingDeletion: 0,
    backup: 0,
    totalLibrary: 0,
    externalStaging: 0,
    residualFiles: 0,
    missingOrWrongLength: 0,
    transferReservations: 0,
    retentionDays: 7,
    warningPercent: 80,
    criticalPercent: 95,
  },
  StorageSelection: { target: key, epoch: key },
  Dependencies: {
    ...scoped,
    reviewAt: 1,
    days: 7,
    eligible: false,
    pinned: true,
    active: 0,
    modified: 0,
    checkpoints: 0,
    pending: false,
    integrity: 'observed',
    parts: [{ role: 'image', bytes: 10, shared: true, present: true }],
    estimate: 0,
  },
  RunHistory: {
    ...scoped,
    contrast: null,
    operation: id,
    handle: id,
    generation: 1,
    revision: 0,
    runs: [],
    findings: [],
    more: false,
    otherFindings: false,
  },
  ServiceEvents: {
    ...scoped,
    operation: id,
    generation: 1,
    revision: 0,
    at: 1,
    events: [{ stage: 'archive', state: 'pass', ms: 1 }],
  },
  FactRequest: { operation: id },
  ComparisonResult: {
    detail: null,
    ...scoped,
    operation: id,
    tables: (['orders', 'payments', 'deliveries'] as const).map((table) => ({
      table,
      left: 1,
      right: 1,
      added: 0,
      removed: 0,
      modified: 0,
    })),
  },
  DatabaseEdit: { kind: 'update', before: 12, after: 18 },
  DatabaseQuery: { table: 'orders', fields: ['status'], filter: null, direction: 'asc', limit: 5 },
  DatabasePage: {
    review: null,
    ...scoped,
    operation: id,
    handle: id,
    generation: 1,
    revision: 0,
    query: { table: 'orders', fields: ['status'], filter: null, direction: 'asc', limit: 5 },
    rows: [['pending']],
    offset: 0,
    total: 1,
    at: 1,
  },
  QueryResult: {
    ...scoped,
    operation: id,
    generation: 1,
    revision: 0,
    row: { table: 'orders', amountCents: 2400, status: 'pending', at: 1 },
  },
  FactResult: {
    ...scoped,
    operation: id,
    generation: 1,
    revision: 0,
    row: { table: 'orders', amountCents: 2400, status: 'pending', at: 1 },
  },
  Checkpoints: { ...scoped, compareRows: false, items: [], more: false },
  Environments: { ...scoped, attempt: id, checkpoints: false, items: [], more: false },
  Saved: {
    ...scoped,
    revision: key,
    views: [],
    collections: [{ name: 'Checkout review', size: 1 }],
  },
  Discovery: { source: 'workspace' },
  Configuration: {
    handle: id,
    selector: 'submit-order',
    retry: false,
    trace: 'excluded',
    ci: 'disabled',
    days: 7,
    limit: 240000000,
    timeout: 10000,
  },
  ConfigurationReview: {
    scope: key,
    epoch: key,
    checkedAt: 1,
    policy: key,
    effect: 'create',
    handle: id,
    selector: 'submit-order',
    retry: false,
    trace: 'excluded',
    ci: 'disabled',
    days: 7,
    limit: 240000000,
    timeout: 10000,
    boundary: 30000,
  },
  Candidate: {
    scope: key,
    epoch: key,
    checkedAt: 1,
    handle: id,
    source: 'workspace',
    name: 'checkout',
    playwright: true,
    postgres: true,
    application: 'store',
    database: 'orders',
    supported: true,
    config: 'aligned',
    policy: {
      sources: {
        ci: 'project',
        trace: 'default',
        days: 'default',
        retry: 'project',
        limit: 'project',
        timeout: 'default',
        boundary: 'default',
        mocks: 'default',
      },
      boundary: 30000,
      mocks: 0,
      days: 7,
      ci: 'disabled',
      trace: 'excluded',
      retry: false,
      limit: 2000000,
      timeout: 10000,
    },
  },
  Investigation: {
    ...scoped,
    attempt: id,
    manifest: key,
    signer: key,
    origin: 'local',
    reviewExport: null,
    reviewRestore: false,
    selection: 'original',
    timing: {
      detectedAt: 1,
      exportStart: null,
      snapshotAt: null,
      exportEnd: null,
      cleanupStart: null,
      cleanupEnd: null,
      before: null,
      after: null,
      cleanup: 'unknown',
      writes: 'unknown',
      order: 'unproved',
    },
    retry: 0,
    test: 'checkout',
    status: 'failed',
    expected: 'passed',
    assertion: 'mismatch',
    created: 1,
    finalized: 2,
    completeness: 'complete',
    pinned: false,
    reviewAt: 3,
  },
  Components: {
    ...scoped,
    attempt: id,
    manifest: key,
    items: [part, { ...part, component: randomUUID(), role: 'image', requiredFor: 'full' }],
  },
  Component: { ...scoped, attempt: id, manifest: key, ...part },
  InvestigationSearch: {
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
    pinned: false,
    status: 'failed',
    retention: null,
    collection: null,
    from: null,
    through: null,
    limit: 25,
    cursor: null,
  },
  Investigations: { ...scoped, observedAt: 1, items: [], next: null },
  Preferences: prefs,
  Presentation: prefs.values,
  Draft: draft,
  Save: { ...draft, validation: key },
  Diff: { ...draft, validation: key, changed: ['theme'] },
  Projects: scoped,
  Overview: {
    ...scoped,
    reason: 'ready',
    health: 'ready',
    copies: null,
    disk: { checkedAt: 1, status: 'unknown', source: 'none', reason: 'not-inspected' },
    activity: { source: 'receipts', checkedAt: 1, observed: 0, more: false },
  },
  Build: descriptor.build,
  Version: { schema: 'freezeci.local-web.version/1', ...version },
  Exchange: { ...version, code: 'a'.repeat(32), publicKey: key },
  Session: { ...lease, session: id, bearer: key },
  Capabilities: {
    ...lease,
    target: key,
    project: 'checkout',
    history: false,
    workingCopies: false,
    canPin: true,
    reason: 'ready',
    views: [],
  },
  Intent: { action: 'pin', target: key, epoch: key },
  Cancellation: { target: key, epoch: key, sequence: 0 },
  Plan: {
    plan: id,
    operation: id,
    submission: id,
    reference: key.slice(0, 12),
    action: 'pin',
    subject: null,
    decision: 'waiting',
    expires: 45,
  },
  Submit: { plan: id, operation: id, submission: id, reference: key.slice(0, 12) },
  Page: { items: [status], next: null },
  Status: status,
  Frame: {
    v: 1,
    operation: id,
    stream: id,
    sequence: 1,
    stage: 'authorized',
    elapsedMs: 3,
    cursor: key,
    terminal: false,
    receiptId: null,
  },
  ResponseProblem: {
    schema: 'freezeci.local-web.problem/1',
    requestId: id,
    ...instruction(409, false),
  },
};
it('Q2 locks wire inventory, protected paths, status codes, generated types and known errors', () => {
  expect([compile, parity, negative]).toEqual([true, true, true]);
  expect(
    operations.map(([name, method, path, , , status]) => [name, method, path, status].join(' ')),
  ).toEqual([
    'version get version 200',
    'exchange post session/exchange 200',
    'close delete session 204',
    'capabilities get capabilities 200',
    'discover post projects/discovery 200',
    'configuration post configuration/preview 200',
    'config get projects/{id}/config 200',
    'projects get projects 200',
    'diagnostics get diagnostics 200',
    'report post diagnostics/preview 200',
    'storage get storage 200',
    'dependencies post storage/dependencies 200',
    'findings post findings/read 200',
    'channels post channels/read 200',
    'facts post queries 200',
    'comparison post comparisons 200',
    'environments get environments 200',
    'checkpoints get checkpoints 200',
    'saved get investigations/saved 200',
    'search post investigations/search 200',
    'investigation get investigations/{id} 200',
    'components get captures/{id}/components 200',
    'component get components/{id} 200',
    'overview get overview 200',
    'preferences get preferences 200',
    'validate post preferences/validate 200',
    'save put preferences/presentation 200',
    'preview post plans 200',
    'decision get plans/{id} 200',
    'submit post operations 202',
    'list get operations 200',
    'status get operations/{id} 200',
    'watch get operations/{id}/events 200',
    'cancel post operations/{id}/cancel 200',
  ]);
  expect(Object.keys(protocol.paths)).toHaveLength(33);
  expect(Object.keys(reasons)).toEqual([
    '400',
    '401',
    '403',
    '404',
    '405',
    '409',
    '413',
    '415',
    '422',
    '429',
    '503',
  ]);
  for (const code of Object.keys(reasons).map(Number) as (keyof typeof reasons)[])
    expect(instruction(code, false).retryable).toBe(false);
});
it('Q2 rejects malformed, duplicate, ambiguous and excessive input before mapping', () => {
  for (const invalid of [
    '{"a":1,"\\u0061":2}',
    '{"constructor":0}',
    '{"n":1.2}',
    '-1',
    '9007199254740992',
    '{"a":',
    'true false',
    '['.repeat(13) + '0' + ']'.repeat(13),
  ]) {
    expect(() => decode(raw(invalid), 16384)).toThrow();
    expect(() => browser.decode(raw(invalid), 16384)).toThrow();
  }
  expect(() => browser.decode(Uint8Array.of(255), 2)).toThrow();
  expect(() => browser.parse('toString' as keyof Wire, raw('{}'), 1024)).toThrow('invalid');
  const local = { ...vectors.Version, build: browser.descriptor.build };
  for (const spelling of ['challenge', 'chall\\u0065nge']) {
    const duplicate = raw(
      '{"' + spelling + '":"' + local.challenge + '",' + JSON.stringify(local).slice(1),
    );
    expect(() => decode(duplicate, 1024)).toThrow();
    expect(browser.negotiate(duplicate)).toBeNull();
  }
  let invalidBytes: unknown;
  try {
    decode(Uint8Array.of(255), 2);
  } catch (error) {
    invalidBytes = error;
  }
  expect(invalidBytes).toBeInstanceOf(ContractError);
  expect(Diagnostic.parse(diagnostic(invalidBytes))).toMatchObject({
    reason: 'malformed-document',
    code: 'FZ-CFG',
    exit: 2,
  });
  for (const size of [1024, 2048, 8192, 16384, 32768, 65536, 262144]) {
    for (const delta of [-1, 0]) expect(decode(raw('0'.padEnd(size + delta)), size)).toBe(0);
    expect(() => decode(raw('0'.padEnd(size + 1)), size)).toThrow('limit');
    expect(() => browser.decode(raw('0'.padEnd(size + 1)), size)).toThrow('limit');
  }
});
it('Q2 checks populated search filters in the strict browser subset', () => {
  const search: Wire['InvestigationSearch'] = {
    term: 'guest',
    repository: '32',
    branch: 'main',
    revision: 'b'.repeat(40),
    pullRequest: 13,
    run: id,
    test: 'guest',
    trust: 'verified',
    completeness: 'complete',
    availability: 'original',
    pinned: false,
    status: 'failed',
    retention: 'retained',
    collection: { name: 'Checkout review', revision: key },
    from: 1,
    through: 2,
    limit: 50,
    cursor: key,
  };
  const shape = browser.descriptor.schemas.InvestigationSearch.properties!;
  expect(browser.accepts(shape.repository!, search.repository)).toBe(true);
  expect(browser.accepts(shape.branch!, search.branch)).toBe(true);
  expect(browser.accepts(shape.revision!, search.revision)).toBe(true);
  expect(browser.accepts(shape.pullRequest!, search.pullRequest)).toBe(true);
  expect(browser.accepts(shape.run!, search.run)).toBe(true);
  expect(browser.accepts(shape.test!, search.test)).toBe(true);
  expect(browser.accepts(shape.trust!, search.trust)).toBe(true);
  expect(browser.accepts(shape.completeness!, search.completeness)).toBe(true);
  expect(browser.accepts(shape.availability!, search.availability)).toBe(true);
  expect(browser.accepts(shape.pinned!, search.pinned)).toBe(true);
  for (const value of [true, false, null, 'false', 0, 1, {}, []]) {
    const accepted = value === null || typeof value === 'boolean';
    expect(accepts(shape.pinned!, value)).toBe(accepted);
    expect(browser.accepts(shape.pinned!, value)).toBe(accepted);
    expect(dto.InvestigationSearch.safeParse({ ...search, pinned: value }).success).toBe(accepted);
  }
  for (const type of [['boolean'], ['boolean', 'string'], ['boolean', 'null', 'integer']]) {
    expect(accepts({ type }, true)).toBe(false);
  }
  expect(accepts({ type: ['boolean', 'null'], enum: [null] }, true)).toBe(false);
  expect(browser.accepts(shape.status!, search.status)).toBe(true);
  expect(browser.accepts(shape.retention!, search.retention)).toBe(true);
  expect(browser.accepts(shape.from!, search.from)).toBe(true);
  expect(browser.accepts(shape.through!, search.through)).toBe(true);
  expect(browser.accepts(shape.limit!, search.limit)).toBe(true);
  expect(browser.accepts(shape.cursor!, search.cursor)).toBe(true);
  expect(
    browser.parse(
      'InvestigationSearch',
      browser.encode('InvestigationSearch', search, 16384),
      16384,
    ),
  ).toEqual(search);
});
for (const name of Object.keys(vectors) as (keyof Wire)[]) {
  it('Q2 validates ' + name + ' on the server and in the generated browser contract', () => {
    const value = vectors[name],
      schema = descriptor.schemas[name];
    expect(dto[name].parse(value)).toEqual(value);
    expect(browser.operations).toEqual(operations);
    const local = { ...vectors.Version, build: browser.descriptor.build };
    expect(browser.negotiate(browser.encode('Version', local, 1024))).toEqual(local);
    expect(browser.negotiate(raw('false'))).toBeNull();
    expect(
      browser.negotiate(
        raw(
          JSON.stringify({
            ...local,
            build: {
              ...local.build,
              contract: key === local.build.contract ? 'b'.repeat(64) : key,
            },
          }),
        ),
      ),
    ).toBeNull();
    expect(browser.descriptor.schemas[name]).toEqual(schema);
    expect(browser.accepts(browser.descriptor.schemas[name], value)).toBe(true);
    const encoded = browser.encode(name, value, 262144);
    const decoded = decode(encoded, 262144);
    expect(dto[name].parse(decoded)).toEqual(value);
    expect(browser.parse(name, raw(JSON.stringify(dto[name].parse(value))), 262144)).toEqual(value);
    expect(accepts(schema, decode(raw(JSON.stringify(value)), 262144))).toBe(true);
    fc.assert(
      fc.property(fc.uuid(), fc.jsonValue(), (field, bad) => {
        const changed = { ...value, [field]: bad };
        return !dto[name].safeParse(changed).success && !accepts(schema, changed);
      }),
      { seed: 182, numRuns: 30 },
    );
    for (const field of Object.keys(value)) {
      const copy = { ...value } as Record<string, unknown>;
      delete copy[field];
      expect(dto[name].safeParse(copy).success).toBe(false);
      expect(accepts(schema, copy)).toBe(false);
      expect(() => browser.parse(name, raw(JSON.stringify(copy)), 262144)).toThrow('invalid');
      expect(() => browser.encode(name, copy as Wire[typeof name], 262144)).toThrow('invalid');
    }
  });
}
it('Q2 rejects malformed progress frames', () => {
  for (const value of [
    { ...vectors.Frame, stage: 'capture' },
    { ...vectors.Frame, elapsedMs: -1 },
    { ...vectors.Frame, stream: key },
    { ...vectors.Frame, terminal: 1 },
  ])
    expect(accepts(descriptor.schemas.Frame, value)).toBe(false);
});
it('Q3 binds every signed transcript component without delimiter ambiguity', () => {
  const context = {
    origin: 'http://127.0.0.1:4567',
    challenge: key,
    contract: key,
    revision: '0'.repeat(40),
    method: 'GET',
    path: '/local/v1/operations',
    body: key,
    session: id,
    request: id,
    nonce: '',
    cursor: key,
    views: '',
  };
  const original = transcript(context);
  expect(transcript({ ...context, scope: '' })).toBe(original);
  expect(transcript({ ...context, scope: key })).not.toBe(original);
  expect(browser.transcript({ ...context, scope: key })).toBe(
    transcript({ ...context, scope: key }),
  );
  for (const field of Object.keys(context))
    expect(transcript({ ...context, [field]: 'test|1' })).not.toBe(original);
});

it('Q2 keeps every accepted timestamp inside the ISO display range', () => {
  for (const n of [8640000000000000 - 1, 8640000000000000, 8640000000000000 + 1]) {
    const input = { ...status, created: n };
    const ok = n <= 8640000000000000;
    expect(dto.Status.safeParse(input).success).toBe(ok);
    expect(accepts(descriptor.schemas.Status, input)).toBe(ok);
    if (ok) expect(new Date(n).toISOString()).toMatch(/Z$/);
  }
});
it('Q2 fails closed on incomplete wire descriptions and enforces safe bounds on nested arrays', () => {
  const values = { type: 'array', items: { type: 'integer' }, maxItems: 2 };
  for (const candidate of [[], [0], [1, Number.MAX_SAFE_INTEGER]])
    expect(accepts(values, candidate)).toBe(true);
  for (const rejected of [
    [-1],
    [1.1],
    [1, 2, 3],
    [NaN],
    [Infinity],
    [Number.MAX_SAFE_INTEGER + 1],
    ['1'],
    {},
    null,
  ])
    expect(accepts(values, rejected)).toBe(false);
  expect(accepts({ ...values, minItems: 1 }, [])).toBe(false);
  expect(accepts({ type: 'array', items: values }, [[1]])).toBe(false);
  expect(accepts({ type: 'array', maxItems: 1 }, [])).toBe(false);
  expect(accepts({ type: 'array', maxItems: 1, items: values }, [[0, 1]])).toBe(true);
  for (const schema of [{}, { type: 'number' }, { type: 'unsupported' }])
    expect(accepts(schema, 1)).toBe(false);
});
it('Q7 validates event cursors across resumes and prevents conflicting or late results from replacing a terminal response', () => {
  const operation = randomUUID(),
    stream = randomUUID();
  const base = {
    schema: 'freezeci.progress/1',
    operation,
    stream,
    sequence: 2,
    elapsedMs: 3,
    stage: 'authorized',
    terminal: false,
    result: null,
  };
  const answer = {
    schema: 'freezeci.local/1',
    requestId: operation,
    command: 'pin',
    ok: true,
    status: 'complete',
    exit: 0,
    replayed: false,
    data: {},
    problem: null,
  };
  const terminal = { ...base, stage: 'finished', sequence: 3, terminal: true, result: answer };
  for (const [id, number] of [
    ['other', 1],
    [operation, -1],
    [operation, 0.5],
    [operation, Number.MAX_SAFE_INTEGER + 1],
  ] as const)
    expect(() => eventReader(id, number)).toThrow(/^cursor$/);
  const read = eventReader(operation, 1);
  expect(() => read(terminal)).toThrow(/^cursor$/);
  expect(read(base)).toBe(true);
  expect(read({ ...base, cursor: 'next' })).toBe(false);
  expect(() => read({ ...base, elapsedMs: 4 })).toThrow(/^cursor$/);
  for (const corrupt of [
    { ...terminal, stage: 'authorized' },
    { ...terminal, terminal: false },
    { ...terminal, result: null },
    { ...terminal, result: { ...answer, requestId: randomUUID() } },
    { ...terminal, result: { ...answer, ok: false } },
    { ...terminal, result: { ...answer, data: undefined } },
  ])
    expect(Notice.safeParse(corrupt).success).toBe(false);
  expect(read(terminal)).toBe(true);
  expect(read(terminal)).toBe(false);
  expect(() => read({ ...base, sequence: 4 })).toThrow(/^cursor$/);
  expect(read(terminal)).toBe(false);
});

it('limits the database request grammar before passing typed intents to storage', () => {
  const intent = {
    target: key,
    epoch: key,
    handle: id,
    generation: 1,
    revision: 0,
    action: 'db query',
    query: vectors.DatabaseQuery,
    pageFrom: null,
  };
  const edit = {
    target: key,
    epoch: key,
    handle: id,
    generation: 1,
    revision: 0,
    action: 'db edit',
    edit: vectors.DatabaseEdit,
  };
  for (const good of [
    intent,
    edit,
    ...['previous', 'next'].map((move) => ({ ...intent, pageFrom: { operation: id, move } })),
  ])
    expect(dto.Intent.safeParse(good).success).toBe(true);
  for (const bad of [
    { ...intent, query: { ...intent.query, fields: ['marker'] } },
    { ...intent, query: { ...intent.query, limit: 21 } },
    { ...intent, query: { ...intent.query, cursor: 'raw' } },
    { ...intent, pageFrom: { operation: id, move: 'start' } },
    { ...intent, pageFrom: { operation: id, move: 'previous', cursor: 'raw' } },
    { ...intent, sql: 'select *' },
    { ...edit, edit: { kind: 'delete', key: 3, before: 10 } },
    { ...edit, edit: { kind: 'insert', key: 2, value: 1 } },
    { ...edit, edit: { kind: 'update', before: 12, after: 10001 } },
    { ...edit, expires: 45000 },
  ]) {
    expect(dto.Intent.safeParse(bad).success).toBe(false);
    expect(accepts(descriptor.schemas.Intent, bad)).toBe(false);
  }
});

it('requires an explicit isolated seed and rejects unsupported conclusion labels', () => {
  const base = { target: key, epoch: key, handle: id, generation: 1, revision: 0 };
  const run = { ...base, action: 'rerun', from: 'captured' };
  const lead = {
    ...base,
    action: 'finding record',
    history: id,
    run: 1,
    other: null,
    hypothesis: 'seed-sensitive',
    review: 'open',
  };
  for (const value of [run, { ...run, from: 'clean' }, { ...base, action: 'finding list' }, lead]) {
    expect(dto.Intent.safeParse(value).success).toBe(true);
    expect(accepts(descriptor.schemas.Intent, value)).toBe(true);
  }
  for (const value of [
    { ...run, from: 'current' },
    { ...run, from: undefined },
    { ...run, browser: 'headed' },
    { ...run, repeat: 2 },
    { ...lead, run: 21 },
    { ...lead, hypothesis: 'raw text' },
    { ...lead, review: 'confirmed' },
    { ...lead, experiment: id },
  ]) {
    expect(dto.Intent.safeParse(value).success).toBe(false);
    expect(accepts(descriptor.schemas.Intent, value)).toBe(false);
  }
});

it('keeps local monitoring within the selected library and rejects extra disclosure fields', () => {
  for (const key of ['DiagnosticSelection', 'StorageSelection', 'Configuration'] as const) {
    for (const extra of [
      { file: 'canary' },
      { capture: id },
      { credentials: 'canary' },
      { apply: true },
    ]) {
      const bad = { ...vectors[key], ...extra };
      expect(dto[key].safeParse(bad).success).toBe(false);
      expect(accepts(descriptor.schemas[key], bad)).toBe(false);
    }
  }
});

it('restricts archive requests to the selected attempt and terminal mode', () => {
  const request = {
    action: 'exchange export',
    attempt: id,
    mode: 'database-only',
    target: key,
    epoch: key,
  };
  expect(dto.Intent.safeParse(request).success).toBe(true);
  expect(accepts(descriptor.schemas.Intent, request)).toBe(true);
  for (const input of [
    { mode: 'all' },
    { attempt: key },
    { recipient: 'other' },
    { file: 'anything' },
    { destination: 'remote' },
    { action: 'exchange adopt' },
  ]) {
    expect(dto.Intent.safeParse({ ...request, ...input }).success).toBe(false);
    expect(accepts(descriptor.schemas.Intent, { ...request, ...input })).toBe(false);
  }
});
