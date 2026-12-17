import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { expect, type Page, type Request, type Response } from '@playwright/test';
import { inlinePolicy } from '../../scripts/m18/assets.ts';

// Each entry gets an empty browser and a fresh installed process. Measure
// the static shell and scripts only. Do not read pairing or API bodies.
export function coldEntry(page: Page, origin: string, entry: '/' | '/overview/') {
  const requests: Request[] = [];
  let invalid = false;
  const collect = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin !== origin || url.search || url.hash) {
      invalid = true;
      return;
    }
    if (/^\/_next\/static\/[a-z0-9_./~-]+\.(?:js|css|woff2?)$/i.test(url.pathname)) {
      if (request.method() !== 'GET') invalid = true;
      else requests.push(request);
    } else if (request.resourceType() === 'script') invalid = true;
  };
  page.on('request', collect);
  return async (doc: Response, profile: 'checkout' | 'reservation') => {
    const first = page.locator('.recent .attempt-row').first();
    await expect(first).toBeEnabled();
    await expect(page.locator('.host [data-ready=true]').first()).toBeVisible();
    const ready = await page.evaluate(
      async (name) => {
        await document.fonts.ready;
        for (let i = 0; i < 2; i++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          const row = document.querySelector<HTMLButtonElement>('.recent .attempt-row');
          const refresh = document.querySelector<HTMLButtonElement>('.host-check button');
          const current = row?.querySelector('.attempt-current');
          const time = document.querySelector('.host-check time');
          const saved = row?.querySelector('.attempt-evidence');
          const project = document.querySelector('.recent .selected-project strong');
          if (
            document.hidden ||
            location.pathname !== '/overview/' ||
            !row ||
            row.disabled ||
            !row.getClientRects().length ||
            !refresh ||
            refresh.disabled ||
            !refresh.getClientRects().length ||
            !document.querySelector('.host [data-ready=true]')?.getClientRects().length ||
            !time?.getClientRects().length ||
            !time.parentElement?.textContent?.includes('Checked') ||
            !project?.getClientRects().length ||
            project.textContent !== name ||
            !current?.textContent?.includes('#1 Original') ||
            !current.querySelector('[data-result=failed]')?.getClientRects().length ||
            !row.textContent?.includes('#2 Retry') ||
            !row.querySelector('[data-result=passed]')?.getClientRects().length ||
            !saved?.getClientRects().length ||
            !/\b[1-9]\d* saved\b/.test(saved.textContent ?? '')
          )
            return false;
        }
        return true;
      },
      profile === 'checkout' ? 'Checkout' : 'Reservation',
    );
    assert(ready);
    const initial = requests.slice();
    assert.equal(doc.url(), origin + entry);
    assert.equal(doc.status(), 200);
    assert(!invalid && !page.workers().length);
    const policy = inlinePolicy(await doc.body());
    let raw = policy.inlineRaw,
      gzip = policy.inlineBytes,
      css = 0,
      fonts = 0,
      scripts = 0;
    // Count actual requests including preloads. The complete shipped inventory
    // also contains conditional scripts Chromium never requests.
    const seen = new Set<string>();
    for (const request of initial) {
      const path = new URL(request.url()).pathname;
      const response = await request.response();
      assert(response && response.status() === 200 && !response.fromServiceWorker());
      assert(!(await response.finished()));
      if (seen.has(path)) continue;
      seen.add(path);
      const bytes = await response.body();
      assert(bytes.length);
      if (path.endsWith('.js')) {
        raw += bytes.length;
        gzip += gzipSync(bytes, { level: 9 }).length;
        scripts++;
      } else if (path.endsWith('.css')) css += bytes.length;
      else fonts += bytes.length;
    }
    const transfer = await page.evaluate(() =>
      [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
        .filter(
          (v) =>
            v.entryType === 'navigation' || new URL(v.name).pathname.startsWith('/_next/static/'),
        )
        .reduce((n, v) => n + (v as PerformanceResourceTiming).transferSize, 0),
    );
    assert(
      scripts > 0 &&
        raw > 0 &&
        gzip > 0 &&
        gzip <= 350 * 1024 &&
        transfer > 0 &&
        css > 0 &&
        fonts > 0,
    );
    return () => {
      page.off('request', collect);
      // This sealed companion has no lazy scripts. Check through revocation.
      const late = new Set(
        requests
          .map((r) => new URL(r.url()).pathname)
          .filter((p) => p.endsWith('.js') && !seen.has(p)),
      );
      assert(!invalid && !page.workers().length && !late.size);
      console.log(
        'M183 cold',
        profile,
        entry === '/' ? 'root' : 'overview',
        scripts,
        raw,
        gzip,
        transfer,
        css,
        fonts,
        'lazy',
        late.size,
      );
    };
  };
}
