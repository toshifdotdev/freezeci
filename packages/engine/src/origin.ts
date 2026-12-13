import { Origin } from '@freezeci/contracts';
import { execute } from './process.js';
import { fail } from './errors.js';
import { validated } from './files.js';

export function originFrom(
  env: NodeJS.ProcessEnv,
  checkout: string | null,
  branch: string | null,
): Origin {
  if (!env.GITHUB_ACTIONS)
    return validated(
      Origin,
      {
        kind: 'local',
        repository: null,
        checkout,
        branch,
        providerRun: null,
        workflowAttempt: null,
        job: 'local',
        matrix: null,
        shard: null,
        pullRequest: null,
        scenario: 'PR 184',
      },
      'local origin',
    );
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF_PROTECTED !== 'true' ||
    env.GITHUB_REF_TYPE !== 'branch' ||
    env.GITHUB_SHA !== checkout ||
    env.RUNNER_OS !== 'Linux' ||
    env.RUNNER_ARCH !== 'X64' ||
    !env.GITHUB_REPOSITORY ||
    env.GITHUB_REPOSITORY !== env.FREEZECI_APPROVED_REPOSITORY
  )
    fail(
      'PERM',
      'Untrusted workflow',
      'Require an explicitly approved protected-branch manual workflow with a matching checkout.',
    );
  return validated(
    Origin,
    {
      kind: 'github-actions',
      repository: env.GITHUB_REPOSITORY,
      checkout,
      branch: env.GITHUB_REF_NAME,
      providerRun: env.GITHUB_RUN_ID,
      workflowAttempt: Number(env.GITHUB_RUN_ATTEMPT),
      job: env.GITHUB_JOB,
      matrix: null,
      shard: null,
      pullRequest: null,
      scenario: 'PR 184',
    },
    'Actions identity',
  );
}
export async function resolveOrigin(root: string) {
  const git = async (args: string[]) => {
    try {
      const result = await execute('git', ['-C', root, ...args], {
        allowNonzero: true,
        timeout: 5000,
        maxBytes: 1024,
      });
      return result.code === 0 ? result.output.toString().trim() || null : null;
    } catch {
      return null;
    }
  };
  return originFrom(
    process.env,
    await git(['rev-parse', '--verify', 'HEAD']),
    await git(['branch', '--show-current']),
  );
}
