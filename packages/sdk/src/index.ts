import {
  openService,
  type Call,
  type Execution,
  type Owner,
  type LocalOptions,
  type ProjectOptions,
} from '@freezeci/local';
import type { Change, Response, Issue, Envelope } from '@freezeci/contracts/v1';
export type { Call, Execution, Owner, LocalOptions, ProjectOptions } from '@freezeci/local';
export {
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
export function openLocal(options: LocalOptions = {}) {
  const service = openService(options);
  const execute =
    (group?: 'capture' | 'env' | 'restore') => (plan: Envelope, options?: Execution) =>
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
export type LocalClient = ReturnType<typeof openLocal>;
