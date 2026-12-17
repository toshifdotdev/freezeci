import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { transcript, type reasons } from '@freezeci/contracts/local-web/v1/codec';
import type { Dashboard, Gate } from '@freezeci/local/dashboard';

export class Boundary extends Error {
  readonly status: keyof typeof reasons;
  readonly code: string;
  constructor(status: keyof typeof reasons, code: string) {
    super('Request refused');
    this.status = status;
    this.code = code;
  }
}
export function deny(status: keyof typeof reasons, code: string): never {
  throw new Boundary(status, code);
}
export const token = () => randomBytes(32).toString('hex');
export type Headers = {
  request: string;
  proof: string;
  nonce: string;
  cursor: string;
  views: string;
  scope?: string;
  bearer: string;
};
export type Message = Headers & { method: string; path: string; bytes: Buffer };
export type View = { operation: string; offset: number; snapshot: string; until: number };
export type Tab = {
  id: string;
  key: KeyObject;
  fingerprint: string;
  seen: Set<string>;
  nonces: Map<string, number>;
  cursors: Map<string, View>;
  checkpoints?: Map<string, string>;
  builds?: Map<string, { copyHandle: string; build: string }>;
  copies?: Map<string, { copy: string; generation: number; revision: number }>;
  attempts?: Map<string, string>;
  components?: Map<string, { attempt: string; component: string; manifest: string }>;
  target: string;
  epoch: string;
  revision: string;
  trust: string;
  idle: number;
  absolute: number;
  lease: number;
  abort: AbortController;
  reads: number;
  streams: number;
  renewals: number;
  preview?: { id: string; draft: string; until: number };
  views: Set<string>;
};
const idle = 900000,
  absolute = 14400000;
type Snapshot = Awaited<ReturnType<Dashboard['check']>>;

export type Sessions = {
  challenge: string;
  issue: () => string;
  beginExchange: (
    value: Wire['Exchange'],
    message: Message,
  ) => (state: Snapshot) => Wire['Session'];
  authorize: (message: Message) => Tab;
  active: (tab: Tab) => number;
  sweep: () => void;
  all: () => void;
  revoke: (id: string) => void;
  valid: (tab: Tab) => boolean;
  fence: (tab: Tab, state: Snapshot, refresh?: boolean) => number;
  renew: (tab: Tab, state: Snapshot, views: string[]) => Wire['Capabilities'];
  touch: (tab: Tab) => void;
  ids: () => string[];
  grant: (tab: Tab) => Gate;
};

