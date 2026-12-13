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
          const retry = doc.attempt.retry;
          if (input.project === 'checkout') {
            const marker = /purchase-[a-f0-9-]{36}/.exec(sql)?.[0];
            witness(
              marker &&
                sql.includes(marker + '\t' + (retry ? 'confirmed' : 'pending') + '\t2400') &&
                sql.includes(marker + '\tsucceeded\tevent184') &&
                sql.includes(marker + '\t1') &&
                (retry !== 0 || sql.includes(marker + '\t2')),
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
  stage = 'baseline';
  const first = performance.now();
  const off = await captureSample({ ...input, enabled: false }, approve);
  const disabled = Math.round(performance.now() - first);
  stage = 'capture';
  const start = performance.now();
  const on = await captureSample(input, approve);
  const enabled = Math.round(performance.now() - start);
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
      usage.physical === on.physical,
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
      first: a.timing,
      second: b.timing,
      physical: on.physical,
      logical: usage.logical,
      saved: usage.deduplicationSavings,
      firstBytes: a.record.logical,
      secondBytes: b.record.logical,
      reserve: a.record.peak,
    }),
  );
}
try {
  witness(
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' && process.env.GITHUB_SHA === revision,
    'authorization',
  );
  for (const [project, mode] of [
    ['checkout', 'ci'],
    ['reservation', 'local'],
  ] as const) {
    try {
      await pair(project, mode, 1);
    } catch (error) {
      errors.push(stage);
      console.log('M13 rejection', stage, reason(error));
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
      console.log('M13 rejection', stage, reason(error));
    }
  }
  if (errors.length) process.exitCode = 1;
} finally {
  rmSync(root, { recursive: true, force: true });
}
