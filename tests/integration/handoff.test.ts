import { join } from 'node:path';
import { expect, it } from 'vitest';
import { chromium } from '@playwright/test';
import { markerFor } from '@freezeci/contracts';
import { requireApproval, runTrial, view, workspace } from '@freezeci/engine';
import { independentCopies, verifyOutcome } from '../../scripts/rehearsal.ts';

it('executes the paired M0 rehearsal and destroys the source before two independent restores', async () => {
  requireApproval(process.env.FREEZECI_M0_APPROVE === '1');
  const ws = workspace(process.cwd());
  const baseline = await runTrial(ws, { approved: true, baseline: true, fault: 'none' });
  const control = verifyOutcome(baseline);
  expect(control.capture).toBe('disabled');
  const capture = await runTrial(ws, { approved: true, baseline: false, fault: 'none' });
  expect(capture.imageId).toBe(baseline.imageId);
  expect(capture.inputSha256).toBe(baseline.inputSha256);
  expect(capture.attempts[0]?.testId).toBe(control.testId);
  let opened = false;
  const pair = await independentCopies(
    ws,
    capture,
    join(ws.home, 'integration-receivers', capture.runId),
    async (result, target) => {
      if (opened || result.status !== 'verified' || !result.project) return;
      const bridge = await view(target, result.project, true);
      try {
        const browser = await chromium.launch({ headless: true, timeout: 150_000 });
        try {
          const page = await browser.newPage({
            viewport: { width: 320, height: 720 },
            serviceWorkers: 'block',
          });
          await page.route('**/*', (route) =>
            new URL(route.request().url()).origin === bridge.origin
              ? route.continue()
              : route.abort(),
          );
          const url = bridge.origin + '/checkout/' + markerFor(capture.runId, 0);
          expect((await page.request.get(url)).status()).toBe(403);
          // A failing navigation must not put the private launch URL in the test report.
          const status = await page
            .goto(bridge.launchUrl, { timeout: 90_000 })
            .then((r) => r?.status())
            .catch(() => null);
          expect(status).toBe(200);
          expect(page.url() === url).toBe(true);
          expect(await page.getByRole('heading', { level: 1 }).innerText()).toBe('Payment pending');
          expect(await page.locator('form, button').count()).toBe(0);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          ).toBe(true);
          expect((await page.request.post(url)).status()).toBe(403);
          expect(
            (
              await page.request.get(bridge.origin + '/checkout/' + markerFor(capture.runId, 1), {
                timeout: 60_000,
              })
            ).status(),
          ).toBe(404);
          opened = true;
        } finally {
          await browser.close();
        }
      } finally {
        await bridge.close();
      }
    },
  );
  expect(opened).toBe(true);
  expect(pair.mutatedOnlyFirst && pair.originalIntact).toBe(true);
}, 1_800_000);
