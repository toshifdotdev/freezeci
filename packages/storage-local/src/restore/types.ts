import { AsyncLocalStorage } from 'node:async_hooks';
import { type Stage } from '@freezeci/contracts/v1';
export const progress = new AsyncLocalStorage<(stage: Stage) => void>();
import { StorageError } from '../errors.js';
import { CaptureError } from '../capture/process.js';
import type { Session } from '../ledger.js';
import { append } from '../ledger.js';
import { update } from '../catalog.js';

export type { Mode, Action, Outcome, Phase, Experiment, Check, Work } from './model.js';
import type { Mode, Check, Work } from './model.js';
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
export async function observe<T>(w: Work, name: Stage, fn: () => Promise<T>, skip = false) {
  const begin = performance.now();
  try {
    if (!skip) progress.getStore()?.(name);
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
