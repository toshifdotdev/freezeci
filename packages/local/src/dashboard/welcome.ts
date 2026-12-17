import { randomBytes, randomUUID } from 'node:crypto';
import {
  discoverSelected,
  parseConfig,
  resolvePolicy,
  validRoot,
  suggestion,
} from '@freezeci/config';
import { sampleDefinition } from '@freezeci/storage-local';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';
import { hash, snapshot, withRoot, unsafe } from '../workspace.js';
import { Refusal, type Gate } from './gate.js';

type Source = Wire['Discovery']['source'];
type Info = Omit<Wire['Candidate'], 'scope' | 'epoch' | 'checkedAt' | 'handle'>;
type Ticket = { handle: string; digest: string; source: Source; expires: number };
const token = () => randomBytes(32).toString('hex');

async function project(root: string, expected: string, draft?: Wire['Configuration']) {
  const files = [
    'package.json',
    'compose.yaml',
    'compose.yml',
    'docker-compose.yaml',
    'docker-compose.yml',
    'freezeci.yaml',
  ];
  const capture = () =>
    withRoot(root, async (dir, id) => {
      if (id !== expected) throw unsafe();
      const records = new Map<string, Awaited<ReturnType<typeof snapshot>>>();
      for (const name of files) records.set(name, await snapshot(dir + '/' + name));
      const fingerprint = hash(
        JSON.stringify(
          [...records].map(([name, record]) => [
            name,
            record && [record.id, record.stamp, record.digest],
          ]),
        ),
      );
      return { records, fingerprint };
    });
  const { records, fingerprint } = await capture();
  const candidate = await discoverSelected(
    {
      read: async (selected, name) => {
        if (selected !== root || !records.has(name) || name === 'freezeci.yaml') throw unsafe();
        return records.get(name)?.text ?? null;
      },
      children: async () => {
        throw unsafe();
      },
    },
    root,
  );
  const file = records.get('freezeci.yaml');
  const parsed = file ? parseConfig(file.text) : null;
  const config =
    parsed && parsed.kind !== 'legacy' ? await resolvePolicy(parsed.value, parsed.locations) : null;
  const { pair } = candidate;
  const policy = config?.policy;
  function source(path: string): 'project' | 'default' {
    const field = config?.fields.find((f) => f.path === path);
    if (
      !field ||
      field.overrides.length ||
      (field.source !== 'project' && field.source !== 'default')
    )
      throw unsafe();
    return field.source;
  }
  const aligned = !!(
    policy &&
    candidate.supported &&
    pair &&
    policy.project === candidate.project &&
    pair.application === policy.application.service &&
    pair.database === policy.data.service &&
    policy.data.adapter === 'postgres' &&
    policy.capture.framework === 'playwright'
  );
  const view: Info = {
    source: 'workspace',
    name: candidate.project,
    playwright: candidate.playwright,
    postgres: candidate.pg,
    application: pair?.application ?? null,
    database: pair?.database ?? null,
    config:
      parsed?.kind === 'legacy' ? 'legacy' : !file ? 'absent' : aligned ? 'aligned' : 'conflict',
    supported: candidate.supported,
    policy: policy
      ? {
          sources: {
            days: source('storage.unpinnedDays'),
            ci: source('capture.ci'),
            trace: source('capture.trace'),
            retry: source('capture.retryComparison'),
            limit: source('limits.captureBytes'),
            timeout: source('limits.exportMs'),
            boundary: source('limits.boundaryMs'),
            mocks: source('application.mocks'),
          },
          boundary: policy.limits.boundaryMs,
          mocks: policy.application.mocks.length,
          days: policy.storage.unpinnedDays,
          ci: policy.capture.ci,
          trace: policy.capture.trace,
          retry: policy.capture.retryComparison,
          limit: policy.limits.captureBytes,
          timeout: policy.limits.exportMs,
        }
      : null,
  };
  let review: Omit<Wire['ConfigurationReview'], 'scope' | 'epoch' | 'checkedAt'> | undefined;
  if (draft) {
    if (
      !candidate.supported ||
      (view.config !== 'absent' && view.config !== 'aligned') ||
      parsed?.kind === 'legacy'
    )
      throw new Refusal(422);
    if (parsed ? draft.selector !== null : !draft.selector) throw new Refusal(422);
    const input = parsed?.value ?? suggestion({ ...candidate, workspace: false }, draft.selector!);
    if (!parsed) {
      input.capture.trace = draft.trace;
      input.capture.ci = draft.ci;
      input.capture.retryComparison = draft.retry;
    }
    const resolved = await resolvePolicy(input, parsed?.locations, {
      cli: {
        captureBytes: draft.limit,
        unpinnedDays: draft.days,
        exportMs: draft.timeout,
        ...(draft.ci === 'disabled' ? { ci: 'disabled' as const } : {}),
        ...(draft.trace === 'excluded' ? { trace: 'excluded' as const } : {}),
        ...(!draft.retry ? { retryComparison: false as const } : {}),
      },
    });
    const next = resolved.policy;
    if (
      next.capture.trace !== draft.trace ||
      next.capture.ci !== draft.ci ||
      next.capture.retryComparison !== draft.retry
    )
      throw new Refusal(422);
    review = {
      ...draft,
      boundary: next.limits.boundaryMs,
      policy: resolved.digest,
      effect: !file
        ? 'create'
        : config?.yaml === resolved.yaml
          ? 'unchanged'
          : file.text !== config?.yaml || policy?.capture.retryComparison !== draft.retry
            ? 'patch'
            : 'replace',
    };
  }
  if ((await capture()).fingerprint !== fingerprint) throw new Refusal(409);
  const digest = hash(JSON.stringify([expected, fingerprint, view]));
  return { view, digest, review };
}

