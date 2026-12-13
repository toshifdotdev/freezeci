import { StorageError } from '../errors.js';
import { CaptureError } from '../capture/process.js';
import type { Session } from '../ledger.js';
import { append } from '../ledger.js';
import { update } from '../catalog.js';

export type Mode = 'full' | 'database-only';
export type Action =
  'restore' | 'stop' | 'resume' | 'inspect' | 'remove' | 'recover' | 'promote' | 'idle-stop';
export type Outcome = 'complete' | 'failed' | 'cancelled' | 'blocked' | 'degraded';
export type Phase =
  | 'creating'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'starting'
  | 'removing'
  | 'removed'
  | 'attention';
export type Experiment =
  | { action: 'restore'; mode: Mode; capture: string; idleMinutes?: number }
  | { action: Exclude<Action, 'restore'>; copy: string; generation: number };
export type Check = {
  name: string;
  status: 'pass' | 'skipped' | 'failed';
  ms: number;
  reason: string | null;
};
export type Work = {
  copy: string;
  generation: number;
  machine: string;
  owner: string;
  operation: string;
  plan: string;
  action: Action;
  expiry: number;
  capture: string;
  manifest: string;
  mode: Mode;
  image: string;
  dbImage: string;
  profile: string;
  phase: Phase;
  intent: string;
  volume: string;
  volumeStamp: string;
  sentinel: string;
  db: string;
  app: string;
  dbCreated: string;
  appCreated: string;
  sealed: boolean;
  deleting: boolean;
  detach: 'db' | 'app' | 'volume' | null;
  version: 1;
  decryptMs: number;
  volumeCleared: boolean;
  diskBytes: number;
  idleMinutes: number;
  lastActive: number;
  promoted: boolean;
  verified: boolean;
  facts: string;
  schemaDigest: string;
  originalChecks: Check[];
  checks: Check[];
  result: Outcome | null;
  reason: string | null;
  cache: 'cold' | 'warm' | 'unused';
  elapsedMs: number;
  verifiedAt: number | null;
};
export type Issue =
  | 'approval'
  | 'stale'
  | 'expiry'
  | 'authority'
  | 'profile'
  | 'provenance'
  | 'platform'
  | 'tools'
  | 'extensions'
  | 'timing'
  | 'graph'
  | 'image'
  | 'archive'
  | 'mode'
  | 'dump'
  | 'inventory'
  | 'schema'
  | 'facts'
  | 'capacity'
  | 'isolation'
  | 'ownership'
  | 'collision'
  | 'daemon'
  | 'state'
  | 'initialization'
  | 'permissions'
  | 'import'
  | 'rollback'
  | 'startup'
  | 'health'
  | 'smoke'
  | 'receipt'
  | 'cancelled'
  | 'busy'
  | 'idle'
  | 'cleanup'
  | 'history'
  | 'unsupported';
export class RestoreFault extends Error {
  constructor(public readonly issue: Issue) {
    super(issue);
  }
}
export function refuse(issue: Issue): never {
  throw new RestoreFault(issue);
}
export function demand(value: unknown, issue: Issue): asserts value {
  if (!value) refuse(issue);
}
export function code(error: unknown) {
  if (error instanceof RestoreFault) return error.issue;
  if (error instanceof StorageError || error instanceof CaptureError) return error.reason;
  return 'unavailable';
}
export function elapsed(begin: number) {
  return Math.round(performance.now() - begin);
}
export function checkpoint(s: Session, w: Work, intent: string) {
  w.intent = intent;
  append(s, { type: 'work', value: structuredClone(w) });
  update(s.root, s.state);
}
export const order = [
  'original',
  'timing',
  'authority',
  'compatibility',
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
];
export function ordered(checks: Check[], mode: Mode) {
  demand(
    checks.length === order.length &&
      checks.every(
        (v, i) =>
          v.name === order[i] &&
          v.status ===
            (mode === 'database-only' && ['application', 'smoke'].includes(v.name)
              ? 'skipped'
              : 'pass'),
      ),
    'receipt',
  );
}
export function guard(w: Work, signal: AbortSignal) {
  if (signal.aborted) refuse('cancelled');
  demand(Date.now() < w.expiry, 'expiry');
}
export async function observe<T>(w: Work, name: string, fn: () => Promise<T>, skip = false) {
  const begin = performance.now();
  try {
    const result = await fn();
    w.checks.push({
      name,
      status: skip ? 'skipped' : 'pass',
      reason: skip ? 'database-only' : null,
      ms: elapsed(begin),
    });
    return result;
  } catch (error) {
    w.checks.push({ name, status: 'failed', reason: code(error), ms: elapsed(begin) });
    throw error;
  }
}
