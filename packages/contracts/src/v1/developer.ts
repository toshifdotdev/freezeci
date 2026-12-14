import { z } from 'zod';
import { Exchange, exchangeCommands, exchangeQueries } from './exchange.js';
import { Study, studyCommands, studyIndex } from './study.js';
import { Id, Hash } from './identity.js';

export const projectName = z.enum(['checkout', 'reservation']);
export const lifecycle = [
  'env inspect',
  'env stop',
  'env resume',
  'env remove',
  'env recover',
  'env promote',
  'env idle-stop',
] as const;
export const administration = [
  'storage reconcile',
  'storage rebuild',
  'storage migrate',
  'trust backup',
  'trust rotate-signing',
  'trust rotate-encryption',
  'trust rewrap',
] as const;
export const sample = z.strictObject({
  command: z.enum(['capture run', 'ci run']),
  project: projectName,
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  retries: z.int().min(0).max(6),
  shard: z.string().regex(/^[a-z0-9-]{1,24}$/),
});
export const Change = z.union([
  Exchange,
  Study,
  sample,
  z.strictObject({
    command: z.literal('restore'),
    target: Id,
    mode: z.enum(['full', 'database-only']),
    idleMinutes: z.int().min(0).max(1440),
  }),
  z.strictObject({ command: z.enum(lifecycle), target: Id, generation: z.int().positive() }),
  z.strictObject({ command: z.enum(['pin', 'unpin', 'cleanup']), target: Id }),
  z.strictObject({ command: z.literal('trust revoke'), target: Hash }),
  z.strictObject({ command: z.enum(administration) }),
  z.strictObject({
    command: z.literal('storage limits'),
    limits: z.strictObject({
      capacity: z.int().positive(),
      minimumFree: z.int().positive(),
      days: z.int().positive(),
      warning: z.int().optional(),
      critical: z.int().optional(),
    }),
  }),
]);
export type Change = z.infer<typeof Change>;
const time = z.int().nonnegative();
export const Envelope = z
  .strictObject({
    schema: z.literal('freezeci.local-plan/1'),
    id: Id,
    action: Change,
    created: time,
    expires: time,
    principal: Id,
    library: Id,
    project: Id,
    machine: Hash,
    home: Hash,
    head: Hash,
    epoch: z.int().positive(),
    scope: Id,
    owner: Id,
    details: z.record(z.string(), z.unknown()),
    digest: Hash,
    signature: z.string().regex(/^[a-f0-9]{128}$/),
  })
  .refine((p) => p.expires - p.created === 300000);
export type Envelope = z.infer<typeof Envelope>;
export const phases = [
  'planning',
  'authentication',
  'decryption',
  'encrypt',
  'stage-evidence',
  'approval',
  'authorized',
  'capture',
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
  'snapshot',
  'switch',
  'retire',
  'editing',
  'witness',
  'browser',
  'rerun',
  'comparison',
  'commit',
  'finished',
] as const;
export const outcome = z.enum([
  'ok',
  'preview',
  'complete',
  'partial',
  'blocked',
  'failed',
  'cancelled',
  'conflict',
  'degraded',
  'pending',
]);
export type OutcomeCode = z.infer<typeof outcome>;
const key = z.string().regex(/^[a-z][a-z0-9 .-]{0,63}$/);
export const Issue = z.strictObject({
  code: z.string().regex(/^FZ-[A-Z]+$/),
  reason: key,
  why: z.string().max(300),
  changed: z.enum(['none', 'possible', 'recorded']),
  original: z.enum(['unchanged', 'check-library', 'unknown']),
  recovery: z.boolean(),
  retryable: z.boolean(),
  next: z.string().max(320),
});
export type Issue = z.infer<typeof Issue>;
export const Response = z
  .strictObject({
    schema: z.literal('freezeci.local/1'),
    requestId: Id,
    command: key,
    status: outcome,
    ok: z.boolean(),
    exit: z.int().min(0).max(255),
    problem: Issue.nullable(),
    data: z.unknown(),
    replayed: z.boolean(),
  })
  .refine((v) => v.ok === (v.problem === null) && v.data !== undefined);
export type Response<T = unknown> = Omit<z.infer<typeof Response>, 'data'> & { data: T };
export const Notice = z
  .strictObject({
    schema: z.literal('freezeci.progress/1'),
    operation: Id,
    stream: Id,
    cursor: z.string().max(512).optional(),
    sequence: z.int().positive(),
    elapsedMs: time,
    stage: z.enum(phases),
    terminal: z.boolean(),
    result: Response.nullable(),
  })
  .refine(
    (n) =>
      n.terminal === (n.stage === 'finished') &&
      n.terminal === (n.result !== null) &&
      (!n.result || n.result.requestId === n.operation),
  );
export type Notice = z.infer<typeof Notice>;
export type Stage = Notice['stage'];
export type Observer = (event: Notice) => void;
export type Decision = (review: Envelope) => Promise<boolean>;
export type SetupReview = {
  action: string;
  target: string;
  operation: string;
  digest: string;
  expires: number;
  summary: string;
};
export type Confirm = (review: SetupReview) => Promise<boolean>;

export const inventoryCommands = [
  ...exchangeCommands,
  ...exchangeQueries,
  ...studyCommands,
  ...studyIndex,
  'help',
  'version',
  'completion',
  'init',
  'doctor',
  'prepare',
  'status',
  'config validate',
  'config show',
  'config explain',
  'config diff',
  'config schema',
  'config migrate',
  'config rollback',
  'config recover',
  'schema preview',
  'storage init',
  'storage usage',
  'storage check',
  'storage operations',
  'storage limits',
  ...administration,
  'trust list',
  'trust inspect',
  'trust revoke',
  'trust verify-backup',
  'trust recover',
  'capture run',
  'ci run',
  'list',
  'inspect',
  'verify',
  'compare',
  'pin',
  'unpin',
  'cleanup',
  'restore',
  'env list',
  ...lifecycle,
  'env watch',
  'operation list',
  'operation show',
  'operation watch',
  'operation cancel',
  'operation recover',
  'automation enroll',
  'automation revoke',
  'automation list',
  'operation apply',
] as const;
export type DeveloperCommand = (typeof inventoryCommands)[number];
export const capabilities = () =>
  inventoryCommands.map((command) => ({
    command,
    transport: 'local' as const,
    automation: ['restore', 'ci run', 'capture run'].includes(command),
  }));
export function eventReader(id: string, after = 0) {
  let stream: string | undefined;
  let position = after,
    terminal = false;
  const seen = new Map<number, string>();
  if (!Id.safeParse(id).success || !Number.isSafeInteger(after) || after < 0) throw Error('cursor');
  return (value: unknown) => {
    const n = Notice.parse(value);
    stream ??= n.stream;
    if (n.stream !== stream || n.operation !== id) throw Error('cursor');
    const encoded = JSON.stringify({ ...n, cursor: undefined });
    if (seen.get(n.sequence) === encoded) return false;
    if (terminal || n.sequence !== position + 1) throw Error('cursor');
    seen.set(++position, encoded);
    terminal = n.terminal;
    return true;
  };
}
