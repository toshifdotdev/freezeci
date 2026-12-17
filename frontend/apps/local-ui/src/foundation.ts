import { Refused, type Client } from './client.ts';
import { accepts, descriptor, type Wire } from '@freezeci/contracts/descriptor';

// These addresses are reserved. Only the verified root is served. Navigation
// inside a paired tab uses private in-memory selections, never URL state.
export const destinations = {
  C01: '/start/',
  C02: '/overview/',
  C03: '/investigations/',
  C04: '/investigation/',
  C05: '/evidence/',
  C06: '/restore/',
  C07: '/environments/',
  C08: '/workbench/',
  C09: '/database/',
  C10: '/logs/',
  C11: '/runner/',
  C12: '/projects/',
  C13: '/storage/',
  C14: '/diagnostics/',
  C15: '/settings/',
} as const;
type Page = keyof typeof destinations;
type Cap = Wire['Capabilities'];
type Values = Wire['Presentation'];
type Activity = Wire['Status'];
type Command = {
  page: Page;
  purpose: 'read' | 'review';
  owner: 'library' | 'appearance';
  help: string;
  shortcut: string | null;
  allowed: (c: Cap, row?: Activity) => boolean;
};
const registry = {
  overview: {
    page: 'C02',
    purpose: 'read',
    owner: 'library',
    help: 'Check local library health and recent counts.',
    shortcut: 'k',
    allowed: () => true,
  },
  investigations: {
    page: 'C03',
    purpose: 'read',
    owner: 'library',
    help: 'Search signed attempts and inspect evidence metadata.',
    shortcut: null,
    allowed: (cap: Cap) => cap.history,
  },
  activity: {
    page: 'C02',
    purpose: 'read',
    owner: 'library',
    help: 'Check current operations',
    shortcut: null,
    allowed: () => true,
  },
  preferences: {
    page: 'C15',
    purpose: 'read',
    owner: 'appearance',
    help: 'Review display preferences',
    shortcut: null,
    allowed: () => true,
  },
  pin: {
    page: 'C02',
    purpose: 'review',
    owner: 'library',
    help: 'Preview a pin in the terminal',
    shortcut: null,
    allowed: (cap: Cap) => cap.canPin,
  },
  cancel: {
    page: 'C02',
    purpose: 'review',
    owner: 'library',
    help: 'Review cancellation',
    shortcut: null,
    allowed: (_: Cap, row?: Activity) => !!row?.cancellable,
  },
  reconcile: {
    page: 'C02',
    purpose: 'review',
    owner: 'library',
    help: 'Review recovery',
    shortcut: null,
    allowed: (_: Cap, row?: Activity) => !!row?.recoverable,
  },
} satisfies Record<string, Command>;
type Action = keyof typeof registry;
export function commands(c: Cap, row?: Activity) {
  if (c.reason === 'setup') return [];
  return (Object.keys(registry) as Action[])
    .filter((id) => id !== 'investigations' || c.history)
    .map((id) => {
      const entry: Command = registry[id];
      const enabled = entry.allowed(c, row);
      return {
        id,
        page: entry.page,
        owner: entry.owner,
        help: entry.help,
        shortcut: entry.shortcut,
        purpose: entry.purpose,
        reason: enabled ? ('ready' as const) : id === 'pin' ? c.reason : ('unavailable' as const),
        enabled,
      };
    });
}
export function shortcut(
  e: Pick<
    KeyboardEvent,
    | 'key'
    | 'ctrlKey'
    | 'metaKey'
    | 'altKey'
    | 'shiftKey'
    | 'isComposing'
    | 'repeat'
    | 'defaultPrevented'
  >,
  editable: boolean,
  key: string | null,
) {
  return (
    key !== null &&
    /^[a-z]$/.test(key) &&
    !editable &&
    !e.isComposing &&
    !e.repeat &&
    !e.defaultPrevented &&
    !e.altKey &&
    !e.shiftKey &&
    e.ctrlKey !== e.metaKey &&
    e.key.toLowerCase() === key
  );
}
export type Problem =
  | 'denied'
  | 'expired'
  | 'busy'
  | 'changed'
  | 'unknown-write'
  | 'interrupted'
  | 'unreachable'
  | 'incompatible'
  | 'unavailable';
export function connection(
  host: 'paired' | 'unreachable' | 'expired',
  internet: boolean | undefined,
) {
  return {
    host,
    internet:
      internet === undefined ? 'unknown' : internet ? 'reported-online' : 'reported-offline',
  };
}
export function problem(error: unknown, save = false): Problem {
  if (error instanceof Refused) {
    switch (error.status) {
      case 401:
        return 'expired';
      case 403:
      case 404:
        return 'denied';
      case 409:
        return 'changed';
      case 429:
        return 'busy';
      case 503:
        return save ? 'unknown-write' : 'unavailable';
      default:
        return save ? 'unknown-write' : 'incompatible';
    }
  }
  if (save) return 'unknown-write';
  return error instanceof TypeError ? 'unreachable' : 'interrupted';
}

