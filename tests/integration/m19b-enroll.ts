// CI-only one-shot enrollment. No command, SDK API, arbitrary path or production key import.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { openLocal } from '@freezeci/sdk';
import { access } from '../../packages/storage-local/dist/developer/plans.js';
import { locked } from '../../packages/storage-local/dist/database.js';
import { pair, sha } from '../../packages/storage-local/dist/keys.js';
import { append } from '../../packages/storage-local/dist/ledger.js';
import { directory } from '../../packages/storage-local/dist/exchange/journal.js';
import { update } from '../../packages/storage-local/dist/catalog.js';
import { sync } from '../../packages/storage-local/dist/files.js';

async function enroll() {
  const e = process.env,
    root = e.XDG_DATA_HOME!;
  assert(e.GITHUB_JOB === 'receive' || e.GITHUB_JOB === 'rehearse');
  assert(
    e.RUNNER_ENVIRONMENT === 'github-hosted' &&
      e.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      e.GITHUB_REPOSITORY_ID === '1494777878' &&
      e.GITHUB_ACTOR_ID === '222249489' &&
      e.GITHUB_TRIGGERING_ACTOR === 'toshifdotdev' &&
      e.GITHUB_RUN_ATTEMPT === '1',
  );
  assert(
    e.GITHUB_WORKFLOW_REF === 'toshifdotdev/freezeci/.github/workflows/m1-9b.yml@refs/heads/main' &&
      e.GITHUB_SHA === e.FREEZECI_APPROVED_SHA &&
      e.GITHUB_WORKFLOW_SHA === e.GITHUB_SHA,
  );
  assert(
    !e.M19B_KEY && /^\/tmp\/fz19b\.[a-zA-Z0-9]{8}\/keys$/.test(root) && realpathSync(root) === root,
  );
  const stat = lstatSync(root);
  assert(stat.uid === process.getuid!() && (stat.mode & 0o777) === 0o700);
  const options = { home: root + '/vault', provider: 'secret-service' as const };
  assert(
    !lstatSync(options.home, { throwIfNoEntry: false }) &&
      !lstatSync(options.home + '.exchange', { throwIfNoEntry: false }),
  );
  const input = readFileSync(0);
  try {
    if (input.length !== 75 || !/^AGE-SECRET-KEY-1[A-Z0-9]{58}\n$/.test(input.toString()))
      throw Error();
    const result = spawnSync('/usr/bin/age-keygen', ['-y'], {
      input,
      timeout: 4000,
      maxBuffer: 256,
      env: { PATH: '/usr/bin:/bin' },
    });
    const recipient = result.stdout.toString().trim();
    if (
      result.status !== 0 ||
      !/^age1[a-z0-9]{58}$/.test(recipient) ||
      recipient !== e.PUBLIC_RECIPIENT
    )
      throw Error();
    if (sha(recipient) !== e.RECIPIENT_PIN) {
      process.exitCode = 42;
      return;
    }
    const client = openLocal(options);
    try {
      const init = await client.storage.initialize({
        confirm: async (v) => v.action === 'storage init',
      });
      if (!init.ok) throw Error();
      await locked(options.home, true, () =>
        access(options, true, async (s) => {
          if (
            s.ring.exchange ||
            s.state.captures.size ||
            s.state.trusted.size ||
            s.state.work.size ||
            s.state.directory
          )
            throw Error();
          mkdirSync(s.root + '.exchange', { mode: 0o700 });
          sync(root);
          s.ring.exchange = { identity: input.toString().trim(), recipient, exporter: pair() };
          append(s, { type: 'exchange', directory: directory(s.root) }, true);
          update(s.root, s.state);
        }),
      );
    } finally {
      client.close();
    }
  } finally {
    input.fill(0);
  }
}
try {
  await enroll();
} catch {
  process.exitCode = 1;
}
