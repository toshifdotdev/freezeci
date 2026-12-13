import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { originFrom } from '@freezeci/engine';
const code = readFileSync('.github/workflows/m0c1.yml', 'utf8');
const wf = parse(code);
it('limits S3 to manual protected jobs in serial order with distinct keys', () => {
  expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
  expect(wf.on.workflow_dispatch.inputs.mode.options).toEqual(['check', 'handoff']);
  expect(wf.permissions).toEqual({ contents: 'read', actions: 'read', 'id-token': 'write' });
  expect(wf.jobs.denied.needs).toBe('producer');
  expect(wf.jobs.receiver.needs).toEqual(['producer', 'denied']);
  expect(code).not.toMatch(
    /upload-artifact|download-artifact|actions\/cache\b|continue-on-error|pull_request|AWS_SECRET/,
  );
  for (const role of ['producer', 'receiver', 'denied']) {
    const j = wf.jobs[role];
    expect(j.environment).toBe('m0c1-' + role);
    expect(j.if).toContain(
      "inputs.mode == 'handoff' && inputs.approve && inputs.revision == github.sha",
    );
    expect(j.if).toContain('github.actor_id == github.repository_owner_id');
    expect(j['runs-on']).toBe('ubuntu-24.04');
    expect(j.steps.every((s: { uses?: string }) => !s.uses || /@[a-f0-9]{40}$/.test(s.uses))).toBe(
      true,
    );
    expect(JSON.stringify(j).match(/secrets\.FREEZECI_\w+/g) ?? []).toEqual(
      role === 'denied'
        ? []
        : [
            role === 'producer'
              ? 'secrets.FREEZECI_M0C1_SIGNING_KEY'
              : 'secrets.FREEZECI_M0C1_AGE_KEY',
          ],
    );
  }
});
it('validates C.1 approval, job, attempt and slot before execution', () => {
  const sha = '1'.repeat(40);
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: 'toshifdotdev/freezeci',
    GITHUB_REPOSITORY_ID: '1494777878',
    GITHUB_REPOSITORY_OWNER_ID: '222249489',
    GITHUB_ACTOR_ID: '222249489',
    GITHUB_ACTOR: 'toshifdotdev',
    GITHUB_TRIGGERING_ACTOR: 'toshifdotdev',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF_NAME: 'main',
    GITHUB_SHA: sha,
    GITHUB_WORKFLOW_REF: 'toshifdotdev/freezeci/.github/workflows/m0c1.yml@refs/heads/main',
    GITHUB_RUN_ID: '1',
    GITHUB_JOB: 'producer',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'X64',
    FREEZECI_APPROVED_SHA: sha,
    FREEZECI_APPROVED_REPOSITORY: 'toshifdotdev/freezeci',
    FREEZECI_M0B_APPROVED: '1',
    FREEZECI_M0C1_APPROVED: '1',
    B3_PAIR: '01',
  };
  expect(originFrom(env, sha, 'main').job).toBe('producer');
  for (const change of [
    { FREEZECI_M0C1_APPROVED: 'other' },
    { B3_PAIR: '02' },
    { GITHUB_JOB: 'denied' },
    { GITHUB_RUN_ATTEMPT: '2' },
  ])
    expect(() => originFrom({ ...env, ...change }, sha, 'main')).toThrow('FZ-PERM');
});
