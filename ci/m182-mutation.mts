// Test-only, single-site Vite transformations. Do not edit production bytes,
// the companion digest or any installed-consumer input to measure mutation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_SHA === process.env.FREEZECI_APPROVED_SHA,
);
const sessions = 'apps/local-api/src/sessions.ts';
const cases = [
  [sessions, 't.seen.has(m.request)', 'false', 'sessions', 'Q3 consumes a code once'],
  [sessions, 't.nonces.delete(m.nonce);', 'void 0;', 'sessions', 'Q3 checks each signed component'],
  [
    sessions,
    'valid(t) && t.epoch === epoch',
    'valid(t)',
    'sessions',
    'Q4 fails closed on suspension',
  ],
  [
    'frontend/apps/local-ui/src/events.ts',
    'frame.operation !== operation',
    'false',
    'events',
    'Q7 rejects unexpected stream',
  ],
  [
    'packages/local/src/dashboard/operations.ts',
    'binding(request) !== binding(p.record.request)',
    'false',
    'dashboard',
    'Q5 holds browser requests',
  ],
  [
    'apps/local-api/src/routes.ts',
    'res.shouldKeepAlive = false;',
    "res.shouldKeepAlive = false; res.setHeader('X-Error',String(error));",
    'workflow',
    'Q2 never copies private exception',
  ],
  [
    'packages/storage-local/src/developer/plans.ts',
    '!authenticated(s.ring.ledger.pub, proof(digest), seal)',
    'false',
    'storage',
    'Q4 authenticates a plan',
  ],
  [
    'packages/storage-local/src/developer/records.ts',
    'Date.now() < p.created || Date.now() >= p.expires',
    'false',
    'storage',
    'Q4 authenticates a plan',
  ],
  [
    'packages/storage-local/src/developer/plans.ts',
    '} else if (prev) {',
    '} else if (false) {',
    'storage',
    'Q5 revalidates approval',
  ],
  [
    'packages/storage-local/src/developer/dispatch.ts',
    'canonical(last.result) !== canonical(answer)',
    'false',
    'dispatch',
    'Q6 rejects contradictory',
  ],
] as const;
const witnesses = [
  'replay',
  'nonce',
  'epoch',
  'frame',
  'binding',
  'redaction',
  'signature',
  'clock',
  'replay-plan',
  'terminal',
] as const;
assert.equal(witnesses.length, cases.length);
let killed = 0;
for (const [i, [path, before, after, suite, needle]] of cases.entries()) {
  const original = readFileSync(path, 'utf8');
  assert.equal(original.split(before).length, 2);
  const source = resolve(path);
  const output = resolve('.m18/mutant-' + i + '.json');
  const config = resolve('.m18/mutant-' + i + '.mts');
  const witness = resolve('.m18/mutant-' + i + '.seen');
  const target = resolve('tests/m182/' + suite + '.test.ts');
  const spec = JSON.stringify({ source, before, after, witness });
  writeFileSync(
    config,
    "import {writeFileSync} from 'node:fs';\n" +
      'const {source,before,after,witness}=' +
      spec +
      ';\n' +
      "export default {plugins:[{name:'reviewed-single-mutation',enforce:'pre',transform(code,id){" +
      "if(id!==source)return null;if(code.split(before).length!==2)throw Error('wrong site');" +
      "writeFileSync(witness,'1',{flag:'wx'});return code.replace(before,after)}}]};",
    { flag: 'wx', mode: 0o600 },
  );
  let disposition = 'unrelated';
  let stage = 'worker';
  try {
    const run = spawnSync(
      resolve('node_modules/.bin/vitest'),
      [
        'run',
        target,
        '--config',
        config,
        '-t',
        '^' + needle,
        '--maxWorkers=1',
        '--no-file-parallelism',
        '--reporter=json',
        '--outputFile=' + output,
      ],
      { stdio: 'pipe', timeout: 30000, maxBuffer: 1048576 },
    );
    assert(!run.error && !run.signal);
    stage = 'transform';
    assert.equal(readFileSync(witness, 'utf8'), '1');
    stage = 'report';
    const stat = lstatSync(output);
    assert(stat.isFile() && stat.nlink === 1 && stat.size < 1048576);
    const data = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(data.testResults.length, 1);
    const file = data.testResults[0];
    assert.equal(file.name, target);
    stage = 'selection';
    const selected = file.assertionResults.filter(
      (v: { status: string }) => v.status === 'failed' || v.status === 'passed',
    );
    assert.equal(selected.length, 1);
    const result = selected[0];
    assert(result.title.startsWith(needle));
    stage = 'assertion';
    if (run.status === 0 && result.status === 'passed') disposition = 'survived';
    if (
      run.status === 1 &&
      result.status === 'failed' &&
      data.numFailedTests === 1 &&
      data.numPassedTests === 0 &&
      result.failureMessages.length === 1 &&
      result.failureMessages[0].split('\n', 1)[0].includes('m182-' + witnesses[i] + '-denial') &&
      /AssertionError:|expected .+ to (?:be|throw|deeply equal)/i.test(result.failureMessages[0]) &&
      result.failureMessages[0].includes('tests/m182/' + suite + '.test.ts')
    ) {
      disposition = 'killed';
      killed++;
    }
  } catch {
    disposition = 'unrelated';
  } finally {
    for (const name of [output, config, witness]) rmSync(name, { force: true });
    assert.equal(readFileSync(path, 'utf8'), original);
  }
  console.log('M182 mutant', i, disposition);
  if (disposition === 'unrelated') console.log('M182 mutation-stage', i, stage);
}
console.log('M182 mutation killed', killed, 'total', cases.length);
assert.equal(killed, cases.length);
