import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { FileNames, POSTGRES } from '@freezeci/contracts';
import { keyFingerprint } from '@freezeci/engine';
import { encodeFields, decodeFields, wireLimit } from '../scripts/m0b-bundle.ts';
import { pins } from '../scripts/m0b-keys.ts';

it('round-trips five exact binary fields under fixed local names', () => {
  const data = [
    Buffer.from('{ }\n'),
    Buffer.alloc(64, 42),
    Buffer.from([0, 1, 2]),
    Buffer.from('image'),
    Buffer.from('trace'),
  ];
  const record = encodeFields(data);
  const entries = decodeFields(record);
  expect(entries.map((e) => e.name)).toEqual([
    'manifest.json',
    'manifest.sig',
    FileNames.database,
    FileNames.image,
    FileNames.trace,
  ]);
  expect(entries.map((e) => e.bytes)).toEqual(data);
  expect(wireLimit).toBe(100_000_000);
});

it('binds the external signing key fingerprint and a single age recipient', () => {
  const key = createPublicKey({
    key: Buffer.from(pins.signingPublic, 'base64'),
    type: 'spki',
    format: 'der',
  });
  expect(key.asymmetricKeyType).toBe('ed25519');
  expect(keyFingerprint(key)).toBe(pins.fingerprint);
  expect(pins.recipient).toMatch(/^age1[a-z0-9]{58}$/);
});

it('keeps a single gated, serialized transfer outside M0-A', () => {
  const source = readFileSync('.github/workflows/m0b.yml', 'utf8');
  const wf = parse(source);
  expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
  expect(wf.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(wf.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(wf.jobs)).toEqual(['producer', 'receiver']);
  expect(wf.jobs.receiver.needs).toBe('producer');
  expect(wf.concurrency['cancel-in-progress']).toBe(false);
  for (const role of ['producer', 'receiver']) {
    const job = wf.jobs[role];
    expect(job.environment).toBe('m0b-' + role);
    expect(job['runs-on']).toBe('ubuntu-24.04');
    for (const guard of [
      "github.run_attempt == '1'",
      'inputs.approve',
      'inputs.revision == github.sha',
      "github.ref == 'refs/heads/main'",
      "github.repository_id == '1494777878'",
      "github.repository_owner_id == '222249489'",
      'github.event.repository.private == false',
      'github.actor_id == github.repository_owner_id',
      'github.triggering_actor == github.actor',
    ])
      expect(job.if).toContain(guard);
    expect(job.steps[0].with['persist-credentials']).toBe(false);
    expect(job.steps[1].with['package-manager-cache']).toBe(false);
    for (const s of job.steps) {
      if (s.uses)
        expect(s.uses).toMatch(
          /^actions\/(checkout|setup-node|upload-artifact|download-artifact)@[a-f0-9]{40}$/,
        );
      expect(s['continue-on-error']).toBeUndefined();
    }
    const steps = JSON.stringify(job.steps);
    expect(steps).toContain(POSTGRES);
    expect(steps.match(/secrets\.\w+/g)).toEqual([
      'secrets.FREEZECI_M0B_' + (role === 'producer' ? 'SIGNING' : 'AGE') + '_PRIVATE_KEY',
    ]);
    expect(job.steps.at(-1).if).toBe('always()');
  }
  expect(source.match(/uses: actions\/upload-artifact@/g)).toHaveLength(1);
  const upload = wf.jobs.producer.steps.find((s: { id?: string }) => s.id === 'upload');
  expect(upload.with).toEqual({
    path: '${{ runner.temp }}/outgoing/${{ fromJSON(steps.seal.outputs.receipt).capture }}.age',
    archive: false,
    overwrite: false,
    'retention-days': 1,
    'if-no-files-found': 'error',
  });
  const receiver = wf.jobs.receiver.steps;
  expect(receiver[0].with['sparse-checkout']).toContain('!/examples/checkout/src/');
  expect(JSON.stringify(receiver)).not.toMatch(
    /playwright|docker build |docker pull .*node@|prepare --approve/,
  );
  const download = receiver.find((s: { uses?: string }) => s.uses?.includes('download-artifact'));
  expect(download.with).toEqual({
    'artifact-ids': '${{ needs.producer.outputs.artifact_id }}',
    'skip-decompress': true,
    'merge-multiple': true,
    'digest-mismatch': 'error',
    path: '${{ runner.temp }}/incoming',
  });
  expect(source).not.toMatch(
    /actions\/cache|id-token:|docker push|pull_request|secrets\.GITHUB_TOKEN/,
  );
});
