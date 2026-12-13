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

it('limits costly CI to the owner, public repository and reviewed main revision', () => {
  const source = readFileSync('.github/workflows/m0.yml', 'utf8');
  const workflow = parse(source);
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  expect(workflow.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(workflow.on.workflow_dispatch.inputs.revision.required).toBe(true);
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(Object.keys(workflow.jobs)).toEqual(['handoff']);
  const job = workflow.jobs.handoff;
  expect(job['runs-on']).toBe('ubuntu-24.04');
  for (const guard of [
    'inputs.approve',
    'inputs.revision == github.sha',
    "github.ref == 'refs/heads/main'",
    "github.repository == 'toshifdotdev/freezeci'",
    "github.repository_id == '1494777878'",
    "github.repository_owner_id == '222249489'",
    'github.event.repository.private == false',
    'github.actor_id == github.repository_owner_id',
    "github.actor == 'toshifdotdev'",
    'github.triggering_actor == github.actor',
  ])
    expect(job.if).toContain(guard);
  for (const step of job.steps) {
    if (step.uses) expect(step.uses).toMatch(/^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
    expect(step['continue-on-error']).toBeUndefined();
  }
  expect(
    job.steps.find((step: { run?: string }) => step.run?.includes('pnpm check')).run,
  ).toContain('unset GITHUB_STEP_SUMMARY');
  expect(job.steps.at(-1).run).toContain('.origin.providerRun == env.GITHUB_RUN_ID');
  expect(job.steps.at(-1).run).toContain(
    '.origin.workflowAttempt == (env.GITHUB_RUN_ATTEMPT | tonumber)',
  );
  expect(job.steps[0].with['persist-credentials']).toBe(false);
  expect(job.steps[1].with['package-manager-cache']).toBe(false);
  expect(source).not.toMatch(
    /upload-artifact|pull_request|secrets\.|id-token:|actions\/cache|docker push/,
  );
  for (const term of [
    BASE,
    POSTGRES,
    'pnpm check',
    'pnpm test:integration',
    'scripts/faults.ts',
    '--pairs 20',
    'scripts/review-proof.ts',
  ])
    expect(source).toContain(term);
});
