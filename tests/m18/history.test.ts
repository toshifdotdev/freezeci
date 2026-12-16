import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Manifest, fingerprint, matchesPolicy } from '@freezeci/contracts/v1';
import { parseConfig, resolvePolicy } from '../../packages/config/dist/index.js';
import { pair, authenticated, signature, sha } from '../../packages/storage-local/dist/keys.js';
import { signed } from '../../packages/storage-local/dist/evidence.js';
import {
  profile,
  projects,
  eligibleProfile,
} from '../../packages/storage-local/dist/restore/profiles.js';
import { code } from '../../packages/storage-local/dist/restore/types.js';

const locks = [
  '47254cbd463e8f2e37408f54d9d488dc708df8aacfc29f8d68da3069ead71ab8',
  'd378db44144785ec3086c0e28ae3d1d02c4ff38c076ccf2af59ea3b05ff1c71a',
];
const common = [
  'f8806e460213e74a024d709e08ccaeef3bbd84a29c29b5cef0162687df6897a8',
  '55d8c29ec30806d570f97465b3ab055106fd1455496a28c447caa254ec54b7bf',
  'a392824d01712776e584f63ef0aeb3026cd08c55b8d6c903f8e16184d81f93d1',
];
const variants = [
  [
    ...common,
    'c202328bc3e3cbd448a06dad97dcc889e18b90806e0aff9cc43590cfd52bafc4',
    'b224eec2ddfe6be6331bd42c310149988bfb7c99574d92b7be66cd6a09071b25',
  ],
  [
    ...common,
    '1dfbc9587799d9dacd04e8193d058ffdade9eb613a447414f22377c9c5c1c577',
    'afc85ca47fd7f1063aa1c73801e038334b76fd5df8a5963cb5a47def90721eac',
  ],
];
const revision = 'a'.repeat(40);

// Public 9e3d397 fixture definitions in canonical field order. Keep independent
// of the runtime reader, source pins and canonical encoder.
const pinned = {
  checkout: {
    profile: {
      empty:
        'select not exists(select from orders) and not exists(select from payments) and not exists(select from deliveries)',
      expected: 'confirmed',
      projectId: '31cf5c24-4121-4d8a-9e63-c9a0f314c066',
      reset: 'TRUNCATE deliveries,payments,orders',
      schema: 'sales',
      tables:
        'CREATE TABLE orders(marker text primary key,status text not null,amount_cents int not null);\nCREATE TABLE payments(marker text references orders,status text,event_id text);\nCREATE TABLE deliveries(marker text references orders,delivery int);',
      witness:
        "select (select count(*)=1 from orders o join payments p using(marker) where marker='purchase-'||current_setting('sample.run') and p.status='succeeded' and exists(select from deliveries where deliveries.marker=o.marker)) and (select count(*) from orders)=1 and (select count(*) from payments)=1 and (select count(*) from deliveries) in (1,2) and not exists(select from deliveries d left join orders o using(marker) where o.marker is null) and (select count(*) from deliveries)=(select case when status='pending' then 2 else 1 end from orders)",
    },
    source: 'ec3f3974bfffb0e0b711808ade496633f8867c5638f2dfc357c49ac53d5eafa5',
  },
  reservation: {
    profile: {
      empty:
        'select not exists(select from inventory) and not exists(select from reservations) and not exists(select from adjustments)',
      expected: 'available 8',
      projectId: 'fbb8d7c2-18af-4f4a-a204-4117cf06dde0',
      reset: 'TRUNCATE adjustments,reservations,inventory',
      schema: 'warehouse',
      tables:
        'CREATE TABLE inventory(sku int primary key,available int);\nCREATE TABLE reservations(reference text primary key,sku int references inventory,qty int,status text);\nCREATE TABLE adjustments(entry int primary key,ref text references reservations,delta int);\nINSERT INTO inventory VALUES(77,10);',
      witness:
        "select (select count(*)=1 from reservations r join adjustments a on a.ref=r.reference join inventory i using(sku) where reference='hold_'||replace(current_setting('sample.run'),'-','') and qty=2 and delta=-2 and available=8) and (select count(*) from inventory)=1 and (select count(*) from reservations)=1 and (select count(*) from adjustments)=1",
    },
    source: 'a13e7033ac8aac4fe0d35065fe94141a2cd9be93be994ba50a66e120c7cc02cd',
  },
};

