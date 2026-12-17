import { fingerprint, type Manifest } from '@freezeci/contracts/v1';
import { demand } from './types.js';
// Trusted adapter definitions, never loaded from a working tree or a dump.
const recipes = {
  checkout: {
    schema: 'sales',
    projectId: '31cf5c24-4121-4d8a-9e63-c9a0f314c066',
    tables:
      'CREATE TABLE orders(marker text primary key,status text not null,amount_cents int not null);\nCREATE TABLE payments(marker text references orders,status text,event_id text);\nCREATE TABLE deliveries(marker text references orders,delivery int);',
    witness:
      "select (select count(*)=1 from orders o join payments p using(marker) where marker='purchase-'||current_setting('sample.run') and p.status='succeeded' and exists(select from deliveries where deliveries.marker=o.marker)) and (select count(*) from orders)=1 and (select count(*) from payments)=1 and (select count(*) from deliveries) in (1,2) and not exists(select from deliveries d left join orders o using(marker) where o.marker is null) and (select count(*) from deliveries)=(select case when status='pending' then 2 else 1 end from orders)",
    reset: 'TRUNCATE deliveries,payments,orders',
    expected: 'confirmed',
    empty:
      'select not exists(select from orders) and not exists(select from payments) and not exists(select from deliveries)',
  },
  reservation: {
    schema: 'warehouse',
    projectId: 'fbb8d7c2-18af-4f4a-a204-4117cf06dde0',
    tables:
      'CREATE TABLE inventory(sku int primary key,available int);\nCREATE TABLE reservations(reference text primary key,sku int references inventory,qty int,status text);\nCREATE TABLE adjustments(entry int primary key,ref text references reservations,delta int);\nINSERT INTO inventory VALUES(77,10);',
    witness:
      "select (select count(*)=1 from reservations r join adjustments a on a.ref=r.reference join inventory i using(sku) where reference='hold_'||replace(current_setting('sample.run'),'-','') and qty=2 and delta=-2 and available=8) and (select count(*) from inventory)=1 and (select count(*) from reservations)=1 and (select count(*) from adjustments)=1",
    reset: 'TRUNCATE adjustments,reservations,inventory',
    expected: 'available 8',
    empty:
      'select not exists(select from inventory) and not exists(select from reservations) and not exists(select from adjustments)',
  },
} as const;
export const projects = {
  checkout: {
    definition: recipes.checkout,
    source: 'ec3f3974bfffb0e0b711808ade496633f8867c5638f2dfc357c49ac53d5eafa5',
    selector: 'checkout-confirms',
    db: 'orders',
    app: 'store',
    ddl: recipes.checkout.tables,
    primary: 'orders',
    keys: ['orders', 'orders', 'orders'],
    columns: {
      orders: 'marker, status, amount_cents',
      payments: 'marker, status, event_id',
      deliveries: 'marker, delivery',
    },
    pk: ['orders'],
    fk: ['payments', 'deliveries'],
  },
  reservation: {
    definition: recipes.reservation,
    source: 'a13e7033ac8aac4fe0d35065fe94141a2cd9be93be994ba50a66e120c7cc02cd',
    selector: 'hold-item',
    db: 'stock',
    app: 'inventory',
    ddl: recipes.reservation.tables.split('INSERT INTO')[0]!,
    primary: 'inventory',
    keys: ['inventory', 'reservations', 'adjustments'],
    columns: {
      inventory: 'sku, available',
      reservations: 'reference, sku, qty, status',
      adjustments: 'entry, ref, delta',
    },
    pk: ['inventory', 'reservations', 'adjustments'],
    fk: ['reservations', 'adjustments'],
  },
};
export type Profile = (typeof projects)[keyof typeof projects];
const integration = [
  'f8806e460213e74a024d709e08ccaeef3bbd84a29c29b5cef0162687df6897a8',
  '55d8c29ec30806d570f97465b3ab055106fd1455496a28c447caa254ec54b7bf',
  'a392824d01712776e584f63ef0aeb3026cd08c55b8d6c903f8e16184d81f93d1',
  'c202328bc3e3cbd448a06dad97dcc889e18b90806e0aff9cc43590cfd52bafc4',
  'b224eec2ddfe6be6331bd42c310149988bfb7c99574d92b7be66cd6a09071b25',
];
export async function profile(doc: Manifest) {
  const { policy: p, attempt: a } = doc;
  demand(p.project === 'checkout' || p.project === 'reservation', 'profile');
  const d = projects[p.project];
  demand(
    a.projectId === d.definition.projectId &&
      a.test === d.selector &&
      a.origin.kind !== 'manual' &&
      !a.origin.dirty &&
      p.capture.framework === 'playwright' &&
      p.capture.project === 'chromium' &&
      p.profile === p.project + '-pg17' &&
      p.data.schemaProfile === p.project + '-v1' &&
      p.data.adapter === 'postgres' &&
      p.data.service === d.db &&
      p.application.service === d.app &&
      p.application.imageProfile === 'reviewed-build' &&
      p.data.credentialRef === 'test-db-reader',
    'profile',
  );
  demand(!p.application.mocks.length, 'graph');
  if (a.origin.kind === 'github-actions')
    demand(
      a.origin.repositoryId === '1494777878' &&
        ['m1-3.yml', 'm1-5.yml', 'm1-6.yml', 'm1-7.yml', 'm1-9a.yml'].includes(a.origin.workflow) &&
        a.origin.branch === 'main' &&
        a.origin.job === 'check' &&
        a.origin.workflowAttempt === 1,
      'provenance',
    );
  demand(await eligibleProfile(p.project, a.origin, doc.profileDigest), 'profile');
  return d;
}

// Both capture preparation and restoration require the same exact recipe.
// The separately frozen frontend is never a producer dependency identity.
export async function eligibleProfile(
  project: keyof typeof projects,
  origin: Manifest['attempt']['origin'],
  digest: string,
) {
  const d = projects[project];
  const currentIntegration = [
    ...integration.slice(0, 3),
    '1dfbc9587799d9dacd04e8193d058ffdade9eb613a447414f22377c9c5c1c577',
    'afc85ca47fd7f1063aa1c73801e038334b76fd5df8a5963cb5a47def90721eac',
  ];
  const approved = [
    '47254cbd463e8f2e37408f54d9d488dc708df8aacfc29f8d68da3069ead71ab8',
    'd378db44144785ec3086c0e28ae3d1d02c4ff38c076ccf2af59ea3b05ff1c71a',
  ].flatMap((lock) => [integration, currentIntegration].map((files) => ({ lock, files })));
  // The UI qualification job uses reported-local capture. It grants no CI provenance.
  if (origin.kind === 'local') {
    approved.push({
      lock: '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072',
      files: currentIntegration,
    });
    if (origin.dirty === false && origin.checkout !== null && origin.branch === null) {
      approved.push({
        lock: 'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4',
        files: currentIntegration,
      });
      if (origin.authority === 'reported')
        approved.push({
          lock: '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5',
          files: currentIntegration,
        });
    }
  }
  const expected = await Promise.all(
    approved.flatMap(({ lock, files }) =>
      [0, 1, 2].map((initialFailures) =>
        fingerprint({
          profile: d.definition,
          initialFailures,
          source: d.source,
          lock,
          integration: files,
          revision: origin.checkout,
        }),
      ),
    ),
  );
  return expected.includes(digest);
}

export function sampleDefinition(name: keyof typeof projects) {
  const { db, app, source } = projects[name];
  return { db, app, source };
}
