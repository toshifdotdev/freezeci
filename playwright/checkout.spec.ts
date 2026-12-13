import { test, expect } from '@playwright/test';
import { Retry, markerFor } from '@freezeci/contracts';
import { finishAttempt, openTrial } from '@freezeci/engine';

let context: Awaited<ReturnType<typeof openTrial>>;
let startedAt: string;
test.beforeEach(async () => {
  startedAt = new Date().toISOString();
  context = await openTrial(process.env.FZ_HOME ?? '', process.env.FZ_RUN ?? '');
});

test.afterEach(async ({ browser }, info) => {
  if (!context) return;
  await finishAttempt(context.trial, context.dir, {
    retry: Retry.parse(info.retry),
    testId: info.testId,
    startedAt,
    chromium: browser.version(),
    outcome: info.status ?? 'interrupted',
  });
});

test('PR 184 • checkout confirms the order', async ({ page }, info) => {
  const { trial } = context;
  const marker = markerFor(trial.lease.runId, Retry.parse(info.retry));
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin === trial.origin) await route.continue();
    else await route.abort();
  });
  await page.goto(trial.origin + '/checkout/' + marker);
  await page.getByRole('button', { name: 'Place test order' }).click();
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/^(Payment pending|Order confirmed)$/);
  const expected =
    trial.fault === 'assert-both' && info.retry === 1 ? 'Payment pending' : 'Order confirmed';
  const actual = await heading.innerText();
  if (actual !== expected)
    info.annotations.push({ type: 'fixture-assertion', description: 'unexpected order status' });
  expect(actual).toBe(expected);
});
