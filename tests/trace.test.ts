import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { zipSync, unzipSync } from 'fflate';
import { markerFor } from '@freezeci/contracts';
import { checkTrace } from '../packages/engine/dist/trace.js';

const origin = 'http://127.0.0.1:41414';
const marker = markerFor(randomUUID(), 0);
const url = origin + '/checkout/' + marker;
function sample(request: unknown, extra: Record<string, Uint8Array> = {}) {
  return Buffer.from(
    zipSync({
      'test.trace': Buffer.from(
        JSON.stringify({ file: join(process.cwd(), 'playwright', 'checkout.spec.ts') }),
      ),
      '0-trace.network': Buffer.from(
        JSON.stringify({ snapshot: { request, response: { cookies: [] } } }),
      ),
      ...extra,
    }),
  );
}
it('repackages only the approved local synthetic trace without its original absolute path', async () => {
  const result = await checkTrace(sample({ url, cookies: [] }), origin, marker);
  const trace = unzipSync(result);
  expect(Buffer.from(trace['test.trace']!).toString()).not.toContain(
    JSON.stringify(process.cwd()).slice(1, -1),
  );
  expect(Buffer.from(trace['0-trace.network']!).toString()).toContain(marker);
});
it('rejects a damaged entry checksum before signing a repacked trace', async () => {
  const data = sample({ url });
  const offset = data.indexOf(Buffer.from([80, 75, 1, 2]));
  expect(offset).toBeGreaterThan(0);
  data.writeUInt32LE((data.readUInt32LE(offset + 16) ^ 1) >>> 0, offset + 16);
  await expect(checkTrace(data, origin, marker)).rejects.toThrow('FZ-PERM');
});
it('rejects a clipped JPEG with a valid zip checksum', async () => {
  const data = sample({ url }, { 'screencast/page@ab-123.jpeg': Buffer.from([255, 216, 0]) });
  await expect(checkTrace(data, origin, marker)).rejects.toThrow('FZ-PERM');
});
it.each([
  { url: origin + '/checkout/' + marker.slice(0, -1) + '1' },
  { url: origin + '/checkout/' + markerFor(randomUUID(), 0) },
  { url: 'https://example.invalid/checkout/' + marker },
  { url, cookies: [{ name: 'x', value: 'x' }] },
  { url, headers: [{ name: 'Authorization', value: 'masked' }] },
  { url: url + '?token=value' },
  { url, body: 'postgres://test' },
])('rejects unapproved network fields', async (request) => {
  await expect(checkTrace(sample(request), origin, marker)).rejects.toThrow('FZ-PERM');
});
it('blocks unexpected source and arbitrary attachment entries', async () => {
  for (const name of ['attachments/sha', 'source.ts', 'resources/.env', '../trace.trace']) {
    await expect(
      checkTrace(sample({ url }, { [name]: Buffer.from('sentinel') }), origin, marker),
    ).rejects.toThrow();
  }
});
