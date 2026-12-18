// Verify the paired workflow, the frozen registry union and per-lock capacity.
import { productPlan } from './m183-product-plan.mts';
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
assert.equal(
  job.if.trim().replace(/\s+/g, ' '),
  [
    "github.run_attempt == '1' && inputs.approve && inputs.revision == github.sha",
    "(((inputs.tier == 'live' && inputs.live) || ((inputs.tier == 'build' || inputs.tier == 'journey' || inputs.tier == 'screen' || inputs.tier == 'verify' || inputs.tier == 'styles') && !inputs.live)) && inputs.delivery == 'off' && inputs.scene == 'start' || (inputs.tier == 'review' && !inputs.live && (inputs.delivery == 'off' || inputs.delivery == 'PUBLIC-SYNTHETIC-UI' || inputs.delivery == 'PUBLIC-OWNER-PREVIEW')))",
    "github.ref == 'refs/heads/main'",
    "github.repository == 'toshifdotdev/freezeci'",
    "github.repository_id == '1494777878'",
    "github.repository_owner_id == '222249489'",
    'github.event.repository.private == false',
    'github.actor_id == github.repository_owner_id',
    "github.actor == 'toshifdotdev' && github.triggering_actor == github.actor",
  ].join(' && '),
);
assert.deepEqual(workflow.on.workflow_dispatch.inputs.tier.options, [
  'live',
  'styles',
  'verify',
  'build',
  'journey',
  'screen',
  'review',
]);
assert.equal(workflow.on.workflow_dispatch.inputs.ui_lock.required, true);
assert.equal(job.env.FREEZECI_UI_LOCK, '${{ inputs.ui_lock }}');
assert.equal(
  job.env.FREEZECI_M182_TIER,
  "${{ inputs.tier == 'build' && 'fast' || (inputs.tier == 'verify' || inputs.tier == 'screen') && 'browser' || inputs.tier }}",
);
const gates = (stage: string) =>
  job.steps.flatMap((s: { run?: string; if?: string }) =>
    s.run === 'bash ci/m182-run.sh ' + stage ? [s.if] : [],
  );
for (const stage of ['nested', 'suite'])
  assert.deepEqual(gates(stage), ["${{ inputs.live || inputs.tier == 'verify' }}"]);
