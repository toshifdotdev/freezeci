import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { baselineFirst, pairPins } from '../scripts/m0b3.ts';
import { pins } from '../scripts/m0b-keys.ts';
import { originFrom } from '@freezeci/engine';

const code = readFileSync('.github/workflows/m0b3.yml', 'utf8');
const wf = parse(code);
const ids = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'));
it('freezes ten orders each way and excludes the checks-only path', () => {
  expect(wf.on.workflow_dispatch.inputs.pair.options).toEqual(['check', ...ids]);
  expect(ids.map(baselineFirst)).toEqual(ids.map((_, i) => i % 2 === 0));
  for (const invalid of ['check', '00', '0', '21', '1', '-1'])
    expect(() => baselineFirst(invalid)).toThrow();
  const check = wf.jobs.check;
  expect(check.environment).toBeUndefined();
  expect(JSON.stringify(check)).not.toMatch(
    /secrets\.|upload-artifact|capture --approve|scripts\/m0b/,
  );
});
it('binds the pair public key to the independently generated fingerprint', () => {
  const env = {
    B3_RECIPIENT: pins.recipient,
    B3_SIGNING_PUBLIC: pins.signingPublic,
    B3_FINGERPRINT: pins.fingerprint,
  };
  expect(pairPins(env)).toEqual(pins);
  expect(() => pairPins({ ...env, B3_FINGERPRINT: '0'.repeat(64) })).toThrow();
  expect(() => pairPins({ ...env, B3_RECIPIENT: 'invalid' })).toThrow();
});
it('enforces explicit reviewed requests, signed input pins and serial protected jobs', () => {
  expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
  expect(wf.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(wf.permissions).toEqual({ contents: 'read', actions: 'read' });
  expect(wf.concurrency).toEqual({ group: 'm0-public-proof', 'cancel-in-progress': false });
  expect(wf.jobs.receiver.needs).toBe('producer');
  expect(code.match(/uses: actions\/upload-artifact@/g)).toHaveLength(1);
  const previous = parse(readFileSync('.github/workflows/m0b.yml', 'utf8'));
  for (const role of ['producer', 'receiver']) {
    const job = wf.jobs[role];
    expect(job.environment).toBe('m0b-' + role);
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job.if.replace("inputs.pair != 'check' && ", '')).toBe(previous.jobs[role].if);
    const actions = (steps: { uses?: string }[]) => steps.filter((s) => s.uses).map((s) => s.uses);
    expect(actions(job.steps)).toEqual(actions(previous.jobs[role].steps));
    expect(JSON.stringify(job.steps).match(/secrets\.\w+/g)).toEqual([
      role === 'producer' ? 'secrets.FREEZECI_M0B3_SIGNING_KEY' : 'secrets.FREEZECI_M0B3_AGE_KEY',
    ]);
    expect(job.steps.at(-1).if).toBe('always()');
  }
  const upload = wf.jobs.producer.steps.find((s: { id?: string }) => s.id === 'upload');
  expect(upload.with).toEqual(
    previous.jobs.producer.steps.find((s: { id?: string }) => s.id === 'upload').with,
  );
  expect(code).not.toMatch(/pull_request|actions\/cache\b|continue-on-error|id-token:|docker push/);
});
it('validates the series, job, attempt and pair before execution', () => {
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
    GITHUB_WORKFLOW_REF: 'toshifdotdev/freezeci/.github/workflows/m0b3.yml@refs/heads/main',
    GITHUB_RUN_ID: '1',
    GITHUB_JOB: 'producer',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'X64',
    FREEZECI_APPROVED_SHA: sha,
    FREEZECI_APPROVED_REPOSITORY: 'toshifdotdev/freezeci',
    FREEZECI_M0B_APPROVED: '1',
    B3_SERIES: 'm0b3-20261213',
    B3_PAIR: '01',
  };
  expect(originFrom(env, sha, 'main').job).toBe('producer');
  for (const change of [
    { B3_SERIES: 'other' },
    { B3_PAIR: '21' },
    { GITHUB_JOB: 'other' },
    { GITHUB_RUN_ATTEMPT: '2' },
  ])
    expect(() => originFrom({ ...env, ...change }, sha, 'main')).toThrow('FZ-PERM');
});
