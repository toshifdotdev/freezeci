import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { it, expect } from 'vitest';
import {
  BASE,
  Manifest,
  RecipeValue,
  markerFor,
  RELEASE,
  NODE_VERSION,
  PLAYWRIGHT_VERSION,
  PG_VERSION,
  MAX,
} from '@freezeci/contracts/m0';
import { inspectLegacy, parseDocument } from '@freezeci/contracts/node';
import { encode, originFrom, loadPolicy, sha256 } from '@freezeci/engine';
import { saved } from '../packages/engine/dist/attempt.js';
import { attest, authenticate } from '../packages/engine/dist/authority.js';

const clock = '2026-12-12T20:00:00.000Z';
const parts = {
  database: Buffer.from('PGDMP-test'),
  image: Buffer.from('synthetic-image'),
  trace: Buffer.from('test-trace'),
};
async function sample() {
  const policy = await loadPolicy(process.cwd());
  const runId = '00000000-0000-4000-8000-000000000001';
  return Manifest.parse({
    schema: 'freezeci.m0/1',
    attempt: {
      runId,
      captureId: '00000000-0000-4000-8000-000000000002',
      investigationId: '00000000-0000-4000-8000-000000000003',
      project: 'checkout',
      testId: 'abcde12345',
      browser: 'chromium',
      repeat: 0,
      retry: 0,
      marker: markerFor(runId, 0),
    },
    origin: originFrom({}, null, null),
    build: {
      base: BASE,
      imageId: 'sha256:' + 'a'.repeat(64),
      bundleSha256: 'b'.repeat(64),
      dockerfileSha256: 'c'.repeat(64),
      inputSha256: 'd'.repeat(64),
    },
    runtime: {
      platform: 'linux/amd64',
      node: NODE_VERSION,
      playwright: PLAYWRIGHT_VERSION,
      chromium: '160.0.8195.19',
      docker: '29.5.3',
      compose: '5.1.4',
      postgres: PG_VERSION,
      pgDump: PG_VERSION,
      pgRestore: PG_VERSION,
      cli: RELEASE,
      engine: RELEASE,
      adapter: 'postgres-m0.1',
      testHost: 'linux',
    },
    policy,
    policySha256: sha256(encode(policy)),
    timing: {
      clock: 'runner-utc',
      detectedAt: clock,
      exportStartedAt: clock,
      exportEndedAt: clock,
      cleanupStartedAt: clock,
      cleanupEndedAt: clock,
      markerBefore: true,
      markerAfter: false,
      writes: 'fixture-idle',
      writersPaused: false,
      cleanupSucceeded: true,
      snapshotAt: null,
    },
    finalizedAt: clock,
    fault: 'none',
    outcome: 'failed',
    retryOutcome: 'passed',
    runExit: 0,
    requestedExpiry: null,
    retention: 'manual-owner-deletion',
    providerExpiry: null,
    recipe: RecipeValue,
    evidence: {
      database: {
        path: 'checkout.dump',
        result: saved(parts.database),
        required: true,
        sensitivity: 'synthetic-private',
        masking: 'synthetic-only',
      },
      image: {
        path: 'checkout.tar',
        result: saved(parts.image),
        required: true,
        sensitivity: 'synthetic-private',
        masking: 'synthetic-only',
      },
      trace: {
        path: 'trace.zip',
        result: saved(parts.trace),
        required: false,
        sensitivity: 'synthetic-private',
        masking: 'allowlisted-local-browser',
      },
    },
    capture: 'complete',
    limitations: 'committed-snapshot-only; no process, rollback, external or timing replay',
  });
}

it('freezes the original M0 validators and checks real legacy encoding with an ephemeral signer', async () => {
  const hashes = ['manifest', 'policy', 'index'].map((name) =>
    sha256(
      Buffer.from(
        readFileSync('packages/contracts/src/m0/' + name + '.ts', 'utf8').replaceAll('\r\n', '\n'),
      ),
    ),
  );
  expect(hashes).toEqual([
    '10e9779ea94a27e3eb87cc094330cc0848ec9d6353f50cb9d564349f03fcb1b1',
    '5639db89135d1c77776d1796759cf725a9af374e39dbb574cb02cdd91ad29fe5',
    'f7159373e6edef957355c6c724f383a2dfa07b7fe8f4505763475809874bb165',
  ]);
  const manifest = await sample(),
    bytes = encode(manifest);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  expect(sha256(bytes)).toBe('86a883ef0437848e34323edeb8cb1aeb72194745a10de13a6be13931287d966f');
  const signature = attest(bytes, privateKey);
  authenticate(bytes, signature, publicKey);
  const receipt = inspectLegacy(bytes, signature, publicKey, parts);
  expect(receipt).toMatchObject({ manifest, manifestSha256: sha256(bytes), executable: false });
  expect(receipt.checked.sort()).toEqual(['database', 'image', 'trace']);
  expect(inspectLegacy(bytes, signature, publicKey).checked).toEqual([]);
  expect(encode(receipt.manifest)).toEqual(bytes);
  expect(() => inspectLegacy(bytes.subarray(0, -1), signature, publicKey)).toThrow(
    'untrusted-signature',
  );
  expect(() => inspectLegacy(bytes, signature, generateKeyPairSync('ed25519').publicKey)).toThrow(
    'untrusted-signature',
  );
  expect(() => inspectLegacy(bytes, signature, privateKey)).toThrow('untrusted-signature');
  expect(() => inspectLegacy(bytes, signature.subarray(0, 63), publicKey)).toThrow(
    'untrusted-signature',
  );
  expect(() =>
    inspectLegacy(bytes, signature, publicKey, { ...parts, trace: Buffer.from('test-Trace') }),
  ).toThrow('integrity-mismatch');
  expect(() => inspectLegacy(Buffer.alloc(MAX.manifestBytes + 1), signature, publicKey)).toThrow(
    'limit-exceeded',
  );
  const check = (input: Buffer) => inspectLegacy(input, sign(null, input, privateKey), publicKey);
  const compact = Buffer.from(JSON.stringify(manifest));
  expect(check(compact).manifestSha256).toEqual(sha256(compact));
  expect(() => check(encode({ ...manifest, policySha256: '0'.repeat(64) }))).toThrow(
    'integrity-mismatch',
  );
  for (const delta of [
    { capture: 'partial' },
    { outcome: 'passed' },
    { runExit: 256 },
    { attempt: { ...manifest.attempt, retry: 2 } },
    { recipe: { ...manifest.recipe, reseed: true } },
    { extra: true },
  ]) {
    const bad = { ...manifest, ...delta };
    expect(Manifest.safeParse(bad).success).toBe(false);
    expect(() => check(encode(bad))).toThrow('invalid-contract');
  }
  await expect(parseDocument(bytes)).rejects.toThrow('unsupported-schema');
});
