import { privateHome } from './privacy.js';
import { basename, join, resolve } from 'node:path';
import { readdir } from 'node:fs/promises';
import type { KeyObject } from 'node:crypto';
import { FileNames, Id, Manifest, MAX, kinds } from '@freezeci/contracts';
import type { Availability, Kind } from '@freezeci/contracts';
import { attest, authenticate, keyFingerprint, signatureFile, trustedKey } from './authority.js';
import {
  encode,
  json,
  localPath,
  privateDir,
  readBounded,
  safeDir,
  sha256,
  validated,
  writeNew,
} from './files.js';
import { fail, FreezeError } from './errors.js';

export type Parts = Partial<Record<Kind, Buffer>>;
export const manifestFile = 'manifest.json';
export const evidencePath = (home: string, id: string) =>
  join(home, 'evidence', validated(Id, id, 'capture ID'));
export function localReference(home: string, ref: string) {
  return Id.safeParse(ref).success ? evidencePath(home, ref) : localPath(ref);
}
async function strictDirectory(dir: string) {
  await safeDir(dir);
  const allowed = new Set<string>([manifestFile, signatureFile, ...Object.values(FileNames)]);
  const present = new Set<string>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    present.add(entry.name);
    if (!entry.isFile() || entry.isSymbolicLink() || !allowed.has(entry.name))
      fail(
        'PERM',
        'Unexpected evidence path',
        'Use only the five approved flat files. Links and extra entries are forbidden.',
      );
  }
  return present;
}
function parse(bytes: Buffer) {
  const manifest = validated(Manifest, json(bytes), 'versioned handoff manifest');
  if (sha256(encode(manifest.policy)) !== manifest.policySha256)
    fail('CFG', 'Policy fingerprint mismatch', 'Obtain a new approved reference.');
  return manifest;
}
export async function persist(
  dir: string,
  data: Buffer,
  signature: Buffer,
  manifest: Manifest,
  parts: Parts,
) {
  try {
    await privateDir(dir, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      fail(
        'STO',
        'Capture already exists',
        'Inspect the existing reference or use a new private home. Overwrite is disabled.',
      );
    throw error;
  }
  // A crash can leave an incomplete directory. A signature is the last write, never inferred.
  for (const k of kinds) {
    const file = parts[k];
    if (file) {
      const result = manifest.evidence[k].result;
      if (
        result.status !== 'saved' ||
        sha256(file) !== result.sha256 ||
        file.length !== result.bytes
      )
        fail('STO', 'Component disagrees with receipt', 'Check staging integrity.');
      await writeNew(join(dir, FileNames[k]), file);
    }
  }
  await writeNew(join(dir, manifestFile), data);
  await writeNew(join(dir, signatureFile), signature);
}
export async function seal(home: string, value: Manifest, parts: Parts, signer: KeyObject) {
  const manifest = validated(Manifest, value, 'final capture');
  for (const k of kinds)
    if ((manifest.evidence[k].result.status === 'saved') !== Boolean(parts[k]))
      fail('CAP', 'Unstaged component', 'Inspect the staged attempt.');
  const bytes = encode(manifest);
  parse(bytes);
  if (bytes.length > MAX.manifestBytes)
    fail('CAP', 'Byte limit exceeded', 'Review manifest metadata.');
  await privateDir(join(home, 'evidence'));
  const signature = attest(bytes, signer);
  await persist(evidencePath(home, manifest.attempt.captureId), bytes, signature, manifest, parts);
  return {
    manifestSha256: sha256(bytes),
    storedBytes:
      bytes.length + signature.length + Object.values(parts).reduce((n, v) => n + v.length, 0),
  };
}

export type AvailabilityMap = Record<Kind, Availability>;
export async function examine(dir: string, keyPath: string | undefined, keep = false) {
  const present = await strictDirectory(dir);
  let bytes: Buffer;
  try {
    bytes = await readBounded(join(dir, manifestFile), MAX.manifestBytes);
  } catch (error) {
    if (error instanceof FreezeError) throw error;
    fail(
      'STO',
      'Manifest unavailable',
      'An interrupted or missing attempt cannot be finalized by a receiver.',
    );
  }
  const manifest = parse(bytes);
  const requested = basename(resolve(dir));
  if (Id.safeParse(requested).success && manifest.attempt.captureId !== requested)
    fail('PERM', 'Capture ID mismatch', 'Select the approved attempt, using its exact ID.');
  const manifestSha256 = sha256(bytes);
  let signature: Buffer | undefined;
  try {
    signature = await readBounded(join(dir, signatureFile), 64);
  } catch (error) {
    if (error instanceof FreezeError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      fail('STO', 'Signature unavailable', 'Check access to the selected signature.');
  }
  let fingerprint: string | null = null;
  if (keyPath) {
    if (!signature) fail('STO', 'Final signature absent', 'Request a finalized capture.');
    const key = await trustedKey(keyPath);
    authenticate(bytes, signature, key);
    fingerprint = keyFingerprint(key);
  }
  const parts: Parts = {};
  const availability: AvailabilityMap = { image: 'unknown', database: 'unknown', trace: 'unknown' };
  for (const k of kinds) {
    const result = manifest.evidence[k].result;
    if (result.status !== 'saved') {
      if (present.has(FileNames[k]))
        fail(
          'PERM',
          'Unapproved component present',
          'Remove the unexpected file from the transfer and check the signed file list.',
        );
      availability[k] = result.status === 'excluded' ? 'excluded' : 'missing';
      continue;
    }
    if (!fingerprint) continue;
    try {
      const content = await readBounded(join(dir, FileNames[k]), result.bytes);
      if (content.length !== result.bytes || sha256(content) !== result.sha256) {
        availability[k] = 'corrupt';
        continue;
      }
      availability[k] = 'available';
      if (keep) parts[k] = content;
    } catch (error) {
      if (error instanceof FreezeError && error.family === 'PERM') throw error;
      availability[k] =
        error instanceof FreezeError
          ? 'corrupt'
          : (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'missing'
            : 'inaccessible';
    }
  }
  const review = {
    manifest,
    manifestSha256,
    availability,
    fingerprint,
    authenticated: Boolean(fingerprint),
    finalization: signature ? 'signature-present' : 'unfinalized',
    expiry: 'manual-owner-deletion',
    rerun: 'not-run',
  };
  return { review, parts, bytes, signature };
}

/** Unknown schemas permit only a bounded fingerprint preview. Never echo
 * an unreviewed document or follow component references in this branch. */
export async function preview(dir: string) {
  try {
    const { review } = await examine(dir, undefined);
    return { ...review, compatibility: 'recognized' as const };
  } catch (error) {
    if (!(error instanceof FreezeError) || error.family !== 'CFG') throw error;
    const bytes = await readBounded(join(dir, manifestFile), MAX.manifestBytes);
    return {
      authenticated: false,
      compatibility: 'unsupported-or-invalid' as const,
      manifestSha256: sha256(bytes),
      rerun: 'not-run' as const,
    };
  }
}

export function transferEligibility(review: Awaited<ReturnType<typeof examine>>['review']) {
  if (!review.authenticated)
    fail('PERM', 'Unsigned handoff', 'Authenticate the producer out of band.');
  for (const k of kinds) {
    const component = review.manifest.evidence[k];
    const state = review.availability[k];
    if (
      state === 'corrupt' ||
      state === 'inaccessible' ||
      (component.required && component.result.status === 'saved' && state !== 'available')
    )
      fail(
        'STO',
        'Evidence unavailable',
        'Obtain an intact copy from the authorized source before fetching.',
      );
  }
}

export async function fetchCapture(home: string, source: string, keyPath: string) {
  const { review, parts, bytes, signature } = await examine(source, keyPath, true);
  if (!review.authenticated || !signature)
    fail('PERM', 'Unsigned handoff', 'Authenticate the producer out of band.');
  transferEligibility(review);
  await privateHome(home);
  await privateDir(join(home, 'evidence'));
  const target = evidencePath(home, review.manifest.attempt.captureId);
  await persist(target, bytes, signature, review.manifest, parts);
  return (await examine(target, keyPath)).review;
}
