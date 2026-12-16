// Prove the original inventory before considering any disposable alternatives.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { qualify } from '../scripts/m18/intake.ts';
import { pairedWorkflow } from './paired-workflow.mts';

const env = process.env;
const ref = 'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main';
assert.equal(env.GITHUB_WORKFLOW_REF, ref);
assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
assert.equal(env.GITHUB_SHA, env.FREEZECI_APPROVED_SHA);
assert(pairedWorkflow(ref));
assert(pairedWorkflow(ref.replace('8-3', '8-2')));
for (const other of [undefined, ref + 'x', ref.replace('main', 'topic'), ref.replace('8-3', '8')])
  assert(!pairedWorkflow(other));

const source = readFileSync('.github/workflows/m1-8-3.yml', 'utf8');
const workflow = parse(source, { maxAliasCount: 0 });
assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
assert.deepEqual(workflow.permissions, { contents: 'read' });
assert.deepEqual(Object.keys(workflow.jobs), ['check']);
const job = workflow.jobs.check;
assert.equal(job['runs-on'], 'ubuntu-24.04');
assert.equal(job['timeout-minutes'], 60);
assert.deepEqual(workflow.concurrency, { group: 'm18-qualification', 'cancel-in-progress': false });
assert(
  job.if.includes("github.run_attempt == '1' && inputs.approve && inputs.revision == github.sha"),
);
assert(job.if.includes('github.actor_id == github.repository_owner_id'));
assert(job.if.includes("github.ref == 'refs/heads/main'"));
assert(job.if.includes("inputs.tier == 'locks' && !inputs.live"));
assert(job.if.includes("inputs.tier == 'project' && !inputs.live"));
const compare = job.steps.filter((s: { run?: string }) => s.run === 'bash ci/m183-locks.sh');
assert(job.if.includes("inputs.tier == 'split' && inputs.live"));
assert.equal(compare.length, 2);
const splitOnly = "${{ inputs.tier == 'split' && inputs.live }}";
assert.equal(compare[1].if, splitOnly);
assert.equal(compare[1].env.FREEZECI_M182_TIER, 'split');
assert.equal(job.env.FREEZECI_M183_SPLIT, "${{ inputs.tier == 'split' }}");
assert.equal(job.env.FREEZECI_M182_TIER, "${{ inputs.tier == 'split' && 'live' || inputs.tier }}");
for (const stage of ['split', 'rollback']) {
  const steps = job.steps.filter((s: { run?: string }) => s.run === 'bash ci/m182-run.sh ' + stage);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].if, splitOnly);
}
assert.equal(
  compare[0].if,
  "${{ (inputs.tier == 'locks' || inputs.tier == 'project' || inputs.tier == 'cohort') && !inputs.live }}",
);
for (const step of job.steps) {
  if (step.run?.includes('docker.sh prepare') || step.run?.includes('m182-run.sh live'))
    assert.equal(
      step.if,
      "${{ inputs.live && (inputs.tier == 'live' || inputs.tier == 'split') }}",
    );
}
assert.equal(workflow.on.workflow_dispatch.inputs.approve.default, false);
assert.equal(workflow.on.workflow_dispatch.inputs.live.default, false);
assert.deepEqual(
  job.steps.flatMap((step: { uses?: string }) => (step.uses ? [step.uses] : [])),
  [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  ],
);
assert.equal(job.steps[0].with['persist-credentials'], false);
assert.equal(job.steps[2].with['package-manager-cache'], false);
assert(job.steps.slice(-3).every((step: { if: string }) => step.if.includes('always()')));
assert.doesNotMatch(source, /upload-artifact|download-artifact|actions\/cache|secrets\.|id-token/);

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const lock = 'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4';
const intake = qualify(lock, ({ keys, installed, licenses, notices }) => {
  const index = hash(keys.join('\n'));
  assert.equal(keys.length, 458);
  assert.equal(index, '179ba18eecc48357c21ed04c32796c656a6afaf7800e0fd06beaca6559ee6a85');
  const gaps = keys.flatMap((key, i) => (installed.has(key) && !licenses.has(key) ? [i] : []));
  assert.equal(gaps.length, installed.size - licenses.size);
  assert(gaps.length <= 24);
  const counts = [installed.size, licenses.size, notices.size];
  const observation = JSON.stringify(['v1', lock, index, counts, gaps]);
  console.log('M183 index', index);
  console.log('M183 gaps', ...gaps);
  console.log('M183 observation', hash(observation));
  assert.deepEqual(counts, [354, 342, 4]);
});
assert.equal(intake, '14bff8469736cb33d3ad6dd85060c963dc86954515464d6ae26d65faa2ca5671');
