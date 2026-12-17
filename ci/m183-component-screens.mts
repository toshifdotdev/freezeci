// No screenshots or authority. Exercise both real interface gestures in
// fresh documents, across the wide and narrow layout branches. The normal
// protected browser suite separately checks the host and production export.
import assert from 'node:assert/strict';
import { type Browser, expect } from '@playwright/test';
import { servePreview } from './m183-owner-assets.mts';
import { entry, expectedRoute, startView, interact } from './m183-scenes.mts';
import { discovery, tools } from './m183-product-plan.mts';
import { exerciseDiscovery } from './m183-component-discovery.mts';
import { exerciseTools } from './m183-component-tools.mts';
import { exerciseRecovery } from './m183-screen-recovery.mts';

export async function exerciseScreens(
  browser: Browser,
  packed: { csp: string; files: Record<string, { data: string; type: string }> },
  script: string,
  style: string,
) {
  const files = new Map<string, { body: Buffer; type: string }>();
  const links: string[] = [];
  for (const [route, asset] of Object.entries(packed.files)) {
    if (!/^\/_next\/static\/[a-zA-Z0-9._~/-]+\.(?:css|woff2?)$/.test(route)) continue;
    if (route.endsWith('.css')) links.push('<link rel="stylesheet" href="' + route + '">');
    files.set(route, { body: Buffer.from(asset.data, 'base64'), type: asset.type });
  }
  assert(links.length);
  files.set('/', {
    body: Buffer.from(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>FreezeCI</title>' +
        style +
        links.join('') +
        '</head><body><div id="mount"></div><script src="/test.js"></script></body></html>',
    ),
    type: 'text/html; charset=utf-8',
  });
  files.set('/test.js', { body: Buffer.from(script), type: 'text/javascript' });
  const csp = packed.csp.replace("connect-src 'self'", "connect-src 'none'");
  assert(csp.includes("connect-src 'none'"));
  const host = await servePreview({ files, csp });
  const observed = new Set<number>();
  const completed = new Set<string>();
  const failures: Error[] = [];
  const started = performance.now();
  try {
    for (const surface of [...discovery, ...tools]) {
      for (const primary of [true, false]) {
        const tab = await browser.newContext({
          viewport: primary ? { width: 1440, height: 900 } : { width: 390, height: 844 },
          colorScheme: primary ? 'dark' : 'light',
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
          permissions: [],
          acceptDownloads: false,
        });
        let clean = true;
        try {
          const page = await tab.newPage();
          page.setDefaultTimeout(5000);
          const refuse = () => {
            clean = false;
          };
          page
            .on('pageerror', refuse)
            .on('popup', refuse)
            .on('websocket', refuse)
            .on('download', refuse)
            .on('dialog', (dialog) => {
              refuse();
              // A registered listener must unblock the browser even on failure.
              void dialog.dismiss().catch(refuse);
            });
          const start = entry(surface);
          await tab.route('**/*', async (route) => {
            const request = route.request(),
              url = new URL(request.url());
            if (
              request.method() !== 'GET' ||
              request.frame() !== page.mainFrame() ||
              url.origin !== host.origin ||
              url.search ||
              url.hash ||
              !(url.pathname === start || files.has(url.pathname))
            ) {
              refuse();
              await route.abort();
            } else await route.continue();
          });
          assert.equal((await page.goto(host.origin + start))?.status(), 200);
          const code = page.locator('#pair-code');
          await code.fill('0'.repeat(32));
          await code.press('Enter');
          await expect(code).toHaveCount(0);
          if (surface === 'database' && primary)
            await page.evaluate(() => Reflect.get(globalThis, 'checkQueries')());
          await startView(page, surface);
          await expect(page).toHaveURL(host.origin + expectedRoute(surface));
          await interact(page, surface, primary);
          await expect(page).toHaveURL(host.origin + expectedRoute(surface));
          if (discovery.some((item) => item === surface))
            await exerciseDiscovery(page, surface, primary);
          else await exerciseTools(page, surface, primary);
          await expect(page).toHaveURL(
            host.origin + (surface === 'config' ? '/start/' : expectedRoute(surface)),
          );
          await exerciseRecovery(page, surface, primary);
          await page.evaluate(() => document.fonts.ready.then(() => true));
          const hits: number[] = await page.evaluate(() =>
            Array.from(Reflect.get(globalThis, 'm182Hits') as Set<number>),
          );
          assert(
            clean &&
              hits.length > 0 &&
              hits.length < 65536 &&
              tab.pages().length === 1 &&
              page.frames().length === 1,
          );
          for (const id of hits) observed.add(id);
          completed.add(surface + '-' + Number(primary));
        } catch (error) {
          console.log('M182 phase screen-' + surface + '-' + Number(primary));
          // One stale selector must not hide failures in other fresh contexts.
          // Stop immediately on isolation faults or a depleted time reserve.
          if (
            !clean ||
            !(error instanceof Error) ||
            (error.name !== 'TimeoutError' && !('matcherResult' in error)) ||
            performance.now() - started > 45000
          )
            throw error;
          failures.push(error);
        } finally {
          await tab.close();
        }
      }
    }
  } finally {
    await host.close();
  }
  if (failures.length) throw new AggregateError(failures, 'Screen interactions failed');
  assert.equal(completed.size, 30);
  console.log(
    'M183 measured screens',
    new Set([...discovery, ...tools]).size,
    'gestures',
    completed.size,
  );
  return observed;
}
