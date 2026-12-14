import type { Work } from './restore/model.js';
import type { Request } from '@freezeci/contracts/v1';
import type { BlobRef } from './objects.js';

import type { Adoption } from '@freezeci/contracts/v1';
export type Transfer = {
  id: string;
  capture: string;
  peak: number;
  files: Record<string, string>;
  out?: string;
  published?: string;
  direction: 'import' | 'export';
};
export type Capture = {
  imported?: Adoption;
  componentIds?: string[];
  browserVersion?: string;
  id: string;
  investigation: string;
  attempt: string;
  project: string;
  policy: string;
  manifest: string;
  created: number;
  days: number;
  signer: string;
  signature: string;
  fixture: boolean;
  producer?: {
    key: string;
    grant: string;
    signature: string;
    image: string;
    config: string;
    attempt: string;
    worker: number;
    shard: string;
    revision: string;
  };
  completeness: 'complete' | 'partial' | 'failed';
  parts: BlobRef[];
};
export type Limits = {
  capacity: number;
  minimumFree: number;
  days: number;
  warning?: number;
  critical?: number;
};
export const defaults: Limits = { capacity: 10000000000, minimumFree: 536870912, days: 7 };
export const verbs = [
  'publish',
  'pin',
  'unpin',
  'remove',
  'reconcile',
  'rebuild',
  'migrate',
  'backup',
  'rotate-signing',
  'rotate-encryption',
  'revoke',
  'limits',
  'rewrap',
] as const;
export type Verb = (typeof verbs)[number];
export type Claim = {
  request: Request;
  action: Verb;
  nonce: string;
  digest: string;
  expires: number;
  peak: number;
  scope: string;
  payload: string;
  selection: string;
  destinations: string[];
  custody?: Record<string, string>;
  reclaim: string[];
};
import { studyState, type StudyEvent } from './lab/state.js';
export type Event =
  | {
      type: 'exchange';
      directory?: string;
      trust?: { scope: string; allowed: boolean };
      transfer?: Transfer;
      closed?: string;
      adopt?: Capture;
      published?: string;
    }
  | StudyEvent
  | { type: 'work'; value: Work }
  | { type: 'claim'; claim: Claim }
  | { type: 'commit'; nonce: string; capture: Capture }
  | { type: 'abort'; nonce: string }
  | { type: 'finish'; nonce: string; limits?: Limits; rewrapped?: BlobRef[] }
  | { type: 'tombstone'; nonce: string; id: string }
  | { type: 'released'; nonce: string };
export type Status = 'claimed' | 'committed' | 'aborted' | 'deleting';
export type Operation = Claim & { status: Status; fence: number };
export function empty() {
  return {
    seq: 0,
    hash: '0'.repeat(64),
    ...studyState(),
    directory: '',
    trusted: new Set<string>(),
    transfers: new Map<string, Transfer>(),
    settled: new Map<string, string>(),
    work: new Map<string, Work>(),
    captures: new Map<string, Capture>(),
    pins: new Set<string>(),
    dead: new Set<string>(),
    ops: new Map<string, Operation>(),
    limits: { ...defaults },
  };
}
export type State = ReturnType<typeof empty>;
export function live(s: State) {
  return [...s.captures.values()].filter((c) => !s.dead.has(c.id));
}
export function pending(s: State) {
  return [...s.ops.values()].filter((o) => o.status === 'claimed' || o.status === 'deleting');
}