function verifyTab(
  key: KeyObject,
  message: Message,
  challenge: string,
  origin: string,
  session: string,
  build: Wire['Build'],
) {
  const { method, path, bytes, request, nonce, cursor, views, proof } = message;
  const signed = transcript({
    challenge,
    origin,
    session,
    contract: build.contract,
    revision: build.revision,
    method,
    path,
    body: createHash('sha256').update(bytes).digest('hex'),
    request,
    nonce,
    cursor,
    views,
    scope: message.scope ?? '',
  });
  return (
    /^[a-f0-9]{128}$/.test(proof) &&
    verify(null, Buffer.from(signed), key, Buffer.from(proof, 'hex'))
  );
}
function canonicalKey(hex: string) {
  const point = Buffer.from(hex, 'hex').reverse();
  point[0] = point[0]! & 127;
  const y = BigInt('0x' + point.toString('hex'));
  const prime = (1n << 255n) - 19n;
  // RFC 8032 §§3.2, 5.1. Reject non-canonical y, orders 1/2/4,
  // and order 8 (the doubled point would have y = 0). OpenSSL verifies
  // the signed transcript. No private arithmetic is done here.
  const squared = (y * y) % prime;
  return (
    y > 1n &&
    y < prime - 1n &&
    (121666n * (2n * squared - 1n) - 121665n * squared * squared) % prime !== 0n
  );
}
function publicKey(hex: string) {
  return createPublicKey({
    key: Buffer.from('302a300506032b6570032100' + hex, 'hex'),
    type: 'spki',
    format: 'der',
  });
}
export function sessions(
  build: Wire['Build'],
  origin: string,
  onDrop: (session: string) => void,
  clock = () => ({ elapsed: performance.now(), wall: Date.now() }),
): Sessions {
  const challenge = token();
  const tabs = new Map<string, Tab>();
  const baseline = clock();
  let last = baseline,
    blocked = false;
  let code: Buffer | undefined,
    expires = 0,
    mistakes = 0,
    window = 0,
    attempts = 0;
  let serial = 0;
  function erase() {
    serial++;
    code?.fill(0);
    code = undefined;
  }
  function revoke(id: string) {
    for (const [bearer, tab] of tabs)
      if (tab.id === id) {
        tabs.delete(bearer);
        tab.abort.abort();
        tab.nonces.clear();
        tab.cursors.clear();
        tab.attempts?.clear();
        tab.copies?.clear();
        tab.checkpoints?.clear();
        tab.builds?.clear();
        tab.components?.clear();
        tab.seen.clear();
        tab.views.clear();
        delete tab.preview;
        onDrop(tab.id);
      }
  }
  function all() {
    erase();
    for (const tab of tabs.values()) revoke(tab.id);
  }
  function now() {
    const sample = clock();
    if (
      blocked ||
      !Number.isSafeInteger(sample.wall) ||
      !Number.isFinite(sample.elapsed) ||
      sample.elapsed < last.elapsed ||
      sample.wall < last.wall ||
      Math.abs(sample.wall - baseline.wall - (sample.elapsed - baseline.elapsed)) > 3000
    ) {
      blocked = true;
      all();
      return deny(401, 'clock');
    }
    last = sample;
    return Math.floor(baseline.wall + sample.elapsed - baseline.elapsed);
  }
  function sweep() {
    const time = now();
    if (code && time >= expires) erase();
    for (const t of tabs.values()) {
      if (time >= Math.min(t.idle, t.absolute, t.lease)) revoke(t.id);
    }
  }
  function issue() {
    sweep();
    erase();
    code = randomBytes(16);
    expires = now() + 60000;
    mistakes = 0;
    return code.toString('hex');
  }
  function active(t: Tab) {
    const time = now();
    if (t.abort.signal.aborted || time >= Math.min(t.idle, t.absolute, t.lease)) {
      revoke(t.id);
      return deny(401, 'session');
    }
    return time;
  }
  function supply(t: Tab) {
    const time = active(t);
    for (const [key, end] of t.nonces) if (time >= end) t.nonces.delete(key);
    while (t.nonces.size < 4) t.nonces.set(token(), time + 60000);
    return {
      nonces: [...t.nonces.keys()],
      now: time,
      idleUntil: t.idle,
      expires: t.absolute,
      epoch: t.epoch,
      leaseMs: Math.min(t.lease, t.idle, t.absolute) - time,
    };
  }
  function beginExchange(value: Wire['Exchange'], message: Message) {
    sweep();
    const time = now();
    if (time >= window) {
      attempts = 0;
      window = time + 60000;
    }
    if (++attempts > 16 || tabs.size >= 4) deny(429, 'pair-limit');
    if (!code || time >= expires) deny(401, 'code');
    const key = publicKey(value.publicKey);
    if (
      !timingSafeEqual(code, Buffer.from(value.code, 'hex')) ||
      value.challenge !== challenge ||
      !canonicalKey(value.publicKey) ||
      [...tabs.values()].some((t) => t.fingerprint === value.publicKey) ||
      JSON.stringify(value.build) !== JSON.stringify(build) ||
      !verifyTab(key, message, challenge, origin, '', build)
    ) {
      if (++mistakes >= 5) erase();
      deny(401, 'pair');
    }
    erase();
    const stamp = serial;
    // Burn a valid code before any library access. Even a dropped reply, reset,
    // changed policy or failed vault read must not permit another exchange.
    return (state: Snapshot): Wire['Session'] => {
      const time = now();
      if (stamp !== serial || time >= expires || tabs.size >= 4) deny(401, 'issuance');
      serial++;
      const bearer = token();
      const tab: Tab = {
        id: randomUUID(),
        key,
        fingerprint: value.publicKey,
        seen: new Set([message.request]),
        nonces: new Map(),
        cursors: new Map(),
        views: new Set(),
        target: token(),
        epoch: token(),
        trust: state.trust,
        revision: state.revision,
        idle: time + idle,
        absolute: time + absolute,
        lease: time + 5000,
        abort: new AbortController(),
        reads: 0,
        streams: 0,
        renewals: 0,
      };
      tabs.set(bearer, tab);
      return { ...supply(tab), bearer, session: tab.id };
    };
  }
  function authorize(m: Message) {
    const t = tabs.get(m.bearer);
    if (!t) deny(401, 'session');
    const time = active(t);
    if (!verifyTab(t.key, m, challenge, origin, t.id, build)) deny(401, 'proof');
    if (t.seen.has(m.request)) deny(409, 'replay');
    if (t.seen.size >= 32768) {
      revoke(t.id);
      deny(401, 'window');
    }
    t.seen.add(m.request);
    if (m.method !== 'GET') {
      const end = t.nonces.get(m.nonce);
      t.nonces.delete(m.nonce);
      if (!end || time >= end) deny(409, 'nonce');
    }
    return t;
  }
  // A consumed writer can span several authenticated head changes. Never
  // advance another grant or a tab's stale handles across the epoch fence.
  const writers = new Set<(tab: Tab, previous: string) => void>();
  function fence(t: Tab, state: Snapshot, refresh = false) {
    const time = active(t);
    if (t.trust !== state.trust) {
      all();
      deny(401, 'trust');
    }
    if (t.revision !== state.revision) {
      if (!refresh) deny(409, 'revision');
      t.cursors.clear();
      t.attempts?.clear();
      t.copies?.clear();
      t.checkpoints?.clear();
      t.builds?.clear();
      t.components?.clear();
      t.nonces.clear();
      t.views.clear();
      delete t.preview;
      t.target = token();
      const previous = t.epoch;
      t.epoch = token();
      t.revision = state.revision;
      for (const advance of writers) advance(t, previous);
    }
    return time;
  }
  function renew(t: Tab, state: Snapshot, views: string[]): Wire['Capabilities'] {
    t.lease = fence(t, state, true) + 5000;
    t.views = new Set(views);
    return {
      ...supply(t),
      views,
      project: state.project,
      target: t.target,
      reason: state.reason,
      history: state.history,
      workingCopies: state.history && state.workingCopies,
      canPin: state.reason === 'ready',
    };
  }
  function valid(t: Tab) {
    try {
      active(t);
      return true;
    } catch {
      return false;
    }
  }
  return {
    challenge,
    issue,
    beginExchange,
    authorize,
    active,
    sweep,
    all,
    revoke,
    valid,
    fence,
    renew,
    touch(t: Tab) {
      t.idle = Math.min(active(t) + idle, t.absolute);
    },
    ids() {
      return [...tabs.values()].map((t) => t.id);
    },
    grant: (t: Tab) => {
      let epoch = t.epoch;
      return {
        session: t.id,
        signal: t.abort.signal,
        valid: () => valid(t) && t.epoch === epoch,
        followWrite(head) {
          const advance = (tab: Tab, previous: string) => {
            if (tab === t && previous === epoch && head() === t.revision) epoch = t.epoch;
          };
          writers.add(advance);
          return () => {
            writers.delete(advance);
          };
        },
      };
    },
  };
}
