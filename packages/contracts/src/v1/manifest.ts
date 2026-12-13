import { z } from 'zod';
import { Attempt, Hash, Id, Label, Outcome, Timestamp } from './identity.js';
import { Policy } from './policy.js';
import { fingerprint } from './json.js';

const roles = ['database', 'image', 'trace', 'log', 'screenshot'] as const;
const cap = {
  database: 24000000,
  image: 200000000,
  trace: 12000000,
  log: 4000000,
  screenshot: 4000000,
};
const Result = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('saved'),
    bytes: z.int().positive().max(200000000),
    sha256: Hash,
  }),
  z.strictObject({
    state: z.literal('failed'),
    reason: z.enum(['timeout', 'limit', 'unsafe', 'interrupted', 'missing', 'source-changed']),
  }),
  z.strictObject({ state: z.literal('excluded'), reason: z.literal('policy') }),
]);
export const Component = z
  .strictObject({
    id: Id,
    role: z.enum(roles),
    requiredFor: z.enum(['full', 'both', 'optional']),
    classification: z.literal('synthetic-private'),
    redaction: Label,
    result: Result,
  })
  .refine((c) => {
    if (c.result.state === 'saved' && c.result.bytes > cap[c.role]) return false;
    const mode = c.role === 'database' ? 'both' : c.role === 'image' ? 'full' : 'optional';
    return c.requiredFor === mode && (mode === 'optional' || c.result.state !== 'excluded');
  });
export type Component = z.infer<typeof Component>;

const Timing = z
  .strictObject({
    clock: z.literal('utc'),
    detectedAt: Timestamp,
    exportStart: Timestamp.nullable(),
    snapshotAt: Timestamp.nullable(),
    exportEnd: Timestamp.nullable(),
    cleanupStart: Timestamp.nullable(),
    cleanupEnd: Timestamp.nullable(),
    before: z.boolean().nullable(),
    after: z.boolean().nullable(),
    cleanup: z.enum(['succeeded', 'failed', 'unknown']),
    writes: z.enum(['quiesced', 'concurrent', 'unknown']),
    order: z.enum(['proved', 'unproved', 'manual']),
  })
  .superRefine((t, ctx) => {
    const dates = [
      t.detectedAt,
      t.exportStart,
      t.snapshotAt,
      t.exportEnd,
      t.cleanupStart,
      t.cleanupEnd,
    ].filter((x) => x !== null);
    const proof = !!(
      t.exportStart &&
      t.exportEnd &&
      t.cleanupStart &&
      t.cleanupEnd &&
      t.before === true &&
      t.after === false &&
      t.cleanup === 'succeeded'
    );
    if (
      dates.some((d, i) => i > 0 && d < dates[i - 1]!) ||
      (!t.exportStart && (t.snapshotAt || t.exportEnd)) ||
      (!t.cleanupStart && (t.cleanupEnd || t.after !== null)) ||
      (t.cleanup === 'succeeded' && !t.cleanupEnd) ||
      (t.order === 'proved' && !proof)
    )
      ctx.addIssue({ code: 'custom', message: 'inconsistent timing' });
  });

const Service = z.strictObject({
  name: Label,
  role: z.enum(['database', 'application', 'mock']),
  image: Hash,
  dependsOn: z.array(Label).max(14),
  health: Label,
  memoryBytes: z.int().positive(),
  pids: z.int().positive(),
  cpuMilli: z.int().positive(),
});
const Recipe = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('absent'),
    reason: z.enum(['unsupported', 'unsafe', 'unavailable']),
  }),
  z.strictObject({
    mode: z.enum(['full', 'database-only']),
    schema: z.literal('freezeci.recipe/1'),
    network: z.literal('internal'),
    outbound: z.literal('denied'),
    services: z.array(Service).min(1).max(14),
    ports: z.literal('loopback-random'),
    smoke: Label,
  }),
]);
const Build = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('verified'),
    service: Label,
    context: Hash,
    image: Hash,
    config: Hash,
    layers: z.array(Hash).min(1).max(128),
    inputs: Hash,
    platform: Label,
  }),
  z.strictObject({
    state: z.literal('unavailable'),
    reason: z.enum(['unsafe', 'missing', 'unsupported']),
  }),
]);
const version = z
  .string()
  .regex(/^\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9.-]+)?$/)
  .max(64);
