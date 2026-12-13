/** Disposable hosted database only. No injection switches in the CLI or engine. */
import { strict as assert } from 'node:assert';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it, vi } from 'vitest';
import { Id, Sha } from '@freezeci/contracts';
import * as pg from '../../packages/engine/dist/postgres.js';
import * as docker from '../../packages/engine/dist/docker.js';
import { FreezeError } from '../../packages/engine/dist/errors.js';
import { dockerText } from '../../packages/engine/dist/process.js';
import { publicPath } from '../../packages/engine/dist/authority.js';
import { examine, evidencePath } from '../../packages/engine/dist/evidence.js';
import { resolveOrigin } from '../../packages/engine/dist/origin.js';
import { workspace } from '../../packages/engine/dist/runner.js';
import {
  restore,
  cleanup,
  copyServices,
  restoreChecks,
  type RestoreResult,
} from '../../packages/engine/dist/restore.js';
import { passingChecks } from '../../scripts/review-records.ts';

async function sql(db: string, input: string) {
  return dockerText(
    [
      'exec',
      '-i',
      docker.HexId.parse(db),
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      'fixture',
    ],
    { input },
  );
}

// Interrupt the actual pg_restore transaction after CREATE TABLE. Sequence
// increments survive rollback and distinguish cancellation from another failure.
const cancelImport = `
CREATE SEQUENCE public.b2_witness;
CREATE FUNCTION public.b2_stop() RETURNS event_trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM nextval('public.b2_witness');
 PERFORM pg_cancel_backend(pg_backend_pid());
 PERFORM pg_sleep(0.1);
EXCEPTION WHEN SQLSTATE '57014' THEN
 PERFORM nextval('public.b2_witness');
 RAISE;
END; $$;
CREATE EVENT TRIGGER b2_stop ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
EXECUTE FUNCTION public.b2_stop();`;

