/** Manual M0-B.1 adapter. No new destinations in the local engine or CLI. */
import { strict as assert } from 'node:assert';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { appendFile, lstat, readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Id, MAX, type Origin } from '@freezeci/contracts';
import {
  evidencePath,
  examine,
  keyFingerprint,
  publicPath,
  resolveOrigin,
  sha256,
  trialPath,
  workspace,
  writeNew,
} from '@freezeci/engine';
import {
  ensureDisk,
  json,
  privateDir,
  readBounded,
  safeDir,
} from '../packages/engine/dist/files.js';
import { dockerText, execute } from '../packages/engine/dist/process.js';
import {
  checkOriginal,
  materialize,
  receipt,
  signedBundle,
  wireLimit,
  type Receipt,
} from './m0b-bundle.ts';
import { pins } from './m0b-keys.ts';
import { restoreCopies } from './rehearsal.ts';
import { checkedTrial, checkSignedAttempt, passingChecks } from './review-records.ts';

const { root, home } = workspace(process.cwd());
const env = process.env;
let stage = 'identity';
const elapsed = (start: number) => Math.round(performance.now() - start);
function metrics(name: string, values: Record<string, number | string | boolean>) {
  console.log('M0B ' + name + ' ' + JSON.stringify(values));
}
function verifier() {
  const key = createPublicKey({
    key: Buffer.from(pins.signingPublic, 'base64'),
    format: 'der',
    type: 'spki',
  });
  assert(key.asymmetricKeyType === 'ed25519' && keyFingerprint(key) === pins.fingerprint);
  return key;
}
async function absent(path: string) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  assert(!info);
}
async function emptyResources() {
  for (const kind of ['container', 'volume', 'network']) {
    const args = [kind, 'ls', '--quiet', '--filter', 'label=io.freezeci.m0.owner'];
    if (kind === 'container') args.push('--all');
    assert.equal(await dockerText(args), '');
  }
}
async function boot() {
  const id = Id.parse((await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim());
  return sha256(env.GITHUB_RUN_ID + '-' + id);
}
async function seed() {
  stage = 'producer authority';
  const encoded = env.FREEZECI_M0B_SIGNING_PRIVATE_KEY;
  delete env.FREEZECI_M0B_SIGNING_PRIVATE_KEY;
  assert(encoded);
  const signer = createPrivateKey({
    key: Buffer.from(encoded, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = verifier();
  assert(createPublicKey(signer).equals(pub));
  await privateDir(home, true);
  await privateDir(join(home, 'authority'), true);
  await writeNew(publicPath(home), pub.export({ format: 'pem', type: 'spki' }));
  await writeNew(
    join(home, 'authority', 'producer.key'),
    signer.export({ format: 'pem', type: 'pkcs8' }),
  );
}
async function seal(origin: Origin, tmp: string) {
  stage = 'trial review';
  await absent(join(home, 'authority', 'producer.key'));
  const ids = await readdir(join(home, 'runs'));
  assert.equal(ids.length, 1);
  const id = Id.parse(ids[0]);
  const record = checkedTrial(
    json(await readBounded(join(trialPath(home, id), 'summary.json'), 65536)),
    origin,
    false,
  );
  assert.equal(record.runId, id);
  const first = record.attempts[0];
  const capture = Id.parse(first.captureId);
  const original = await examine(evidencePath(home, capture), publicPath(home), true);
  assert.equal(original.review.fingerprint, pins.fingerprint);
  checkSignedAttempt(record, original.review);
  await emptyResources();
  const data = signedBundle(original);
  metrics('capture', {
    trial: id,
    capture,
    manifest: original.review.manifestSha256,
    sourceRemoved: record.sourceRemoved,
    processMs: record.durationMs,
    stageMs: record.stageMs,
    finalizeMs: record.finalizeMs,
    exportMs: first.exportMs ?? -1,
    storedBytes: first.storedBytes,
  });
  stage = 'encrypt';
  const start = performance.now();
  const { output } = await execute(join(tmp, 'age', 'age'), ['-e', '-r', pins.recipient], {
    input: data,
    maxBytes: wireLimit,
    timeout: 90000,
  });
  const encryptMs = elapsed(start);
  const header = output.subarray(0, 1024).toString('latin1');
  assert(
    output.length > data.length &&
      header.startsWith('age-encryption.org/v1\n') &&
      header.includes('\n-> X25519 '),
  );
  const summary = receipt.parse({
    trial: id,
    capture,
    manifest: original.review.manifestSha256,
    image: record.imageId,
    ciphertext: sha256(output),
    size: output.length,
    producerBoot: await boot(),
  });
  const dir = await privateDir(join(tmp, 'outgoing'), true);
  await writeNew(join(dir, capture + '.age'), output);
  assert(env.GITHUB_OUTPUT);
  await appendFile(env.GITHUB_OUTPUT, 'receipt=' + JSON.stringify(summary) + '\n');
  metrics('sealed', {
    framedBytes: data.length,
    encryptedBytes: output.length,
    encryptMs,
    sha256: summary.ciphertext,
  });
}
async function fresh(expected: Receipt, tmp: string) {
  stage = 'receiver preflight';
  assert(/^[1-9][0-9]{0,18}$/.test(env.ARTIFACT_ID ?? ''));
  assert.notEqual(await boot(), expected.producerBoot);
  await absent(home);
  for (const name of ['incoming', 'm0b-private']) await absent(join(tmp, name));
  for (const name of ['src', 'dist', 'Dockerfile'])
    await absent(join(root, 'examples', 'checkout', name));
  await emptyResources();
  const inventory = await dockerText(['image', 'ls', '--all', '--quiet', '--no-trunc']);
  assert(!inventory.split(/\s+/).includes(expected.image));
  await ensureDisk(tmp, MAX.bundleBytes * 3);
  metrics('fresh', {
    differentBoot: true,
    checkoutImageAbsent: true,
    ownedResources: 0,
    checkoutSourceAbsent: true,
  });
}
async function decrypt(expected: Receipt, tmp: string) {
  stage = 'ciphertext integrity';
  const identity = env.FREEZECI_M0B_AGE_PRIVATE_KEY?.trim();
  delete env.FREEZECI_M0B_AGE_PRIVATE_KEY;
  assert(identity && /^AGE-SECRET-KEY-1[A-Z0-9]+$/.test(identity));
  const dir = await safeDir(join(tmp, 'incoming'));
  const files = await readdir(dir);
  assert(files.length === 1 && files[0]);
  const path = join(dir, files[0]);
  const input = await readBounded(path, expected.size);
  assert(input.length === expected.size && sha256(input) === expected.ciphertext);
  // Only authenticated, completed output is materialized. No identity file.
  stage = 'decrypt';
  const start = performance.now();
  const { output } = await execute(join(tmp, 'age', 'age'), ['-d', '-i', '-', path], {
    input: identity + '\n',
    maxBytes: wireLimit,
    timeout: 90000,
  });
  const decryptMs = elapsed(start);
  stage = 'materialize';
  const base = await privateDir(join(tmp, 'm0b-private'), true);
  await materialize(join(base, expected.capture), output);
  metrics('received', {
    bytes: input.length,
    sha256: expected.ciphertext,
    decryptMs,
    framedBytes: output.length,
  });
}
async function receive(expected: Receipt, origin: Origin, tmp: string) {
  stage = 'independent signature';
  const base = await safeDir(join(tmp, 'm0b-private'));
  const source = join(base, expected.capture);
  const key = join(base, 'pinned.pub');
  const start = performance.now();
  await writeNew(key, verifier().export({ type: 'spki', format: 'pem' }));
  const { review } = await examine(source, key);
  assert.equal(review.fingerprint, pins.fingerprint);
  checkOriginal(review, expected, origin);
  metrics('verified', {
    verifyMs: elapsed(start),
    capture: expected.capture,
    manifest: review.manifestSha256,
    signer: pins.fingerprint,
  });
  stage = 'restore';
  const downloadStart = Number(env.DOWNLOAD_START);
  assert(Number.isSafeInteger(downloadStart) && downloadStart > 0 && downloadStart <= Date.now());
  let count = 0;
  const result = await restoreCopies(
    root,
    home,
    { review, key, source, id: expected.capture },
    (r) => {
      const readyMs = Date.now() - downloadStart;
      stage =
        'restore ' +
        (count + 1) +
        ' after ' +
        r.checks.filter((c) => c.state === 'pass').length +
        ' checks';
      const checks = passingChecks.parse(r.checks);
      assert.equal(r.cache, count === 0 ? 'image-load' : 'warm');
      assert.equal(r.captureId, expected.capture);
      assert.equal(r.exit, 0);
      metrics('restore', {
        copy: ++count,
        checks: checks.length,
        cache: r.cache,
        restoreMs: r.durationMs,
        fromDownloadMs: readyMs,
      });
      stage = 'copy isolation and cleanup';
    },
  );
  assert.equal(count, 2);
  await emptyResources();
  metrics('isolation', {
    fetchMs: result.fetchMs,
    mutatedOnlyFirst: result.mutatedOnlyFirst,
    originalIntact: result.originalIntact,
    ownedResources: 0,
  });
}
async function main() {
  const origin = await resolveOrigin(root);
  assert(
    origin.kind === 'github-actions' &&
      origin.repository === 'toshifdotdev/freezeci' &&
      env.GITHUB_WORKFLOW_REF === 'toshifdotdev/freezeci/.github/workflows/m0b.yml@refs/heads/main',
  );
  const tmp = env.RUNNER_TEMP;
  assert(tmp && isAbsolute(tmp));
  const command = process.argv[2];
  if (origin.job === 'producer') {
    if (command === 'seed') return seed();
    if (command === 'seal') return seal(origin, tmp);
  } else if (origin.job === 'receiver') {
    const expected = receipt.parse(json(env.RECEIPT ?? ''));
    if (command === 'fresh') return fresh(expected, tmp);
    if (command === 'decrypt') return decrypt(expected, tmp);
    if (command === 'restore') return receive(expected, origin, tmp);
  }
  throw new Error();
}
try {
  await main();
} catch {
  // Assertions and schema errors may contain evidence. Only emit controlled stages.
  console.error('M0B stopped at ' + stage);
  process.exitCode = 1;
}