const Runtime = z.strictObject({
  engine: version,
  cli: version,
  integration: version,
  adapter: version,
  browser: version.nullable(),
  host: Label,
  daemon: version,
  compose: version,
  server: version,
  exportTool: version,
  importTool: version,
  extensions: z.array(Label).max(64),
  encoding: Label,
  locale: Label,
  schemaFingerprint: Hash,
});
const shape = z.strictObject({
  schema: z.literal('freezeci.capture/1'),
  attempt: Attempt,
  outcome: Outcome,
  comparisonOf: Id.nullable(),
  createdAt: Timestamp,
  finalizedAt: Timestamp,
  timing: Timing,
  policy: Policy,
  policyDigest: Hash,
  profileDigest: Hash,
  build: Build,
  runtime: Runtime,
  recipe: Recipe,
  components: z.array(Component).min(2).max(32),
  completeness: z.enum(['complete', 'partial', 'failed']),
  limitations: z.literal('committed-state-only'),
});
type RecordShape = z.infer<typeof shape>;
export function completeness(c: Pick<RecordShape, 'components' | 'timing'>) {
  if (!c.components.some((x) => x.result.state === 'saved')) return 'failed';
  return c.timing.order === 'proved' && c.components.every((x) => x.result.state !== 'failed')
    ? 'complete'
    : 'partial';
}
// Service order is canonical topological order. Reject unknown or forward edges.
function graph(c: RecordShape) {
  const graph = c.recipe;
  if (graph.mode === 'absent') return true;
  const seen = new Set<string>();
  const db = c.policy.data.service,
    app = c.policy.application.service;
  const full = graph.mode === 'full';
  for (const s of graph.services) {
    if (
      seen.has(s.name) ||
      new Set(s.dependsOn).size !== s.dependsOn.length ||
      s.dependsOn.some((x) => !seen.has(x))
    )
      return false;
    if (s.role === 'database') {
      if (s.name !== db || s.dependsOn.length) return false;
    } else if (!full) return false;
    else if (s.role === 'application') {
      if (
        s.name !== app ||
        c.build.state !== 'verified' ||
        s.image !== c.build.image ||
        ![db, ...c.policy.application.mocks].every((x) => s.dependsOn.includes(x))
      )
        return false;
    } else if (!c.policy.application.mocks.includes(s.name)) return false;
    seen.add(s.name);
  }
  return seen.has(db) && (!full || seen.has(app));
}
function consistent(c: RecordShape) {
  const { attempt: a, policy: p, timing: t, outcome: o, components: items } = c;
  const ids = [
    a.investigationId,
    a.captureId,
    a.projectId,
    a.executionId,
    ...items.map((x) => x.id),
  ];
  if (c.comparisonOf) ids.push(c.comparisonOf);
  if (a.origin.kind !== 'github-actions') ids.push(a.origin.runId);
  if (
    new Set(ids).size !== ids.length ||
    a.test !== p.capture.selector ||
    (a.origin.kind === 'github-actions' && p.capture.ci === 'disabled')
  )
    return false;
  if (c.policy.capture.framework === 'manual' && a.origin.kind !== 'manual') return false;
  if (
    c.createdAt > t.detectedAt ||
    [t.detectedAt, t.exportStart, t.snapshotAt, t.exportEnd, t.cleanupStart, t.cleanupEnd].some(
      (x) => x && x > c.finalizedAt,
    )
  )
    return false;
  const comparison = o.status === 'passed';
  if (
    comparison !== !!c.comparisonOf ||
    (comparison &&
      (!p.capture.retryComparison || a.retry === 0 || c.comparisonOf === a.captureId)) ||
    ['skipped', 'unknown'].includes(o.status) ||
    (!comparison && o.status === o.expected)
  )
    return false;
  if (
    (p.capture.boundary === 'manual') !== (t.order === 'manual') ||
    p.capture.project !== a.project ||
    (a.browser === null) !== (c.runtime.browser === null)
  )
    return false;
  const db = items.filter((x) => x.role === 'database'),
    image = items.filter((x) => x.role === 'image'),
    trace = items.filter((x) => x.role === 'trace');
  if (
    db.length !== 1 ||
    image.length !== 1 ||
    trace.length !== 1 ||
    new Set(items.map((x) => x.role)).size !== items.length
  )
    return false;
  if ((trace[0]!.result.state === 'excluded') !== (p.capture.trace === 'excluded')) return false;
  if (
    items.some(
      (x) => (x.role === 'log' || x.role === 'screenshot') && x.result.state !== 'excluded',
    )
  )
    return false;
  if (db[0]!.result.state === 'saved' && !(t.exportStart && t.exportEnd)) return false;
  if (c.build.state === 'verified' && c.build.service !== p.application.service) return false;
  if (image[0]!.result.state === 'saved' && c.build.state !== 'verified') return false;
  const total = items.reduce((n, x) => n + (x.result.state === 'saved' ? x.result.bytes : 0), 0);
  return total <= p.limits.captureBytes && c.completeness === completeness(c) && graph(c);
}
export const Manifest = shape.refine(consistent);
export type Manifest = z.infer<typeof Manifest>;
// Structural validation is synchronous. Always verify this binding before planning.
export async function matchesPolicy(c: Manifest) {
  return (
    c.policyDigest === (await fingerprint({ policy: c.policy, profileDigest: c.profileDigest }))
  );
}
export const Signature = z.strictObject({
  schema: z.literal('freezeci.signature/1'),
  domain: z.literal('freezeci.capture/1'),
  algorithm: z.literal('Ed25519'),
  keyId: Hash,
  manifest: Hash,
  signature: z.string().regex(/^[0-9a-f]{128}$/),
});