type Level = 'page' | 'feature' | 'component' | 'projects';
export function boundary() {
  const failures = new Map<Level, Problem>();
  return {
    failure: (level: Level) => failures.get(level),
    record(level: Level, error: unknown, save = false) {
      if (!failures.has(level)) failures.set(level, problem(error, save));
    },
    recovered(level: Level) {
      failures.delete(level);
    },
    clear() {
      failures.clear();
    },
  };
}

type Port = Pick<
  Client,
  | 'projects'
  | 'discover'
  | 'saved'
  | 'search'
  | 'canSubmit'
  | 'investigation'
  | 'components'
  | 'component'
  | 'overview'
  | 'preferences'
  | 'validate'
  | 'save'
  | 'ensure'
  | 'epoch'
  | 'deadline'
>;
type Context = {
  client: Port;
  clock: () => number;
  isSuspended: () => boolean;
  mask: () => void;
  uncertain?: () => void;
  lost: () => void;
  hint: () => void;
  pause: (ms: number, signal: AbortSignal) => Promise<void>;
};
const same = (a: Values, b: Values) =>
  Object.entries(a).every(([k, v]) => b[k as keyof Values] === v);

// Each instance belongs to one tab and one authority revision. No process
// cache. Only one active request and a single editable draft survive navigation.
export function workspace(context: Context, cap: Cap) {
  const { client, clock } = context;
  cap = { ...cap, nonces: [], views: [] };
  const assertProject = <T extends Wire['Projects']>(response: T) => {
    if (response.project !== cap.project) throw new Refused(0);
    return response;
  };
  const failures = boundary();
  let active = new AbortController(),
    closed = false,
    pending = false,
    stale = false;
  let page: Page = 'C02';
  let browsing = false;
  let base: Wire['Preferences'] | undefined,
    draft: Values | undefined,
    diff: Wire['Diff'] | undefined;
  let unknown: Values | undefined;
  function interrupt() {
    active.abort();
    active = new AbortController();
    diff = undefined;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    active.abort();
    base = draft = diff = unknown = undefined;
    failures.clear();
    cap = { ...cap, epoch: '', target: '', views: [], nonces: [] };
    context.mask();
  }
  function check(signal = active.signal) {
    if (closed) throw new Refused(401);
    if (context.isSuspended()) throw new Refused(503);
    signal.throwIfAborted();
    try {
      client.ensure();
      if (clock() >= client.deadline() || client.epoch() !== cap.epoch) throw new Refused(401);
    } catch (e) {
      dispose();
      context.lost();
      throw e;
    }
  }
  function refuse(e: unknown, level: Level, save = false): never {
    if (
      (!save && e instanceof TypeError) ||
      (e instanceof Refused && [0, 401, 403].includes(e.status))
    ) {
      dispose();
      context.lost();
    } else failures.record(level, e, save);
    throw e;
  }
  function begin() {
    check();
    if (pending) throw new Refused(429);
    interrupt();
    return active.signal;
  }
  async function read<T>(load: (signal: AbortSignal) => Promise<T>, level: Level) {
    const signal = begin();
    for (let attempt = 0; ; attempt++) {
      check(signal);
      try {
        const data = await load(signal);
        check(signal);
        failures.recovered(level);
        return data;
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof Refused) || ![429, 503].includes(e.status) || attempt >= 2)
          return refuse(e, level);
        const delay = 100 * (attempt + 1) + Math.floor(Math.random() * 30);
        if (clock() + delay >= client.deadline()) return refuse(e, level);
        await context.pause(delay, signal);
      }
    }
  }
  async function waitForReadNonce(s: AbortSignal) {
    // Discovery and search are reads, but each POST consumes a nonce. Wait locally for
    // the scheduled renewal. Never borrow the last nonce reserved for close.
    for (let n = 0; !client.canSubmit() && n < 10; n++) {
      if (clock() + 200 >= client.deadline()) throw new Refused(429);
      await context.pause(200, s);
      check(s);
    }
    if (!client.canSubmit()) throw new Refused(429);
  }
  function preview(values: Values) {
    check();
    if (!base || pending || unknown || stale) throw new Refused(409);
    if (!accepts(descriptor.schemas.Presentation, values)) throw new Refused(400);
    interrupt();
    draft = { ...values };
    return { ...draft };
  }
  return {
    dispose,
    failure: failures.failure,
    matches: (next: Cap) =>
      !closed &&
      cap.epoch === next.epoch &&
      cap.target === next.target &&
      cap.project === next.project &&
      cap.history === next.history &&
      cap.canPin === next.canPin &&
      cap.reason === next.reason,
    current() {
      check();
      return page;
    },
    select(id: Action, row?: Activity) {
      check();
      const command = commands(cap, row).find((c) => c.id === id);
      if (!command?.enabled) throw new Refused(403);
      if (pending || unknown || draft) throw new Refused(409);
      interrupt();
      page = command.page;
      browsing = id === 'investigations' || id === 'overview';
      // Selection is a description only. Review uses the same session.plan path.
      return command;
    },
    invalidate(message: unknown) {
      if (closed || message !== 'changed') return;
      if (pending) {
        stale = true;
        return;
      }
      interrupt();
      stale = true;
    },
    discover: (request: Wire['Discovery'] | { handle: string }) =>
      read(async (s) => {
        if (cap.reason !== 'setup') throw new Refused(404);
        if ('source' in request) {
          await waitForReadNonce(s);
          check(s);
        }
        return client.discover(cap.target, request, s);
      }, 'projects'),
    saved: () =>
      read((s) => {
        if (!cap.history || !browsing || page !== 'C03') throw new Refused(404);
        return client.saved(cap.target, s).then(assertProject);
      }, 'feature'),
    search: (query: Wire['InvestigationSearch']) =>
      read(async (s) => {
        if (!cap.history || !browsing) throw new Refused(404);
        await waitForReadNonce(s);
        check(s);
        return client.search(cap.target, query, s).then(assertProject);
      }, 'page'),
    inspect: (id: string) =>
      read(async (s) => {
        if (!cap.history || !browsing) throw new Refused(404);
        const record = assertProject(await client.investigation(cap.target, id, s));
        check(s);
        const parts = assertProject(await client.components(cap.target, id, s));
        if (record.manifest !== parts.manifest || record.attempt !== parts.attempt)
          throw new Refused(409);
        return { record, parts };
      }, 'page'),
    component: (attempt: string, manifest: string, id: string) =>
      read(async (s) => {
        if (!cap.history || !browsing) throw new Refused(404);
        const entry = assertProject(await client.component(cap.target, id, s));
        if (entry.manifest !== manifest || entry.attempt !== attempt) throw new Refused(409);
        return entry;
      }, 'feature'),
    projects: () => read((s) => client.projects(cap.target, s).then(assertProject), 'projects'),
    overview: () =>
      read(async (s) => {
        const summary = assertProject(await client.overview(cap.target, s));
        if (summary.copies && !cap.history) throw new Refused(0);
        return summary;
      }, 'page'),
    async preferences() {
      const work = read((s) => client.preferences(cap.target, s), 'feature');
      const signal = active.signal;
      const result = await work;
      check(signal);
      const outcome = unknown
        ? same(unknown, result.values)
          ? 'matches'
          : 'different'
        : draft
          ? 'review'
          : 'current';
      base = result;
      unknown = undefined;
      stale = !!draft;
      return { record: structuredClone(result), outcome, draft: draft ? { ...draft } : null };
    },
    discard() {
      check();
      if (pending || unknown) throw new Refused(409);
      interrupt();
      draft = undefined;
      base = undefined;
      stale = false;
    },
    preview,
    async validate() {
      const signal = begin();
      if (!base || !draft || unknown || stale) throw new Refused(409);
      pending = true;
      try {
        const result = await client.validate(
          cap.target,
          { revision: base.revision, values: { ...draft } },
          signal,
        );
        check(signal);
        if (stale) throw new Refused(409);
        const fields = (Object.keys(base.values) as (keyof Values)[]).filter(
          (k) => base!.values[k] !== draft![k],
        );
        if (
          fields.length !== result.changed.length ||
          fields.some((k) => !result.changed.includes(k))
        )
          throw new Refused(0);
        failures.recovered('component');
        diff = result;
        return structuredClone(result);
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof Refused && e.status === 409) stale = true;
        return refuse(e, 'component');
      } finally {
        pending = false;
      }
    },
    async save() {
      check();
      if (!diff || pending || unknown || stale) throw new Refused(409);
      const { values, revision, validation } = diff;
      const signal = begin();
      pending = true;
      try {
        const result = await client.save(cap.target, { values, revision, validation }, signal);
        signal.throwIfAborted();
        check(signal);
        if (stale) throw new Refused(409);
        base = result;
        draft = undefined;
        try {
          context.hint();
        } catch {
          /* No delivery guarantee. Reads remain authoritative. */
        }
        return structuredClone(result);
      } catch (e) {
        signal.throwIfAborted();
        stale = true;
        if (problem(e, true) === 'unknown-write') {
          unknown = values;
          context.uncertain?.();
          context.mask();
        }
        return refuse(e, 'feature', true);
      } finally {
        pending = false;
      }
    },
  };
}
