/** M0-B only. One ordered record with five bounded fields and no path names.
 * The transport layer never enumerates an arbitrary tree or extracts a tar. */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { FileNames, MAX, type Origin, Id, Sha, Digest, ordered } from '@freezeci/contracts';
import { z } from 'zod';
import { type examine, writeNew } from '@freezeci/engine';
import { privateDir } from '../packages/engine/dist/files.js';

export class TransferError extends Error {}
export function requireTransfer(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new TransferError(reason);
}

const magic = Buffer.from('FreezeCI/M0-B.1\n');
const fields = [
  ['manifest.json', MAX.manifestBytes],
  ['manifest.sig', 64],
  [FileNames.database, MAX.dumpBytes],
  [FileNames.image, MAX.imageBytes],
  [FileNames.trace, MAX.traceBytes],
] as const;
export const wireLimit = 100_000_000;
export const receipt = z.strictObject({
  trial: Id,
  capture: Id,
  manifest: Sha,
  image: Digest,
  ciphertext: Sha,
  size: z.number().int().positive().max(wireLimit),
  producerBoot: Sha,
});
export type Receipt = z.infer<typeof receipt>;
type Examination = Awaited<ReturnType<typeof examine>>;

export function encodeFields(parts: readonly Buffer[]) {
  assert.equal(parts.length, fields.length);
  const lengths = Buffer.alloc(4 * fields.length);
  let size = magic.length + lengths.length;
  fields.forEach(([, limit], i) => {
    const bytes = parts[i]!.length;
    assert(bytes > 0 && bytes <= limit);
    if (i === 1) assert.equal(bytes, 64);
    lengths.writeUInt32BE(bytes, 4 * i);
    size += bytes;
  });
  assert(size <= wireLimit);
  return Buffer.concat([magic, lengths, ...parts]);
}

export function signedBundle({ bytes, signature, parts, review }: Examination) {
  assert(review.authenticated && signature && parts.database && parts.image && parts.trace);
  return encodeFields([bytes, signature, parts.database, parts.image, parts.trace]);
}

export function decodeFields(data: Buffer) {
  let offset = magic.length + fields.length * 4;
  requireTransfer(data.length <= wireLimit, 'wire-limit');
  requireTransfer(data.length >= offset, 'frame-header');
  requireTransfer(data.subarray(0, magic.length).equals(magic), 'frame-version');
  const entries = fields.map(([name, limit], i) => {
    const length = data.readUInt32BE(magic.length + 4 * i);
    requireTransfer(length > 0, 'empty-' + name);
    requireTransfer(length <= limit, 'oversize-' + name);
    requireTransfer(offset + length <= data.length, 'truncated-' + name);
    if (i === 1) requireTransfer(length === 64, 'signature-length');
    const bytes = data.subarray(offset, offset + length);
    offset += length;
    return { name, bytes };
  });
  requireTransfer(offset === data.length, 'trailing-bytes');
  return entries;
}
export async function materialize(dir: string, data: Buffer) {
  const entries = decodeFields(data);
  await privateDir(dir, true);
  for (const { name, bytes } of entries) await writeNew(join(dir, name), bytes);
}

export function checkOriginal(review: Examination['review'], expected: Receipt, receiver: Origin) {
  const m = review.manifest;
  requireTransfer(
    receiver.kind === 'github-actions' && receiver.job === 'receiver',
    'receiver-identity',
  );
  requireTransfer(review.authenticated, 'unsigned');
  for (const field of [
    'kind',
    'repository',
    'checkout',
    'branch',
    'providerRun',
    'workflowAttempt',
    'matrix',
    'shard',
    'pullRequest',
    'scenario',
  ] as const)
    requireTransfer(m.origin[field] === receiver[field], 'origin-' + field);
  requireTransfer(m.origin.job === 'producer', 'origin-job');
  requireTransfer(m.attempt.runId === expected.trial, 'trial-id');
  requireTransfer(m.attempt.captureId === expected.capture, 'capture-id');
  requireTransfer(m.attempt.retry === 0, 'retry-index');
  requireTransfer(review.manifestSha256 === expected.manifest, 'manifest-digest');
  requireTransfer(m.build.imageId === expected.image, 'image-id');
  requireTransfer(
    m.outcome === 'failed' &&
      m.assertionReached === true &&
      m.runExit === 0 &&
      m.retryOutcome === 'passed' &&
      m.fault === 'none',
    'test-outcome',
  );
  requireTransfer(
    m.capture === 'complete' && ordered(m.timing) && m.timing.writes === 'fixture-idle',
    'capture-state',
  );
  for (const part of ['database', 'image', 'trace'] as const)
    requireTransfer(
      review.availability[part] === 'available',
      part + '-' + review.availability[part],
    );
}
