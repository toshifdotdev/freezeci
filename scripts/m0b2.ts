/** Protected Actions only. Every mutation takes place on a scratch copy. */
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  appendFile,
  copyFile,
  mkdir,
  open,
  readFile,
  readdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { MAX, type Origin } from '@freezeci/contracts';
import {
  examine,
  evidencePath,
  fetchCapture,
  FreezeError,
  originFrom,
  prepare,
  publicPath,
  resolveOrigin,
  runTrial,
  sha256,
  trialPath,
  workspace,
  writeNew,
  type RunResult,
} from '@freezeci/engine';
import { privateDir, withScratch } from '../packages/engine/dist/files.js';
import { dockerText, execute } from '../packages/engine/dist/process.js';
import {
  checkOriginal,
  decodeFields,
  materialize,
  receipt,
  signedBundle,
  TransferError,
} from './m0b-bundle.ts';
import { checkCiphertext, decryptAge, encryptAge } from './m0b-transport.ts';
import { checkSignedAttempt, checkedTrial } from './review-records.ts';
import { localSigner } from '../packages/engine/dist/authority.js';
import { confirmEvidence, verifyOutcome } from './rehearsal.ts';

const ws = workspace(process.cwd());
const env = process.env;
const key = publicPath(ws.home);
const tmp = env.RUNNER_TEMP ?? '';
const lab = join(tmp, 'b2-lab');
let stage = 'gate';
let count = 0;
const passed = (reason: string) => {
  count++;
  console.log('B2 PASS ' + stage + ' ' + reason);
};
const flip = (input: Buffer) => {
  const bytes = Buffer.from(input);
  bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
  return bytes;
};
const stored = (run: RunResult) => readFile(join(trialPath(ws.home, run.runId), 'summary.json'));
async function clear() {
  for (const kind of ['container', 'network', 'volume']) {
    const args = [kind, 'ls', '--quiet', '--filter', 'label=io.freezeci.m0.owner'];
    if (kind === 'container') args.push('--all');
    assert.equal(await dockerText(args), '');
  }
}
async function ageKeys() {
  const exe = join(tmp, 'age', 'age-keygen');
  const { output } = await execute(exe, ['-pq=false']);
  try {
    const identity = output.toString().match(/^AGE-SECRET-KEY-1[A-Z0-9]+$/m)?.[0];
    assert(identity);
    const recipient = (await execute(exe, ['-y'], { input: output })).output.toString().trim();
    assert(/^age1[a-z0-9]{58}$/.test(recipient));
    return { identity, recipient };
  } finally {
    output.fill(0);
  }
}

async function expectReason(expected: string, fn: () => unknown) {
  let reason: string | undefined;
  try {
    await fn();
  } catch (error) {
    if (error instanceof TransferError || error instanceof FreezeError) reason = error.message;
    else throw error;
  }
  assert.equal(reason, expected);
}

// A real interrupted file stream models each side of the transfer. A partial
// write is never a published object and must be removed before retry.
async function interrupt(dir: string, bytes: Buffer, direction: 'upload' | 'download') {
  const partial = join(dir, direction + '.partial');
  const final = join(dir, direction + '.age');
  const abort = new AbortController();
  const stream = await open(partial, 'wx', 0o600);
  try {
    await stream.writeFile(bytes.subarray(0, 65536));
    abort.abort();
    try {
      await stream.writeFile(bytes.subarray(65536), { signal: abort.signal });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ABORT_ERR') throw e;
      assert.equal((await stream.stat()).size, 65536);
      assert.deepEqual(await readdir(dir), [direction + '.partial']);
      throw new TransferError(direction + '-aborted');
    }
    await copyFile(partial, final);
  } finally {
    await stream.close();
    await unlink(partial);
  }
}

