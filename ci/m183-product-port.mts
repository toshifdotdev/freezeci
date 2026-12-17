// Copied to src/client.ts only in the disposable, offline UI export. The
// original client supplies types only. No host, terminal or storage is used.
import { accepts, descriptor, type Wire } from '@freezeci/contracts/descriptor';
import type { Client } from './port.ts';
export type { Client };

export class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Request refused');
    this.status = status;
  }
}

export function trusted() {
  return (
    window.top === window &&
    window.isSecureContext &&
    document.visibilityState === 'visible' &&
    location.protocol === 'http:' &&
    location.hostname === '127.0.0.1' &&
    !!location.port &&
    location.href === location.origin + '/' &&
    !location.search &&
    !navigator.serviceWorker?.controller
  );
}

function checked<K extends keyof Wire>(key: K, value: Wire[K]): Wire[K] {
  if (!accepts(descriptor.schemas[key], value)) throw new Refused(0);
  return structuredClone(value);
}

const checkedAt = Date.parse('2026-12-17T10:42:00Z');
const project: Wire['Projects'] = {
  project: 'checkout',
  source: 'paired',
  scope: '1'.repeat(64),
  epoch: '2'.repeat(64),
  checkedAt,
};

function operationId(index: number) {
  const prefix = (0x4ab82c10 + index * 0x01519783).toString(16);
  return prefix + '-0000-4000-8000-' + index.toString(16).padStart(12, '0');
}

// Newest first. A cancellation refers to the immediately preceding pin.
// Every record is terminal, so selecting a receipt never opens a stream.
function record(index: number): Wire['Status'] {
  const id = operationId(index);
  const slot = index % 10;
  const row = {
    operation: id,
    action: 'pin',
    subject: null,
    created: checkedAt - 35000 - index * 197000,
    sequence: 2,
    cancellable: false,
    recoverable: false,
  } as const;
  const receipt = { id, result: 'complete', reason: 'none', exit: 0 } as const;
  switch (slot) {
    case 1:
      return {
        ...row,
        state: 'failed',
        receipt: { id, result: 'failed', reason: 'unavailable', exit: 4 },
      };
    case 3:
      return {
        ...row,
        action: 'cancel',
        subject: operationId(index + 1),
        created: row.created - 192000,
        state: 'complete',
        receipt,
      };
    case 4:
      return {
        ...row,
        state: 'cancelled',
        receipt: { id, result: 'cancelled', reason: 'cancelled', exit: 130 },
      };
    case 6:
    case 8: {
      const state = slot === 6 ? 'denied' : 'expired';
      return {
        ...row,
        state,
        sequence: 1,
        receipt: { id, result: 'failed', reason: state, exit: state === 'denied' ? 3 : 6 },
      };
    }
    default:
      return { ...row, state: 'complete', receipt };
  }
}

async function unavailable(): Promise<never> {
  throw new Refused(403);
}

