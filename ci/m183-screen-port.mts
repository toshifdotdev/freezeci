// Hosted interaction tests only. Wrap the in-memory fixture after decoding,
// so we can change a single observation between two valid reads. Never use
// this module for the protected client, owner preview or synthetic frames.
import { channel as sample, Refused, type Client } from './m183-owner-port.mts';
export { trusted } from './m183-owner-port.mts';
export { Refused };
export type { Client };

export type Scenario =
  | 'original'
  | 'expired-search'
  | 'lost-project'
  | 'unavailable-search'
  | 'missing-organizer'
  | 'unavailable-organizer'
  | 'missing-database'
  | 'wrong-image-size'
  | 'missing-times'
  | 'changed-order'
  | 'other-manifest'
  | 'other-retry'
  | 'other-copy'
  | 'different-size'
  | 'different-digest'
  | 'new-generation'
  | 'new-revision'
  | 'recovery-receipts'
  | 'uncertain-records'
  | 'unavailable-record'
  | 'pending-writer'
  | 'pending-reader'
  | 'facts-only'
  | 'no-reads'
  | 'unverified-copy'
  | 'attention-needed'
  | 'limited-access'
  | 'pending-operation'
  | 'pinned-capture'
  | 'no-copies';

let scenario: Scenario = 'original';
let observed = false;
Object.defineProperty(globalThis, 'selectObservation', {
  value: (next: Scenario) => {
    const used = observed;
    observed = false;
    scenario = next;
    return used;
  },
});

function applies(kind: Scenario) {
  if (scenario !== kind) return false;
  observed = true;
  return true;
}

type Status = Awaited<ReturnType<Client['status']>>;
// Retain every operation ID so that view registration still checks the real
// fixture inventory. Never impersonate an in-progress operation or grant a read.
const dispositions: ReadonlyArray<[Status['action'], Status['state']]> = [
  ['facts', 'abandoned'],
  ['exchange export', 'reconciled-aborted'],
  ['exchange export', 'reconciled-published'],
  ['exchange export', 'complete'],
  ['exchange export', 'failed'],
  ['restore-full', 'reconciled-retained'],
  ['restore-database', 'reconciled-removed'],
  ['restore-full', 'expired'],
  ['env recover', 'complete'],
  ['db reconcile', 'reconciled-rolled-back'],
  ['db edit', 'complete'],
  ['finding record', 'complete'],
  ['app prepare', 'complete'],
  ['app replace', 'complete'],
  ['app preview', 'complete'],
  ['app files', 'complete'],
  ['checkpoint create', 'failed'],
  ['organize', 'expired'],
  ['rerun', 'complete'],
];

// No synthetic grants or live streams. The local journal has no final result.
const unresolved: Status['action'][] = [
  'db edit',
  'db reconcile',
  'exchange export',
  'restore-full',
  'env remove',
  'rerun',
  'pin',
];

function disposition(row: Status, index: number): Status {
  const [action, state] = dispositions[index]!;
  const id = state.startsWith('reconciled-')
    ? '00000000-0000-4000-8000-' + (900000000000 + index)
    : row.operation;
  return {
    ...row,
    action,
    state,
    receipt:
      state === 'abandoned'
        ? { id, result: 'cancelled', reason: 'cancelled', exit: 130 }
        : state === 'expired'
          ? { id, result: 'failed', reason: 'expired', exit: 6 }
          : state === 'failed'
            ? { id, result: 'failed', reason: 'unavailable', exit: 4 }
            : { id, result: 'complete', reason: 'none', exit: action === 'rerun' ? 1 : 0 },
  };
}

