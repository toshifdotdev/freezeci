import { Origin } from '@freezeci/contracts';
import { execute } from './process.js';
import { fail } from './errors.js';
import { validated } from './files.js';

// Restrict the public proof to an owner-dispatched, reviewed commit. Other
// deployments retain the protected-branch requirement. These checks catch
// accidental runs. The workflow must enforce the same boundary before checkout.
function authorizedRef(env: NodeJS.ProcessEnv, checkout: string | null): boolean {
  if (env.GITHUB_REPOSITORY !== 'toshifdotdev/freezeci') return env.GITHUB_REF_PROTECTED === 'true';
  return (
    env.GITHUB_REPOSITORY_ID === '1494777878' &&
    env.GITHUB_REPOSITORY_OWNER_ID === '222249489' &&
    env.GITHUB_ACTOR_ID === env.GITHUB_REPOSITORY_OWNER_ID &&
    env.GITHUB_ACTOR === 'toshifdotdev' &&
    env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR &&
    env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_REF_NAME === 'main' &&
    (env.GITHUB_WORKFLOW_REF === 'toshifdotdev/freezeci/.github/workflows/m0.yml@refs/heads/main' ||
      (((env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/m0b.yml@refs/heads/main' &&
        (env.GITHUB_JOB === 'producer' || env.GITHUB_JOB === 'receiver')) ||
        (env.GITHUB_WORKFLOW_REF ===
          'toshifdotdev/freezeci/.github/workflows/m0b2.yml@refs/heads/main' &&
          env.GITHUB_JOB === 'producer' &&
          env.FREEZECI_M0B2_APPROVED === '1') ||
        (env.GITHUB_WORKFLOW_REF ===
          'toshifdotdev/freezeci/.github/workflows/m0b3.yml@refs/heads/main' &&
          (env.GITHUB_JOB === 'producer' || env.GITHUB_JOB === 'receiver') &&
          /^(0[1-9]|1[0-9]|20)$/.test(env.B3_PAIR ?? '') &&
          env.B3_SERIES === 'm0b3-20261213') ||
        (env.GITHUB_WORKFLOW_REF ===
          'toshifdotdev/freezeci/.github/workflows/m0c1.yml@refs/heads/main' &&
          (env.GITHUB_JOB === 'producer' || env.GITHUB_JOB === 'receiver') &&
          env.B3_PAIR === '01' &&
          env.FREEZECI_M0C1_APPROVED === '1')) &&
        env.GITHUB_RUN_ATTEMPT === '1' &&
        env.FREEZECI_M0B_APPROVED === '1')) &&
    env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    checkout !== null &&
    /^[a-f0-9]{40}$/.test(checkout) &&
    env.FREEZECI_APPROVED_SHA === checkout
  );
}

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
    !authorizedRef(env, checkout) ||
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
      'Require a trusted manual workflow and matching checkout on the approved ref.',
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
