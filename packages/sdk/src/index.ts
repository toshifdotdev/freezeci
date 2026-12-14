import {
  openService,
  type Call,
  type Execution,
  type Owner,
  type LocalOptions,
  type ProjectOptions,
} from '@freezeci/local';
import type { Exchange, Study, Change, Response, Issue, Envelope } from '@freezeci/contracts/v1';
export type { Call, Execution, Owner, LocalOptions, ProjectOptions } from '@freezeci/local';
export {
  Study,
  Exchange,
  archiveLimits,
  Edit,
  Browse,
  type ExperimentResult,
  type BuildRef,
  type Lineage,
  Envelope,
  Notice,
  Response,
  Change,
  eventReader,
  type Confirm,
  type Issue,
  type Stage,
  type Observer,
  type Decision,
} from '@freezeci/contracts/v1';

export class FreezeError extends Error {
  readonly issue: Issue;
  readonly requestId: string;
  readonly exit: number;
  constructor(response: Response) {
    if (!response.problem) throw new TypeError('Expected a failed response');
    super(response.problem.why);
    this.name = 'FreezeError';
    this.issue = response.problem;
    this.requestId = response.requestId;
    this.exit = response.exit;
  }
}
export function unwrap<T>(r: Response<T | null>): T {
  if (r.problem) throw new FreezeError(r);
  if (r.data === null) throw new TypeError('Missing response data');
  return r.data;
}
type Project = Partial<Omit<ProjectOptions, 'command'>>;
export type Sample = {
  project: 'checkout' | 'reservation';
  revision: string;
  ci?: boolean;
  retries?: number;
  shard?: string;
};
type Environment = Extract<Change, { generation: number }>;
type Service = ReturnType<typeof openService>;
type Execute = (plan: Envelope, options?: Execution) => ReturnType<Service['apply']>;
type Proposal = ReturnType<Service['plan']>;
type Setup = ReturnType<Service['projects']>;
type Settings = (settings?: Project, call?: Call) => Setup;
export interface LocalClient {
  exchange: {
    identity: Service['identity'];
    plan: (action: Exchange, call?: Call) => Proposal;
    execute: Execute;
  };
  study: {
    plan: (action: Study, call?: Call) => Proposal;
    execute: Execute;
    checkpoints: Service['checkpoints'];
    resources: Service['resources'];
  };
  capabilities: Service['capabilities'];
  close: Service['close'];
  projects: {
    init: (settings?: Project, call?: Owner) => Setup;
    config: (
      name: 'show' | 'validate' | 'diff' | 'explain' | 'migrate',
      settings?: Project,
      call?: Call,
    ) => Setup;
    recover: (id: string, settings?: Project, call?: Owner) => Setup;
    doctor: Settings;
    prepare: Settings;
    status: Settings;
  };
  captures: { plan: (sample: Sample, call?: Call) => Proposal; execute: Execute };
  investigations: Pick<Service, 'overview' | 'section' | 'verify' | 'compare'> & {
    list: Service['investigations'];
    pin: (target: string, call?: Call) => Proposal;
    unpin: (target: string, call?: Call) => Proposal;
  };
  restores: { plan: Service['restore']; execute: Execute };
  environments: {
    list: Service['copies'];
    plan: (request: Environment, call?: Call) => Proposal;
    execute: Execute;
  };
  storage: Pick<
    Service,
    'initialize' | 'usage' | 'reservations' | 'diagnostics' | 'retention' | 'dependencies'
  > & { check: Service['health'] };
  trust: {
    list: Service['trust'];
    inspect: Service['signer'];
    verifyBackup: Service['backup'];
    recover: Service['recoverKeys'];
  };
  automation: Pick<Service, 'enroll' | 'revoke'> & { list: Service['grants'] };
  operations: Pick<Service, 'plan' | 'show' | 'watch' | 'cancel' | 'recover'> & {
    list: Service['activity'];
    execute: Execute;
  };
}
export function openLocal(options: LocalOptions = {}): LocalClient {
  const service = openService(options);
  const execute =
    (group?: 'capture' | 'env' | 'restore' | 'study' | 'exchange') =>
    (plan: Envelope, options?: Execution) =>
      service.apply(plan, options, group);
  function project(command: string, settings: Project = {}, call: Owner = {}) {
    return service.projects(
      {
        sample: false,
        trace: false,
        ci: false,
        comparison: false,
        config: 'freezeci.yaml',
        limits: {},
        ...settings,
        command,
      },
      call,
    );
  }
  return {
    exchange: {
      identity: service.identity,
      plan: (action, call) => service.plan(action, call, 'exchange'),
      execute: execute('exchange'),
    },
    study: {
      plan: (action, call) => service.plan(action, call, true),
      execute: execute('study'),
      checkpoints: service.checkpoints,
      resources: service.resources,
    },
    capabilities: service.capabilities,
    close: service.close,
    projects: {
      init: (v?: Project, c?: Owner) => project('init', v, c),
      config: (name: 'show' | 'validate' | 'diff' | 'explain' | 'migrate', v?: Project, c?: Call) =>
        project('config ' + name, v, c),
      recover: (id: string, v?: Project, c?: Owner) =>
        project('rollback', { ...v, rollback: id }, c),
      doctor: (v?: Project, c?: Call) => project('doctor', v, c),
      prepare: (v?: Project, c?: Call) => project('prepare', v, c),
      status: (v?: Project, c?: Call) => project('status', v, c),
    },
    captures: {
      plan: (v: Sample, c?: Call) =>
        service.plan(
          {
            command: v.ci ? 'ci run' : 'capture run',
            project: v.project,
            revision: v.revision,
            retries: v.retries ?? 1,
            shard: v.shard ?? 'single',
          },
          c,
        ),
      execute: execute('capture'),
    },
    investigations: {
      list: service.investigations,
      overview: service.overview,
      section: service.section,
      verify: service.verify,
      compare: service.compare,
      pin: (target: string, c?: Call) => service.plan({ command: 'pin', target }, c),
      unpin: (target: string, c?: Call) => service.plan({ command: 'unpin', target }, c),
    },
    restores: { plan: service.restore, execute: execute('restore') },
    environments: {
      list: service.copies,
      plan: (request: Environment, opt?: Call) => service.plan(request, opt),
      execute: execute('env'),
    },
    storage: {
      initialize: service.initialize,
      usage: service.usage,
      check: service.health,
      reservations: service.reservations,
      diagnostics: service.diagnostics,
      retention: service.retention,
      dependencies: service.dependencies,
    },
    trust: {
      list: service.trust,
      inspect: service.signer,
      verifyBackup: service.backup,
      recover: service.recoverKeys,
    },
    automation: { enroll: service.enroll, revoke: service.revoke, list: service.grants },
    operations: {
      plan: service.plan,
      execute: execute(),
      list: service.activity,
      show: service.show,
      watch: service.watch,
      cancel: service.cancel,
      recover: service.recover,
    },
  };
}