export function channel(signal: AbortSignal): Client {
  const source = sample(signal);
  let receipts: Status[] = [];
  return {
    ...source,
    async saved(target, stop) {
      const saved = await source.saved(target, stop);
      if (applies('missing-organizer')) throw new Refused(404);
      if (applies('unavailable-organizer')) throw new Refused(422);
      return saved;
    },
    async search(target, request, stop) {
      const results = await source.search(target, request, stop);
      if (applies('expired-search')) throw new Refused(409);
      if (applies('lost-project')) throw new Refused(404);
      if (applies('unavailable-search')) throw new Refused(422);
      return results;
    },
    async list(cursor, stop) {
      const page = await source.list(cursor, stop);
      if (applies('uncertain-records')) {
        receipts = page.items.slice(0, unresolved.length).map((row, index) => ({
          ...row,
          action: unresolved[index]!,
          state: 'uncertain' as const,
          receipt: null,
          recoverable: index === unresolved.length - 1,
        }));
        return { ...page, items: receipts };
      }
      if (!applies('recovery-receipts')) return page;
      receipts = page.items.slice(0, dispositions.length).map(disposition);
      return { ...page, items: receipts };
    },
    async status(key, stop) {
      const row = await source.status(key, stop);
      if (applies('unavailable-record')) throw new Refused(404);
      if (!applies('recovery-receipts') && !applies('uncertain-records')) return row;
      const receipt = receipts.find((entry) => entry.operation === row.operation);
      if (!receipt) throw new Error('Missing test disposition');
      return receipt;
    },
    async investigation(target, attempt, stop) {
      const entry = await source.investigation(target, attempt, stop);
      if (applies('missing-times'))
        return {
          ...entry,
          timing: {
            ...entry.timing,
            snapshotAt: null,
            cleanupStart: null,
            cleanupEnd: null,
            cleanup: 'unknown',
            order: 'unproved',
          },
        };
      if (entry.retry === 1 && applies('other-retry')) return { ...entry, retry: 2 };
      return entry;
    },
    async components(target, attempt, stop) {
      const parts = await source.components(target, attempt, stop);
      if (applies('missing-database') || applies('wrong-image-size')) {
        const database = scenario === 'missing-database';
        return {
          ...parts,
          items: parts.items.map((item) =>
            item.role === (database ? 'database' : 'image')
              ? { ...item, state: database ? ('missing' as const) : ('corrupt' as const) }
              : item,
          ),
        };
      }
      if (applies('changed-order')) return { ...parts, items: [...parts.items].reverse() };
      if (applies('other-manifest')) return { ...parts, manifest: 'a'.repeat(64) };
      return parts;
    },
    async component(target, component, stop) {
      const part = await source.component(target, component, stop);
      if (part.role === 'database' && part.bytes !== null && applies('different-size'))
        return { ...part, bytes: part.bytes + 1 };
      if (part.role === 'database' && part.sha256 !== null && applies('different-digest'))
        return { ...part, sha256: 'a'.repeat(64) };
      return part;
    },
    async diagnostics(target, stop) {
      const row = await source.diagnostics(target, stop);
      if (applies('attention-needed'))
        return { ...row, reason: 'hold' as const, attention: 2, availableMiB: 515, unknown: 1 };
      if (applies('limited-access'))
        return {
          ...row,
          attention: null,
          availableMiB: null,
          access: { ...row.access, sessions: 2, workingCopies: false },
        };
      if (applies('pending-operation')) return { ...row, reason: 'pending' as const, active: 1 };
      if (applies('pinned-capture')) return { ...row, reason: 'pinned' as const };
      return row;
    },
    async environments(target, stop) {
      const list = await source.environments(target, stop);
      if (applies('other-copy'))
        return { ...list, attempt: '00000000-0000-4000-8000-000000000011' };
      if (applies('pending-writer') || applies('pending-reader'))
        return {
          ...list,
          items: list.items.map((row) => ({
            ...row,
            ...(row.number === 1
              ? { verified: false, controls: [], recovery: 'pending-edit' as const }
              : {}),
            lastEdit: scenario === 'pending-writer' ? row.lastEdit : null,
            editDatabase: scenario === 'pending-writer',
          })),
        };
      if (applies('facts-only') || applies('no-reads'))
        return {
          ...list,
          items: list.items.map((row) => ({
            ...row,
            reviewDatabase: false,
            editDatabase: false,
            lastEdit: null,
            reviewFacts: scenario === 'facts-only',
          })),
        };
      if (applies('unverified-copy'))
        return {
          ...list,
          items: list.items.map((row) =>
            row.number === 1 ? { ...row, verified: false, verifiedAt: null } : row,
          ),
        };
      if (applies('no-copies')) return { ...list, items: [] };
      if (applies('new-generation'))
        return {
          ...list,
          items: list.items.map((row) => ({ ...row, generation: row.generation + 1 })),
        };
      if (applies('new-revision'))
        return {
          ...list,
          items: list.items.map((row) => ({ ...row, revision: row.revision + 1 })),
        };
      return list;
    },
  };
}
