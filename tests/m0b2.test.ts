import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { decodeFields, encodeFields, TransferError } from '../scripts/m0b-bundle.ts';

it('limits the only upload to approved cancellation after successful same-revision controls', () => {
  const source = readFileSync('.github/workflows/m0b2.yml', 'utf8');
  const workflow = parse(source);
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  expect(workflow.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(workflow.on.workflow_dispatch.inputs.mode.default).toBe('controls');
  expect(workflow.permissions).toEqual({ actions: 'read', contents: 'read' });
  expect(workflow.concurrency).toEqual({ group: 'm0-public-proof', 'cancel-in-progress': false });
  expect(Object.keys(workflow.jobs)).toEqual(['producer']);
  const job = workflow.jobs.producer;
  expect(job.environment).toBe('m0b-producer');
  expect(job['runs-on']).toBe('ubuntu-24.04');
  const base = parse(readFileSync('.github/workflows/m0b.yml', 'utf8')).jobs.producer;
  expect(job.if).toEqual(base.if);
  expect(source).not.toMatch(
    /pull_request|secrets\.|actions\/cache|continue-on-error|download-artifact|docker push/,
  );
  expect(source).toContain('.head_sha==env.GITHUB_SHA');
  expect(source).toContain('.conclusion=="success"');
  const actions = job.steps.filter((s: { uses?: string }) => s.uses);
  expect(actions.map((s: { uses: string }) => s.uses)).toEqual(
    base.steps.filter((s: { uses?: string }) => s.uses).map((s: { uses: string }) => s.uses),
  );
  expect(actions[0].with['persist-credentials']).toBe(false);
  expect(actions[1].with['package-manager-cache']).toBe(false);
  expect(actions[2].if).toBe("inputs.mode == 'cancel-after-upload'");
  expect(actions[2].with).toEqual({
    path: '${{ runner.temp }}/outgoing/${{ steps.proof.outputs.capture }}.age',
    archive: false,
    overwrite: false,
    'retention-days': 1,
    'if-no-files-found': 'error',
  });
  expect(job.steps.at(-1).if).toBe('always()');
});
it('classifies signature length errors and leaves encoder inputs intact', () => {
  const parts = [1, 64, 1, 1, 1].map((n) => Buffer.alloc(n, 17));
  const frame = encodeFields(parts);
  frame.writeUInt32BE(63, 20);
  expect(() => decodeFields(frame)).toThrow(new TransferError('signature-length'));
  expect(parts[1]).toEqual(Buffer.alloc(64, 17));
});
