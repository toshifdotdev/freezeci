import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { BASE, POSTGRES } from '@freezeci/contracts';

it('keeps CI opt-in, read-only, pinned and local', () => {
  const text = readFileSync('ci/m0.github-actions.yml.example', 'utf8');
  const template = parse(text);
  expect(Object.keys(template.on)).toEqual(['workflow_dispatch']);
  expect(template.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(template.permissions).toEqual({ contents: 'read' });
  const job = template.jobs['checkout-proof'];
  expect(job.if).toContain('github.ref_protected');
  expect(job.if).toContain('FREEZECI_APPROVED_REPOSITORY');
  for (const step of job.steps)
    if (step.uses) expect(step.uses).toMatch(/^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
  expect(text).not.toMatch(/upload-artifact|pull_request_target|secrets\.|id-token:/);
  expect(text).toContain(BASE);
  expect(text).toContain(POSTGRES);
  expect(job.steps.at(-1)['continue-on-error']).toBe(true);
});
