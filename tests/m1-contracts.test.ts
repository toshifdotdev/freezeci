import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import {
  Descriptor,
  Manifest,
  Request,
  RunResult,
  diagnostic,
  ContractError,
  parseDocument,
  versions,
  fingerprint,
  maxDocumentBytes,
  Progress,
  Observation,
  Operation,
  riskFor,
  canonical,
} from '@freezeci/contracts/browser';
import {
  sameAttempt,
  attemptKey,
  selection,
  transition,
  advance,
  eligibility,
  plan,
  replay,
  deadline,
  discover,
  compatible,
} from '@freezeci/core';
import { previewPlan } from '@freezeci/local';

const read = (name: string): unknown =>
  JSON.parse(readFileSync('docs/examples/' + name + '.json', 'utf8'));
const m = Manifest.parse(read('capture')),
  request = Request.parse(read('request'));
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ids = { operationId: id(11), nonce: id(12) },
  clock = { nowMs: () => Date.parse(m.createdAt) };
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
const event = Progress.parse({
  schema: 'freezeci.event/1',
  operationId: ids.operationId,
  sequence: 1,
  stage: 'planning',
  completed: 0,
  total: null,
  unit: 'items',
  elapsedMs: 0,
  problem: null,
});
const available = m.components.map((c) =>
  Observation.parse({
    schema: 'freezeci.availability/1',
    authority: 'local',
    componentId: c.id,
    observedAt: m.finalizedAt,
    state: c.result.state === 'saved' ? 'available' : 'excluded',
  }),
);
const adapter = Descriptor.parse({
  schema: 'freezeci.adapter/1',
  family: 'database',
  name: 'example',
  profile: 'isolated',
  capabilities: ['snapshot'],
  dependencies: [],
  limits: m.policy.limits,
  isolation: 'disposable-attempt',
  redaction: 'none',
  input: 'original',
  output: 'snapshot',
  tested: ['1.0'],
});

