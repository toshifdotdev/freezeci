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
