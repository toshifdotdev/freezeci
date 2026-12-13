import type { Policy } from '@freezeci/contracts/v1';
import type { discoverProject } from '@freezeci/config';

export function diagnose(
  command: string,
  p: Awaited<ReturnType<typeof discoverProject>>,
  policy: Policy | null,
  dockerHint: boolean,
) {
  const checks: {
    name: string;
    state: 'pass' | 'failed' | 'unsupported' | 'blocked' | 'unverified';
    blocks: string;
    why: string;
    action: string;
  }[] = [];
  checks.push({
    name: 'Project',
    state: p.supported ? 'pass' : 'unsupported',
    blocks: p.supported ? 'none' : 'init',
    why: 'Need one named package, pg, @playwright/test and one PostgreSQL 17 and app pair.',
    action: p.supported
      ? 'Verify the disposable services independently.'
      : 'Check declarations and select one supported root.',
  });
  const matches =
    policy &&
    p.pair &&
    policy.project === p.project &&
    policy.data.service === p.pair.database &&
    policy.application.service === p.pair.application;
  checks.push({
    name: 'Configuration',
    state: !policy ? 'blocked' : matches ? 'pass' : 'failed',
    blocks: matches ? 'none' : 'enrollment',
    why: !policy
      ? 'No selected configuration.'
      : matches
        ? 'Aliases match static hints.'
        : 'Project or service bindings differ.',
    action: !policy
      ? 'Preview init --dry-run.'
      : matches
        ? 'Review config explain.'
        : 'Check --root and --config before proceeding.',
  });
  checks.push({
    name: 'Docker',
    state: dockerHint ? 'unverified' : 'blocked',
    blocks: 'live preparation',
    why: dockerHint
      ? 'Launcher found. Daemon and Compose untested.'
      : 'No launcher found in standard local bin directories.',
    action: 'Check local Docker and Compose separately. No pull or probe was attempted.',
  });
  checks.push({
    name: 'Profile and trust',
    state: 'unverified',
    blocks: 'capture and restore',
    why: 'Test identity, synthetic isolation, signer and images require independent verification.',
    action: 'Review the profile. Enrollment is unavailable in this version.',
  });
  const data = {
    command,
    root: p.root,
    project: p.project,
    workspace: p.workspace,
    playwright: p.playwright,
    postgresClient: p.pg,
    services: p.pair,
    configurationValid: !!policy,
    checks,
    enrollment: 'not-enrolled',
    captureReady: false,
    restoreAuthorized: false,
    preparation: 'preview-only',
  };
  return {
    exit: !p.supported || (policy && !matches) ? 2 : 0,
    data,
    human:
      command +
      ' · ' +
      p.root +
      ' · static only\n' +
      checks
        .map(
          (c) => c.name + ' [' + c.state + '] ' + c.why + ' ' + c.action + ' Blocks: ' + c.blocks,
        )
        .join('\n') +
      '\nNot enrolled. Capture and restore unavailable.',
  };
}
