import { z } from 'zod';
import { Hash, Id, Label } from './identity.js';

export const archiveLimits = {
  wire: 256000000,
  plain: 240000000,
  index: 32768,
  manifest: 262144,
  database: 1048576,
  image: 100000000,
  frames: 32,
  report: 8192,
  seconds: 120,
} as const;
const recipient = z.string().regex(/^age1[ac-hj-np-z02-9]{58}$/);
const file = z.string().regex(/^[a-z][a-z0-9-]{0,47}\.freezeci$/);
const ed = z.string().regex(/^302a300506032b6570032100[0-9a-f]{64}$/);
const signed = z.string().regex(/^[a-f0-9]{128}$/);
const part = z.strictObject({
  role: z.enum(['manifest', 'database', 'image']),
  component: Id,
  size: z.int().positive(),
  hash: Hash,
});
const selection = z.enum(['full', 'database-only']);
export const ArchiveIndex = z.strictObject({
  schema: z.literal('freezeci.archive/1'),
  project: Id,
  capture: Id,
  investigation: Id,
  selection,
  certificate: signed,
  recipient: Hash,
  exporter: ed,
  signer: ed,
  signature: signed,
  browser: Label,
  witness: z.strictObject({
    key: ed,
    digest: Hash,
    signature: signed,
    image: Hash,
    config: z.union([Hash, z.literal('')]),
    attempt: Hash,
    worker: z.int().nonnegative(),
    shard: Label,
    revision: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  parts: z.array(part).max(archiveLimits.frames),
});
export type ArchiveIndex = z.infer<typeof ArchiveIndex>;
export type Adoption = { index: ArchiveIndex; signature: string; receipt: string; first: string };
export const exchangeCommands = [
  'exchange init',
  'exchange trust',
  'exchange revoke',
  'exchange export',
  'exchange adopt',
  'exchange report',
  'storage sweep',
  'storage recover',
] as const;
export const exchangeQueries = [
  'exchange identity',
  'storage retention',
  'storage dependencies',
  'storage health',
] as const;
export const SupportDestination = z.strictObject({ recipient, file });
const count = z.int().nonnegative();
const support = z.strictObject({
  command: z.literal('exchange report'),
  kind: z.literal('support'),
  target: Id,
  ...SupportDestination.shape,
  request: Id,
  checkedAt: count,
  fields: z.strictObject({
    health: z.enum(['ready', 'pinned']).nullable(),
    availableMiB: count.nullable(),
    copiesNeedingAttention: count.nullable(),
    operations: z.strictObject({ unknown: count, failed: count, active: count }).nullable(),
  }),
  proof: signed,
});
export type SupportReport = z.infer<typeof support>;
const field = support.extend({
  kind: z.literal('field'),
  fields: z.strictObject({
    table: z.enum(['orders', 'payments', 'inventory', 'reservations', 'adjustments']),
    field: z.enum(['status', 'amount_cents', 'available', 'qty', 'delta']),
    value: z.string().regex(/^(?:[a-z][a-z0-9_-]{0,47}|-?[0-9]{1,10})$/),
  }),
});
export type FieldReport = z.infer<typeof field>;
export type SelectedReport = SupportReport | FieldReport;
export const Exchange = z.union([
  field,
  support,
  z.strictObject({ command: z.literal('exchange init') }),
  z.strictObject({
    command: z.enum(['exchange trust', 'exchange revoke']),
    project: Id,
    role: z.enum(['producer', 'exporter']),
    fingerprint: Hash,
  }),
  z.strictObject({ command: z.literal('exchange export'), target: Id, selection, recipient, file }),
  z.strictObject({
    command: z.literal('exchange report'),
    target: Id,
    kind: z.enum(['diagnostic', 'table', 'log']),
    recipient,
    file,
  }),
  z.strictObject({ command: z.literal('exchange adopt'), file }),
  z.strictObject({ command: z.literal('storage sweep'), target: Id }),
  z.strictObject({ command: z.literal('storage recover'), target: Id }),
]);
export type Exchange = z.infer<typeof Exchange>;
export function isExchange(action: { command: string }): action is Exchange {
  return exchangeCommands.some((c) => c === action.command);
}
