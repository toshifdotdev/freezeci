import { expect } from '@playwright/test';
import { test } from './fixture.js';
if (process.env.FZ_BOUNDARY === 'manual') {
  test.afterEach(async ({ sample }) => {
    await sample.beforeCleanup();
  });
}
test(process.env.FZ_SELECTOR!, async ({ page, sample }) => {
  if (process.env.FZ_VIEW) {
    const interactive = process.env.FZ_VIEW === 'interact';
    await page.context().route('**/*', async (route) => {
      const r = route.request();
      if (
        r.url() !== 'https://sample.invalid/' ||
        r.method() !== 'GET' ||
        !r.isNavigationRequest() ||
        r.frame() !== page.mainFrame()
      ) {
        await route.abort();
        return;
      }
      await route.fulfill({
        contentType: 'text/html',
        headers: {
          'Content-Security-Policy':
            "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
        body: interactive ? '<button>Submit</button>' : await sample.submit(),
      });
    });
    await page.goto('https://sample.invalid/');
    if (interactive) {
      await page.getByRole('button', { name: 'Submit' }).click();
      const response = await sample.submit();
      expect(response).toMatch(/^<main>[a-z0-9 ]{1,64}<\/main>$/);
      await page.locator('body').evaluate(
        (body, text) => {
          body.textContent = text;
        },
        response.slice(6, -7),
      );
    } else expect(await page.locator('main').textContent()).toBe('ready');
    return;
  }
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
