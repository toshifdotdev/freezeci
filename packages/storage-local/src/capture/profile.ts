import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { parseConfig, resolvePolicy } from '@freezeci/config';
import { Id, fingerprint, type Attempt } from '@freezeci/contracts/v1';
import { eligibleProfile } from '../restore/profiles.js';
import { sha } from '../keys.js';
import { reject, requireCheck, run } from './process.js';

const sql = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !s.includes('\\') && !s.includes('\0'));
const definition = z.strictObject({
  schema: z.string().regex(/^[a-z]{2,24}$/),
  projectId: Id,
  tables: sql,
  witness: sql,
  empty: sql,
  reset: sql,
  expected: z.string().min(1).max(64),
});
export type Target = {
  project: string;
  revision: string;
  mode: 'local' | 'ci';
  retries: number;
  shard: string;
  initialFailures?: number;
  omitComparison?: true;
  manualCleanup?: true;
  omitImage?: true;
};
export function origin(input: Target, env: NodeJS.ProcessEnv): Attempt['origin'] {
  if (input.mode === 'local')
    return {
      kind: 'local',
      authority: 'reported',
      branch: null,
      runId: randomUUID(),
      checkout: input.revision,
      dirty: false,
    };
  const {
    GITHUB_REPOSITORY_ID: id,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_JOB: job,
  } = env;
  requireCheck(
    input.mode === 'ci' &&
      env.GITHUB_ACTIONS === 'true' &&
      env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      env.GITHUB_REPOSITORY === 'toshifdotdev/freezeci' &&
      id === '1494777878' &&
      env.GITHUB_ACTOR_ID === '222249489' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.GITHUB_SHA === input.revision &&
      env.FREEZECI_APPROVED_SHA === input.revision &&
      ['m1-3.yml', 'm1-5.yml', 'm1-6.yml', 'm1-7.yml', 'm1-9a.yml'].some(
        (name) =>
          env.GITHUB_WORKFLOW_REF ===
          'toshifdotdev/freezeci/.github/workflows/' + name + '@refs/heads/main',
      ) &&
      job === 'check' &&
      runId &&
      /^[1-9][0-9]{0,23}$/.test(runId) &&
      attempt === '1',
    'origin',
  );
  return {
    kind: 'github-actions',
    authority: 'runner-reported',
    branch: 'main',
    repositoryId: id,
    runId,
    workflow: env.GITHUB_WORKFLOW_REF?.endsWith('/m1-9a.yml@refs/heads/main')
      ? 'm1-9a.yml'
      : env.GITHUB_WORKFLOW_REF?.endsWith('/m1-7.yml@refs/heads/main')
        ? 'm1-7.yml'
        : env.GITHUB_WORKFLOW_REF?.endsWith('/m1-6.yml@refs/heads/main')
          ? 'm1-6.yml'
          : env.GITHUB_WORKFLOW_REF?.endsWith('/m1-5.yml@refs/heads/main')
            ? 'm1-5.yml'
            : 'm1-3.yml',
    workflowAttempt: 1,
    job,
    matrix: null,
    shard: input.shard,
    checkout: input.revision,
    dirty: false,
    pullRequest: null,
  };
}
export async function reviewTarget(target: Target) {
  requireCheck(
    typeof target.project === 'string' &&
      typeof target.revision === 'string' &&
      typeof target.shard === 'string' &&
      process.platform === 'linux' &&
      process.arch === 'x64' &&
      /^[a-z][a-z0-9-]{1,35}$/.test(target.project) &&
      /^[a-f0-9]{40}$/.test(target.revision) &&
      Number.isInteger(target.retries) &&
      target.retries >= 0 &&
      target.retries <= 6 &&
      /^[a-z0-9-]{1,24}$/.test(target.shard),
    'profile',
  );
  const initialFailures = target.initialFailures ?? 1;
  requireCheck(
    (target.omitImage === undefined || target.omitImage === true) &&
      [0, 1, 2].includes(initialFailures) &&
      (target.omitComparison === undefined || target.omitComparison === true),
    'profile',
  );
  const o = origin(target, process.env);
  const git = async (...args: string[]) => (await run('git', args)).toString().trim();
  requireCheck(
    (await git('rev-parse', 'HEAD')) === target.revision &&
      (await git('rev-parse', '--show-toplevel')) === process.cwd() &&
      !(await git('status', '--porcelain', '--untracked-files=no')),
    'origin',
  );
  const root = 'examples/' + target.project;
  async function tracked(path: string, max = 65536) {
    const actual = resolve(path);
    const st = lstatSync(actual);
    requireCheck(
      st.isFile() && st.nlink === 1 && st.size <= max && realpathSync(actual) === actual,
      'profile',
    );
    const data = readFileSync(actual);
    requireCheck(
      data.length <= max &&
        data.equals(
          await run('git', ['show', target.revision + ':' + path], undefined, 10000, max),
        ),
      'profile',
    );
    return data;
  }
  const config = parseConfig((await tracked(root + '/freezeci.yaml')).toString());
  if (config.kind !== 'current') reject('profile');
  const { policy } = await resolvePolicy(
    config.value,
    config.locations,
    target.omitComparison ? { cli: { retryComparison: false } } : {},
  );
  const profile = definition.parse(JSON.parse((await tracked(root + '/profile.json')).toString()));
  const source = await tracked(root + '/src/live.ts');
  const lock = await tracked('pnpm-lock.yaml', 150000);
  const capture = policy.capture;
  const expected =
    target.project === 'checkout'
      ? '31cf5c24-4121-4d8a-9e63-c9a0f314c066'
      : target.project === 'reservation'
        ? 'fbb8d7c2-18af-4f4a-a204-4117cf06dde0'
        : null;
  requireCheck(expected === profile.projectId, 'profile');
  requireCheck(
    policy.project === target.project &&
      policy.profile === target.project + '-pg17' &&
      policy.data.adapter === 'postgres' &&
      policy.data.schemaProfile === target.project + '-v1' &&
      policy.data.credentialRef === 'test-db-reader' &&
      policy.application.imageProfile === 'reviewed-build' &&
      !policy.application.mocks.length &&
      capture.framework === 'playwright' &&
      capture.project === 'chromium' &&
      capture.boundary === 'before-owned-cleanup' &&
      /^[a-z]+$/.test(policy.data.service) &&
      /^[a-z]+$/.test(policy.application.service) &&
      (target.mode === 'local' || capture.ci === 'unexpected-failures'),
    'profile',
  );
  if (target.manualCleanup !== undefined) {
    requireCheck(target.manualCleanup === true, 'profile');
    capture.boundary = 'manual';
  }
  // Fail closed on resolver overrides, including ignored or untracked JavaScript.
  await tracked('playwright/tsconfig.json');
  await tracked('tsconfig.test.json');
  await tracked('package.json');
  const names = ['fixture', 'rpc', 'config', 'reporter', 'sample.spec'];
  requireCheck(
    JSON.stringify(readdirSync('playwright/live').sort()) ===
      JSON.stringify(names.map((n) => n + '.ts').sort()) &&
      !readdirSync('playwright').some((n) =>
        ['node_modules', 'package.json', 'jsconfig.json'].includes(n),
      ),
    'profile',
  );
  let parent = resolve('package.json');
  for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
    parent = createRequire(parent).resolve(name + '/package.json');
    const installed = JSON.parse(readFileSync(parent, 'utf8'));
    requireCheck(installed.name === name && installed.version === '1.66.0', 'profile');
  }
  const integration = await Promise.all(
    names.map(async (k) => sha(await tracked('playwright/live/' + k + '.ts'))),
  );
  const profileDigest = await fingerprint({
    profile,
    initialFailures,
    source: sha(source),
    lock: sha(lock),
    integration,
    revision: target.revision,
  });
  requireCheck(
    (target.project === 'checkout' || target.project === 'reservation') &&
      (await eligibleProfile(target.project, o, profileDigest)),
    'profile',
  );
  const policyDigest = await fingerprint({ policy, profileDigest });
  return {
    target,
    initialFailures,
    origin: o,
    policy,
    profile,
    policyDigest,
    profileDigest,
    root,
    source,
    executionId: randomUUID() as string,
  };
}
export type Enrollment = Awaited<ReturnType<typeof reviewTarget>>;
