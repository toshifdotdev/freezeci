import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  fingerprint,
  isStudy,
  isExchange,
  capabilities,
  Id,
  Hash,
  Notice,
  Envelope,
  Change,
  type Observer,
  type Confirm,
  type Decision,
  type Response,
  type Stage,
} from '@freezeci/contracts/v1';
import {
  library,
  initialize,
  withProvider,
  perform,
  proposeChange,
  exchangeIdentity,
  storageHealth,
  dependencies,
  policyView,
  control,
  enroll,
  notify,
  Rejection,
  overview,
  investigations,
  copies,
  checkpoints,
  resourceList,
  activity,
  events,
  recovery,
  type Filters,
  type Store,
} from '@freezeci/storage-local';
import { projects, type Options } from './projects.js';
import { success, failure, outcomeOf } from './outcomes.js';

export type LocalOptions = { home?: string; provider?: Exclude<Store['provider'], 'disposable'> };
export type Call = { requestId?: string; signal?: AbortSignal; onEvent?: Observer };
export type Execution = Call & { decide?: Decision; grant?: string };
export type Owner = Call & { confirm?: Confirm };
type Value<T> = Response<T | null>;
export type ProjectOptions = Omit<Options, 'interactive' | 'confirm' | 'write'>;
export const identity = () => randomUUID() as string;
function request(value?: string) {
  return value === undefined ? identity() : Id.parse(value);
}
export function openService(options: LocalOptions = {}) {
  const store: Store = {
    home: options.home ?? join(homedir(), '.freezeci'),
    provider: options.provider ?? 'secret-service',
  };
  const lifetime = new AbortController();
  function check() {
    if (
      !['secret-service', 'headless', 'protected-file'].includes(store.provider) ||
      typeof store.home !== 'string' ||
      [...store.home].some((c) => /[\p{Cc}\p{Cf}]/u.test(c))
    )
      throw new Rejection('usage');
    if (lifetime.signal.aborted) throw new Rejection('cancelled');
  }
  function bind(v: Call) {
    return AbortSignal.any([lifetime.signal, ...(v.signal ? [v.signal] : [])]);
  }
  async function read<T>(
    cmd: string,
    opt: Call,
    fn: (id: string, signal: AbortSignal) => Promise<T>,
    status: 'ok' | 'preview' | 'complete' = 'ok',
    needsKey = true,
  ): Promise<Value<T>> {
    let id = identity();
    const stream = identity();
    const begin = performance.now();
    const emit = (stage: Stage, result: Response | null = null) =>
      notify(
        opt.onEvent,
        Notice.parse({
          schema: 'freezeci.progress/1',
          operation: id,
          stream,
          sequence: result ? 2 : 1,
          elapsedMs: Math.round(performance.now() - begin),
          stage,
          terminal: !!result,
          result,
        }),
      );
    let out: Value<T>;
    try {
      if (Id.safeParse(opt.requestId).success) id = request(opt.requestId);
      emit('planning');
      if (opt.requestId !== undefined) request(opt.requestId);
      check();
      const signal = bind(opt);
      if (signal.aborted) throw new Rejection('cancelled');
      const invoke = () => fn(id, signal);
      const data = await (needsKey ? withProvider(store.provider, invoke) : invoke());
      out = success(cmd, id, data, status);
      if (data && typeof data === 'object') {
        const why =
          cmd === 'verify' && 'status' in data && data.status !== 'verified'
            ? String(data.status)
            : cmd === 'inspect' && 'integrity' in data && data.integrity !== 'verified'
              ? String(data.integrity)
              : cmd === 'storage check' && 'healthy' in data && !data.healthy
                ? 'incomplete'
                : cmd === 'project' && 'exit' in data && data.exit !== 0
                  ? 'unsupported'
                  : null;
        if (why) out = { ...failure(cmd, id, new Rejection(why)), data };
      }
    } catch (e) {
      out = { ...failure(cmd, id, e), data: null };
    }
    emit('finished', out);
    return out;
  }
  function lib<T>(cmd: string, opt: Call, fn: (api: ReturnType<typeof library>) => Promise<T>) {
    return read(cmd, opt, async () => {
      const api = library(store);
      try {
        return await fn(api);
      } finally {
        api.close();
      }
    });
  }
  function plan(action: Change, opt: Call = {}, studyOnly: boolean | 'exchange' = false) {
    const parsed = Change.safeParse(action);
    return read(
      parsed.success
        ? parsed.data.command
        : (capabilities().find((item) => item.command === action?.command)?.command ?? 'plan'),
      opt,
      (id, signal) => {
        const request = parsed.success ? parsed.data : Change.parse(action);
        if (studyOnly === 'exchange' && !isExchange(request)) throw new Rejection('denied');
        if (studyOnly === true && !isStudy(request.command)) throw new Rejection('denied');
        return proposeChange(store, request, id, signal);
      },
      'preview',
    );
  }
  async function apply(
    value: Envelope,
    opt: Execution = {},
    scope?: 'capture' | 'restore' | 'env' | 'study' | 'exchange',
  ): Promise<Response> {
    const args = { ...opt };
    let id = identity(),
      command = 'operation apply';
    let done = false,
      sequence = 0,
      elapsedMs = 0;
    const emit: Observer = (n) => {
      elapsedMs = n.elapsedMs;
      sequence = n.sequence;
      done = n.terminal;
      notify(args.onEvent, n);
    };
    let out: Response;
    try {
      check();
      const p = Envelope.parse(structuredClone(value));
      id = p.id;
      command = p.action.command;
      if (
        scope &&
        !(scope === 'capture'
          ? command === 'capture run' || command === 'ci run'
          : scope === 'env'
            ? command.startsWith('env ') && !isStudy(command)
            : scope === 'exchange'
              ? isExchange(p.action)
              : scope === 'study'
                ? isStudy(command)
                : command === 'restore')
      )
        throw new Rejection('denied');
      if (args.requestId !== undefined && args.requestId !== id) throw new Rejection('conflict');
      out = await withProvider(store.provider, () =>
        perform(
          store,
          p,
          { ...args, signal: bind(args), onEvent: emit },
          (data) => outcomeOf(command, id, data),
          (e) => failure(command, id, e, true),
        ),
      );
    } catch (e) {
      out = failure(command, id, e);
    }
    if (!done)
      emit(
        Notice.parse({
          schema: 'freezeci.progress/1',
          operation: id,
          stream: sequence ? id : identity(),
          sequence: sequence + 1,
          stage: 'finished',
          terminal: true,
          elapsedMs,
          result: out,
        }),
      );
    return out;
  }
  async function confirm(
    opt: Owner,
    action: string,
    target: string,
    id: string,
    signal: AbortSignal,
  ) {
    const expires = Date.now() + 300000;

    const digest = await fingerprint({
      action,
      target,
      home: store.home,
      provider: store.provider,
      id,
      expires,
    });
    const answer = await opt.confirm?.({
      action,
      target,
      operation: id,
      expires,
      digest,
      summary: 'Library ' + store.home + ' · ' + store.provider,
    });
    if (signal.aborted) throw new Rejection('cancelled');
    if (answer !== true) throw new Rejection('denied');
    if (Date.now() >= expires) throw new Rejection('expired');
    return true;
  }
  function liveRead(id: string, opt: Call = {}, after?: string) {
    return read('operation show', opt, () => events(store, id, after));
  }
  return {
    close() {
      lifetime.abort();
    },
    capabilities,
    settings: () => ({ ...store }),
    usingLibrary: <T>(fn: () => Promise<T>) => withProvider(store.provider, fn),
    projects: (o: ProjectOptions, opt: Owner = {}) =>
      read(
        'project',
        opt,
        async (_, signal) =>
          projects(
            {
              ...o,
              interactive: false,
              write: !!opt.confirm,
              ...(opt.confirm ? { confirm: opt.confirm } : {}),
            },
            signal,
          ),
        opt.confirm ? 'complete' : 'ok',
        false,
      ),
    plan,
    apply,
    initialize: (opt: Owner = {}) =>
      read(
        'storage init',
        opt,
        async (id, signal) =>
          opt.confirm
            ? initialize(store, () => confirm(opt, 'storage init', store.home, id, signal))
            : { home: store.home, provider: store.provider, encrypted: true, initialized: false },
        opt.confirm ? 'complete' : 'preview',
        false,
      ),
    restore: (
      target: string,
      mode: 'full' | 'database-only' = 'full',
      idleMinutes = 0,
      opt: Call = {},
    ) => plan({ command: 'restore', target, mode, idleMinutes }, opt),
    investigations: (filters: Filters = {}, opt: Call = {}) =>
      read('list', opt, () => investigations(store, filters)),
    overview: (id: string, opt: Call = {}) => read('inspect', opt, () => overview(store, id)),
    section: (id: string, section: string, opt: Call = {}) =>
      read('inspect', opt, async () => {
        const x = await overview(store, id);
        const base = { id: x.id, integrity: x.integrity, availability: x.availability, section };
        switch (section) {
          case 'metadata':
            return {
              ...base,
              project: x.project,
              test: x.test,
              created: x.created,
              status: x.status,
            };
          case 'timing':
            return { ...base, created: x.created, timing: x.timing };
          case 'trust':
            return { ...base, manifest: x.manifest, signer: x.signer };
          case 'components':
            return { ...base, components: x.components };
          default:
            throw new Rejection('usage');
        }
      }),
    verify: (id: string, opt: Call = {}) => lib('verify', opt, (api) => api.verify(id)),
    compare: (left: string, right: string, opt: Call = {}) =>
      lib('compare', opt, (api) => api.compare(left, right)),
    copies: (filters: Filters = {}, opt: Call = {}) =>
      read('env list', opt, () => copies(store, filters)),
    identity: (opt: Call = {}) => read('exchange identity', opt, () => exchangeIdentity(store)),
    retention: (opt: Call = {}) => read('storage retention', opt, () => policyView(store)),
    dependencies: (id: string, opt: Call = {}) =>
      read('storage dependencies', opt, () => dependencies(store, id)),
    diagnostics: (opt: Call = {}) => read('storage health', opt, () => storageHealth(store)),
    usage: (opt: Call = {}) => lib('storage usage', opt, (api) => api.usage()),
    health: (opt: Call = {}) => lib('storage check', opt, (api) => api.check()),
    reservations: (opt: Call = {}) => lib('storage operations', opt, (api) => api.operations()),
    trust: (opt: Call = {}) => lib('trust list', opt, (api) => api.trust()),
    signer: (hash: string, opt: Call = {}) =>
      lib('trust inspect', opt, async (api) => {
        Hash.parse(hash);
        const item = (await api.trust()).signers.find((x) => x.fingerprint === hash);
        if (!item) throw new Rejection('unavailable');
        return item;
      }),
    backup: (id: string, opt: Call = {}) =>
      lib('trust verify-backup', opt, (api) => api.verifyBackup(id)),
    recoverKeys: (target: string, opt: Owner = {}) =>
      read(
        'trust recover',
        opt,
        async (id, signal) => {
          Id.parse(target);
          if (!opt.confirm) return { target, action: 'replace library unlock key' };
          const api = library(store);
          try {
            return await api.recoverKeys(target, () =>
              confirm(opt, 'trust recover', target, id, signal),
            );
          } finally {
            api.close();
          }
        },
        opt.confirm ? 'complete' : 'preview',
        false,
      ),
    activity: (filters: Filters = {}, opt: Call = {}) =>
      read('operation list', opt, () => activity(store, 'operation', filters)),
    show: liveRead,
    async *watch(id: string, opt: Call & { cursor?: string; follow?: boolean } = {}) {
      const signal = bind(opt);
      let cursor = opt.cursor;
      const until = Date.now() + 300000;
      const stop = (reason: string) => ({
        error: failure('operation watch', identity(), new Rejection(reason)),
        event: null,
        cursor: null,
      });
      for (;;) {
        if (signal.aborted) {
          yield stop('cancelled');
          return;
        }
        const page = await liveRead(id, { signal }, cursor);
        if (!page.data) {
          yield { error: page, event: null, cursor: null };
          return;
        }
        for (const [i, event] of page.data.events.entries()) {
          if (signal.aborted) {
            yield stop('cancelled');
            return;
          }
          yield { event, error: null, cursor: page.data.cursors[i]! };
        }
        if (!opt.follow || page.data.result) return;
        if (page.data.status === 'outcome-unknown' || Date.now() >= until) {
          yield stop('outcome-unknown');
          return;
        }
        cursor = page.data.cursor;
        await sleep(500, undefined, { signal }).catch(() => undefined);
      }
    },
    checkpoints: (filters: Filters = {}, opt: Call = {}) =>
      read('checkpoint list', opt, () => checkpoints(store, filters)),
    resources: (filters: Filters = {}, opt: Call = {}) =>
      read('env resources', opt, () => resourceList(store, filters)),
    recover: (id: string, opt: Call = {}) =>
      read(
        'operation recover',
        opt,
        async (req) => proposeChange(store, await recovery(store, id), req),
        'preview',
      ),
    cancel: (target: string, opt: Owner = {}) =>
      read(
        'operation cancel',
        opt,
        (_, signal) => control(store, 'cancel', target, opt.confirm, signal),
        'complete',
      ),
    grants: (filters: Filters = {}, opt: Call = {}) =>
      read('automation list', opt, () => activity(store, 'grant', filters)),
    enroll: (p: Envelope, opt: Owner = {}) =>
      read(
        'automation enroll',
        opt,
        (_, signal) => enroll(store, p, opt.confirm, signal),
        'complete',
      ),
    revoke: (target: string, opt: Owner = {}) =>
      read(
        'automation revoke',
        opt,
        (_, signal) => control(store, 'revoke', target, opt.confirm, signal),
        'complete',
      ),
  };
}
