import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { originFrom, parsePolicy, requireApproval } from '@freezeci/engine';
import { Policy, Project, POSTGRES, RecipeValue } from '@freezeci/contracts';
import { plan, freshSecrets } from '../packages/engine/dist/docker.js';
import { cleanEnvironment } from '../packages/engine/dist/process.js';

const yaml = readFileSync('freezeci.yaml', 'utf8');
const policy = parsePolicy(yaml);
const sha = 'a'.repeat(40);
const approved = {
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF_PROTECTED: 'true',
  GITHUB_REF_TYPE: 'branch',
  GITHUB_SHA: sha,
  RUNNER_OS: 'Linux',
  RUNNER_ARCH: 'X64',
  GITHUB_REPOSITORY: 'sample/checkout',
  FREEZECI_APPROVED_REPOSITORY: 'sample/checkout',
  GITHUB_REF_NAME: 'main',
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '3',
  GITHUB_JOB: 'proof',
};
describe('closed M0 policy', () => {
  it.each([
    { destination: 's3' },
    { trust: 'production' },
    { cleanup: 'unknown' },
    { isolation: 'shared' },
    { outbound: 'permitted' },
    { files: ['.env'] },
    { schema: 99 },
    { limits: { ...policy.limits, dumpTimeoutMs: 30_001 } },
    { limits: { ...policy.limits, dumpBytes: 5_000_000 } },
  ])('denies expanded policy %o', (change) => {
    expect(Policy.safeParse({ ...policy, ...change }).success).toBe(false);
  });
  it('rejects aliases, duplicate keys and oversized configuration', () => {
    for (const source of [yaml + 'schema: 1', yaml + 'new: &loop [*loop]', 'x'.repeat(8193)])
      expect(() => parsePolicy(source)).toThrow();
  });
  it('requires explicit execution consent', () => {
    expect(() => requireApproval(false)).toThrow('FZ-PERM');
  });
  it('records workflow attempts independently of Playwright retries', () => {
    expect(originFrom(approved, sha, null)).toMatchObject({
      providerRun: '123',
      checkout: sha,
      workflowAttempt: 3,
      pullRequest: null,
    });
    expect(originFrom({}, null, null)).toMatchObject({
      kind: 'local',
      checkout: null,
      providerRun: null,
    });
  });
  it.each([
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF_PROTECTED: 'false' },
    { RUNNER_ARCH: 'ARM64' },
    { GITHUB_SHA: 'f'.repeat(40) },
    { FREEZECI_APPROVED_REPOSITORY: 'other/repo' },
  ])('blocks untrusted workflow %o', (change) => {
    expect(() => originFrom({ ...approved, ...change }, sha, null)).toThrow('FZ-PERM');
  });
  const dispatch = {
    ...approved,
    GITHUB_REPOSITORY: 'toshifdotdev/freezeci',
    FREEZECI_APPROVED_REPOSITORY: 'toshifdotdev/freezeci',
    GITHUB_REPOSITORY_ID: '1494777878',
    GITHUB_REPOSITORY_OWNER_ID: '222249489',
    GITHUB_ACTOR_ID: '222249489',
    GITHUB_ACTOR: 'toshifdotdev',
    GITHUB_TRIGGERING_ACTOR: 'toshifdotdev',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_PROTECTED: 'false',
    GITHUB_WORKFLOW_REF: 'toshifdotdev/freezeci/.github/workflows/m0.yml@refs/heads/main',
    RUNNER_ENVIRONMENT: 'github-hosted',
    FREEZECI_APPROVED_SHA: sha,
  };
  it('accepts a reviewed public M0 revision on the owner dispatch', () => {
    expect(originFrom(dispatch, sha, 'main')).toMatchObject({
      kind: 'github-actions',
      checkout: sha,
      branch: 'main',
    });
  });
  it.each([
    { GITHUB_REPOSITORY_ID: '1' },
    { GITHUB_REPOSITORY_OWNER_ID: '1' },
    { GITHUB_ACTOR_ID: '1' },
    { GITHUB_ACTOR: 'other' },
    { GITHUB_TRIGGERING_ACTOR: 'other', GITHUB_REF_PROTECTED: 'true' },
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_REF: 'refs/heads/other' },
    { GITHUB_WORKFLOW_REF: 'unrelated' },
    { RUNNER_ENVIRONMENT: 'self-hosted' },
    { FREEZECI_APPROVED_SHA: '' },
    { FREEZECI_APPROVED_SHA: 'b'.repeat(40) },
  ])('rejects changed public workflow identity %o', (change) => {
    expect(() => originFrom({ ...dispatch, ...change }, sha, 'main')).toThrow('FZ-PERM');
  });
  it.each(['producer', 'receiver'])('accepts the reviewed M0-B %s job', (job) => {
    const b = {
      ...dispatch,
      GITHUB_WORKFLOW_REF: 'toshifdotdev/freezeci/.github/workflows/m0b.yml@refs/heads/main',
      GITHUB_JOB: job,
      GITHUB_RUN_ATTEMPT: '1',
      FREEZECI_M0B_APPROVED: '1',
    };
    expect(originFrom(b, sha, 'main')).toMatchObject({ job, workflowAttempt: 1 });
  });
  it('excludes ambient credentials and overrides', () => {
    expect(Object.keys(cleanEnvironment())).not.toContain('GITHUB_TOKEN');
    expect(cleanEnvironment()).not.toHaveProperty('DOCKER_HOST');
    expect(cleanEnvironment().COMPOSE_DISABLE_ENV_FILE).toBe('1');
  });
  it('generates a constrained Compose plan without accepting a capture-supplied command', () => {
    const lease = {
      project: 'fzm0' + '1'.repeat(32),
      owner: randomUUID(),
      runId: randomUUID(),
      mode: 'restored' as const,
      image: 'sha256:' + sha.padEnd(64, '0'),
      captureId: randomUUID(),
    };
    const config = plan(lease, freshSecrets());
    expect(config.networks.private.internal).toBe(true);
    expect(config.services.postgres.image).toBe(POSTGRES);
    expect(config.services.checkout.image).toBe(lease.image);
    expect(config.services.checkout.environment.CHECKOUT_PASSWORD).not.toEqual(
      plan(lease, freshSecrets()).services.checkout.environment.CHECKOUT_PASSWORD,
    );
    for (const service of Object.values(config.services)) {
      expect(service).toMatchObject({
        read_only: true,
        pull_policy: 'never',
        networks: ['private'],
        cap_drop: ['ALL'],
      });
      expect(service).not.toHaveProperty('ports');
      expect(service).not.toHaveProperty('privileged');
    }
    expect(JSON.stringify(config)).not.toContain('docker.sock');
    expect(RecipeValue.reseed).toBe(false);
    expect(Project.safeParse('unrelated').success).toBe(false);
    expect(() => plan({ ...lease, project: '../x' }, freshSecrets())).toThrow();
  });
});