// Signed synthetic profile vectors. No historical keys, archives or runtime.
async function vector(
  name: keyof typeof projects,
  lock: string,
  integration: string[],
  initialFailures: number,
  revisionOverride: string | null = revision,
) {
  const revision = revisionOverride;
  const source = Manifest.parse(JSON.parse(readFileSync('docs/examples/capture.json', 'utf8')));
  const config = parseConfig(readFileSync('examples/' + name + '/freezeci.yaml', 'utf8'));
  if (
    config.kind !== 'current' ||
    source.recipe.mode !== 'full' ||
    source.build.state !== 'verified'
  )
    throw new Error('Unexpected fixture');
  const { policy } = await resolvePolicy(config.value, config.locations);
  const d = projects[name];
  const { profile: definition, source: hash } = pinned[name];
  const profileDigest = createHash('sha256')
    .update(
      JSON.stringify({
        initialFailures,
        integration,
        lock,
        profile: definition,
        revision,
        source: hash,
      }),
    )
    .digest('hex');
  return Manifest.parse({
    ...source,
    attempt: {
      ...source.attempt,
      origin: { ...source.attempt.origin, checkout: revision, dirty: false },
      projectId: d.definition.projectId,
      project: 'chromium',
      test: d.selector,
    },
    policy,
    profileDigest,
    policyDigest: await fingerprint({ policy, profileDigest }),
    build: { ...source.build, service: d.app },
    recipe: {
      ...source.recipe,
      services: source.recipe.services.map((s) =>
        s.role === 'database' ? { ...s, name: d.db } : { ...s, name: d.app, dependsOn: [d.db] },
      ),
    },
  });
}