assert.deepEqual(gates('browser'), [
  "${{ success() && (inputs.live || inputs.tier == 'verify' || inputs.tier == 'journey' || inputs.tier == 'screen') }}",
]);
assert.deepEqual(gates('coverage'), ["${{ success() && steps.suite.outcome == 'success' }}"]);
for (const step of job.steps) {
  if (step.run?.includes('docker.sh prepare') || step.run?.includes('m182-run.sh live'))
    assert.equal(step.if, "${{ inputs.live && inputs.tier == 'live' }}");
}
assert.equal(workflow.on.workflow_dispatch.inputs.approve.default, false);
assert.equal(workflow.on.workflow_dispatch.inputs.live.default, false);
assert.deepEqual(
  job.steps.flatMap((step: { uses?: string }) => (step.uses ? [step.uses] : [])),
  [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
    'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  ],
);
assert.equal(job.steps[0].with['persist-credentials'], false);
assert.equal(job.steps[2].with['package-manager-cache'], false);
const steps = job.steps;
const installedIndex = steps.findIndex(
  (step: { run?: string }) => step.run === 'bash ci/m182-run.sh live',
);
assert(installedIndex > 0);
const liveSteps = steps.slice(installedIndex, installedIndex + 3);
assert.deepEqual(
  liveSteps.map((step: { run: string }) => step.run),
  ['bash ci/m182-run.sh live', 'bash ci/m182-docker.sh between', 'bash ci/m182-run.sh live-native'],
);
assert.deepEqual(
  liveSteps.map((step: Record<string, unknown>) => step['timeout-minutes']),
  [12, 1, 8],
);
for (const step of liveSteps) assert.equal(step.if, "${{ inputs.live && inputs.tier == 'live' }}");
assert.equal(liveSteps[0].env.FREEZECI_M182_LIVE, 'true');
assert.equal(liveSteps[2].env.FREEZECI_M182_LIVE, 'true');
const gate = steps.find((s: { id?: string }) => s.id === 'gate');
assert.equal(
  gate.if,
  "${{ success() && inputs.tier == 'review' && (inputs.delivery == 'off' || inputs.delivery == 'PUBLIC-SYNTHETIC-UI' || inputs.delivery == 'PUBLIC-OWNER-PREVIEW') && steps.seal.outcome == 'success' }}",
);
assert.match(gate.run, /metadata inventory '\/actions\/artifacts\?per_page=1'/);
const send = steps.find((s: { id?: string }) => s.id === 'send');
assert.equal(
  steps.filter((s: { uses?: string }) => s.uses?.startsWith('actions/upload-artifact@')).length,
  1,
);
assert.equal(workflow.on.workflow_dispatch.inputs.delivery.default, 'off');
assert.equal(workflow.on.workflow_dispatch.inputs.scene.default, 'start');
assert.equal(workflow.on.workflow_dispatch.inputs.scene.type, 'string');
assert.deepEqual(workflow.on.workflow_dispatch.inputs.delivery.options, [
  'off',
  'PUBLIC-SYNTHETIC-UI',
  'PUBLIC-OWNER-PREVIEW',
]);
assert(source.includes('PUBLIC-OWNER-PREVIEW) test "$SCENE" = "owner-$ARCHIVE_DIGEST"'));
assert(source.includes('PUBLIC-OWNER-PREVIEW) [[ "$SCENE" =~ ^owner-[a-f0-9]{64}$ ]]'));
for (const scene of [
  'start',
  'review-0000001',
  'review-1111113',
  'review-1111111/',
  'tools-0000000',
  'discover-22222222',
  'tools-10111111',
  'discover-0000010',
  'tools-22222223',
  'REVIEW-0000000',
])
  assert.throws(() => productPlan(scene));
for (const scene of ['review-0000000', 'review-1122112', 'discover-0000000', 'discover-1221221'])
  assert.equal(productPlan(scene).length, 56);
for (const scene of ['tools-00000000', 'tools-21221212'])
  assert.equal(productPlan(scene).length, 64);
assert.equal(
  send.if,
  "${{ success() && inputs.tier == 'review' && (inputs.delivery == 'PUBLIC-SYNTHETIC-UI' || inputs.delivery == 'PUBLIC-OWNER-PREVIEW') && steps.gate.outcome == 'success' }}",
);
assert.deepEqual(send.with, {
  path: '${{ runner.temp }}/m183-${{ github.run_id }}-1/synthetic-ui.zip',
  archive: false,
  'if-no-files-found': 'error',
  'include-hidden-files': false,
  'retention-days': 1,
  overwrite: false,
});
assert(steps.slice(-7, -4).every((step: { if: string }) => step.if.includes('always()')));
assert.equal(steps.at(-1).if, "${{ always() && inputs.tier == 'review' }}");
assert.doesNotMatch(source, /download-artifact|actions\/cache|secrets\.|id-token/);

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
for (const [side, path] of [
  ['core', 'pnpm-lock.yaml'],
  ['ui', 'frontend/pnpm-lock.yaml'],
] as const) {
  const bytes = readFileSync(path).length;
  const level = [135000, 142500, 147000].filter((at) => bytes >= at).length;
  console.log('M183 capacity', side, bytes, 150000 - bytes, level);
  assert(bytes > 0 && bytes <= 150000);
}
const lock = '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5';
assert.equal(
  env.FREEZECI_UI_LOCK,
  'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d',
);
const intake = qualify(lock, ({ keys, installed, licenses, notices }) => {
  const index = hash(keys.join('\n'));
  assert.equal(keys.length, 482);
  assert.equal(index, '1d8c98d27d4ec430fe78d127b740be47f119288b12af980f007eb00f864f26c3');
  const gaps = keys.flatMap((key, i) => (installed.has(key) && !licenses.has(key) ? [i] : []));
  assert.equal(gaps.length, installed.size - licenses.size);
  assert(gaps.length <= 24);
  const counts = [installed.size, licenses.size, notices.size];
  const observation = JSON.stringify(['v1', lock, index, counts, gaps]);
  console.log('M183 index', index);
  console.log('M183 gaps', ...gaps);
  console.log('M183 observation', hash(observation));
  assert.deepEqual(counts, [378, 366, 4]);
});
assert.equal(intake, 'c563cf9daf051a858bbfd2858a9b2a17860eaec7c145e3753a46b2c4c204977f');
