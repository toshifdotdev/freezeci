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
import type { Lineage, BuildRef } from '@freezeci/contracts/v1';
export type Work = {
  slot?: string;
  side?: 'candidate' | 'retired' | 'temporary';
  parent?: Lineage;
  revision?: number;
  dirty?: boolean;
  build?: BuildRef;
  edits?: { id: string; revision: number; kind: string; outcome: string; at: number }[];
  pending?: {
    armed?: boolean;
    window?: { approved: number; deadline: number };
    id: string;
    digest: string;
    revision: number;
    before: string;
    after: string;
    kind: string;
  };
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
