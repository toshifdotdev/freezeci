import { createHash } from 'node:crypto';
import { fsyncSync, closeSync, renameSync, fstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from './keys.js';
import { create, stat, openInput, readExactInto, sync, write } from './files.js';
import { fail } from './errors.js';
import { secret, seal, unseal, wrapping, type Ring } from './keys.js';

export const block = 65536;
export const sizeOnDisk = (size: number) => size + 28 * (Math.ceil(size / block) + 1);
export type Source = AsyncIterable<Uint8Array>;
export type ObjectSpec = {
  role: string;
  component: string;
  hash: string;
  size: number;
  scope: string;
};
export type BlobRef = ObjectSpec & {
  streaming?: true;
  file: string;
  epoch: number;
  wrapped: string;
  wire: string;
};
const context = (obj: ObjectSpec & { file: string }) =>
  'freezeci/object/1/' + JSON.stringify([obj.file, obj.role, obj.scope, obj.hash, obj.size]);
export function rewrap(r: Ring, obj: BlobRef) {
  const key = unseal(wrapping(r, obj.epoch), Buffer.from(obj.wrapped, 'hex'), context(obj));
  try {
    return {
      ...obj,
      epoch: r.epoch,
      wrapped: seal(wrapping(r, r.epoch), key, context(obj)).toString('hex'),
    };
  } finally {
    key.fill(0);
  }
}
export const objectName = (operation: string, spec: ObjectSpec) =>
  sha(JSON.stringify([operation, spec.component, spec.hash]));
function frameContext(obj: BlobRef | (ObjectSpec & { file: string; streaming?: true })) {
  return obj.streaming
    ? 'freezeci/stream/1/' + JSON.stringify([obj.file, obj.role, obj.scope])
    : context(obj);
}
export async function store(
  root: string,
  r: Ring,
  descriptor: ObjectSpec,
  stream: Source,
  operation: string,
  streaming = false,
  created?: (fd: number, file: string) => void,
) {
  const obj = {
    ...descriptor,
    ...(streaming ? { streaming: true as const } : {}),
    file: objectName(operation, descriptor),
  };
  const key = secret(),
    path = join(root, 'staging', operation + '-' + obj.file);
  const fd = create(path);
  const digest = createHash('sha256'),
    wire = createHash('sha256');
  let count = 0,
    offset = 0,
    index = 0;
  const buffer = Buffer.alloc(block);
  function push(chunk: Buffer, final = false) {
    const encrypted = seal(key, chunk, frameContext(obj) + '/' + index++ + '/' + Number(final));
    write(fd, encrypted);
    wire.update(encrypted);
  }
  try {
    created?.(fd, obj.file);
    for await (const chunk of stream) {
      if (
        !(chunk instanceof Uint8Array) ||
        !chunk.length ||
        chunk.length > block ||
        count + chunk.length > obj.size
      )
        fail('corrupt');
      count += chunk.length;
      digest.update(chunk);
      let start = 0;
      while (start < chunk.length) {
        const n = Math.min(chunk.length - start, block - offset);
        buffer.set(chunk.subarray(start, start + n), offset);
        offset += n;
        start += n;
        if (offset === block) {
          push(buffer);
          offset = 0;
        }
      }
    }
    const actual = digest.digest('hex');
    if (streaming) {
      if (!count) fail('incomplete');
      obj.hash = actual;
      obj.size = count;
    } else if (count !== obj.size || actual !== obj.hash) fail('corrupt');
    if (offset) push(buffer.subarray(0, offset));
    push(Buffer.alloc(0), true);
    fsyncSync(fd);
    const entry = {
      ...obj,
      wrapped: seal(wrapping(r, r.epoch), key, context(obj)).toString('hex'),
      epoch: r.epoch,
      wire: wire.digest('hex'),
    };
    verifyObject(root, r, entry, path);
    return entry;
  } catch (error) {
    // Only discard this writer's still-open, unpublished staging inode. An
    // abandoned file or a different directory entry always requires review.
    if (streaming) {
      try {
        const opened = fstatSync(fd);
        const named = stat(path);
        if (named && opened.dev === named.dev && opened.ino === named.ino && opened.nlink === 1) {
          unlinkSync(path);
          sync(join(root, 'staging'));
        }
      } catch {
        /* Preserve the original failure. Accounting exposes any residual. */
      }
    }
    throw error;
  } finally {
    buffer.fill(0);
    key.fill(0);
    closeSync(fd);
  }
}
export function promote(root: string, entry: BlobRef, op: string) {
  const final = join(root, 'objects', entry.file);
  if (stat(final)) fail('conflict');
  // Reserve an exclusive, empty, private destination before the atomic exchange.
  closeSync(create(final));
  renameSync(join(root, 'staging', op + '-' + entry.file), final);
  sync(join(root, 'objects'));
  sync(join(root, 'staging'));
}
export function* plaintext(
  root: string,
  r: Ring,
  obj: BlobRef,
  path = join(root, 'objects', obj.file),
) {
  const key = unseal(wrapping(r, obj.epoch), Buffer.from(obj.wrapped, 'hex'), context(obj));
  const total = sizeOnDisk(obj.size);
  const h = openInput(path, total);
  const digest = createHash('sha256'),
    wire = createHash('sha256');

  try {
    if (h.size !== total || obj.size > 200000000 || (obj.role === 'manifest' && obj.size > 262144))
      fail('corrupt');
    // One private ciphertext buffer per reader. GCM output never aliases it.
    const scratch = Buffer.alloc(Math.min(obj.size, block) + 28);
    let remain = obj.size,
      i = 0;
    for (;;) {
      const final = remain === 0,
        n = Math.min(remain, block);
      const data = scratch.subarray(0, n + 28);
      readExactInto(h.fd, data);
      wire.update(data);
      const plain = unseal(key, data, frameContext(obj) + '/' + i++ + '/' + Number(final));
      digest.update(plain);
      if (!final) yield plain;
      if (final) break;
      remain -= n;
    }
    h.check();
    if (digest.digest('hex') !== obj.hash || wire.digest('hex') !== obj.wire) fail('corrupt');
  } finally {
    key.fill(0);
    closeSync(h.fd);
  }
}
export function verifyObject(
  root: string,
  r: Ring,
  obj: BlobRef,
  path?: string,
  inspectBlock?: (plain: Buffer) => void,
) {
  const out: Buffer[] = [];
  for (const bytes of plaintext(root, r, obj, path)) {
    inspectBlock?.(bytes);
    if (obj.role === 'manifest') out.push(bytes);
    else bytes.fill(0);
  }
  return Buffer.concat(out);
}
