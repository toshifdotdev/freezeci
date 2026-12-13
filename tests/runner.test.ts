import { join } from 'node:path';
import type * as Docker from '../packages/engine/dist/docker.js';
import type * as Process from '../packages/engine/dist/process.js';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { initKeys } from '../packages/engine/dist/authority.js';
import { runTrial, summary, workspace } from '../packages/engine/dist/runner.js';
import { FreezeError } from '../packages/engine/dist/errors.js';
import { removeOwned, start } from '../packages/engine/dist/docker.js';

vi.mock('../packages/engine/dist/docker.js', async (importOriginal) => {
  const original = await importOriginal<typeof Docker>();
  return {
    ...original,
    checkDaemon: async () => ({ docker: '29.5.3', compose: '5.1.4' }),
    inspectImage: async () => ({ id: 'sha256:' + '1'.repeat(64) }),
    start: vi.fn(),
    removeOwned: vi.fn(),
    verifyNetwork: async () => {},
  };
});
vi.mock('../packages/engine/dist/image.js', () => ({
  prepared: async () => ({
    build: { imageId: 'sha256:' + '1'.repeat(64), inputSha256: '2'.repeat(64) },
    archive: {},
  }),
  stagedImage: async () => Buffer.from('approved synthetic image'),
}));
vi.mock('../packages/engine/dist/postgres.js', () => ({
  checkTools: async () => {},
  initialize: async () => {},
  checkSchema: async () => {},
}));
vi.mock('../packages/engine/dist/bridge.js', () => ({
  verifyReady: async () => {},
  openBridge: async () => ({ origin: 'http://127.0.0.1:4000', close: async () => {} }),
}));
vi.mock('../packages/engine/dist/finalize.js', () => ({
  finalize: async () => {
    throw new Error('private finalization details');
  },
}));
vi.mock('../packages/engine/dist/process.js', async (importOriginal) => {
  const original = await importOriginal<typeof Process>();
  return {
    ...original,
    execute: vi.fn(async (...args: Parameters<typeof original.execute>) =>
      args[0] === process.execPath
        ? { code: 1, output: Buffer.alloc(0) }
        : original.execute(...args),
    ),
  };
});

let parent: string;
let home: string;
beforeAll(async () => {
  // Mock failures are not real job results.
  vi.stubEnv('GITHUB_STEP_SUMMARY', undefined);
  vi.stubEnv('GITHUB_ACTIONS', undefined);
  parent = await mkdtemp(join(tmpdir(), 'fz-start-'));
  home = join(parent, 'private');
  await initKeys(home);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
});

it('preserves an unknown Playwright result and the cleanup target when startup fails', async () => {
  vi.mocked(start).mockRejectedValueOnce(
    new FreezeError('ENV', 'Source unavailable', 'Check local Docker.'),
  );
  vi.mocked(removeOwned).mockRejectedValueOnce(new Error('private transport details'));
  const run = await runTrial(workspace(process.cwd(), home), {
    approved: true,
    baseline: false,
    fault: 'none',
  });
  expect(run).toMatchObject({
    testStatus: 'not-started',
    runExit: null,
    sourceRemoved: false,
    attempts: [],
  });
  expect(run.issues.join(' ')).toContain(run.project);
  expect(summary(run)).not.toContain('Playwright exit');
  expect(summary(run)).not.toContain('private transport');
  const receipt = JSON.parse(await readFile(join(home, 'runs', run.runId, 'summary.json'), 'utf8'));
  expect(receipt).toEqual(run);
});

it('keeps a failing test exit when evidence cannot be finalized', async () => {
  vi.mocked(start).mockResolvedValue('3'.repeat(64));
  vi.mocked(removeOwned).mockResolvedValue(undefined);
  const run = await runTrial(workspace(process.cwd(), home), {
    approved: true,
    baseline: false,
    fault: 'none',
  });
  expect(run).toMatchObject({
    testStatus: 'finished',
    runExit: 1,
    sourceRemoved: true,
    attempts: [],
  });
  expect(run.issues[0]).toContain('FZ-INT');
  expect(summary(run)).toContain('Playwright exit 1');
  expect(summary(run)).not.toContain('private finalization');
});
