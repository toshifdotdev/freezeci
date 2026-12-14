import { z } from 'zod';
import { Id } from './identity.js';

export const tables = [
  'orders',
  'payments',
  'deliveries',
  'inventory',
  'reservations',
  'adjustments',
] as const;
const token = z.string().regex(/^[a-z0-9_-]{1,48}$/);
const count = z.int().min(0).max(10000);
export const Edit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('update'), before: count, after: count }),
  z.strictObject({ kind: z.literal('insert'), key: z.int().min(3).max(99), value: count }),
  z.strictObject({
    kind: z.literal('delete'),
    key: z.int().min(3).max(99),
    before: count,
    confirm: z.literal('delete-one'),
  }),
]);
export type Edit = z.infer<typeof Edit>;
export const Browse = z.strictObject({
  table: z.enum(tables),
  limit: z.int().min(1).max(20),
  direction: z.enum(['asc', 'desc']),
  filter: z.strictObject({ field: token, equals: token }).optional(),
  cursor: z.string().min(1).max(512).optional(),
});
export type Browse = z.infer<typeof Browse>;
const topic = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const plain = [
  'env duplicate',
  'env reconcile',
  'db schema',
  'db history',
  'db reconcile',
  'app inspect',
  'app files',
  'app logs',
  'app prepare',
  'trace status',
] as const;
const archives = [
  'checkpoint show',
  'checkpoint verify',
  'checkpoint branch',
  'checkpoint restore',
  'checkpoint remove',
] as const;
export const studyCommands = [
  ...plain,
  ...archives,
  'checkpoint create',
  'checkpoint compare',
  'env reset',
  'env compare',
  'db rows',
  'db query',
  'db edit',
  'app replace',
  'app preview',
  'app interact',
  'rerun',
  'finding record',
  'finding list',
  'rerun compare',
] as const;
export const studyIndex = ['checkpoint list', 'env resources'] as const;
const ref = { target: Id };
const browser = z.enum(['chromium', 'headed', 'debug']);
export const Study = z.union([
  z.strictObject({ ...ref, command: z.enum(plain) }),
  z.strictObject({ ...ref, command: z.enum(archives) }),
  z.strictObject({ ...ref, command: z.literal('checkpoint create'), label: topic }),
  z.strictObject({ ...ref, command: z.literal('checkpoint compare'), other: Id }),
  z.strictObject({
    ...ref,
    command: z.literal('env reset'),
    source: z.union([Id, z.literal('original')]),
    loss: z.enum(['safety', 'discard']),
  }),
  z.strictObject({
    ...ref,
    command: z.literal('env compare'),
    other: z.union([Id, z.literal('original')]),
  }),
  z.strictObject({ ...ref, command: z.enum(['db rows', 'db query']), query: Browse }),
  z.strictObject({ ...ref, command: z.literal('db edit'), edit: Edit }),
  z.strictObject({ ...ref, command: z.literal('app replace'), build: Id }),
  z.strictObject({ ...ref, command: z.enum(['app preview', 'app interact']), browser }),
  z.strictObject({
    ...ref,
    command: z.literal('rerun'),
    from: z.enum(['captured', 'clean']),
    browser,
  }),
  z.strictObject({ ...ref, command: z.literal('rerun compare'), run: Id }),
  z.strictObject({
    ...ref,
    command: z.literal('finding record'),
    observation: topic,
    hypothesis: topic,
    experiment: Id,
    counterevidence: Id.nullable(),
    review: z.enum(['open', 'supported', 'contradicted', 'inconclusive']),
  }),
  z.strictObject({ ...ref, command: z.literal('finding list') }),
]);
export type Study = z.infer<typeof Study>;
export const isStudy = (command: string) => studyCommands.some((v) => v === command);
export type BuildRef = {
  id: string;
  capture: string;
  source: string;
  revision: string;
  recipe: string;
  original: string;
  image: string;
  manifest: string;
  config: string;
  bundle: string;
  layers: string[];
};
export type Lineage = {
  copy: string;
  generation: number;
  revision: number;
  checkpoint: string | null;
  operation: string;
};
export type ExperimentResult =
  | 'matching-failure'
  | 'different-failure'
  | 'passed'
  | 'unable-to-run'
  | 'inconclusive'
  | 'interrupted';
