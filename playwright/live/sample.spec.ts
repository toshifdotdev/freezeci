import { expect } from '@playwright/test';
import { test } from './fixture.js';
test(process.env.FZ_SELECTOR!, async ({ page, sample }) => {
  await page.route('**/*', async (route) => {
    if (route.request().url() !== 'https://sample.invalid/') {
      await route.abort();
      return;
    }
    await route.fulfill({ contentType: 'text/html', body: await sample.submit() });
  });
  await page.goto('https://sample.invalid/');
  expect(await page.locator('main').textContent()).toBe(process.env.FZ_EXPECTED);
});
