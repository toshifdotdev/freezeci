import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { limit, pack, receive, sha, type Binding, type Entry } from './packet.mts';
import { listen, type View } from './viewer.mts';

export async function denyProbes(view: View, detail: string) {
  const host = await listen(view, 'normal', detail);
  try {
    const get = async (path: string, status: number, extra = {}, method = 'GET') => {
      await new Promise<void>((resolve, reject) => {
        const headers = {
          'sec-fetch-site': 'none',
          'sec-fetch-user': '?1',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
          ...extra,
        };
        const req = request(host.origin, { path, method, headers, timeout: 3000 }, (res) => {
          let size = 0;
          res.on('data', (data: Buffer) => (size += data.length));
          res.on('end', () => {
            if (res.statusCode === status && !size && !res.headers['access-control-allow-origin'])
              resolve();
            else reject(new Error('denial'));
          });
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('deadline')));
        req.end();
      });
    };
    for (const path of [
      '/local/v1/version',
      '/local/v1/session',
      '/?x',
      '//',
      '/index.html',
      '/%2e%2e/',
    ])
      await get(path, 403);
    for (const h of [
      { host: 'localhost' },
      { origin: 'https://invalid.example' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-user': '?0' },
      { 'sec-fetch-dest': 'iframe' },
      { 'x-forwarded-for': '127.0.0.1' },
      { 'upgrade-insecure-requests': ['1', '1'] },
      { cookie: 'test=1' },
      { authorization: 'test' },
      { 'content-length': '0' },
    ])
      await get('/', 403, h);
    await get('/', 405, {}, 'POST');
    await get('/_next/static/unknown.js', 404, {
      'sec-fetch-dest': 'script',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'no-cors',
    });
    assert(!host.faulted());
  } finally {
    await host.close();
  }
  await assert.rejects(
    fetch(host.origin),
    (e: Error) => (e.cause as NodeJS.ErrnoException)?.code === 'ECONNREFUSED',
  );
}

// Disposable runner-local identity only. No parameter for external recipients or destinations.
export async function roundTrip(
  meta: Omit<Binding, 'recipient'>,
  entries: Entry[],
  view: View,
  detail: string,
) {
  const root = mkdtempSync(join(tmpdir(), 'local-review-'));
  const key = join(root, 'identity');
  const options = { stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], maxBuffer: limit };
  try {
    execFileSync('/usr/bin/age-keygen', ['-o', key], options);
    const recipient = execFileSync('/usr/bin/age-keygen', ['-y', key], options).toString().trim();
    assert.match(recipient, /^age1[a-z0-9]{58}$/);
    const binding = { ...meta, recipient: sha(recipient) };
    const { bytes, receipt } = pack(binding, entries);
    const encrypted = execFileSync('/usr/bin/age', ['-r', recipient], { ...options, input: bytes });
    assert(encrypted.length <= limit && encrypted.length > bytes.length);
    const open = (input: Buffer) =>
      spawnSync('/usr/bin/age', ['-d', '-i', key], { ...options, input });
    const broken = open(encrypted.subarray(0, -1));
    assert.equal(broken.status, 1);
    assert.match(
      broken.stderr.toString(),
      /failed to decrypt|truncated|authentication failed|unexpected EOF/i,
    );
    broken.stdout.fill(0);
    const result = open(encrypted);
    assert.equal(result.status, 0);
    assert(result.stdout.equals(bytes));
    const read = (data: Buffer, expected = binding, digest = receipt, policy = view.policy) =>
      receive(data, expected, digest, policy, Date.now());
    assert.throws(() => read(bytes, binding, '0'.repeat(64)), /^Error: receipt$/);
    assert.throws(() => read(bytes, binding, receipt, ''), /^Error: policy$/);
    assert.throws(() => read(bytes, { ...binding, expires: 1 }), /^Error: expiry$/);
    for (const field of [
      'source',
      'tools',
      'tree',
      'lock',
      'snapshot',
      'run',
      'nonce',
      'recipient',
    ])
      assert.throws(() => read(bytes, { ...binding, [field]: 'wrong' }), /^Error: binding$/);
    assert.throws(() => read(bytes.subarray(0, -1)), /^Error: length$/);
    assert.throws(() => read(Buffer.concat([bytes, Buffer.alloc(1)])), /^Error: trailing bytes$/);
    const altered = Buffer.from(bytes);
    altered[altered.length - 1] = altered.at(-1)! ^ 1;
    assert.throws(() => read(altered), /^Error: entry digest$/);
    const first = entries[0]!;
    assert.throws(() => pack(binding, [first, first]), /^Error: duplicate$/);
    assert.throws(() => pack(binding, [{ ...first, name: '/.env' }]), /^Error: asset route$/);
    assert.throws(() => pack(binding, [first]), /^Error: incomplete$/);
    const { frames, view: received } = read(result.stdout);
    assert.equal(frames.length, entries.filter((e) => e.name.startsWith('frame-')).length);
    for (const { name, body } of entries) {
      if (name.startsWith('/')) {
        assert(received.read(name)?.body.equals(body));
        assert.equal(received.read(name)?.type, view.read(name)?.type);
      } else assert.equal(received.read(name), null);
    }
    received.read('/')!.body.fill(0);
    assert(received.read('/')!.body.equals(view.read('/')!.body));
    await denyProbes(received, detail);
    assert(bytes.equals(result.stdout));
    console.log('review bytes ' + bytes.length + ' sealed ' + encrypted.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
    assert(!existsSync(root));
  }
}
