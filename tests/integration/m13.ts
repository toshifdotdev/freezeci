import { randomUUID } from 'node:crypto';
import { faults } from './m13-faults.ts';
import { outcomes } from './m13-outcomes.ts';
import { controls } from './m13-controls.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureSample, initialize, library, type SampleOptions } from '@freezeci/local';
import { session } from '../../packages/storage-local/dist/ledger.js';
import { unlock } from '../../packages/storage-local/dist/keys.js';
import { verifyObject } from '../../packages/storage-local/dist/objects.js';
import { verifyCapture } from '../../packages/storage-local/dist/evidence.js';
import { dockerArgs, run, reason } from '../../packages/storage-local/dist/capture/process.js';
import { databaseBase } from '../../packages/storage-local/dist/capture/archive.js';

const revision = process.env.FREEZECI_APPROVED_SHA!;
const approve = async () => true;
const root = mkdtempSync(join(tmpdir(), 'fz13-suite-'));
const errors: string[] = [];
const canary = 'private-' + randomUUID();
process.env.FZ_TEST_CANARY = canary;
let stage = 'startup';
function witness(value: unknown, name: string): asserts value {
  if (!value) {
    stage = name;
    throw Error('witness');
  }
}
async function checkStored(input: SampleOptions, ids: string[]) {
  const api = library(input);
  try {
    const health = await api.check();
    witness(
      health.healthy && health.accounting.reserved === 0 && !health.accounting.residualFiles,
      'health',
    );
    const list = await api.list();
    witness(
      list.length === ids.length && list.every((v) => ids.includes(v.id) && !v.generated),
      'list',
    );
    await session(
      input.home,
      input.provider,
      false,
      async (s) => {
        const markers = new Set<string>();
        for (const id of ids) {
          const c = s.state.captures.get(id)!;
          const doc = await verifyCapture(s, c);
          witness(
            c.producer && c.producer.shard === input.shard && c.producer.worker >= 0,
            'producer',
          );
          const producer = c.producer;
          for (const altered of [
            { ...c, fixture: true },
            { ...c, signature: '0'.repeat(128) },
            { ...c, producer: { ...producer, signature: '0'.repeat(128) } },
            { ...c, producer: { ...producer, grant: randomUUID() } },
          ]) {
            await assert.rejects(
              () => verifyCapture(s, altered),
              (error) => reason(error) === 'untrusted',
            );
          }
          witness(
            !JSON.stringify(doc).includes(canary) &&
              doc.components.some((x) => x.role === 'trace' && x.result.state === 'excluded'),
            'policy',
          );
          let tail = Buffer.alloc(0);
          verifyObject(
            s.root,
            s.ring,
            c.parts.find((x) => x.role === 'image')!,
            undefined,
            (chunk) => {
              const frame = Buffer.concat([tail, chunk]);
              witness(!frame.includes(canary), 'image-canary');
              tail = Buffer.from(frame.subarray(1 - canary.length));
            },
          );
          witness(
            doc.timing.before &&
              !doc.timing.after &&
              doc.timing.order === 'proved' &&
              doc.timing.snapshotAt === null &&
              doc.attempt.origin.checkout === revision,
            'timing',
          );
          const bytes: Buffer[] = [];
          verifyObject(
            s.root,
            s.ring,
            c.parts.find((x) => x.role === 'database')!,
            undefined,
            (part) => bytes.push(Buffer.from(part)),
          );
          witness(!Buffer.concat(bytes).includes(canary), 'db-canary');
          // Test oracle only. Decode COPY records offline without starting an application or restoring a service.
          const sql = (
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
              Buffer.concat(bytes),
              30000,
              262144,
            )
          ).toString();
          const retry = doc.outcome.status === 'passed';
          if (input.project === 'checkout') {
            const marker = /purchase-[a-f0-9-]{36}/.exec(sql)?.[0];
            witness(
              marker &&
                sql.includes(marker + '\t' + (retry ? 'confirmed' : 'pending') + '\t2400') &&
                sql.includes(marker + '\tsucceeded\tevent184') &&
                sql.includes(marker + '\t1') &&
                (retry || sql.includes(marker + '\t2')),
              'checkout-oracle',
            );
            markers.add(marker);
          } else {
            const marker = /hold_[a-f0-9]{32}/.exec(sql)?.[0];
            witness(
              marker &&
                sql.includes('77\t8') &&
                sql.includes(marker + '\t77\t2\theld') &&
                sql.includes('1007\t' + marker + '\t-2'),
              'inventory-oracle',
            );
            markers.add(marker);
          }
        }
        witness(markers.size === ids.length, 'cross-attempt');
      },
      (key) => unlock(input.provider, key),
    );
    return health.accounting;
  } finally {
    api.close();
  }
}
async function pair(project: string, mode: SampleOptions['mode'], index: number) {
  const input: SampleOptions = {
    project,
    revision,
    mode,
    retries: 1,
    enabled: true,
    provider: 'disposable',
    home: join(root, project + '-' + index),
    shard: 'lane-' + index,
  };
  await initialize(input, approve);
  if (index === 1) {
    await assert.rejects(
      () =>
        captureSample(input, async (review) => {
          witness(
            review.enabled &&
              review.source.kind === (mode === 'ci' ? 'github-actions' : 'local') &&
              review.source.checkout === revision &&
              review.project === project &&
              review.shard === input.shard &&
              review.provider === 'disposable' &&
              review.permissions.includes('snapshot'),
            'approval-scope',
          );
          return false;
        }),
      (err) => reason(err) === 'approval',
    );
    const api = library(input);
    try {
      witness(
        !(await api.operations()).length && !(await api.usage()).reserved,
        'approval-no-write',
      );
    } finally {
      api.close();
    }
  }
  stage = 'baseline';
  async function timed(enabled: boolean) {
    const start = performance.now();
    const value = await captureSample({ ...input, enabled }, approve);
    return { value, ms: Math.round(performance.now() - start) };
  }
  const first = await timed(index % 2 === 0);
  stage = 'capture';
  const second = await timed(index % 2 === 1);
  const [{ value: off, ms: disabled }, { value: on, ms: enabled }] =
    index % 2 ? [first, second] : [second, first];
  for (const [label, value] of [
    ['baseline', off],
    ['capture', on],
  ] as const) {
    console.log(
      'M13 stage',
      label,
      value.child.kind,
      value.child.kind === 'exit' ? value.child.code : -1,
      value.attempts.length,
      value.issues.join(','),
      value.attempts
        .map((a) => [a.capture, a.cleanup, a.disposal, a.record?.issue].join('/'))
        .join(','),
    );
    witness(
      value.child.kind === 'exit' &&
        value.child.code === 0 &&
        !value.issues.length &&
        value.attempts.length === 2 &&
        value.attempts[0]?.status === 'failed' &&
        value.attempts[1]?.status === 'passed',
      'child',
    );
    witness(
      value.attempts.every((a) => a.cleanup === 'succeeded' && a.disposal === 'verified'),
      'disposal',
    );
  }
  assert.deepEqual(on.child, off.child);
  witness(!JSON.stringify(on).includes(canary), 'summary-canary');
  const [a, b] = on.attempts;
  witness(
    a?.record &&
      b?.record &&
      a.record.snapshotReceipt &&
      b.record.snapshotReceipt &&
      a.record.completeness === 'complete' &&
      b.record.comparisonOf === a.record.id &&
      b.record.completeness === 'complete' &&
      a.id !== b.id,
    'publication',
  );
  stage = 'oracle';
  const usage = await checkStored(input, [a.id, b.id]);
  witness(
    usage.deduplicationSavings === a.record.archive &&
      b.record.reused === a.record.archive &&
      usage.physical === on.physical &&
      a.record.stagedBytes + b.record.stagedBytes === on.physical,
    'accounting',
  );
  console.log(
    'M13 pair',
    JSON.stringify({
      project,
      mode,
      index,
      off: disabled,
      on: enabled,
      delta: enabled - disabled,
      child: on.childMs - off.childMs,
      prepare: on.preparation,
      baselinePrepare: off.preparation,
      versions: a.record.versions,
      first: a.timing,
      second: b.timing,
      physical: on.physical,
      logical: usage.logical,
      saved: usage.deduplicationSavings,
      firstSigned: a.record.signedBytes,
      secondSigned: b.record.signedBytes,
      firstStaged: a.record.stagedBytes,
      secondStaged: b.record.stagedBytes,
      firstBytes: a.record.logical,
      secondBytes: b.record.logical,
      reserve: a.record.peak,
    }),
  );
}
async function lane(
  shard: string,
  initialFailures: number,
  retries: number,
  omitComparison = false,
) {
  const input: SampleOptions = {
    project: 'checkout',
    mode: 'ci',
    revision,
    retries,
    enabled: true,
    provider: 'disposable',
    home: join(root, shard),
    shard,
    initialFailures,
    ...(omitComparison ? { omitComparison: true } : {}),
  };
  await initialize(input, approve);
  const trial = await captureSample(input, approve);
  witness(
    trial.child.kind === 'exit' && trial.child.code === 0 && !trial.issues.length,
    'lane-exit',
  );
  const rows = trial.attempts;
  witness(
    rows.length === initialFailures + 1 &&
      rows.every(
        (row, i) =>
          row.status === (i < initialFailures ? 'failed' : 'passed') &&
          row.cleanup === 'succeeded' &&
          row.disposal === 'verified',
      ),
    'lane-results',
  );
  const originals = rows.filter((row) => row.record);
  witness(
    originals.length === initialFailures + Number(initialFailures > 0 && !omitComparison) &&
      originals.every((row) => row.capture === 'complete'),
    'lane-originals',
  );
  if (initialFailures === 0 || omitComparison)
    witness(rows.at(-1)?.capture === 'skipped', 'lane-skip');
  else witness(rows.at(-1)?.record?.comparisonOf === rows[0]?.id, 'first-parent');
  await checkStored(
    input,
    originals.map((row) => row.id),
  );
  return rows.map((row) => row.id);
}
async function parallel() {
  const results = await Promise.allSettled([lane('east', 2, 2), lane('west', 1, 1, true)]);
  for (const laneResult of results)
    if (laneResult.status === 'rejected')
      console.log('M13 lane rejected', stage, reason(laneResult.reason));
  const ids = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  witness(ids.length === 5 && new Set(ids).size === 5, 'parallel');
  await lane('immediate', 0, 0);
  console.log(
    'M13 parallel isolated workers, distinct shards, two failures, passing comparison, optional omission and initial pass verified',
  );
}
try {
  witness(
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' && process.env.GITHUB_SHA === revision,
    'authorization',
  );
  for (const index of [1, 2])
    for (const [project, mode] of [
      ['checkout', 'ci'],
      ['reservation', 'local'],
    ] as const) {
      try {
        await pair(project, mode, index);
      } catch (error) {
        errors.push(stage);
        console.log(
          'M13 rejection',
          stage,
          reason(error),
          error instanceof Error
            ? (error.stack?.match(/m13(?:-faults)?\.ts:\d+:\d+/)?.[0] ?? 'host')
            : 'unknown',
        );
      }
    }
  if (!errors.length) {
    stage = 'database-controls';
    try {
      await controls(revision);
    } catch (error) {
      errors.push(stage);
      console.log(
        'M13 rejection',
        stage,
        reason(error),
        error instanceof Error && error.name === 'AssertionError' ? 'assert' : 'adapter',
      );
    }
  }
  if (!errors.length) {
    stage = 'execution-controls';
    try {
      await outcomes(root, revision);
    } catch (error) {
      errors.push(stage);
      console.log(
        'M13 rejection',
        stage,
        reason(error),
        error instanceof Error
          ? (error.stack?.match(/m13(?:-faults)?\.ts:\d+:\d+/)?.[0] ?? 'host')
          : 'unknown',
      );
    }
  }
  if (!errors.length) {
    stage = 'lanes';
    try {
      await parallel();
    } catch (error) {
      errors.push(stage);
      console.log(
        'M13 rejection',
        stage,
        reason(error),
        error instanceof Error
          ? (error.stack?.match(/m13(?:-faults)?\.ts:\d+:\d+/)?.[0] ?? 'host')
          : 'unknown',
      );
    }
  }
  if (!errors.length) {
    stage = 'faults';
    try {
      await faults(root, revision);
    } catch (error) {
      errors.push(stage);
      console.log(
        'M13 rejection',
        stage,
        reason(error),
        error instanceof Error
          ? (error.stack?.match(/m13(?:-faults)?\.ts:\d+:\d+/)?.[0] ?? 'host')
          : 'unknown',
      );
    }
  }
  if (errors.length) process.exitCode = 1;
  else
    console.log(
      'M13 canary exclusion, signed scope substitution and aborted cleanup witnesses passed',
    );
} finally {
  rmSync(root, { recursive: true, force: true });
}
