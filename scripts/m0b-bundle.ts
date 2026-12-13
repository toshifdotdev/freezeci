/** M0-B.1 only. One ordered record with five bounded fields and no path names.
 * The transport layer never enumerates an arbitrary tree or extracts a tar. */
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { FileNames, MAX, type Origin, Id, Sha, Digest, ordered } from '@freezeci/contracts';
import { z } from 'zod';
import { type examine, writeNew } from '@freezeci/engine';
import { privateDir } from '../packages/engine/dist/files.js';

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
  assert(
    data.length <= wireLimit &&
      data.length >= offset &&
      data.subarray(0, magic.length).equals(magic),
  );
  const entries = fields.map(([name, limit], i) => {
    const length = data.readUInt32BE(magic.length + 4 * i);
    assert(length > 0 && length <= limit && offset + length <= data.length);
    if (i === 1) assert.equal(length, 64);
    const bytes = data.subarray(offset, offset + length);
    offset += length;
    return { name, bytes };
  });
  assert.equal(offset, data.length);
  return entries;
}
export async function materialize(dir: string, data: Buffer) {
  const entries = decodeFields(data);
  await privateDir(dir, true);
  for (const { name, bytes } of entries) await writeNew(join(dir, name), bytes);
}

export function checkOriginal(review: Examination['review'], expected: Receipt, receiver: Origin) {
  const m = review.manifest;
  assert.equal(receiver.kind, 'github-actions');
  assert.equal(receiver.job, 'receiver');
  assert.deepEqual(m.origin, { ...receiver, job: 'producer' });
  assert(review.authenticated && review.manifestSha256 === expected.manifest);
  assert.equal(m.attempt.runId, expected.trial);
  assert.equal(m.attempt.captureId, expected.capture);
  assert.equal(m.build.imageId, expected.image);
  assert(m.attempt.retry === 0 && m.outcome === 'failed' && m.assertionReached);
  assert(m.runExit === 0 && m.retryOutcome === 'passed' && m.fault === 'none');
  assert(m.capture === 'complete' && ordered(m.timing) && m.timing.writes === 'fixture-idle');
  assert.deepEqual(review.availability, {
    image: 'available',
    database: 'available',
    trace: 'available',
  });
}
