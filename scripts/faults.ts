import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Fault } from '@freezeci/contracts';
import {
  cleanup,
  diagnostic,
  encode,
  evidencePath,
  examine,
  publicPath,
  requireApproval,
  restore,
  runTrial,
  utc,
  workspace,
  writeNew,
} from '@freezeci/engine';
import { privateHome } from '../packages/engine/dist/privacy.js';
import { privateDir } from '../packages/engine/dist/files.js';
import { verifyOutcome } from './rehearsal.ts';

const { values } = parseArgs({
  options: { approve: { type: 'boolean' }, only: { type: 'string' } },
});
requireApproval(values.approve === true);
const ws = workspace(process.cwd());
await privateHome(ws.home);
const key = publicPath(ws.home);
const report = await privateDir(join(ws.home, 'faults', randomUUID()));
const selected = values.only
  ? [Fault.parse(values.only)]
  : Fault.options.filter((v) => v !== 'none');
for (const fault of selected) {
  try {
    console.log(JSON.stringify({ fault, step: 'start', at: utc() }));
    const run = await runTrial(ws, { approved: true, baseline: false, fault });
    await writeNew(join(report, fault + '.run.json'), encode(run));
    const attempt = verifyOutcome(run, fault === 'assert-both');
    const details = {
      fault,
      runId: run.runId,
      runExit: run.runExit,
      attempt,
      copyStatus: 'not-requested',
      sourceRemoved: run.sourceRemoved,
    };
    if (fault === 'interrupted') {
      assert.equal(attempt.capture, 'unfinalized');
      assert.equal(attempt.captureId, null);
    } else {
      assert(attempt.captureId);
      const ref = evidencePath(ws.home, attempt.captureId);
      const { review } = await examine(ref, key);
      const db = review.manifest.evidence.database.result;
      if (fault === 'assert-both') {
        const second = run.attempts[1]!;
        assert.equal(review.manifest.retryOutcome, 'failed');
        assert.equal(attempt.capture, 'complete');
        assert.equal(second.capture, 'complete');
        assert(second.captureId && second.captureId !== attempt.captureId);
        const next = (await examine(evidencePath(ws.home, second.captureId), key)).review.manifest;
        assert.notEqual(next.attempt.investigationId, review.manifest.attempt.investigationId);
        assert.equal(next.attempt.retry, 1);
        assert.notDeepEqual(next.evidence.database.result, db);
        assert.equal(run.runExit, 1);
      } else {
        const blocked = fault === 'timeout' || fault === 'disk-full' || fault === 'earlier-cleanup';
        if (blocked) {
          assert.equal(attempt.capture, 'partial');
          assert.equal(attempt.trace, 'saved');
          assert.deepEqual(db, {
            status: 'failed',
            reason: fault === 'earlier-cleanup' ? 'marker-missing' : fault,
          });
          if (fault === 'earlier-cleanup') assert.equal(attempt.ordered, false);
        } else {
          assert.equal(attempt.capture, fault === 'trace-lost' ? 'partial' : 'complete');
          assert.equal(db.status, 'saved');
          if (fault === 'trace-lost') assert.equal(attempt.trace, 'trace-lost');
          if (fault === 'concurrent') assert.equal(review.manifest.timing.writes, 'concurrent');
          if (fault === 'rollback') assert.equal(review.manifest.timing.writes, 'rolled-back');
        }
        const copy = await restore(ws, ref, key, true);
        details.copyStatus = copy.status;
        try {
          assert.equal(copy.status, blocked ? 'blocked' : 'verified');
          if (blocked) assert.equal(copy.project, null);
          if (fault === 'trace-lost') assert.equal(copy.availability?.trace, 'missing');
        } finally {
          if (copy.project && copy.status === 'verified') await cleanup(ws, copy.project, true);
        }
      }
    }
    await writeNew(join(report, fault + '.checked.json'), encode(details));
    console.log(JSON.stringify({ fault, step: 'passed', runId: run.runId, at: utc() }));
  } catch (error) {
    console.error({ fault, step: 'failed', reason: diagnostic(error).message });
    throw error;
  }
}