it('keeps one example and one rejection for every public wire version', async () => {
  const envelope = await plan(request, ids, clock);
  const items = [
    m,
    m.attempt,
    m.outcome,
    m.policy,
    request,
    envelope,
    envelope.body,
    adapter,
    event,
    available[0]!,
    diagnostic(new ContractError('conflict')),
    {
      schema: 'freezeci.signature/1',
      domain: m.schema,
      algorithm: 'Ed25519',
      keyId: m.profileDigest,
      manifest: m.profileDigest,
      signature: '0'.repeat(128),
    },
  ];
  expect(versions.slice().sort()).toEqual(items.map((x) => x.schema).sort());
  for (const item of items) {
    expect(await parseDocument(bytes(item))).toEqual(item);
    await expect(parseDocument(bytes({ ...item, unexpected: true }))).rejects.toThrow(
      'invalid-contract',
    );
    await expect(parseDocument(bytes({ ...item, schema: item.schema + '0' }))).rejects.toThrow(
      'unsupported-schema',
    );
  }
  expect(read('policy')).toEqual(m.policy);
  expect(compatible(adapter, 'isolated', '1.0')).toBe(true);
  expect(compatible(adapter, 'isolated', '2.0')).toBe(false);
  expect(Descriptor.safeParse({ ...adapter, dependencies: [adapter.name] }).success).toBe(false);
});
it.each([
  '',
  '{} {}',
  '{"x":true,"x":1}',
  '{"x":{"a":1,"\\u0061":2}}',
  '{"__proto__":{}}',
  '"\\uD800"',
  '[1,]',
  '-1',
  '1.0',
  '1e1',
  '9007199254740992',
  '{"x":"unterminated',
  '\ufeff{}',
])('rejects malformed JSON %j', async (raw) => {
  await expect(parseDocument(Buffer.from(raw))).rejects.toThrow('malformed-document');
});
it('bounds raw input, depth and UTF-8', async () => {
  for (const input of [Buffer.alloc(maxDocumentBytes + 1), Buffer.from('['.repeat(26))])
    await expect(parseDocument(input)).rejects.toThrow('limit-exceeded');
  await expect(parseDocument(Uint8Array.of(255))).rejects.toThrow('malformed-document');
  expect(() => canonical(undefined)).toThrow('invalid-contract');
});
it('rejects contradictory claims, missing values, scope expansion and policy drift', async () => {
  const a = m.attempt,
    c = m.components[0]!;
  await expect(parseDocument(bytes({ ...m, attempt: { ...a, repeat: -1 } }))).rejects.toThrow(
    'malformed-document',
  );
  const comparison = {
    ...m,
    attempt: { ...a, retry: 1 },
    policy: { ...m.policy, capture: { ...m.policy.capture, retryComparison: true } },
    comparisonOf: id(22),
    outcome: { ...m.outcome, status: 'passed', assertion: 'matched' },
  };
  expect(Manifest.safeParse(comparison).success).toBe(true);
  expect(Manifest.safeParse({ ...comparison, comparisonOf: a.investigationId }).success).toBe(
    false,
  );
  const bad = [
    { attempt: { ...a, captureId: a.projectId } },
    { attempt: { ...a, test: 'other' } },
    { outcome: { ...m.outcome, status: 'passed' } },
    { attempt: { ...a, origin: { ...a.origin, dirty: undefined } } },
    { createdAt: null },
    { runtime: { ...m.runtime, server: 'latest' } },
    { completeness: 'partial' },
    { comparisonOf: id(20) },
    { components: m.components.slice(1) },
    { components: [...m.components, c] },
    { components: [{ ...c, id: a.captureId }, ...m.components.slice(1)] },
    {
      components: [
        { ...c, result: { state: 'saved', bytes: 25000000, sha256: m.profileDigest } },
        ...m.components.slice(1),
      ],
    },
    { timing: { ...m.timing, before: null } },
    { timing: { ...m.timing, snapshotAt: '2025-01-01T00:00:00.000Z' } },
    { policy: { ...m.policy, storage: { destination: 'remote', unpinnedDays: 7 } } },
    { recipe: { ...m.recipe, command: 'unapproved' } },
    { recipe: { mode: 'absent', reason: 'unsafe', services: [] } },
  ];
  for (const change of bad)
    await expect(parseDocument(bytes({ ...m, ...change }))).rejects.toThrow('invalid-contract');
  for (const change of [
    { profileDigest: 'b'.repeat(64) },
    { policy: { ...m.policy, profile: 'other' } },
  ])
    await expect(parseDocument(bytes({ ...m, ...change }))).rejects.toThrow('integrity-mismatch');
  if (m.recipe.mode !== 'full') throw new Error('example');
  expect(
    Manifest.safeParse({
      ...m,
      recipe: { ...m.recipe, services: [...m.recipe.services].reverse() },
    }).success,
  ).toBe(false);
  expect(await fingerprint({ profileDigest: m.profileDigest, policy: m.policy })).toBe(
    m.policyDigest,
  );
});
it('separates retry and invocation from generated allocation and mutable origin metadata', () => {
  const a = m.attempt,
    key = attemptKey(a);
  expect(attemptKey({ ...a, captureId: id(40), investigationId: id(41) })).toBe(key);
  expect(attemptKey({ ...a, retry: 1 })).not.toBe(key);
  expect(attemptKey({ ...a, executionId: id(45) })).not.toBe(key);
  const origin = {
    kind: 'github-actions' as const,
    authority: 'runner-reported' as const,
    branch: 'main',
    repositoryId: '1',
    workflow: 'ci',
    runId: '9',
    workflowAttempt: 1,
    job: 'test',
    matrix: null,
    shard: null,
    checkout: 'a'.repeat(40),
    dirty: false as const,
    pullRequest: null,
  };
  const github = { ...a, origin };
  expect(() => sameAttempt(github, { ...a, origin: { ...origin, pullRequest: 70 } })).toThrow(
    'conflict',
  );
  expect(attemptKey(github)).toEqual(attemptKey({ ...a, origin: { ...origin, pullRequest: 70 } }));
  expect(attemptKey(github)).not.toEqual(
    attemptKey({ ...a, origin: { ...origin, workflowAttempt: 2 } }),
  );
  expect(() => attemptKey({ ...a, origin: { ...origin, repositoryId: '0' } })).toThrow(
    'invalid-contract',
  );
  expect(
    Manifest.safeParse({
      ...m,
      attempt: github,
      policy: { ...m.policy, capture: { ...m.policy.capture, ci: 'disabled' } },
    }).success,
  ).toBe(false);
  expect(selection(m.outcome)).toBe('unexpected');
  expect(selection({ ...m.outcome, expected: 'failed' })).toBe('skip');
  expect(selection({ ...m.outcome, status: 'passed', assertion: 'matched' }, true)).toBe(
    'comparison',
  );
  expect(RunResult.parse({ kind: 'signal', signal: 'SIGINT' })).toEqual({
    kind: 'signal',
    signal: 'SIGINT',
  });
  expect(RunResult.safeParse({ kind: 'unknown', code: 0 }).success).toBe(false);
});
it('prevents invalid transitions, regressing progress and cancellation contradictions', () => {
  expect(transition('capture', 'reserved', 'staging')).toBe('staging');
  expect(() => transition('capture', 'complete', 'staging')).toThrow('invalid-transition');
  expect(() => transition('restore', 'planned', 'verified')).toThrow('invalid-transition');
  expect(transition('cleanup', 'residual', 'pending')).toBe('pending');
  expect(advance(null, event)).toEqual(event);
  expect(() => advance(event, event)).toThrow('invalid-transition');
  expect(() => advance(event, { ...event, sequence: 2, completed: 2, total: 1 })).toThrow(
    'invalid-contract',
  );
  expect(() => advance(event, { ...event, stage: 'cancelled', sequence: 2 })).toThrow(
    'invalid-contract',
  );
  expect(advance(event, { ...event, stage: 'checked', sequence: 2 }).stage).toBe('checked');
});
it('keeps completeness, trust, available bytes and requested mode independent', async () => {
  const partial = Manifest.parse({
    ...m,
    timing: { ...m.timing, before: null, order: 'unproved' },
    completeness: 'partial',
  });
  expect(await eligibility(partial, 'full', 'verified', available)).toBe('timing-blocked');
  expect(await eligibility(partial, 'database-only', 'verified', available)).toBe(
    'requires-preflight',
  );
  expect(await eligibility(m, 'full', 'revoked', available)).toBe('trust-blocked');
  expect(await eligibility(m, 'full', 'verified', available)).toBe('requires-preflight');
  expect(await eligibility(m, 'full', 'verified', [])).toBe('component-blocked');
  expect(await eligibility(m, 'database-only', 'verified', [available[0]!])).toBe(
    'requires-preflight',
  );
  expect(
    await eligibility(m, 'database-only', 'verified', [
      available[0]!,
      { ...available[1]!, state: 'corrupt' },
    ]),
  ).toBe('integrity-blocked');
  await expect(eligibility(m, 'full', 'verified', [...available, available[0]!])).rejects.toThrow(
    'invalid-contract',
  );
  expect(
    Observation.safeParse({ ...available[0], authority: 'reported', state: 'deleted' }).success,
  ).toBe(false);
});
it('binds scope, action, machine, generation, immutable expiry and predicted effects without authorizing', async () => {
  const result = await plan(request, ids, clock);
  expect(result).toEqual(await previewPlan(request, ids, clock));
  expect(Object.isFrozen(result.body.request)).toBe(true);
  expect(result.body).toMatchObject({
    executable: false,
    expiresAt: '2026-12-13T00:05:00.000Z',
    blockers: ['unavailable-operation'],
  });
  expect(replay(request, { ...request })).toBe('same');
  expect(replay(request, { ...request, requestId: id(44) })).toBe('new');
  for (const change of [
    { revision: 2 },
    { generation: 2 },
    { machine: '0'.repeat(64) },
    { mode: 'database-only' as const },
  ]) {
    const modified = { ...request, ...change };
    expect(() => replay(request, modified)).toThrow('conflict');
    await expect(
      parseDocument(bytes({ ...result, body: { ...result.body, request: modified } })),
    ).rejects.toThrow('integrity-mismatch');
  }
  for (const kind of Operation.options) {
    const q = { ...request, kind, mode: kind === 'restore' ? request.mode : null };
    const p = await plan(q, ids, clock);
    expect(p.body.risk).toBe(riskFor[kind]);
    expect(p.body.executable).toBe(false);
    expect(discover(kind).supported).toBe(kind === 'inspect');
  }
  await expect(plan({ ...request, mode: null }, ids, clock)).rejects.toThrow('invalid-contract');
  await expect(plan(request, { ...ids, nonce: ids.operationId }, clock)).rejects.toThrow(
    'invalid-contract',
  );
});
it('uses cooperative budgets with monotonic clocks', () => {
  let now = 100;
  const controller = new AbortController();
  const remaining = deadline({ nowMs: () => now }, m.policy.limits, controller.signal);
  now += 200;
  expect(remaining()).toBe(29800);
  now = 30100;
  expect(remaining).toThrow('deadline');
  controller.abort();
  expect(remaining).toThrow('cancelled');
});