function failed(result: RestoreResult, index: number, message: string, removed: boolean) {
  assert.equal(result.status, 'failed');
  assert(result.project && result.receiptSaved && result.exit === 5 && result.rerun === 'not-run');
  assert.equal(result.cleanup, removed ? 'removed' : 'required');
  assert.equal(result.checks.length, restoreChecks.length);
  for (const [i, c] of result.checks.entries()) {
    assert.equal(c.name, restoreChecks[i]);
    assert.equal(c.state, i < index ? 'pass' : i === index ? 'fail' : 'skipped');
    if (i === index) assert.equal(c.reason, message);
  }
  return result.project;
}
it('verifies import interruption, partial restore, cleanup recovery and concurrent duplicates', async () => {
  const ws = workspace(process.cwd());
  const env = process.env;
  const origin = await resolveOrigin(ws.root);
  assert(
    origin.kind === 'github-actions' &&
      origin.repository === 'toshifdotdev/freezeci' &&
      env.B2_MODE === 'controls' &&
      env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/m0b2.yml@refs/heads/main' &&
      env.RUNNER_TEMP,
  );
  const report = join(env.RUNNER_TEMP, 'b2-states');
  const note = async (name: string) => appendFile(report, 'B2 PASS ' + name + '\n');
  const id = Id.parse(env.B2_CAPTURE);
  const sha = Sha.parse(env.B2_MANIFEST);
  const key = publicPath(ws.home);
  const original = async () => {
    const { review } = await examine(evidencePath(ws.home, id), key);
    assert(review.authenticated && review.manifestSha256 === sha);
    assert.deepEqual(review.availability, {
      database: 'available',
      trace: 'available',
      image: 'available',
    });
    assert.deepEqual(review.manifest.origin, origin);
    assert(
      review.manifest.runExit === 0 &&
        review.manifest.outcome === 'failed' &&
        review.manifest.retryOutcome === 'passed',
    );
    return review.manifest.attempt.marker;
  };
  const marker = await original();
  const pending = new Set<string>();
  const launch = async () => {
    const r = await restore(ws, id, key, true);
    if (r.project) pending.add(r.project);
    assert.equal(r.manifestSha256, sha);
    assert.deepEqual(
      JSON.parse(await readFile(join(ws.home, 'restores', r.requestId + '.json'), 'utf8')),
      r,
    );
    return r;
  };
  const remove = async (project: string) => {
    const lease = await docker.readLease(ws.home, project);
    await cleanup(ws, project, true);
    assert.deepEqual(await docker.ownedResources(lease), []);
    pending.delete(project);
  };
  const real = pg.importDatabase;
  let stage = 'duplicates';
  try {
    const [a, b] = await Promise.all([launch(), launch()]);
    assert(a.project && b.project && a.status === 'verified' && b.status === 'verified');
    passingChecks.parse(a.checks);
    passingChecks.parse(b.checks);
    assert.notEqual(a.requestId, b.requestId);
    assert.notEqual(a.project, b.project);
    const first = await copyServices(ws, a.project);
    const second = await copyServices(ws, b.project);
    assert.notEqual(first.db, second.db);
    assert.notEqual(first.app, second.app);
    assert.notEqual(first.lease.owner, second.lease.owner);
    await pg.changeOrder(first.db, marker);
    const isolated = async () => {
      assert.equal((await pg.readRows(first.db)).orders[0]?.status, 'confirmed');
      assert(pg.expectedRows(await pg.readRows(second.db), marker));
      await original();
    };
    await isolated();
    await note('duplicate-restore distinct-verified-projects');
    stage = 'import';
    let witness = '';
    const spy = vi.spyOn(pg, 'importDatabase').mockImplementationOnce(async (db, dump) => {
      await sql(db, cancelImport);
      try {
        await real(db, dump);
      } finally {
        witness = await sql(
          db,
          "SELECT last_value, is_called, to_regnamespace('checkout') IS NULL FROM public.b2_witness",
        );
      }
    });
    const interrupted = await launch();
    spy.mockRestore();
    assert.equal(witness, '2|t|t');
    const interruptedId = failed(interrupted, 7, 'FZ-ENV Local command failed', true);
    assert.deepEqual(
      await docker.ownedResources(await docker.readLease(ws.home, interruptedId)),
      [],
    );
    pending.delete(interruptedId);
    await isolated();
    await note('import-cancel sqlstate-57014-rolled-back-removed');
    for (const block of [false, true]) {
      stage = block ? 'cleanup' : 'partial';
      let changed = false;
      const injection = vi.spyOn(pg, 'importDatabase').mockImplementationOnce(async (db, dump) => {
        await real(db, dump);
        assert(pg.expectedRows(await pg.readRows(db), marker));
        await pg.changeOrder(db, marker);
        changed = true;
      });
      let refused = '';
      const removal = block
        ? vi.spyOn(docker, 'removeOwned').mockImplementationOnce(async (lease) => {
            refused = lease.project;
            throw new FreezeError(
              'ENV',
              'Simulated cleanup interruption',
              'Retry with the signed lease.',
            );
          })
        : undefined;
      const partial = await launch();
      injection.mockRestore();
      removal?.mockRestore();
      const project = failed(partial, 8, 'FZ-RST Unexpected order, payment or deliveries', !block);
      assert(changed);
      const lease = await docker.readLease(ws.home, project);
      const owned = await docker.ownedResources(lease);
      await isolated();
      if (block) {
        assert.equal(refused, project);
        assert.deepEqual(owned.map((x) => x.kind).sort(), ['container', 'network', 'volume']);
        const path = docker.leasePath(ws.home, project);
        const bytes = await readFile(path);
        const damaged = JSON.parse(bytes.toString());
        damaged.signature = (damaged.signature[0] === 'A' ? 'B' : 'A') + damaged.signature.slice(1);
        try {
          await writeFile(path, JSON.stringify(damaged));
          await assert.rejects(
            cleanup(ws, project, true),
            (e: unknown) => e instanceof FreezeError && e.message === 'FZ-PERM Signature mismatch',
          );
          assert.deepEqual(await docker.ownedResources(lease), owned);
          await isolated();
        } finally {
          await writeFile(path, bytes);
        }
        await note('bad-cleanup-lease signature-rejected-resources-intact');
        await remove(project);
        const again = await cleanup(ws, project, true);
        assert.deepEqual(again.resources, []);
        await isolated();
        await note('cleanup-retry required-then-removed-idempotent');
      } else {
        assert.deepEqual(owned, []);
        pending.delete(project);
        await note('partial-restore row-mismatch-removed');
      }
    }
    stage = 'final-cleanup';
    await remove(a.project);
    assert(pg.expectedRows(await pg.readRows(second.db), marker));
    await remove(b.project);
    await original();
    for (const kind of ['container', 'network', 'volume']) {
      assert.equal(
        await dockerText([
          kind,
          'ls',
          ...(kind === 'container' ? ['--all'] : []),
          '--quiet',
          '--filter',
          'label=io.freezeci.m0.owner',
        ]),
        '',
      );
    }
    await note('survivor-isolation originals-intact-zero-resources');
  } catch (error) {
    await appendFile(report, 'B2 STOP ' + stage + '\n');
    throw error;
  } finally {
    vi.restoreAllMocks();
    for (const project of pending) await remove(project);
  }
}, 360000);