// No library, credentials or shell are opened in setup mode. Browser requests
// name only an approved source. The root comes from the foreground terminal.
export async function openSetup(root: string | undefined, foreground: () => boolean) {
  if (!foreground()) throw new Refusal(401);
  if (root !== undefined && !validRoot(root)) throw new Refusal(422);
  const identity = root ? await withRoot(root, async (_, id) => id) : undefined;
  const sessions = new Map<string, Ticket>();
  const busy = new Set<string>();
  let closed = false;
  const state = {
    trust: token(),
    revision: token(),
    project: identity ? 'workspace' : 'start',
    history: false,
    workingCopies: false,
    reason: 'setup',
  } as const;
  const refuse = (): never => {
    throw new Refusal(404);
  };
  const protect = () => {
    if (closed || !foreground()) throw new Refusal(401);
  };
  async function inspect(source: Source) {
    if (source !== 'workspace') {
      const spec = sampleDefinition(source);
      const view: Info = {
        source,
        name: source,
        application: spec.app,
        database: spec.db,
        config: 'sample',
        supported: true,
        playwright: true,
        postgres: true,
        policy: null,
      };
      return { view, digest: hash(JSON.stringify([view, spec.source])) };
    }
    if (!root || !identity) throw new Refusal(404);
    try {
      return await project(root, identity);
    } catch (error) {
      if (error instanceof Refusal) throw error;

      throw new Refusal(422);
    }
  }
  async function discover(gate: Gate, request: { source: Source } | { handle: string }) {
    const guard = () => {
      protect();
      if (!gate.valid() || gate.signal.aborted) throw new Refusal(401);
    };
    guard();
    const key = gate.session;
    if (busy.has(key)) throw new Refusal(429);
    const previous = sessions.get(key);
    const checked = 'handle' in request;
    if (
      checked &&
      (!previous || previous.handle !== request.handle || previous.expires <= performance.now())
    )
      throw new Refusal(404);
    const source = 'source' in request ? request.source : previous!.source;
    sessions.delete(key);
    busy.add(key);
    try {
      const { digest, view } = await inspect(source);
      guard();
      if (checked && (previous!.digest !== digest || previous!.expires <= performance.now()))
        throw new Refusal(409);
      const handle = checked ? previous!.handle : randomUUID();
      sessions.set(key, {
        source,
        handle,
        digest,
        expires: checked ? previous!.expires : performance.now() + 300000,
      });
      return { ...view, handle };
    } finally {
      busy.delete(key);
    }
  }
  return {
    check: async () => {
      protect();
      return state;
    },
    discover,
    async configuration(gate: Gate, draft: Wire['Configuration']) {
      const key = gate.session;
      const ticket = sessions.get(key);
      function fence() {
        protect();
        if (!gate.valid() || gate.signal.aborted) throw new Refusal(401);
        if (
          !ticket ||
          ticket.source !== 'workspace' ||
          ticket.handle !== draft.handle ||
          ticket !== sessions.get(key) ||
          performance.now() >= ticket.expires
        )
          throw new Refusal(404);
      }
      fence();
      if (!root || !identity) throw new Refusal(404);
      if (busy.has(key)) throw new Refusal(429);
      busy.add(key);
      try {
        const current = await project(root, identity);
        fence();
        if (current.digest !== ticket!.digest) throw new Refusal(409);
        const result = await project(root, identity, draft);
        fence();
        if (result.digest !== ticket!.digest) throw new Refusal(409);
        if (!result.review) throw new Refusal(422);
        return result.review;
      } catch (error) {
        sessions.delete(key);
        if (error instanceof Refusal) throw error;
        throw new Refusal(422);
      } finally {
        busy.delete(key);
      }
    },
    revoke: (id: string) => {
      sessions.delete(id);
    },
    tick: () => {
      for (const [k, v] of sessions) if (v.expires <= performance.now()) sessions.delete(k);
    },
    close: async () => {
      closed = true;
      sessions.clear();
    },
    list: async () => {
      protect();
      return { items: [], snapshot: state.revision };
    },
    support: undefined,
    exportMode: () => null,
    canRestore: () => false,
    pairedCapture: () => false,
    inspect: refuse,
    environments: refuse,
    storage: refuse,
    dependencies: refuse,
    checkpoints: refuse,
    takeHistory: refuse,
    takeEvents: refuse,
    takePage: refuse,
    takeFacts: refuse,
    takeComparison: refuse,
    saved: refuse,
    search: refuse,
    preferences: refuse,
    preview: refuse,
    decision: refuse,
    submit: refuse,
    read: refuse,
    latest: refuse,
  };
}