async function captureControls() {
  for (const fault of ['interrupted', 'timeout', 'assert-both'] as const) {
    stage = 'capture-' + fault;
    const before = (await readdir(join(ws.home, 'evidence'))).sort();
    const run = await runTrial(ws, { approved: true, baseline: false, fault });
    const first = verifyOutcome(run, fault === 'assert-both');
    assert.deepEqual(JSON.parse((await stored(run)).toString()), run);
    const dirs = await readdir(join(ws.home, 'evidence'));
    if (fault === 'interrupted') {
      assert.equal(first.capture, 'unfinalized');
      assert.equal(first.issue, 'Missing or inconsistent finalization');
      assert.deepEqual(run.issues, ['Finalization incomplete']);
      assert.equal(first.captureId, null);
      assert.deepEqual(dirs.sort(), before);
    } else {
      assert(first.captureId);
      const { review } = await examine(evidencePath(ws.home, first.captureId), key);
      assert(review.authenticated && review.manifestSha256 === first.manifestSha256);
      assert.equal(review.manifest.runExit, run.runExit);
      assert.equal(review.manifest.outcome, 'failed');
      if (fault === 'timeout') {
        assert.equal(first.capture, 'partial');
        assert.equal(review.manifest.retryOutcome, 'passed');
        assert.deepEqual(review.manifest.evidence.database.result, {
          status: 'failed',
          reason: 'timeout',
        });
        assert.equal(review.availability.database, 'missing');
        assert.equal(dirs.length, before.length + 1);
      } else {
        const next = run.attempts[1]!;
        assert(next.captureId && next.captureId !== first.captureId);
        const b = await examine(evidencePath(ws.home, next.captureId), key);
        assert(b.review.authenticated && b.review.manifestSha256 === next.manifestSha256);
        assert.equal(b.review.manifest.attempt.retry, 1);
        assert.equal(dirs.length, before.length + 2);
        const snapshot = await stored(run);
        await withScratch(lab, async (dir) => {
          await expectReason('upload-aborted', () => interrupt(dir, Buffer.alloc(70000), 'upload'));
          assert.deepEqual(await readdir(dir), []);
        });
        assert(snapshot.equals(await stored(run)) && run.runExit === 1);
        assert.equal(
          (await examine(evidencePath(ws.home, first.captureId), key)).review.manifestSha256,
          first.manifestSha256,
        );
      }
    }
    await clear();
    passed(
      fault === 'interrupted'
        ? 'unfinalized-exit0'
        : fault === 'timeout'
          ? 'timeout-partial-exit0'
          : 'transport-aborted-exit1',
    );
  }
}
async function main() {
  const origin = await resolveOrigin(ws.root);
  const mode = env.B2_MODE;
  assert(
    origin.kind === 'github-actions' &&
      origin.repository === 'toshifdotdev/freezeci' &&
      origin.job === 'producer' &&
      env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/m0b2.yml@refs/heads/main' &&
      tmp.startsWith('/') &&
      (mode === 'controls' || mode === 'cancel-after-upload'),
  );
  assert(!env.GITHUB_STEP_SUMMARY && env.GITHUB_OUTPUT);
  await privateDir(lab, true);
  await mkdir(ws.home, { mode: 0o700 });
  await clear();
  stage = 'prepare';
  const { fingerprint } = await prepare(ws, true);
  const age = await ageKeys();
  stage = 'capture';
  const run = await runTrial(ws, { approved: true, baseline: false, fault: 'none' });
  const { id, source } = await confirmEvidence(ws, run);
  const summary = await stored(run);
  const trial = checkedTrial(JSON.parse(summary.toString()), origin, false);
  const original = await examine(source, key, true);
  checkSignedAttempt(trial, original.review);
  assert.equal(original.review.fingerprint, fingerprint);
  const frame = signedBundle(original);
  const ciphertext = await encryptAge(tmp, frame, age.recipient);
  const expected = receipt.parse({
    capture: id,
    trial: run.runId,
    manifest: original.review.manifestSha256,
    image: run.imageId,
    ciphertext: sha256(ciphertext),
    size: ciphertext.length,
    producerBoot: sha256(await readFile('/proc/sys/kernel/random/boot_id')),
  });
  const receiver: Origin = { ...origin, job: 'receiver' };
  const intact = async () => {
    assert(summary.equals(await stored(run)));
    const { review } = await examine(source, key);
    assert.equal(review.fingerprint, fingerprint);
    checkOriginal(review, expected, receiver);
    checkSignedAttempt(trial, review);
  };
  stage = 'positive-roundtrip';
  await withScratch(lab, async (dir) => {
    const path = join(dir, 'original.age');
    await writeNew(path, ciphertext);
    await checkCiphertext(path, expected);
    const decoded = await decryptAge(tmp, path, age.identity);
    assert(decoded.equals(frame));
    const copy = join(dir, id);
    await materialize(copy, decoded);
    checkOriginal((await examine(copy, key)).review, expected, receiver);
  });
  await clear();
  await intact();
  passed('exact-signed-copy');
  if (mode === 'cancel-after-upload') {
    stage = 'bounded-ciphertext';
    const out = await privateDir(join(tmp, 'outgoing'), true);
    const path = join(out, id + '.age');
    await writeNew(path, ciphertext);
    await checkCiphertext(path, expected);
    await unlink(join(ws.home, 'authority', 'producer.key'));
    await appendFile(
      env.GITHUB_OUTPUT,
      'capture=' + id + '\ndigest=' + expected.ciphertext + '\nsize=' + expected.size + '\n',
    );
    console.log('B2 SEALED ' + id + ' ' + expected.size + ' ' + expected.ciphertext);
    return;
  }
  async function negative(
    name: string,
    reason: string,
    action: (dir: string) => unknown,
    after?: (dir: string) => Promise<void>,
  ) {
    stage = name;
    await withScratch(lab, async (dir) => {
      await expectReason(reason, () => action(dir));
      if (after) await after(dir);
    });
    assert.deepEqual(await readdir(lab), []);
    await intact();
    passed(reason.replaceAll(' ', '-'));
  }
  const noFiles = async (dir: string) => assert.deepEqual(await readdir(dir), []);
  const identity2 = await ageKeys();
  assert.notEqual(identity2.recipient, age.recipient);
  for (const [name, identity, reason] of [
    ['no-key', undefined, 'identity-missing'],
    ['malformed-key', 'invalid', 'identity-format'],
    ['wrong-key', identity2.identity, 'identity-mismatch'],
    ['tampered-age', age.identity, 'age-authentication'],
  ] as const) {
    await negative(
      name,
      reason,
      async (dir) => {
        const path = join(dir, 'wire.age');
        await writeNew(path, name === 'tampered-age' ? flip(ciphertext) : ciphertext);
        const plain = await decryptAge(tmp, path, identity);
        await materialize(join(dir, id), plain);
      },
      async (dir) => assert.deepEqual(await readdir(dir), ['wire.age']),
    );
  }
  for (const kind of ['upload', 'download'] as const)
    await negative(
      'interrupt-' + kind,
      kind + '-aborted',
      (dir) => interrupt(dir, ciphertext, kind),
      noFiles,
    );
  for (const [name, bytes, reason] of [
    ['corrupt-wire', flip(ciphertext), 'ciphertext-digest'],
    ['truncated-wire', ciphertext.subarray(0, -1), 'ciphertext-length'],
    ['oversized-wire', Buffer.concat([ciphertext, Buffer.from([0])]), 'FZ-STO Byte limit exceeded'],
  ] as const) {
    await negative(
      name,
      reason,
      async (dir) => {
        const path = join(dir, 'wire.age');
        await writeNew(path, bytes);
        await checkCiphertext(path, expected);
      },
      async (dir) => assert.deepEqual(await readdir(dir), ['wire.age']),
    );
  }
  const entries = decodeFields(frame);
  const head = frame.subarray(0, 36);
  for (const [name, bytes, reason] of [
    ['short-header', head.subarray(0, 16), 'frame-header'],
    ['bad-magic', Buffer.alloc(36), 'frame-version'],
    ['truncated-frame', frame.subarray(0, -1), 'truncated-trace.zip'],
    ['extra-field', Buffer.concat([frame, Buffer.from('x')]), 'trailing-bytes'],
  ] as const)
    await negative(name, reason, (dir) => materialize(join(dir, id), bytes), noFiles);
  for (const [i, entry] of entries.entries()) {
    const limit = [MAX.manifestBytes, 64, MAX.dumpBytes, MAX.imageBytes, MAX.traceBytes][i]!;
    for (const size of [0, limit + 1]) {
      const bad = Buffer.from(frame);
      bad.writeUInt32BE(size, 16 + 4 * i);
      const reason = (size ? 'oversize-' : 'empty-') + entry.name;
      await negative(
        'field-' + i + '-' + size,
        reason,
        (dir) => materialize(join(dir, id), bad),
        noFiles,
      );
    }
  }
  // Byte-level edits retain the signed originals in another directory.
  await negative(
    'unavailable-file',
    'ciphertext-unavailable',
    (dir) => checkCiphertext(join(dir, 'absent.age'), expected),
    noFiles,
  );
  for (const missing of [true, false]) {
    await negative(
      missing ? 'missing-private-signer' : 'mismatched-private-signer',
      'FZ-PERM Local authority unavailable',
      async (dir) => {
        const authority = await privateDir(join(dir, 'authority'), true);
        await copyFile(key, publicPath(dir));
        if (!missing)
          await writeNew(
            join(authority, 'producer.key'),
            generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }),
          );
        await localSigner(dir);
      },
      async (dir) => assert.deepEqual(await readdir(dir), ['authority']),
    );
  }
  const wrong = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  for (const [name, reason] of [
    ['wrong-signer', 'FZ-PERM Signature mismatch'],
    ['no-signer', 'FZ-PERM Untrusted signing key'],
    ['bad-signature', 'FZ-PERM Signature mismatch'],
    ['manifest-whitespace', 'FZ-PERM Signature mismatch'],
    ['missing-signature', 'FZ-STO Final signature absent'],
    ['missing-manifest', 'FZ-STO Manifest unavailable'],
    ['extra-file', 'FZ-PERM Unexpected evidence path'],
    ['link', 'FZ-PERM Unexpected evidence path'],
    ['oversize-signature', 'FZ-STO Byte limit exceeded'],
    ['oversize-manifest', 'FZ-STO Byte limit exceeded'],
  ] as const) {
    await negative(name, reason, async (dir) => {
      const copy = join(dir, id);
      await materialize(copy, frame);
      const sig = join(copy, 'manifest.sig');
      const doc = join(copy, 'manifest.json');
      let signer = key;
      if (name === 'wrong-signer' || name === 'no-signer') {
        signer = join(dir, 'other.pub');
        if (name === 'wrong-signer') await writeNew(signer, wrong);
      } else if (name === 'bad-signature') await writeFile(sig, flip(original.signature!));
      else if (name === 'manifest-whitespace') await appendFile(doc, ' ');
      else if (name === 'missing-signature') await unlink(sig);
      else if (name === 'missing-manifest') await unlink(doc);
      else if (name === 'link') {
        await unlink(sig);
        await symlink(join(source, 'manifest.sig'), sig);
      } else if (name === 'oversize-signature') await appendFile(sig, 'x');
      else if (name === 'oversize-manifest')
        await writeFile(doc, Buffer.alloc(MAX.manifestBytes + 1));
      else await writeNew(join(copy, 'unexpected'), 'synthetic');
      await examine(copy, signer);
    });
  }
  for (const [i, kind] of (['database', 'image', 'trace'] as const).entries()) {
    const entry = entries[i + 2]!;
    for (const change of ['modified', 'missing', 'expanded', 'truncated'] as const) {
      await negative(
        change + '-' + kind,
        kind + (change === 'missing' ? '-missing' : '-corrupt'),
        async (dir) => {
          const copy = join(dir, id);
          await materialize(copy, frame);
          const path = join(copy, entry.name);
          if (change === 'missing') await unlink(path);
          else if (change === 'expanded') await appendFile(path, 'x');
          else
            await writeFile(
              path,
              change === 'modified' ? flip(entry.bytes) : entry.bytes.subarray(0, -1),
            );
          const { review } = await examine(copy, key);
          assert(review.authenticated);
          checkOriginal(review, expected, receiver);
        },
      );
    }
  }
  for (const [field, value] of Object.entries({
    repository: 'other/fixture',
    checkout: '0'.repeat(40),
    branch: 'other',
    providerRun: '1',
    workflowAttempt: 2,
  })) {
    await negative(
      'mismatch-' + field,
      'origin-' + field,
      () => checkOriginal(original.review, expected, { ...receiver, [field]: value }),
      noFiles,
    );
  }
  for (const [field, value] of Object.entries({
    capture: randomUUID(),
    trial: randomUUID(),
    image: 'sha256:' + '0'.repeat(64),
    manifest: '0'.repeat(64),
  })) {
    await negative(
      'receipt-' + field,
      field === 'manifest' ? 'manifest-digest' : field + '-id',
      () => checkOriginal(original.review, { ...expected, [field]: value }, receiver),
      noFiles,
    );
  }
  for (const [field, value] of Object.entries({
    GITHUB_REPOSITORY: 'other/fixture',
    GITHUB_SHA: '0'.repeat(40),
    GITHUB_WORKFLOW_REF: 'other.yml',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_JOB: 'receiver',
    GITHUB_TRIGGERING_ACTOR: 'other',
    FREEZECI_M0B2_APPROVED: '0',
  })) {
    await negative(
      'guard-' + field,
      'FZ-PERM Untrusted workflow',
      () => originFrom({ ...env, [field]: value }, origin.checkout, 'main'),
      noFiles,
    );
  }
  stage = 'second-valid-capture';
  const other = await confirmEvidence(
    ws,
    await runTrial(ws, { approved: true, baseline: false, fault: 'none' }),
  );
  assert.notEqual(other.id, id);
  await negative(
    'substitute-signed-trial',
    'trial-id',
    () => checkOriginal(other.review, expected, receiver),
    noFiles,
  );
  await negative(
    'duplicate-fetch',
    'FZ-STO Capture already exists',
    async (dir) => {
      const home = join(dir, 'receiver');
      await fetchCapture(home, source, key);
      await fetchCapture(home, source, key);
    },
    async (dir) =>
      checkOriginal(
        (await examine(evidencePath(join(dir, 'receiver'), id), key)).review,
        expected,
        receiver,
      ),
  );
  await clear();
  await captureControls();
  await intact();
  await appendFile(env.GITHUB_OUTPUT, 'capture=' + id + '\nmanifest=' + expected.manifest + '\n');
  assert.equal(count, 70);
  console.log('B2 CONTROLS ' + count);
}
try {
  await main();
} catch (error) {
  const code =
    error instanceof TransferError
      ? error.message
      : error instanceof FreezeError
        ? error.family
        : 'unexpected';
  const line =
    error instanceof Error ? error.stack?.match(/scripts\/m0b2\.ts:(\d+):/)?.[1] : undefined;
  console.error('B2 STOP ' + stage + ' ' + code + ' line ' + (line ?? 'unknown'));
  process.exitCode = 1;
}
