// Only hashed, registry-derived identities from the disposable UI projection.
// No package code, credentials or checkout inputs reach the registry.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify, X509Certificate } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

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
assert.equal(direct.length, 8);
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
const retired = createPublicKey({
  key: Buffer.from(
    'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1Olb3zMAFFxXKHiIkQO5cJ3Yhl5i6UPp+IhuteBJbuHcA5UogKo0EWtlWwW6KSaKoTNEYL7JlCQiVnkhBktUgg==',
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
async function metadata(path: string, payload?: string, limit = 1048576) {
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
    assert((received += chunk.length) < limit);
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
  '(MIT OR CC0-1.0)',
];
// Use only the verification library bundled with the pinned Node toolchain.
const npm = resolve(dirname(process.execPath), '../lib/node_modules/npm');
const bundled = createRequire(resolve(npm, 'package.json'));
const verifier = bundled.resolve('sigstore');
assert(realpathSync(verifier).startsWith(npm + '/node_modules/'));
const sigstore = bundled('sigstore');
const declarations = JSON.parse(readFileSync('declarations.json', 'utf8'));
const currentKey = 'SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U';
const oldKey = 'SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA';
const origins = new Map([
  ['lucide-react', 'lucide-icons/lucide'],
  ['@tanstack/react-query', 'tanstack/query'],
  ['zustand', 'pmndrs/zustand'],
  ['react-hook-form', 'react-hook-form/react-hook-form'],
  ['motion', 'motiondivision/motion'],
  ['@testing-library/dom', 'testing-library/dom-testing-library'],
  ['@testing-library/react', 'testing-library/react-testing-library'],
  ['@testing-library/user-event', 'testing-library/user-event'],
]);
const signers = new Map([
  [
    'lucide-react',
    'URI:https://github.com/lucide-icons/lucide/.github/workflows/release.yml@refs/heads/main',
  ],
  [
    '@tanstack/react-query',
    'URI:https://github.com/TanStack/query/.github/workflows/release.yml@refs/heads/main',
  ],
  [
    'zustand',
    'URI:https://github.com/pmndrs/zustand/.github/workflows/publish.yml@refs/tags/v5.1.0',
  ],
  [
    'react-hook-form',
    'URI:https://github.com/react-hook-form/react-hook-form/.github/workflows/publish.yml@refs/tags/v7.93.0',
  ],
  [
    '@testing-library/dom',
    'URI:https://github.com/testing-library/dom-testing-library/.github/workflows/validate.yml@refs/heads/main',
  ],
  [
    '@testing-library/react',
    'URI:https://github.com/testing-library/react-testing-library/.github/workflows/release.yml@refs/heads/main',
  ],
  [
    '@testing-library/user-event',
    'URI:https://github.com/testing-library/user-event/.github/workflows/ci.yml@refs/heads/main',
  ],
]);
const confirmed = new Set<string>();
const allowedBuilds = ['https://slsa.dev/provenance/v1', 'https://slsa.dev/provenance/v0.2'];
let publishing = 0,
  builds = 0;
async function verifyBundles(item: Item, url: string, expected?: string) {
  const path = '-/npm/v1/attestations/' + item.id.replace('/', '%2f');
  assert.equal(url, 'https://registry.npmjs.org/' + path);
  const { attestations } = await metadata(path);
  assert(Array.isArray(attestations) && attestations.length > 0 && attestations.length <= 4);
  const seen = new Set<string>();
  for (const { predicateType, bundle } of attestations) {
    const envelope = bundle.dsseEnvelope;
    const statement = JSON.parse(Buffer.from(envelope.payload, 'base64').toString());
    assert.equal(envelope.payloadType, 'application/vnd.in-toto+json');
    assert.equal(statement.predicateType, predicateType);
    assert(!seen.has(predicateType));
    seen.add(predicateType);
    assert.equal(statement.subject.length, 1);
    assert.equal(statement.subject[0].name, 'pkg:npm/' + item.id.replace(/^@/, '%40'));
    assert.equal(
      statement.subject[0].digest.sha512,
      Buffer.from(item.integrity.slice(7), 'base64').toString('hex'),
    );
    assert.equal(envelope.signatures.length, 1);
    const key = envelope.signatures[0].keyid;
    const entries = bundle.verificationMaterial.tlogEntries;
    assert(Array.isArray(entries) && entries.length >= 1);
    if (key) {
      assert.equal(
        predicateType,
        'https://github.com/npm/attestation/tree/main/specs/publish/v0.1',
      );
      assert(key === currentKey || key === oldKey);
      if (key === oldKey)
        for (const entry of entries) {
          const time = Number(entry.integratedTime) * 1000;
          assert(time > 0 && time < Date.parse('2025-01-29T00:00:00.000Z'));
        }
      const pem = (key === currentKey ? authority : retired)
        .export({ format: 'pem', type: 'spki' })
        .toString();
      await sigstore.verify(bundle, {
        keySelector: () => pem,
        tufForceCache: publishing + builds > 0,
      });
      publishing++;
    } else {
      assert.equal(predicateType, expected);
      assert(allowedBuilds.includes(predicateType));
      await sigstore.verify(bundle, { tufForceCache: publishing + builds > 0 });
      if (item.direct) {
        const material = bundle.verificationMaterial;
        const raw =
          material.certificate?.rawBytes ?? material.x509CertificateChain.certificates[0].rawBytes;
        const certificate = new X509Certificate(Buffer.from(raw, 'base64'));
        const signer = signers.get(identity(item.id)[0]);
        assert(signer);
        assert.equal(certificate.subjectAltName, signer);
        confirmed.add(identity(item.id)[0]);
      }
      builds++;
    }
  }
  if (expected) assert(seen.has(expected));
}
let attestations = 0,
  historical = 0,
  current = 0,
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
  if (item.direct) {
    const repo = String(doc.repository.url)
      .toLowerCase()
      .replace(/^git\+/, '')
      .replace(/\.git$/, '');
    assert.equal(repo, 'https://github.com/' + origins.get(name));
    if (name === 'motion') {
      // Registry provenance only. No independently verified build statement.
      assert.equal(doc.gitHead, '2df564e1bd1aac656efb06e2b31a56a8a4957f3d');
      assert(!doc.dist.attestations);
    } else assert(allowedBuilds.includes(doc.dist.attestations?.provenance?.predicateType));
  }
  if (doc.dist.attestations) {
    await verifyBundles(
      item,
      doc.dist.attestations.url,
      doc.dist.attestations.provenance?.predicateType,
    );
    attestations++;
  }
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
  } else {
    const previous = signatures.find(
      (s) => s.keyid === 'SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA',
    );
    assert(!item.direct);
    if (previous) {
      assert(
        verify(
          'sha256',
          Buffer.from(item.id + ':' + item.integrity),
          retired,
          Buffer.from(previous.sig, 'base64'),
        ),
      );
      const pack = await metadata(name.replace('/', '%2f'), undefined, 8388608);
      assert.equal(pack.name, name);
      assert.equal(pack.versions[version].dist.integrity, item.integrity);
      const published = Date.parse(pack.time[version]);
      assert(published > 0 && published < Date.parse('2025-01-29T00:00:00.000Z'));
      historical++;
    } else {
      missing++;
      console.log('M183 locks unsigned', digest(item.id));
    }
  }
  const license = typeof doc.license === 'string' ? doc.license : '';
  assert.equal(declarations[item.id], license);
  const key = licenseKeys.indexOf(license);
  if (key === 11) assert.equal(item.id, 'type-fest@5.10.0');
  if (key < 0) unknown++;
  else distribution[key] = distribution[key]! + 1;
  if (doc.deprecated) deprecated++;
  const index = inventory.indexOf(item);
  if (key < 0 || doc.deprecated)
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
console.log('M183 locks history', current, historical, missing, attestations, publishing, builds);
assert.equal(confirmed.size, 7);
assert.deepEqual(confirmed, new Set(signers.keys()));
console.log('M183 locks signers', confirmed.size);
assert.equal(readFileSync('rights-count', 'utf8'), '0');
assert.equal(hits + unknown + missing + deprecated, 0);
assert.equal(current + historical, 24);
assert.equal(distribution[0]! + distribution[1]! + distribution[2]! + distribution[4]!, 24);
