import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewTarget } from '../../packages/storage-local/dist/capture/profile.js';
import {
  lease,
  submit,
  provision,
  dispose,
  verifySource,
} from '../../packages/storage-local/dist/capture/compose.js';
import {
  prepare,
  archive,
  databaseBase,
} from '../../packages/storage-local/dist/capture/archive.js';
import {
  query,
  snapshot,
  clearSource,
} from '../../packages/storage-local/dist/capture/postgres.js';
import { dockerArgs, run, reason } from '../../packages/storage-local/dist/capture/process.js';

async function refuses(name: string, fn: () => Promise<unknown>) {
  let result = 'accepted';
  try {
    await fn();
  } catch (err) {
    result = reason(err);
  }
  assert.equal(result, name);
}
async function collect(source: AsyncIterable<Buffer>) {
  const blocks: Buffer[] = [];
  for await (const block of source) blocks.push(block);
  return Buffer.concat(blocks);
}
export async function controls(revision: string) {
  const root = mkdtempSync(join(tmpdir(), 'fz13-check-'));
  const e = await reviewTarget({
    revision,
    project: 'checkout',
    mode: 'ci',
    shard: 'negative',
    retries: 0,
  });
  const l = lease(e);
  try {
    const p = await prepare(e, root);
    const { db, app, source: d } = await provision(l, e, p, 0);
    await submit(app);
    await refuses('ownership', () => verifySource({ ...l, owner: randomUUID() }, p, db, app));
    await refuses('identity', () =>
      verifySource(l, { ...p, image: 'sha256:' + '0'.repeat(64) }, db, app),
    );
    await refuses('ownership', () => provision(l, e, p, 1));
    await refuses('timeout', () => clearSource(d, AbortSignal.abort()));
    assert.equal(await query(db, 'select count(*) from sales.orders'), '1');
    const controller = new AbortController();
    const probe = () => snapshot(d, AbortSignal.timeout(10000), collect);
    await refuses('ownership', () =>
      snapshot({ ...d, owner: randomUUID() }, controller.signal, collect),
    );
    await refuses('tool', () => clearSource({ ...d, owner: randomUUID() }));
    assert.equal(await query(db, 'select count(*) from sales.orders'), '1');
    await refuses('timeout', () =>
      snapshot(d, controller.signal, async (data) => {
        controller.abort();
        return collect(data);
      }),
    );
    assert.equal(
      await query(
        db,
        "select count(*) from pg_stat_activity where usename='sample_reader' and state like 'idle in transaction%'",
      ),
      '0',
    );
    const bytes = await snapshot(d, AbortSignal.timeout(10000), async (data) => {
      await query(
        db,
        'begin;insert into sales.consistency_probe values (2);rollback;insert into sales.consistency_probe values (3)',
      );
      assert.equal(
        await query(db, "select string_agg(id::text,',' order by id) from sales.consistency_probe"),
        '1,3',
      );
      return collect(data);
    });
    const dump = (
      await run(
        'docker',
        dockerArgs([
          'run',
          '--rm',
          '--network',
          'none',
          '--read-only',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--user',
          'postgres',
          '--memory',
          '192m',
          '--pids-limit',
          '32',
          '-i',
          databaseBase,
          'pg_restore',
          '--data-only',
          '--file=-',
        ]),
        bytes,
        30000,
        262144,
      )
    ).toString();
    assert.ok(dump.includes('COPY sales.consistency_probe (id) FROM stdin;\n1\n\\.'));
    await query(db, 'delete from sales.consistency_probe where id=3');
    await query(db, "insert into sales.orders values('other','pending',2400)");
    await refuses('boundary', probe);
    await query(db, "delete from sales.orders where marker='other'");
    assert.equal(await clearSource(d), true);
    await refuses('boundary', probe);
    await submit(app);
    await query(db, 'grant delete on sales.orders to sample_app');
    await refuses('schema', probe);
    await query(db, 'revoke delete on sales.orders from sample_app');
    await query(db, 'alter table sales.payments drop constraint payments_marker_fkey');
    await refuses('schema', probe);
    const fake = { ...p, bundle: '0'.repeat(64) };
    await refuses('archive', async () => {
      for await (const block of archive(fake, () => {})) assert.ok(block.length > 0);
    });
    assert.equal(await clearSource(d), true);
    assert.equal(await query(db, 'select count(*) from sales.orders'), '0');

    console.log(
      'M13 controls lease image archive concurrent rollback abort extra-row grants constraints pre-cleanup passed',
    );
  } finally {
    await dispose(l);
    rmSync(root, { recursive: true, force: true });
  }
}
