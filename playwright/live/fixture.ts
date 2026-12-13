import { test as base, type TestInfo } from '@playwright/test';
import { send } from './rpc.js';
function keyOf(i: TestInfo) {
  return {
    testId: i.testId,
    retry: i.retry,
    worker: i.workerIndex,
    repeat: i.repeatEachIndex,
    project: i.project.name,
    selector: i.title,
  };
}
export function cleanupBoundary(i: TestInfo, handle: string) {
  let done: Promise<string> | undefined;
  const key = keyOf(i);
  const started = performance.now();
  return (manual = false) =>
    (done ??= send({
      kind: 'before',
      key,
      handle,
      manual,
      status: i.status ?? 'unknown',
      expected: i.expectedStatus,
      remaining: Math.max(0, Math.floor(i.timeout - (performance.now() - started))),
    }));
}
type Sample = { submit: () => Promise<string>; beforeCleanup: () => Promise<string> };
export const test = base.extend<{ sample: Sample }>({
  sample: [
    async ({ browser }, use, i) => {
      const key = keyOf(i);
      const handle = await send({ kind: 'begin', key, browser: browser.version() });
      const cleanup = cleanupBoundary(i, handle);
      try {
        await use({
          submit: () => send({ kind: 'submit', key, handle }),
          beforeCleanup: () => cleanup(true),
        });
      } finally {
        await cleanup();
      }
    },
    { timeout: 150000 },
  ],
});
