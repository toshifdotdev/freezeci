import { expect, it } from 'vitest';
import fc from 'fast-check';
import {
  AttemptSummary,
  Problem,
  negotiate,
  Version,
  versionLimit,
} from '@freezeci/contracts/local-web/v1';
import { projectAttempt, projectProblem } from '../../packages/local/dist/dashboard.js';
import { buildFor, spec, contractDigest } from '../../scripts/m18/spec.ts';

const id = '12345678-1234-4234-8234-123456789abc';
const component = id.replace('1', '9');
const build = buildFor('a'.repeat(40));
const body = {
  schema: 'freezeci.local-web.version/1',
  build,
  challenge: 'b'.repeat(64),
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const valid = JSON.stringify(body);

it('negotiates the exact descriptor without trusting a peer or reflecting data', () => {
  expect(negotiate(build, bytes(body))).toEqual(body);
  for (const mismatch of [
    { revision: 'b'.repeat(40) },
    { contract: '1'.repeat(64) },
    { major: 2 },
    { minimumMinor: 1 },
    { maximumMinor: 2 },
    { extra: true },
  ])
    expect(negotiate(build, bytes({ ...body, build: { ...build, ...mismatch } }))).toBeNull();
  expect(negotiate(build, bytes({ ...body, challenge: 'unsafe' }))).toBeNull();
  expect(negotiate(build, bytes({ ...body, schema: 'freezeci.local-web.version/2' }))).toBeNull();
  expect(negotiate(build, Uint8Array.of(0xff))).toBeNull();
  const limit = valid.padEnd(versionLimit);
  expect(negotiate(build, new TextEncoder().encode(limit))).toEqual(body);
  for (const raw of [
    limit + ' ',
    valid.slice(0, -1),
    valid.replace('"major":1', '"major":1,"ma\\u006aor":1'),
    valid.replace('"major":1', '"major":1.0'),
    '['.repeat(32) + valid + ']'.repeat(32),
    '{"__proto__":{},"constructor":0}',
  ])
    expect(negotiate(build, new TextEncoder().encode(raw))).toBeNull();
  fc.assert(
    fc.property(fc.string(), (suffix) => {
      const value = { ...body, ['field-' + suffix]: 'canary' };
      return !Version.safeParse(value).success && negotiate(build, bytes(value)) === null;
    }),
    { seed: 181, numRuns: 100 },
  );
});

it('exposes only bootstrap and closed shapes in OpenAPI', () => {
  expect(contractDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(Object.keys(spec.paths)).toEqual(['/local/v1/version']);
  expect(Object.keys(spec.paths['/local/v1/version'])).toEqual(['get']);
  expect(Object.keys(spec.paths['/local/v1/version'].get.responses)).toEqual([
    '200',
    '400',
    '409',
    '503',
  ]);
  for (const response of Object.values(spec.paths['/local/v1/version'].get.responses)) {
    expect(response.headers).toEqual({
      'X-Request-ID': { required: true, schema: { type: 'string', format: 'uuid' } },
      'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } },
    });
  }
  for (const [name, fields] of Object.entries({
    Version: ['schema', 'build', 'challenge'],
    Build: ['revision', 'contract', 'major', 'minimumMinor', 'maximumMinor'],
    Problem: ['schema', 'requestId', 'reason', 'retryable', 'next'],
    AttemptSummary: [
      'schema',
      'attempt',
      'component',
      'observedAt',
      'authority',
      'status',
      'expected',
      'assertion',
      'availability',
    ],
  })) {
    const shape = spec.components.schemas[name as keyof typeof spec.components.schemas];
    for (const branch of shape.anyOf ?? [shape]) {
      expect(branch).toMatchObject({ additionalProperties: false });
      expect(Object.keys(branch.properties ?? {}).sort()).toEqual(fields.sort());
      expect(branch.required?.slice().sort()).toEqual(fields);
    }
  }
});

it('projects approved facts without conflating assertion, availability and execution', () => {
  const result = {
    schema: 'freezeci.outcome/1',
    status: 'failed',
    expected: 'passed',
    assertion: 'mismatch',
  };
  const observation = {
    schema: 'freezeci.availability/1',
    componentId: component,
    authority: 'local',
    observedAt: '2026-01-01T00:00:00.000Z',
    state: 'missing',
  };
  const projected = projectAttempt(id, component, result, observation);
  expect(projected).toEqual({
    schema: 'freezeci.local-web.attempt/1',
    attempt: id,
    component,
    authority: 'local',
    observedAt: observation.observedAt,
    status: 'failed',
    expected: 'passed',
    assertion: 'mismatch',
    availability: 'missing',
  });
  expect(projectAttempt(id, component, { ...result, status: 'passed' }, observation)).toBeNull();
  expect(projectAttempt(id, component, { ...result, path: 'canary' }, observation)).toBeNull();
  expect(projectAttempt(id, component, result, { ...observation, componentId: id })).toBeNull();
  expect(AttemptSummary.safeParse({ ...projected, data: 'canary' }).success).toBe(false);
  expect(
    projectAttempt(id, component, result, { ...observation, authority: 'reported' }),
  ).toBeNull();
  expect(AttemptSummary.safeParse({ ...projected, assertion: 'matched' }).success).toBe(false);
  expect(Problem.safeParse({ ...projectProblem(id, 'invalid'), retryable: true }).success).toBe(
    false,
  );
  expect(projectProblem(id, 'incompatible')).toMatchObject({
    next: 'check-installation',
    retryable: false,
  });
});
