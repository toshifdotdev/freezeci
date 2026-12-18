import { approvedInventory } from '../../scripts/m18/intake.ts';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { problem } from '../../apps/local-api/src/routes.ts';

it('Q1 requires the reviewed lock, an explicit live tier, scoped offline execution and unconditional teardown', () => {
  const read = (path: string) => readFileSync(path, 'utf8');
  const file = read('.github/workflows/m1-8-2.yml');
  const wf = parse(file);
  const inputs = wf.on.workflow_dispatch.inputs;
  expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
  expect(Object.keys(wf.jobs)).toEqual(['check']);
  expect(wf.permissions).toEqual({ contents: 'read' });
  expect(wf.concurrency).toEqual({ group: 'm18-qualification', 'cancel-in-progress': false });
  expect(inputs.live.default).toBe(false);
  expect(inputs.approve.default).toBe(false);
  expect(inputs.tier.options).toEqual(['fast', 'browser', 'live']);
  for (const name of ['live', 'revision', 'lock', 'workflow_digest', 'approve', 'tier'])
    expect(inputs[name].required).toBe(true);
  const job = wf.jobs.check;
  expect(job['timeout-minutes']).toBe(60);
  expect(job['runs-on']).toBe('ubuntu-24.04');
  const guarded = job.if.trim().replace(/\s+/g, ' ');
  expect(guarded).toBe(
    [
      "github.run_attempt == '1'",
      'inputs.approve',
      'inputs.revision == github.sha',
      "(((inputs.tier == 'fast' || inputs.tier == 'browser') && !inputs.live) || (inputs.tier == 'live' && inputs.live))",
      "github.ref == 'refs/heads/main'",
      "github.repository == 'toshifdotdev/freezeci'",
      "github.repository_id == '1494777878'",
      "github.repository_owner_id == '222249489'",
      'github.event.repository.private == false',
      'github.actor_id == github.repository_owner_id',
      "github.actor == 'toshifdotdev'",
      'github.triggering_actor == github.actor',
    ].join(' && '),
  );
  type Step = { if?: string; run?: string; uses?: string; 'timeout-minutes': number };
  const steps: Step[] = job.steps;
  expect(steps.reduce((v, s) => v + s['timeout-minutes'], 0)).toBeLessThan(60);
  expect(steps.flatMap((step) => (step.uses ? [step.uses] : []))).toEqual([
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  ]);
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps[2].with['package-manager-cache']).toBe(false);
  const gates = steps.filter(
    (v) => v.run?.includes('m182-docker.sh prepare') || v.run?.includes('m182-run.sh live'),
  );
  expect(gates).toHaveLength(2);
  for (const step of gates) expect(step.if).toBe("${{ inputs.live && inputs.tier == 'live' }}");
  expect(steps.slice(-3).every((step) => step.if?.includes('always()'))).toBe(true);
  const runner = read('ci/m182-run.sh'),
    jobs = read('ci/m182.sh');
  const combined = file + runner + jobs + read('ci/m182-docker.sh') + read('ci/m182-clean.sh');
  expect(combined).not.toMatch(
    /upload-artifact|download-artifact|actions\/cache|secrets\.|id-token|git push|aws-actions|pnpm publish|m19b|m0b|git clean/,
  );
  expect(jobs).toContain('root=$(mktemp -d "$work/keys-XXXXXX") || return 1');
  expect(jobs).toContain(
    'HOME="$root/home" XDG_DATA_HOME="$root/data" XDG_RUNTIME_DIR="$root/run"',
  );
  expect(jobs.match(/m182:integration/g)).toHaveLength(1);
  expect(jobs.split('  live|live-native)')[0]).not.toContain('m182:integration');
  const native = 'check native keyring node ci/m182-coverage.mts --native';
  expect(jobs.split(native)).toHaveLength(2);
  expect(jobs.split('check live keyring pnpm m182:integration')).toHaveLength(2);
  expect(jobs.split('  live|live-native)')[0]).not.toContain(
    'check live keyring pnpm m182:integration',
  );
  const active = read('.github/workflows/m1-8-3.yml');
  const current = parse(active);
  const suite = current.jobs.check;
  const fields = current.on.workflow_dispatch.inputs;
  expect(active).not.toMatch(/download-artifact|actions\/cache|secrets\.|id-token/);
  expect(fields.delivery.default).toBe('off');
  expect(fields.tier.options).toEqual([
    'live',
    'styles',
    'verify',
    'build',
    'journey',
    'screen',
    'review',
  ]);
  expect(suite.if).toContain(
    "((inputs.tier == 'build' || inputs.tier == 'journey' || inputs.tier == 'screen' || inputs.tier == 'verify' || inputs.tier == 'styles') && !inputs.live)) && inputs.delivery == 'off' && inputs.scene == 'start'",
  );
  expect(active).toMatch(
    /build\|journey\|screen\|verify\|styles\|live\)\s+test "\$DELIVERY" = off\s+test "\$SCENE" = start/,
  );
  expect(suite.env.FREEZECI_M182_TIER).toBe(
    "${{ inputs.tier == 'build' && 'fast' || (inputs.tier == 'verify' || inputs.tier == 'screen') && 'browser' || inputs.tier }}",
  );
  expect(suite.steps.filter((s: Step) => s.uses?.includes('upload-artifact'))).toEqual([
    {
      name: 'Send the verified synthetic UI views',
      id: 'send',
      if: "${{ success() && inputs.tier == 'review' && (inputs.delivery == 'PUBLIC-SYNTHETIC-UI' || inputs.delivery == 'PUBLIC-OWNER-PREVIEW') && steps.gate.outcome == 'success' }}",
      'timeout-minutes': 2,
      uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
      with: {
        path: '${{ runner.temp }}/m183-${{ github.run_id }}-1/synthetic-ui.zip',
        archive: false,
        'if-no-files-found': 'error',
        'include-hidden-files': false,
        'retention-days': 1,
        overwrite: false,
      },
    },
  ]);
  expect(active).toContain('PUBLIC-OWNER-PREVIEW) test "$SCENE" = "owner-$ARCHIVE_DIGEST"');
  expect(active).toContain('PUBLIC-OWNER-PREVIEW) [[ "$SCENE" =~ ^owner-[a-f0-9]{64}$ ]]');
  expect(active).toContain(
    'PUBLIC-SYNTHETIC-UI) [[ "$SCENE" =~ ^((review|discover)-(0000000|[12]{7})|tools-(00000000|[12]{8}))$ ]]',
  );
  expect(suite.if).toContain("(inputs.tier == 'live' && inputs.live)");
  expect(suite.env.FREEZECI_UI_LOCK).toBe('${{ inputs.ui_lock }}');
  const stages = (suite.steps as Step[])
    .filter((s) => s.run?.startsWith('bash ci/m182-run.sh '))
    .map((s) => [s.run?.split(' ').at(-1), s.if]);
  expect(stages).toEqual([
    ['acquire', undefined],
    ['fast', "${{ inputs.tier == 'review' }}"],
    ['fast', "${{ inputs.tier != 'review' }}"],
    ['nested', "${{ inputs.live || inputs.tier == 'verify' }}"],
    ['styles', "${{ inputs.tier == 'styles' && !inputs.live }}"],
    ['suite', "${{ inputs.live || inputs.tier == 'verify' }}"],
    [
      'browser',
      "${{ success() && (inputs.live || inputs.tier == 'verify' || inputs.tier == 'journey' || inputs.tier == 'screen') }}",
    ],
    ['live', "${{ inputs.live && inputs.tier == 'live' }}"],
    ['live-native', "${{ inputs.live && inputs.tier == 'live' }}"],
    ['coverage', "${{ success() && steps.suite.outcome == 'success' }}"],
  ]);
  const splitGates = (suite.steps as Step[]).filter(
    (v) => v.run?.includes('m182-docker.sh prepare') || v.run?.includes('m182-run.sh live'),
  );
  expect(splitGates).toHaveLength(3);
  expect(runner).toContain('if [[ "$stage" = live || "$stage" = live-native ]]; then');
  expect(runner).toContain('live) limit=680 ;;');
  expect(runner).toContain('live-native) limit=420 ;;');
  expect(jobs).toContain(
    'if [[ "$1" = live-native || "$workflow" = .github/workflows/m1-8-2.yml ]]; then',
  );
  expect(active).toContain('age >= 0 && age <= 900');
  expect(active).toContain(
    'for stage in fast suite browser live live-native coverage styles nested review',
  );
  for (const step of splitGates)
    expect(step.if).toBe("${{ inputs.live && inputs.tier == 'live' }}");
  expect(runner).toContain('PrivateNetwork=yes');
  expect(runner).toContain('--no-new-privs');
  expect(runner).toContain('IPAddressDeny=any');
  expect(jobs).toContain(
    'pnpm --dir "$side" install --frozen-lockfile --ignore-scripts --strict-peer-dependencies',
  );
  const docker = read('ci/m182-docker.sh');
  for (const marker of [
    'compare base between',
    'check after-live resources',
    'check live-images compare base after',
    'check pre-pull compare before end',
    'check service-health docker info',
    'check final-resources resources',
    'check original-images compare original restored',
    'check backup-removed discard',
    'sha256sum -c --status',
    'docker image rm --no-prune "$ref"',
  ])
    expect(docker).toContain(marker);
  expect(docker).not.toMatch(
    /docker (?:system|image|volume|network|container) prune|docker image rm (?:-f|--force)/,
  );
  const release = docker.slice(docker.indexOf('release() {'), docker.indexOf('restore() {'));
  expect(release).toMatch(/new_id "\$id" \|\| return 1[\s\S]+docker image rm --no-prune "\$ref"/);
  expect(docker).toContain('new_id "$(cat "$work/$slot.state")"');
  const lock = readFileSync('pnpm-lock.yaml');
  expect(lock.length).toBe(107574);
  expect(file).toContain('c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4');
  const ui = readFileSync('frontend/pnpm-lock.yaml');
  expect(ui.length).toBe(111308);
  const uiHash = createHash('sha256').update(ui).digest('hex');
  expect(uiHash).toBe('a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d');
  expect(active).toContain(uiHash);
  expect(jobs).toContain(uiHash);
  const digest = createHash('sha256').update(lock).digest('hex');
  expect(digest).toBe('6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5');
  for (const source of [active, jobs]) expect(source).toContain(digest);
  const inventory = approvedInventory(digest);
  expect(inventory.keys).toHaveLength(482);
  expect(inventory.fingerprint).toBe(
    'c563cf9daf051a858bbfd2858a9b2a17860eaec7c145e3753a46b2c4c204977f',
  );
  expect(() => approvedInventory(uiHash)).toThrow(/Unapproved lock/);
  for (const path of ['capture/profile', 'restore/profiles'])
    expect(read('packages/storage-local/src/' + path + '.ts')).not.toContain('m1-8-2.yml');
});

it('Q2 never copies private exception details into a problem body or header', () => {
  const fields: Record<string, string> = {};
  let reply = '',
    status = 0;
  const response = {
    req: { method: 'POST' },
    setHeader(k: string, v: string) {
      fields[k] = v;
    },
    getHeader(k: string) {
      return fields[k];
    },
    writeHead(n: number, headers: Record<string, string>) {
      status = n;
      Object.assign(fields, headers);
    },
    end(bytes: Buffer) {
      reply = bytes.toString();
    },
  };
  problem(response as unknown as ServerResponse, new Error('SYNTHETIC_PRIVATE_CANARY'));
  expect(JSON.stringify(fields) + reply, 'm182-redaction-denial').not.toContain(
    'SYNTHETIC_PRIVATE_CANARY',
  );
  expect(status).toBe(503);
  expect(fields['Cache-Control']).toBe('no-store');
  expect(JSON.parse(reply)).toEqual({
    schema: 'freezeci.local-web.problem/1',
    requestId: fields['X-Request-ID'],
    reason: 'unavailable',
    retryable: false,
    next: 'stop',
  });
});
