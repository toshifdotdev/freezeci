import { initialize, captureSample, library, type SampleOptions } from '@freezeci/local';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { childResult } from '../../packages/storage-local/dist/capture/host.js';

const approve = async () => true;
let phase = 'init';
function check(actual: unknown): asserts actual {
  if (!actual) {
    console.log('M13 control mismatch', phase);
    throw Error('outcome-control');
  }
}
export async function outcomes(root: string, revision: string) {
  const config: SampleOptions = {
    revision,
    project: 'checkout',
    home: join(root, 'quota'),
    retries: 0,
    mode: 'ci',
    enabled: true,
    provider: 'disposable',
    shard: 'quota',
  };
  await initialize(config, approve);
  const api = library(config);
  try {
    phase = 'limits';
    const plan = await api.plan({
      action: 'limits',
      limits: { capacity: 1024, minimumFree: 536870912, days: 7 },
    });
    await api.execute(plan, approve);
    phase = 'baseline';
    const off = await captureSample({ ...config, enabled: false }, approve);
    phase = 'quota';
    const on = await captureSample(config, approve);
    for (const observation of [off, on]) {
      console.log(
        'M13 control child',
        observation.child.kind,
        observation.child.kind === 'exit' ? observation.child.code : -1,
        observation.attempts
          .map((a) => [a.capture, a.status, a.cleanup, a.disposal].join('/'))
          .join(','),
      );
      check(observation.child.kind === 'exit' && observation.child.code === 1);
      check(
        observation.attempts.length === 1 &&
          observation.attempts[0]?.status === 'failed' &&
          observation.attempts[0].disposal === 'verified' &&
          observation.attempts[0].cleanup === 'succeeded',
      );
    }
    check(on.attempts[0]?.capture === 'quota' && !on.attempts[0].record);
    phase = 'accounting';
    check(
      (await api.check()).healthy && !(await api.list()).length && !(await api.usage()).reserved,
    );
    phase = 'custody';
    const locked = await captureSample(
      { ...config, retries: 1, provider: 'secret-service' },
      approve,
    );
    console.log(
      'M13 control refusal',
      locked.child.kind,
      locked.attempts.map((a) => [a.status, a.capture].join('/')).join(','),
    );
    check(
      locked.child.kind === 'exit' &&
        locked.child.code === 0 &&
        locked.attempts[0]?.status === 'failed' &&
        locked.attempts[1]?.status === 'passed',
    );
    check(
      locked.attempts.every(
        (a) => a.capture === 'denied' && a.disposal === 'verified' && !a.record,
      ),
    );
    console.log(
      'M13 outcome zero-retry exit 1 and green-retry exit 0 retained with quota and provider refusal',
    );
  } catch (err) {
    console.log('M13 control failure', phase);
    throw err;
  } finally {
    api.close();
  }
  const child = spawn(process.execPath, ['-e', "process.kill(process.pid,'SIGTERM')"], {
    stdio: 'ignore',
  });
  const [code, signal] = await once(child, 'close');
  check(childResult(code, signal).kind === 'signal' && signal === 'SIGTERM');
  console.log('M13 observed real subprocess termination');
}
