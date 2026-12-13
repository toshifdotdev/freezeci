import { join } from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { initKeys } from '@freezeci/engine';
import { buildReferences, checkArchiveIds, readTar } from '../packages/engine/dist/image.js';
import { allocate, leasePath, readLease } from '../packages/engine/dist/docker.js';
import { checkTrace } from '../packages/engine/dist/trace.js';
import { execute } from '../packages/engine/dist/process.js';
import { readBounded, localPath } from '../packages/engine/dist/files.js';

// A one-byte synthetic tar entry, never extracted or passed to an external utility.
function header(name: string, type = '0') {
  const h = Buffer.alloc(1024);
  h.write(name, 0, 100);
  h.write('0000600\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write('00000000001\0', 124);
  h.write('00000000000\0', 136);
  h.fill(32, 148, 156);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  const sum = h.subarray(0, 512).reduce((a, b) => a + b, 0);
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  h[512] = 1;
  return h;
}
const archive = (...entries: Buffer[]) => Buffer.concat([...entries, Buffer.alloc(1024)]);

it('supports BuildKit exporters with one or both image digests', () => {
  const manifest = 'sha256:' + '1'.repeat(64);
  const config = 'sha256:' + '2'.repeat(64);
  const meta = { 'containerimage.digest': manifest, 'containerimage.config.digest': config };
  expect(buildReferences(meta, config)).toEqual({ manifest, config });
  expect(buildReferences(meta, manifest)).toEqual({ manifest, config });
  expect(buildReferences({ 'containerimage.digest': manifest }, manifest)).toEqual({
    manifest,
    config: manifest,
  });
  expect(buildReferences({ 'containerimage.digest': manifest }, config)).toEqual({
    manifest,
    config,
  });
  expect(buildReferences({}, manifest)).toEqual({ manifest, config: manifest });
});
it('requires every reported identity in the exact exported archive', () => {
  const manifest = 'sha256:' + '1'.repeat(64);
  const config = 'sha256:' + '2'.repeat(64);
  expect(() => checkArchiveIds(manifest, config, [config, manifest])).not.toThrow();
  expect(() => checkArchiveIds(manifest, config, [manifest, 'sha256:' + '3'.repeat(64)])).toThrow(
    'FZ-PERM',
  );
});
it('rejects malformed identifiers and contradictory BuildKit responses', () => {
  const id = 'sha256:' + '1'.repeat(64);
  for (const value of ['', 'latest', 'sha256:123', '--all']) {
    expect(() => buildReferences({}, value)).toThrow('FZ-CFG');
    expect(() => buildReferences({ 'containerimage.digest': value }, id)).toThrow('FZ-CFG');
    expect(() => buildReferences({ 'containerimage.config.digest': value }, id)).toThrow('FZ-CFG');
  }
  expect(() =>
    buildReferences(
      { 'containerimage.digest': id, 'containerimage.config.digest': id },
      'sha256:' + '2'.repeat(64),
    ),
  ).toThrow('FZ-ENV');
});
it('rejects UNC and special paths before any access', () => {
  for (const p of ['//remote/receipt', String.raw`\\remote\share\evidence`, 'name\0suffix'])
    expect(() => localPath(p)).toThrow('FZ-PERM');
});
it('reads regular tar entries within an explicit budget', async () => {
  const files = await readTar(archive(header('allowed')), 1, 1);
  expect(files.get('allowed')).toEqual(Buffer.from([1]));
});
it.each([
  ['../escape', '0'],
  ['/absolute', '0'],
  ['bad\\path', '0'],
  ['link', '1'],
  ['symlink', '2'],
  ['dev', '3'],
])('rejects unsafe tar entry %s', async (name, type) => {
  await expect(readTar(archive(header(name, type)), 2, 2)).rejects.toThrow('FZ-PERM');
});
it('rejects duplicate tar entries and expansion beyond count or byte caps', async () => {
  await expect(readTar(archive(header('same'), header('same')), 2, 2)).rejects.toThrow('FZ-PERM');
  await expect(readTar(archive(header('one'), header('two')), 1, 2)).rejects.toThrow('FZ-PERM');
  await expect(readTar(archive(header('one')), 1, 0)).rejects.toThrow('FZ-PERM');
});
it('does not accept a renamed arbitrary attachment', async () => {
  await expect(
    checkTrace(Buffer.from('unapproved'), 'http://127.0.0.1:1', 'pr184-' + '0'.repeat(32) + '-0'),
  ).rejects.toThrow();
});
it('refuses local receipt forgery and oversized evidence', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'fz-lease-'));
  const home = join(parent, 'private');
  try {
    await initKeys(home);
    const lease = await allocate(home, {
      runId: randomUUID(),
      mode: 'restored',
      captureId: randomUUID(),
      image: 'sha256:' + '1'.repeat(64),
    });
    const path = leasePath(home, lease.project);
    await expect(readBounded(path, 1)).rejects.toThrow('Byte limit');
    expect(await readLease(home, lease.project)).toEqual(lease);
    const data = (await readFile(path, 'utf8')).replace(lease.owner, randomUUID());
    await writeFile(path, data);
    await expect(readLease(home, lease.project)).rejects.toThrow('FZ-PERM');
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
it('kills a hung child and bounds the captured output of a surviving command', async () => {
  await expect(
    execute(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeout: 50 }),
  ).rejects.toThrow('Deadline exceeded');
  await expect(
    execute(process.execPath, ['-e', "process.stdout.write('synthetic')"], {
      maxBytes: 1,
      timeout: 45000,
    }),
  ).rejects.toThrow('Byte limit');
}, 60000);
