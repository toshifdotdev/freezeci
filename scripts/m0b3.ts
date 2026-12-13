import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { Sha, type Origin } from '@freezeci/contracts';
import { keyFingerprint, runTrial, trialPath, type Workspace } from '@freezeci/engine';
import { checkedTrial } from './review-records.ts';

export function baselineFirst(pair: string) {
  assert(/^(0[1-9]|1[0-9]|20)$/.test(pair));
  return Number(pair) % 2 === 1;
}
export function pairPins(env: NodeJS.ProcessEnv) {
  const recipient = env.B3_RECIPIENT ?? '';
  const signingPublic = env.B3_SIGNING_PUBLIC ?? '';
  const fingerprint = Sha.parse(env.B3_FINGERPRINT);
  assert(/^age1[a-z0-9]{58}$/.test(recipient));
  const pub = createPublicKey({
    key: Buffer.from(signingPublic, 'base64'),
    format: 'der',
    type: 'spki',
  });
  assert(pub.asymmetricKeyType === 'ed25519' && keyFingerprint(pub) === fingerprint);
  return { recipient, signingPublic, fingerprint };
}
export async function measurePair(ws: Workspace, origin: Origin, pair: string) {
  const offFirst = baselineFirst(pair);
  const run = async (baseline: boolean) => {
    const result = await runTrial(ws, { approved: true, baseline, fault: 'none' });
    console.log(
      'M0B process ' +
        JSON.stringify({
          baseline,
          run: result.runId,
          ms: result.durationMs,
          exit: result.runExit,
          sourceRemoved: result.sourceRemoved,
        }),
    );
    const stored = JSON.parse(
      await readFile(join(trialPath(ws.home, result.runId), 'summary.json'), 'utf8'),
    );
    assert.deepEqual(result, stored);
    return checkedTrial(stored, origin, baseline);
  };
  const first = await run(offFirst);
  const second = await run(!offFirst);
  const [off, on] = offFirst ? [first, second] : [second, first];
  assert.notEqual(off.runId, on.runId);
  assert.notEqual(off.project, on.project);
  assert.equal(off.imageId, on.imageId);
  assert.equal(off.inputSha256, on.inputSha256);
  assert.equal(off.attempts[0].testId, on.attempts[0].testId);
  assert.equal(off.attempts[0].chromium, on.attempts[0].chromium);
  console.log(
    'M0B pair ' +
      JSON.stringify({
        pair,
        offFirst,
        offMs: off.durationMs,
        onMs: on.durationMs,
        deltaMs: on.durationMs - off.durationMs,
        offId: off.runId,
        onId: on.runId,
        buildInputs: on.inputSha256,
        chromium: on.attempts[0].chromium,
      }),
  );
  return on.runId;
}
