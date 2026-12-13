import { readdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Id } from '@freezeci/contracts';
import { evidencePath, examine, publicPath, resolveOrigin, workspace } from '@freezeci/engine';
import { readBounded, json } from '../packages/engine/dist/files.js';

import { checkedTrial, checkSignedAttempt } from './review-records.ts';

const ws = workspace(process.cwd());
const origin = await resolveOrigin(ws.root);
if (origin.kind !== 'github-actions' || !process.env.GITHUB_STEP_SUMMARY)
  throw new Error('Approved workflow required');
const dirs = await readdir(join(ws.home, 'runs'));
if (dirs.length !== 1) throw new Error('Expected a clean single-run workspace');
const id = Id.parse(dirs[0]);
const record = checkedTrial(
  json(await readBounded(join(ws.home, 'runs', id, 'summary.json'), 65536)),
  origin,
  false,
);
const [first] = record.attempts;
if (record.runId !== id || !first.captureId) throw new Error('Failed attempt not finalized');
const { review } = await examine(evidencePath(ws.home, first.captureId), publicPath(ws.home));
checkSignedAttempt(record, review);
// Only public references and verification status belong in the job summary.
await appendFile(
  process.env.GITHUB_STEP_SUMMARY,
  '\nVerified complete attempt 0, its signature, three component digests and passed retry. Producer key fingerprint `' +
    review.fingerprint +
    '`.\n' +
    'Evidence remains on this runner. No transfer or independent restore is claimed.\n',
);
