import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_SHA === process.env.FREEZECI_APPROVED_SHA &&
    process.env.GITHUB_WORKFLOW_REF ===
      'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main',
);
const bytes = readFileSync('pnpm-lock.yaml');
assert.equal(
  createHash('sha256').update(bytes).digest('hex'),
  'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4',
);
// Only already-public, registry-resolved names and exact versions. Never
// transmit a manifest, lockfile, project, registry config or private scope.
const inventory = Object.keys(parse(bytes.toString(), { maxAliasCount: 0 }).packages).sort();
assert.equal(inventory.length, 458);
const body: Record<string, string[]> = Object.create(null);
for (const id of inventory) {
  const match =
    /^((?:@[a-z0-9._-]+\/)?[a-zA-Z0-9._-]+)@(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9._+-]+)?)$/.exec(id);
  assert(match && !id.includes('freezeci'));
  (body[match[1]!] ??= []).push(match[2]!);
}
const request = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
  method: 'POST',
  redirect: 'error',
  credentials: 'omit',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(30000),
});
assert(request.ok && request.body);
const raw: Uint8Array[] = [];
let total = 0;
for await (const chunk of request.body) {
  assert((total += chunk.length) < 1048576);
  raw.push(chunk);
}
const result = JSON.parse(Buffer.concat(raw).toString());
assert(result && typeof result === 'object' && !Array.isArray(result));
let hits = 0;
for (const [name, problems] of Object.entries(result)) {
  assert(Object.hasOwn(body, name) && Array.isArray(problems));
  for (const item of problems) {
    assert(
      ['low', 'moderate', 'high', 'critical'].includes(item.severity) &&
        Number.isSafeInteger(item.id),
    );
    console.log('M182 advisory index', Object.keys(body).indexOf(name), item.id, item.severity);
    hits++;
  }
}
console.log('M182 advisory packages', inventory.length, 'hits', hits);
assert.equal(hits, 0);
