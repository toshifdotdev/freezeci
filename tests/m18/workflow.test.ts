import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkLock, checkUiClosure } from '../../scripts/m18/intake.ts';

it('requires a unique UI graph, the lock ceiling and an independently supplied digest', () => {
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const shared = [
    'react@19.3.1',
    'react-dom@19.3.1',
    '@heroui/react@3.2.9',
    '@heroui/styles@3.2.9',
    'react-aria@3.54.0',
    'react-aria-components@1.23.0',
    'react-stately@3.52.0',
    '@internationalized/date@3.12.4',
    'tailwind-variants@4.1.0',
  ];
  const packages = Object.fromEntries(shared.map((key) => [key, {}]));
  const snapshots = Object.fromEntries(shared.map((key) => [key + '(peer@1.0.0)', {}]));
  checkUiClosure(packages, snapshots);
  for (const [extra, reason] of [
    ['react@19.3.0', /^Unexpected shared UI identity for react$/],
    ['react-dom@19.3.1(other@1)', /^Unexpected shared UI identity for react-dom$/],
    ['@react-spectrum/provider@3.11.1', /^Unexpected Spectrum dependency$/],
  ] as const) {
    expect(() => checkUiClosure({ ...packages, [extra]: {} }, snapshots)).toThrow(reason);
    expect(() => checkUiClosure(packages, { ...snapshots, [extra]: {} })).toThrow(reason);
  }
  const maximum = Buffer.alloc(150000);
  const excess = Buffer.alloc(150001);
  checkLock(maximum, hash(maximum));
  expect(() => checkLock(excess, hash(excess))).toThrow('Lock ceiling exceeded');
  const saved = hash(maximum);
  maximum[0] = 1;
  expect(() => checkLock(maximum, saved)).toThrow('Unapproved lock');
  expect(() => checkLock(maximum, '')).toThrow('Unapproved lock');
});

it('keeps live capture separately gated and never enrolls this job as an evidence issuer', () => {
  const source = readFileSync('.github/workflows/m1-8.yml', 'utf8');
  const driver = readFileSync('ci/m18.sh', 'utf8');
  const workflow = parse(source);
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  const inputs = workflow.on.workflow_dispatch.inputs;
  expect(inputs.approve.default).toBe(false);
  expect(inputs.live.default).toBe(false);
  expect(inputs.lock.required).toBe(true);
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(workflow.jobs)).toEqual(['check']);
  const job = workflow.jobs.check;
  expect(job['runs-on']).toBe('ubuntu-24.04');
  expect(job.if.trim().replace(/\s+/g, ' ')).toBe(
    [
      "github.run_attempt == '1'",
      'inputs.approve',
      'inputs.revision == github.sha',
      "github.ref == 'refs/heads/main'",
      "github.repository == 'toshifdotdev/freezeci'",
      "github.repository_id == '1494777878'",
      "github.repository_owner_id == '222249489'",
      'github.event.repository.private == false',
      'github.actor_id == github.repository_owner_id',
      "github.actor == 'toshifdotdev'",
      'github.triggering_actor == github.actor',
    ].join(' && '),
  );
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps[1].with['package-manager-cache']).toBe(false);
  const gated = job.steps.filter(
    (step: { run?: string }) =>
      step.run?.includes('m18.sh live') || step.run?.includes('docker pull'),
  );
  expect(gated).toHaveLength(2);
  expect(job.steps).toHaveLength(12);
  expect(source).not.toMatch(/m18:integration|--m18-live|tests\/integration|packed-consumer/);
  expect(source.match(/bash ci\/m18\.sh [^\n]+/g)).toEqual([
    'bash ci/m18.sh fast',
    'bash ci/m18.sh browser',
    'bash ci/m18.sh suite',
    'bash ci/m18.sh live',
  ]);
  expect(driver.match(/m18:integration/g)).toHaveLength(1);
  expect(driver.split('  live)')[0]).not.toMatch(/m18:integration|--m18-live|tests\/integration/);
  for (const step of gated) expect(step.if).toBe('${{ inputs.live }}');
  expect(source + driver).not.toMatch(
    /upload-artifact|actions\/cache|secrets\.|id-token|git push|aws-actions|pnpm publish|m19b|m0b/,
  );
  expect(source).toContain('pnpm install --frozen-lockfile --ignore-scripts');
  expect(source).toContain("steps.docker.outcome != 'skipped'");
  expect(source).toContain('cmp -s "$RUNNER_TEMP/m18-base" "$RUNNER_TEMP/m18-after"');
  expect(source).not.toContain('test -z "$(docker');
  expect(driver).toContain('.numTotalTests == .numPassedTests');
  expect(driver).toContain('unshare --net');
  expect(driver).toContain('--no-new-privs');
  expect(driver).toContain('FREEZECI_M18_LIVE');
  expect(driver).toContain('with_keyring m18:integration');
  for (const path of ['capture/profile', 'restore/profiles'])
    expect(readFileSync('packages/storage-local/src/' + path + '.ts', 'utf8')).not.toContain(
      'm1-8.yml',
    );
});