for (const name of ['checkout', 'reservation'] as const) {
  it(
    'retains both lock families and rejects altered signatures and input tuples for ' + name,
    async () => {
      const signer = pair();
      for (const lock of locks)
        for (const variant of variants)
          for (const count of [0, 1, 2]) {
            const doc = await vector(name, lock, variant, count);
            const bytes = Buffer.from(JSON.stringify(doc));
            const message = Buffer.concat([Buffer.from('freezeci.capture/1\0'), bytes]);
            expect(signed(bytes, false)).toEqual(message);
            const proof = signature(signer.private, message);
            expect(authenticated(signer.pub, signed(bytes, false), proof)).toBe(true);
            expect(authenticated(pair().pub, signed(bytes, false), proof)).toBe(false);
            expect(authenticated(signer.pub, signed(bytes, true), proof)).toBe(false);
            expect(
              authenticated(
                signer.pub,
                signed(Buffer.concat([bytes, Buffer.from(' ')]), false),
                proof,
              ),
            ).toBe(false);
            expect(await matchesPolicy(doc)).toBe(true);
            expect(await profile(doc)).toBe(projects[name]);
            expect(Buffer.from(JSON.stringify(doc)).equals(bytes)).toBe(true);
          }
      // Neither UI locks nor the new producer with the old driver may authorize capture.
      for (const candidate of [
        '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5',
        'a636b4ffa51dbaaa3901fc5b0c8cfddd2676607a322ffedb262925f040b1183a',
        'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d',
      ])
        for (const integration of variants)
          for (const count of [0, 1, 2]) {
            if (
              candidate === '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5' &&
              integration === variants[1]
            )
              continue;
            const unapproved = await vector(name, candidate, integration, count);
            expect(
              await eligibleProfile(name, unapproved.attempt.origin, unapproved.profileDigest),
            ).toBe(false);
            expect(await matchesPolicy(unapproved)).toBe(true);
            expect(await profile(unapproved).then(() => 'accepted', code)).toBe('profile');
          }
      const swapped = await vector(name, 'f'.repeat(64), variants[0]!, 1);
      const altered = await vector(name, locks[0]!, [...common, '0'.repeat(64)], 1);
      for (const doc of [swapped, altered]) {
        expect(await matchesPolicy(doc)).toBe(true);
        expect(await profile(doc).then(() => 'accepted', code)).toBe('profile');
      }
    },
  );

  it(
    'requires the exact current graph to have an independently approved reader for ' + name,
    async () => {
      const lock = readFileSync('pnpm-lock.yaml');
      expect(lock.length).toBeLessThanOrEqual(150000);
      const integration = ['fixture', 'rpc', 'config', 'reporter', 'sample.spec'].map((file) =>
        sha(readFileSync('playwright/live/' + file + '.ts')),
      );
      const measured = sha(lock);
      expect(lock.length).toBe(107574);
      expect(sha(readFileSync('frontend/pnpm-lock.yaml'))).toBe(
        'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d',
      );
      expect(measured).toBe('6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5');
      for (const digest of [
        '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072',
        'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4',
        measured,
      ]) {
        expect(integration).toEqual(variants[1]);
        for (const count of [0, 1, 2]) {
          const doc = await vector(name, digest, integration, count);
          expect(await matchesPolicy(doc)).toBe(true);
          expect(await profile(doc)).toBe(projects[name]);
          if (digest === measured) {
            expect(await eligibleProfile(name, doc.attempt.origin, doc.profileDigest)).toBe(true);
            const next = await vector(name, digest, integration, count, 'b'.repeat(40));
            expect(next.profileDigest).not.toBe(doc.profileDigest);
            expect(next.policyDigest).not.toBe(doc.policyDigest);
            expect(await profile(next)).toBe(projects[name]);
            const invalidCount = await vector(name, digest, integration, 3);
            expect(
              await eligibleProfile(name, invalidCount.attempt.origin, invalidCount.profileDigest),
            ).toBe(false);
            const absent = await vector(name, digest, integration, count, null);
            for (const rejected of [
              absent,
              invalidCount,
              ...(await Promise.all(
                [3, 4].map((i) =>
                  vector(
                    name,
                    digest,
                    integration.map((pin, j) => (i === j ? variants[0]![i]! : pin)),
                    count,
                  ),
                ),
              )),
            ]) {
              expect(await matchesPolicy(rejected)).toBe(true);
              expect(
                await eligibleProfile(name, rejected.attempt.origin, rejected.profileDigest),
              ).toBe(false);
              expect(await profile(rejected).then(() => 'accepted', code)).toBe('profile');
            }
          }
          if (
            digest === measured ||
            digest === 'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4'
          )
            for (const patch of [
              { kind: 'manual' },
              { dirty: null },
              { dirty: true },
              { checkout: null },
              { checkout: 'b'.repeat(40) },
              { branch: 'main' },
            ]) {
              const changed = Manifest.parse({
                ...doc,
                attempt: { ...doc.attempt, origin: { ...doc.attempt.origin, ...patch } },
              });
              expect(await profile(changed).then(() => 'accepted', code)).toBe('profile');
            }
          const wrongOrigin = Manifest.parse({
            ...doc,
            attempt: {
              ...doc.attempt,
              origin: {
                kind: 'github-actions',
                authority: 'runner-reported',
                branch: 'main',
                checkout: revision,
                dirty: false,
                repositoryId: '1494777878',
                runId: '12345678',
                workflow: 'm1-9a.yml',
                workflowAttempt: 1,
                job: 'check',
                matrix: null,
                shard: 'one',
                pullRequest: null,
              },
            },
          });
          expect(await profile(wrongOrigin).then(() => 'accepted', code)).toBe('profile');
          for (const workflow of ['m1-8-3.yml', 'm1-8-2.yml', 'm1-8.yml']) {
            const foreign = Manifest.parse({
              ...wrongOrigin,
              attempt: {
                ...wrongOrigin.attempt,
                origin: { ...wrongOrigin.attempt.origin, workflow },
              },
            });
            expect(await profile(foreign).then(() => 'accepted', code)).toBe('provenance');
          }
          const signer = pair();
          const bytes = Buffer.from(JSON.stringify(doc));
          const proof = signature(signer.private, signed(bytes, false));
          expect(authenticated(signer.pub, signed(bytes, false), proof)).toBe(true);
          expect(authenticated(pair().pub, signed(bytes, false), proof)).toBe(false);
          expect(
            authenticated(
              signer.pub,
              signed(Buffer.concat([bytes, Buffer.from(' ')]), false),
              proof,
            ),
          ).toBe(false);
          for (let i = 0; i < integration.length; i++) {
            const changed = integration.map((pin, j) => (i === j ? '0'.repeat(64) : pin));
            const mixed = await vector(name, digest, changed, count);
            expect(await profile(mixed).then(() => 'accepted', code)).toBe('profile');
          }
        }
        expect(locks).not.toContain(digest);
        for (const historical of variants) {
          if (historical.join() === integration.join()) continue;
          const mixed = await vector(name, digest, historical, 1);
          expect(await profile(mixed).then(() => 'accepted', code)).toBe('profile');
        }
      }
    },
  );
}
