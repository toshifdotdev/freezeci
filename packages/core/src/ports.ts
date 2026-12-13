import type { Trust } from './states.js';
import type {
  Attempt,
  Component,
  Descriptor,
  Manifest,
  Observation,
  Outcome,
  Plan,
  Policy,
  Progress,
} from '@freezeci/contracts/v1';

type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
export type Handle<K extends string> = Readonly<{ kind: K; id: string }>;
export interface Context {
  readonly policy: Immutable<Policy>;
  readonly signal: AbortSignal;
  readonly remainingMs: () => number;
  readonly emit: (update: Progress) => void;
  readonly operation: Handle<'operation'>;
}
export interface Adapter {
  readonly descriptor: Immutable<Descriptor>;
  probe(context: Context): Promise<'supported' | 'unsupported' | 'unknown'>;
  preflight(context: Context, plan: Immutable<Plan>): Promise<'ready' | 'blocked'>;
  abort(context: Context): Promise<void>;
}
type Lease = Handle<'lease'>;
type Stage = Handle<'staged-component'>;
type Original = Handle<'immutable-original'>;
export interface RuntimePort extends Adapter {
  allocate(context: Context, plan: Immutable<Plan>): Promise<Lease>;
  verifyIsolation(context: Context, lease: Lease): Promise<boolean>;
  inventory(context: Context): Promise<readonly Lease[]>;
  release(context: Context, lease: Lease): Promise<'clean' | 'residual'>;
}
export interface StorePort extends Adapter {
  reserve(context: Context, bytes: number): Promise<Handle<'reservation'>>;
  stage(
    context: Context,
    reservation: Handle<'reservation'>,
    data: AsyncIterable<Uint8Array>,
  ): Promise<Stage>;
  verify(context: Context, stage: Stage, expected: Immutable<Component>): Promise<Observation>;
  commit(
    context: Context,
    reservation: Handle<'reservation'>,
    manifest: Immutable<Manifest>,
    parts: readonly Stage[],
  ): Promise<Original>;
  open(context: Context, digest: string): Promise<Original>;
  pin(context: Context, id: Original, enabled: boolean): Promise<void>;
  reclaim(context: Context, id: Original, permit: Handle<'removal-grant'>): Promise<void>;
}
export interface TrustPort extends Adapter {
  verify(context: Context, original: Original): Promise<Trust>;
  authorize(
    context: Context,
    plan: Immutable<Plan>,
    grant: Handle<'grant'>,
  ): Promise<'denied' | 'approved'>;
}
interface Materializer extends Adapter {
  capture(context: Context, source: Lease): Promise<Stage>;
  materialize(context: Context, source: Original, target: Lease): Promise<void>;
  verify(context: Context, target: Lease): Promise<boolean>;
}
export interface DatabasePort extends Materializer {
  consistency(context: Context, source: Lease): Promise<'committed' | 'unknown'>;
}
export interface ImagePort extends Materializer {
  screen(context: Context, archive: Stage, expectedDigest: string): Promise<'matched' | 'blocked'>;
}
export interface TestPort extends Adapter {
  attempt(context: Context): Promise<Attempt>;
  outcome(context: Context, attempt: Immutable<Attempt>): Promise<Outcome>;
  witness(context: Context, phase: 'before' | 'after'): Promise<boolean | null>;
}
