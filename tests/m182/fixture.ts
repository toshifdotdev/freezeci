import { createHash, randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { Refusal, type openDashboard } from '@freezeci/local/dashboard';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { transcript } from '@freezeci/contracts/local-web/v1/codec';
import type { Message } from '../../apps/local-api/src/sessions.js';
import { hostDescriptor } from '../../scripts/m182/spec.ts';

type Dashboard = Awaited<ReturnType<typeof openDashboard>>;
export const { build } = hostDescriptor(process.env.GITHUB_SHA ?? 'a'.repeat(40));
export const state = {
  history: false,
  workingCopies: false,
  trust: '0'.repeat(64),
  revision: '1'.repeat(64),
  reason: 'ready',
  project: 'checkout',
} as const;
export function storageTotals() {
  return {
    images: 45,
    databases: 5,
    logical: 100,
    uniquePayload: 50,
    deduplicationSavings: 50,
    physical: 65,
    reserved: 5,
    capacity: 100,
    minimumFree: 10,
    recoveryHeadroom: 10,
    available: 25,
    diskFree: 50,
    workingVolumesLastObserved: 0,
    checkpoints: 5,
    pinned: 0,
    staged: 2,
    quarantined: 1,
    pendingDeletion: 2,
    backup: 0,
    totalLibrary: 65,
    externalStaging: 0,
    residualFiles: 0,
    missingOrWrongLength: 0,
    transferReservations: 0,
    retentionDays: 7,
    warningPercent: 80,
    criticalPercent: 95,
  };
}

export function signer(origin: string, challenge: string) {
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey
    .export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('hex');
  const message = (
    path: string,
    options: {
      tab?: Wire['Session'];
      method?: string;
      content?: string;
      nonce?: string;
      cursor?: string;
      views?: string;
      scope?: string;
      request?: string;
    } = {},
  ): Message => {
    const {
      tab,
      content = '',
      method = 'GET',
      nonce = '',
      cursor = '',
      views = '',
      scope = '',
      request = randomUUID(),
    } = options;
    const bytes = Buffer.from(content);
    const text = transcript({
      challenge,
      origin,
      session: tab?.session ?? '',
      contract: build.contract,
      revision: build.revision,
      method,
      path,
      body: createHash('sha256').update(bytes).digest('hex'),
      request,
      nonce,
      cursor,
      views,
      scope,
    });
    const proof = sign(null, Buffer.from(text), keys.privateKey).toString('hex');
    return {
      request,
      scope,
      path,
      method,
      nonce,
      cursor,
      views,
      bearer: tab?.bearer ?? '',
      proof,
      bytes,
    };
  };
  const exchange = (code: string, fields: Partial<Wire['Exchange']> = {}) => {
    const input = { code, challenge, publicKey, build, ...fields };
    return {
      input,
      m: message('/local/v1/session/exchange', { method: 'POST', content: JSON.stringify(input) }),
    };
  };
  return { message, exchange };
}

export function appearance(): Wire['Preferences'] {
  return {
    schema: 'freezeci.presentation/1',
    revision: '0'.repeat(64),
    source: 'defaults',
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
}
export function row(): Wire['Status'] {
  const operation = randomUUID();
  return {
    operation,
    action: 'pin',
    subject: null,
    created: Date.now(),
    sequence: 2,
    state: 'complete',
    receipt: { id: operation, result: 'complete', reason: 'none', exit: 0 },
    cancellable: false,
    recoverable: false,
  };
}
// Synthetic narrow port for transport tests. No real approval or storage effects.
export function sample(items: Wire['Status'][] = [row()]) {
  const records = new Map(items.map((item) => [item.operation, item]));
  const requests: string[] = [];
  const dropped: string[] = [];
  let changes = 0,
    checks = 0,
    closed = false;
  let access = true;
  let current: Awaited<ReturnType<Dashboard['check']>> = { ...state };
  const latest = async (id: string) => {
    const result = records.get(id);
    if (!result) throw new Refusal(404);
    return { ...result };
  };
  let plan: Wire['Plan'] | undefined;
  let owner = '';
  let saved = appearance();
  const api: Dashboard = {
    support: undefined,
    exportMode: () => null,
    canRestore: () => false,
    pairedCapture: () => false,
    async inspect() {
      throw new Refusal(404);
    },
    takeComparison() {
      throw new Refusal(404);
    },
    storage() {
      throw new Refusal(404);
    },
    dependencies() {
      throw new Refusal(404);
    },
    takeHistory() {
      throw new Refusal(404);
    },
    takeEvents() {
      throw new Refusal(404);
    },
    takePage() {
      throw new Refusal(404);
    },
    takeFacts() {
      throw new Refusal(404);
    },
    async environments() {
      throw new Refusal(404);
    },
    async checkpoints() {
      throw new Refusal(404);
    },
    async saved() {
      throw new Refusal(404);
    },
    async search() {
      throw new Refusal(404);
    },
    async preferences(gate, revision, draft) {
      if (!gate.valid() || !access) throw new Refusal(401);
      if (current.revision !== revision || (draft && saved.revision !== draft.revision))
        throw new Refusal(409);
      if (draft)
        saved = {
          ...saved,
          values: draft.values,
          source: 'saved',
          revision: String(Number(saved.revision) + 1).padStart(64, '0'),
        };
      return structuredClone(saved);
    },
    check: async () => {
      checks++;
      if (!access) throw new Refusal(401);
      return { ...current };
    },
    close: async () => {
      closed = true;
    },
    tick: () => {},
    revoke: (id) => {
      dropped.push(id);
    },
    preview: async (gate, action, subject, sequence) => {
      if (!gate.valid()) throw new Refusal(401);
      if (subject) {
        const r = await latest(subject);
        if (r.sequence !== sequence || !(action === 'cancel' ? r.cancellable : r.recoverable))
          throw new Refusal(409);
      }
      owner = gate.session;
      plan = {
        plan: randomUUID(),
        action,
        subject,
        decision: 'waiting',
        expires: Date.now() + 300000,
        operation: randomUUID(),
        submission: randomUUID(),
        reference: '0123456789ab',
      };
      return { ...plan };
    },
    decision: (g, id) => {
      if (!plan || plan.plan !== id || g.session !== owner) throw new Refusal(404);
      return { ...plan };
    },
    submit: async (g, key) => {
      if (
        !plan ||
        g.session !== owner ||
        plan.decision !== 'approved' ||
        key.operation !== plan.operation ||
        key.plan !== plan.plan ||
        plan.submission !== key.submission ||
        plan.reference !== key.reference
      )
        throw new Refusal(409);
      requests.push(key.operation);
      const old = records.get(key.operation);
      if (old) return { status: old, fresh: false };
      changes++;
      const status: Wire['Status'] = {
        ...row(),
        operation: key.operation,
        action: plan.action,
        subject: plan.subject,
        receipt: null,
        state: 'queued',
        sequence: 0,
        cancellable: true,
      };
      records.set(status.operation, status);
      return { status, fresh: true };
    },
    latest,
    list: async () => ({
      items: [...records.values()],
      snapshot: createHash('sha256')
        .update(JSON.stringify([...records]))
        .digest('hex'),
    }),
    read: async (id) => {
      const status = await latest(id);
      return {
        status,
        events: Array.from({ length: status.sequence }, (_, i) => {
          const terminal = !!status.receipt && status.sequence === i + 1;
          return {
            stage: terminal ? ('finished' as const) : ('authorized' as const),
            terminal,
            sequence: i + 1,
            elapsedMs: i,
          };
        }),
      };
    },
  };
  return {
    api,
    records,
    requests,
    dropped,
    approve: () => {
      if (plan) plan.decision = 'approved';
    },
    decline: (decision: 'denied' | 'expired') => {
      if (!plan || plan.decision !== 'waiting') throw Error('No waiting fixture decision');
      plan.decision = decision;
    },
    deny: () => {
      access = false;
    },
    allow: () => {
      access = true;
    },
    advance: () => {
      current = { ...current, revision: randomUUID() };
    },
    tally: () => ({ checks, changes, closed }),
  };
}
