import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  parseConfig,
  resolvePolicy,
  editorSchema,
  migration,
  yamlData,
  discoverProject,
  type Authoring,
} from '@freezeci/config';
import { consent, compareScope, challenge, handle, type Scope } from '@freezeci/trust';
import { randomUUID } from 'node:crypto';
const sample: Authoring = {
  schema: 'freezeci.config/1',
  project: 'shop',
  profile: 'shop-v1',
  capture: { project: 'chromium', selector: 'buy' },
  data: { service: 'db', credentialRef: 'test-reader', schemaProfile: 'shop' },
  application: { service: 'web', imageProfile: 'shop' },
};
const raw = JSON.stringify(sample);
it.each([
  'x: [',
  'x: 2\nx: 3',
  'x: &x [1]\ny: *x',
  'x: !thing foo',
  'x: ${HOME}',
  'x: 01',
  'x: 1.0',
  'x: TRUE',
  '<<: {}',
  '__proto__: 1',
  '---\na: 1\n---\nb: 2',
  'a: &x [*x]',
])('refuses unsafe YAML %s', (s) => {
  expect(() => yamlData(s)).toThrow('invalid-yaml');
});
it('bounds YAML and rejects conflicting and unknown fields without reflecting input', async () => {
  for (const text of [
    'a'.repeat(65537),
    '['.repeat(10) + '1' + ']'.repeat(10),
    JSON.stringify(Array(33).fill(1)),
  ])
    expect(() => yamlData(text)).toThrow('too-large');
  expect(() => parseConfig(raw.replace('config/1', 'config/2'))).toThrow('unsupported-version');
  for (const item of [
    { ...sample, unknown: 'secret-canary' },
    { ...sample, data: { ...sample.data, credentialRef: 'postgres://unsafe' } },
    { ...sample, profile: '../escape' },
  ])
    expect(() => parseConfig(JSON.stringify(item))).toThrow('invalid-field');
  await expect(
    resolvePolicy({ ...sample, application: { ...sample.application, service: 'db' } }),
  ).rejects.toThrow('conflicting-policy');
});
it('keeps normalized policy, origins, defaults, and stricter layers distinct', async () => {
  const parsed = parseConfig(raw);
  if (parsed.kind !== 'current') throw new Error('schema');
  const a = await resolvePolicy(parsed.value, parsed.locations);
  expect(a.fields.find((f) => f.path === 'data.service')).toMatchObject({
    source: 'project',
    at: { line: 1 },
  });
  expect(a.fields.find((f) => f.path === 'capture.trace')).toMatchObject({
    source: 'default',
    value: 'excluded',
  });
  const b = await resolvePolicy(sample, undefined, {
    home: { exportMs: 8000 },
    profile: { exportMs: 7000 },
    switch: { exportMs: 6000 },
    cli: { exportMs: 5000 },
  });
  expect(b.policy.limits.exportMs).toBe(5000);
  expect(b.digest).not.toBe(a.digest);
  await expect(
    resolvePolicy(sample, undefined, { profile: { exportMs: 200 }, cli: { exportMs: 300 } }),
  ).rejects.toThrow('conflicting-policy');
  const roundTrip = parseConfig(a.yaml);
  if (roundTrip.kind !== 'current') throw new Error('round trip');
  expect((await resolvePolicy(roundTrip.value, roundTrip.locations)).digest).toEqual(a.digest);
  expect(editorSchema()).toMatchObject({
    additionalProperties: false,
    properties: { project: { type: 'string' }, schema: { const: 'freezeci.config/1' } },
  });
  const legacy = await migration(readFileSync('freezeci.yaml', 'utf8'));
  expect(legacy.policy.capture).toMatchObject({ ci: 'disabled', trace: 'excluded' });
});
it('uses only inert reads for static discovery with hostile scripts and ignores unrelated paths', async () => {
  const reads: string[] = [];
  const result = await discoverProject({
    read: async (_, file) => {
      reads.push(file);
      if (file === 'package.json')
        return JSON.stringify({
          name: 'sample',
          scripts: { test: 'DO_NOT_RUN' },
          dependencies: { pg: '8', '@playwright/test': '1' },
        });
      if (file === 'compose.yaml')
        return 'services:\n  db:\n    image: postgres:17\n  web:\n    build: .';
      return null;
    },
    children: async () => {
      throw new Error('unexpected walk');
    },
  });
  expect(result.supported).toBe(true);
  expect(reads).toEqual([
    'package.json',
    'pnpm-workspace.yaml',
    'compose.yaml',
    'compose.yml',
    'docker-compose.yaml',
    'docker-compose.yml',
  ]);
});
const h = 'a'.repeat(64);
it('rejects request drift, refusal, revoke, replay and expiry before mutation', async () => {
  const review = await challenge({
    schema: 'freezeci.change/1',
    operation: randomUUID(),
    action: 'apply',
    principal: h,
    workspace: h,
    inputs: h,
    issuedMs: 10,
    expiresMs: 300010,
  });
  const c = new AbortController();
  const issue = (answer = 'yes', now = 20) => consent(review, answer, () => now, c.signal);
  const attempt = issue();
  expect(() => attempt('wrong')).toThrow('conflict');
  attempt(review.digest);
  expect(() => attempt(review.digest)).toThrow('conflict');
  expect(() => issue('no')(review.digest)).toThrow('cancelled');
  expect(() => issue('yes', 300010)(review.digest)).toThrow('deadline');
  c.abort();
  expect(() => issue()(review.digest)).toThrow('cancelled');
});
it('binds a sample-only principal, revision, services and exact capabilities without enrollment', () => {
  const scope: Scope = {
    schema: 'freezeci.sample/1',
    issuedMs: 1,
    expiresMs: 100,
    principal: h,
    project: h,
    machine: h,
    revision: h,
    review: h,
    policy: h,
    signer: h,
    database: handle('db', h),
    application: handle('web', 'b'.repeat(64)),
    capabilities: ['sample-capture', 'sample-verify', 'sample-restore', 'sample-cleanup'],
    executable: false,
  };
  expect(() => compareScope(scope, scope, 100)).toThrow('deadline');
  expect(compareScope(scope, scope, 5).executable).toBe(false);
  for (const key of [
    'principal',
    'project',
    'machine',
    'revision',
    'policy',
    'review',
    'signer',
    'database',
    'application',
    'capabilities',
  ])
    expect(() => compareScope(scope, { ...scope, [key]: '0'.repeat(64) }, 5)).toThrow('conflict');
});
