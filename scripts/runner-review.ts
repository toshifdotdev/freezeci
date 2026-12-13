import { readdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Id, Sha } from '@freezeci/contracts';
import { evidencePath, examine, publicPath, resolveOrigin, workspace } from '@freezeci/engine';
import { readBounded, json } from '../packages/engine/dist/files.js';

const ws = workspace(process.cwd());
const origin = await resolveOrigin(ws.root);
if (origin.kind !== 'github-actions' || !process.env.GITHUB_STEP_SUMMARY)
  throw new Error('Approved workflow required');
const dirs = await readdir(join(ws.home, 'runs'));
if (dirs.length !== 1) throw new Error('Expected a clean single-run workspace');
const id = Id.parse(dirs[0]);
const record = z
  .object({
    runId: z.literal(id),
    attempts: z.array(
      z.object({
        retry: z.number(),
        captureId: Id.nullable(),
        manifestSha256: Sha.nullable(),
      }),
    ),
  })
  .parse(json(await readBounded(join(ws.home, 'runs', id, 'summary.json'), 65536)));
const first = record.attempts.find((a) => a.retry === 0);
if (!first?.captureId) throw new Error('Failed attempt not finalized');
const { review } = await examine(evidencePath(ws.home, first.captureId), publicPath(ws.home));
if (
  review.manifestSha256 !== first.manifestSha256 ||
  review.manifest.attempt.runId !== id ||
  review.manifest.attempt.retry !== 0 ||
  review.manifest.origin.checkout !== origin.checkout ||
  review.manifest.origin.providerRun !== origin.providerRun ||
  review.manifest.origin.workflowAttempt !== origin.workflowAttempt
)
  throw new Error('Attempt identity mismatch');
await appendFile(
  process.env.GITHUB_STEP_SUMMARY,
  '\nLocal signature checked for attempt 0. Producer key fingerprint `' +
    review.fingerprint +
    '`.\n' +
    'Evidence remains on this runner. No transfer or independent restore is claimed.\n',
);
