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
  expect(jobs.split('  live)')[0]).not.toContain('m182:integration');
  const native = 'check native keyring node ci/m182-coverage.mts --native';
  expect(jobs.split(native)).toHaveLength(2);
  const candidate = 'check live keyring node ci/m183-split.mts live';
  expect(jobs.split(candidate)).toHaveLength(2);
  expect(jobs.split('  live)')[0]).not.toContain(candidate);
  expect(jobs.split('  live)\n')[1]?.split('\n    ;;')[0]).toBe(
    [
      '    test "$FREEZECI_M182_TIER" = live',
      '    test "$FREEZECI_M182_LIVE" = true',
      '    test -S /var/run/docker.sock',
      '    if [[ "${FREEZECI_M183_SPLIT:-false}" = true ]]; then',
      '      test "$workflow" = .github/workflows/m1-8-3.yml',
      '      ' + candidate,
      '    else',
      '      check live keyring pnpm m182:integration',
      '    fi',
      '    ' + native,
    ].join('\n'),
  );
  const split = parse(read('.github/workflows/m1-8-3.yml'));
  const suite = split.jobs.check;
  expect(suite.env.FREEZECI_M183_SPLIT).toBe("${{ inputs.tier == 'split' }}");
  expect(suite.if).toContain("(inputs.tier == 'split' && inputs.live)");
  const splitGates = (suite.steps as Step[]).filter(
    (v) => v.run?.includes('m182-docker.sh prepare') || v.run?.includes('m182-run.sh live'),
  );
  expect(splitGates).toHaveLength(2);
  for (const step of splitGates)
    expect(step.if).toBe("${{ inputs.live && (inputs.tier == 'live' || inputs.tier == 'split') }}");
  expect(runner).toContain('PrivateNetwork=yes');
  expect(runner).toContain('--no-new-privs');
  expect(runner).toContain('IPAddressDeny=any');
  expect(jobs).toContain(
    'pnpm install --frozen-lockfile --ignore-scripts --strict-peer-dependencies',
  );
  const docker = read('ci/m182-docker.sh');
  for (const marker of [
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
  expect(lock.length).toBe(147679);
  const digest = createHash('sha256').update(lock).digest('hex');
  for (const source of [file, jobs, read('ci/m182-audit.mts')]) expect(source).toContain(digest);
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
