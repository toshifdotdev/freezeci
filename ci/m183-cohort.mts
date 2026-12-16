// Only hashed, registry-derived identities from the disposable UI projection.
// No manifest, credentials, package downloads or installation.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

process.on('uncaughtException', (error) => {
  const line = /m183-cohort\.mts:(\d{1,4}):\d+/.exec(error.stack ?? '');
  console.log('M183 locks intake failed', Number(line?.[1] ?? 0));
  process.exit(1);
});
assert.match(process.cwd(), /^\/tmp\/freezeci-182-[1-9]\d+$/);
const stat = lstatSync('cohort.json');
assert(stat.isFile() && stat.nlink === 1 && stat.size <= 256000);
type Item = { id: string; integrity: string; direct: boolean; added: boolean };
const inventory: Item[] = JSON.parse(readFileSync('cohort.json', 'utf8'));
assert(Array.isArray(inventory) && inventory.length < 650);
const direct = inventory.filter((item) => item.direct);
assert.equal(direct.length, 9);
const additions = inventory.filter((item) => item.added || item.direct);
assert(additions.length <= 160);
const digest = (raw: Buffer | string) => createHash('sha256').update(raw).digest('hex');
const authority = createPublicKey({
  key: Buffer.from(
    'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==',
    'base64',
  ),
  format: 'der',
  type: 'spki',
});
const bulk: Record<string, string[]> = Object.create(null);
const identities = new Set<string>();
function identity(id: string) {
  const match = /^((?:@[a-z0-9._-]+\/)?[a-zA-Z0-9._-]+)@(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/.exec(id);
  assert(
    match && !/freezeci/i.test(id) && !match[1]!.split('/').some((s) => s === '.' || s === '..'),
  );
  return [match[1]!, match[2]!] as const;
}
for (const item of inventory) {
  assert(!identities.has(item.id));
  identities.add(item.id);
  const [name, version] = identity(item.id);
  assert.match(item.integrity, /^sha512-[a-zA-Z0-9+/]{86}==$/);
  (bulk[name] ??= []).push(version);
}
async function metadata(path: string, payload?: string) {
  const url = new URL('https://registry.npmjs.org/' + path);
  assert.equal(url.origin, 'https://registry.npmjs.org');
  const res = await fetch(url, {
    method: payload ? 'POST' : 'GET',
    ...(payload ? { body: payload, headers: { 'content-type': 'application/json' } } : {}),
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(18000),
  });
  assert(res.ok && res.body);
  let received = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of res.body) {
    assert((received += chunk.length) < 1048576);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
const advisories = await metadata('-/npm/v1/security/advisories/bulk', JSON.stringify(bulk));
assert(advisories && typeof advisories === 'object' && !Array.isArray(advisories));
let hits = 0;
for (const [name, items] of Object.entries(advisories)) {
  assert(Object.hasOwn(bulk, name) && Array.isArray(items));
  for (const item of items) {
    assert(Number.isSafeInteger(item.id));
    console.log('M183 locks advisory', Object.keys(bulk).indexOf(name), item.id);
    hits++;
  }
}

const licenseKeys = [
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'CC-BY-4.0',
  'Python-2.0',
];
let current = 0,
  unknown = 0,
  deprecated = 0,
  missing = 0;
const rows: string[] = [];
const distribution = licenseKeys.map(() => 0);
for (const item of additions) {
  const [name, version] = identity(item.id);
  const doc = await metadata(name.replace('/', '%2f') + '/' + version);
  assert.equal(doc.name, name);
  assert.equal(doc.version, version);
  assert.equal(doc.dist.integrity, item.integrity);
  const url = new URL(doc.dist.tarball);
  assert.equal(
    url.href,
    'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz',
  );
  const signatures: { keyid: string; sig: string }[] = doc.dist.signatures ?? [];
  const signed = signatures.find(
    (s) => s.keyid === 'SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U',
  );
  if (signed) {
    assert(
      verify(
        'sha256',
        Buffer.from(item.id + ':' + item.integrity),
        authority,
        Buffer.from(signed.sig, 'base64'),
      ),
    );
    current++;
  } else missing++;
  const license = typeof doc.license === 'string' ? doc.license : '';
  const key = licenseKeys.indexOf(license);
  if (key < 0) unknown++;
  else distribution[key] = distribution[key]! + 1;
  if (doc.deprecated) deprecated++;
  const index = inventory.indexOf(item);
  if (item.direct || key < 0 || !signed || doc.deprecated)
    console.log(
      'M183 locks metadata',
      index,
      Number(item.direct),
      key + 1,
      Number(!!signed),
      Number(!!doc.deprecated),
      digest(item.id),
    );
  rows.push(JSON.stringify([item.id, item.integrity, license, !!signed, !!doc.deprecated]));
}
console.log(
  'M183 locks intake',
  inventory.length,
  additions.length,
  current,
  missing,
  unknown,
  deprecated,
  hits,
  digest(rows.join('\n')),
);
console.log('M183 locks licenses', ...distribution);
assert.equal(hits, 0);