export function channel(signal: AbortSignal): Client {
  const origin = location.origin;
  const items = Array.from({ length: 50 }, (_, index) => record(index));
  const leaseMs = 5000;
  let overviewReads = 0;
  let until = 0;
  let closed = false;
  let revision = 0;
  let pending: Wire['Diff'] | undefined;
  let preferences: Wire['Preferences'] = {
    schema: 'freezeci.presentation/1',
    source: 'defaults',
    revision: '0'.repeat(64),
    bounds: { minSplit: 25, maxSplit: 75, scales: '100/112.5/125' },
    values: {
      theme: 'System',
      density: 'Comfortable',
      motion: 'System',
      text: '100',
      code: '100',
      log: '100',
      layout: 'inspection',
      split: 65,
      rail: true,
    },
  };

  function ensure() {
    signal.throwIfAborted();
    if (closed || !trusted() || location.origin !== origin || performance.now() >= until)
      throw new Refused(401);
  }
  function scoped(scope: string, stop?: AbortSignal) {
    ensure();
    stop?.throwIfAborted();
    if (scope !== project.scope) throw new Refused(403);
  }
  function lookup(id: string) {
    const item = items.find((entry) => entry.operation === id);
    if (!item) throw new Refused(404);
    return item;
  }
  return {
    ensure,
    deadline: () => until,
    epoch: () => project.epoch,
    canSubmit: () => false,
    async pair(code) {
      if (until || code !== '0'.repeat(32)) throw new Refused(403);
      until = performance.now() + leaseMs;
      ensure();
    },
    async renew(views) {
      ensure();
      views.forEach(lookup);
      until = performance.now() + leaseMs;
      return checked('Capabilities', {
        project: project.project,
        target: project.scope,
        epoch: project.epoch,
        history: false,
        workingCopies: false,
        canPin: true,
        reason: 'ready',
        views,
        now: checkedAt,
        idleUntil: checkedAt + leaseMs,
        expires: checkedAt + leaseMs,
        leaseMs,
        // Required schema placeholder. No proof or request is ever created.
        nonces: ['0'.repeat(64)],
      });
    },
    async close() {
      closed = true;
      pending = undefined;
    },
    async investigation() {
      throw new Refused(404);
    },
    async component() {
      throw new Refused(404);
    },
    async components() {
      throw new Refused(404);
    },
    async configuration() {
      throw new Refused(404);
    },
    async discover() {
      throw new Refused(404);
    },
    async diagnostics() {
      throw new Refused(404);
    },
    async report() {
      throw new Refused(404);
    },
    async storage() {
      throw new Refused(404);
    },
    async dependencies() {
      throw new Refused(404);
    },
    async findings() {
      throw new Refused(404);
    },
    async channels() {
      throw new Refused(404);
    },
    async comparison() {
      throw new Refused(404);
    },
    async facts() {
      throw new Refused(404);
    },
    async environments() {
      throw new Refused(404);
    },
    async checkpoints() {
      throw new Refused(404);
    },
    async saved() {
      throw new Refused(404);
    },
    async search() {
      throw new Refused(404);
    },
    async projects(scope, stop) {
      scoped(scope, stop);
      return checked('Projects', project);
    },
    async overview(scope, stop) {
      scoped(scope, stop);
      return checked('Overview', {
        ...project,
        checkedAt: checkedAt + 1000 * overviewReads++,
        health: 'ready',
        reason: 'ready',
        copies: null,
        disk: { checkedAt, status: 'unknown', source: 'none', reason: 'not-inspected' },
        activity: { source: 'receipts', checkedAt, observed: items.length, more: false },
      });
    },
    async list(cursor = '', stop) {
      ensure();
      stop?.throwIfAborted();
      if (cursor !== '') throw new Refused(404);
      return checked('Page', { items, next: null });
    },
    async status(id, stop) {
      ensure();
      stop?.throwIfAborted();
      return checked('Status', lookup(id));
    },
    async preferences(scope, stop) {
      scoped(scope, stop);
      return checked('Preferences', preferences);
    },
    async validate(scope, draft, stop) {
      scoped(scope, stop);
      const candidate = checked('Draft', draft);
      if (candidate.revision !== preferences.revision) throw new Refused(409);
      const keys = Object.keys(preferences.values) as (keyof Wire['Presentation'])[];
      pending = {
        ...candidate,
        validation: '0'.repeat(64),
        changed: keys.filter((key) => preferences.values[key] !== candidate.values[key]),
      };
      return checked('Diff', pending);
    },
    async save(scope, draft, stop) {
      scoped(scope, stop);
      const candidate = checked('Save', draft);
      if (
        !pending ||
        pending.revision !== candidate.revision ||
        pending.validation !== candidate.validation ||
        JSON.stringify(pending.values) !== JSON.stringify(candidate.values)
      )
        throw new Refused(409);
      preferences = {
        ...preferences,
        values: pending.values,
        source: 'saved',
        revision: String(++revision).padStart(64, '0'),
      };
      pending = undefined;
      return checked('Preferences', preferences);
    },
    preview: unavailable,
    cancel: unavailable,
    decision: unavailable,
    submit: unavailable,
    watch: unavailable,
  };
}
