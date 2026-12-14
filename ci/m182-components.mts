// Test-only instrumented component exercise, separate from immutable Next
// export measurements. No terminal, vault, approvals or real capabilities.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { build as bundle } from 'esbuild';
import { chromium, expect, type BrowserContext } from '@playwright/test';

export async function exercise(sources: Map<string, string>, counter: string) {
  assert(
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      process.env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main',
  );
  const { sample, row } = await import('../tests/m182/fixture.ts');
  const { start } = await import('../apps/local-api/dist/host.js');
  const production = JSON.parse(readFileSync('apps/local-api/assets.json', 'utf8'));
  const index = Buffer.from(production.files['/'].data, 'base64').toString();
  const style = index.match(/<style id="react-aria-pressable-style">[^<]+<\/style>/)?.[0];
  assert(style);
  const element = (text: string, type: string) => ({
    data: Buffer.from(text).toString('base64'),
    type,
    sha: createHash('sha256').update(text).digest('hex'),
  });
  const browser = await chromium.launch({ headless: true });
  const observed = new Set<number>();
  try {
    for (const paired of [true, false]) {
      const code = await bundle({
        stdin: {
          contents:
            "import {createRoot} from 'react-dom/client';" +
            (paired
              ? "import Page from './app/pair/page';"
              : "import {Compatibility as Page} from './src/compatibility';") +
            "createRoot(document.getElementById('mount')).render(<Page versionLimit={1024}/>);",
          loader: 'tsx',
          resolveDir: resolve('apps/local-ui'),
        },
        define: { 'process.env.NODE_ENV': '"production"' },
        platform: 'browser',
        jsx: 'automatic',
        format: 'iife',
        bundle: true,
        write: false,
        banner: {
          js:
            'globalThis.m182Hits=new Set();function ' +
            counter +
            '(id,value,mode){if(mode)id+=Number(mode===2?value!=null:!!value);globalThis.m182Hits.add(id);return value;}',
        },
        plugins: [
          {
            name: 'measured-browser',
            setup(build) {
              build.onLoad({ filter: /\.[tj]sx?$/ }, ({ path }) => {
                const name = path
                  .replace('/packages/contracts/dist/', '/packages/contracts/src/')
                  .replace(/\.js$/, '.ts');
                const contents = sources.get(name);
                if (contents) return { contents, loader: 'js' };
                if (path.includes('/packages/contracts/dist/')) throw Error('unmapped dependency');
              });
            },
          },
        ],
      });
      const script = code.outputFiles[0]!.text;
      assert(script.includes(counter) && !script.includes('write.mjs'));
      const fixture = sample(Array.from({ length: 51 }, row));
      const host = await start(
        fixture.api,
        {
          build: production.build,
          csp: production.csp,
          files: {
            '/': element(
              '<!doctype html><html lang="en"><head>' +
                style +
                '</head><body><div id="mount"></div><script src="/test.js"></script></body></html>',
              'text/html',
            ),
            '/test.js': element(script, 'text/javascript'),
          },
        },
        0,
      );
      let tab: BrowserContext | undefined;
      try {
        tab = await browser.newContext({ serviceWorkers: 'block', bypassCSP: false });
        const page = await tab.newPage();
        const errors: string[] = [];
        page.setDefaultTimeout(7000);
        page.on('pageerror', () => errors.push('script'));
        await tab.route('**/*', async (r) => {
          if (new URL(r.request().url()).origin !== host.origin) {
            errors.push('foreign');
            await r.abort();
            return;
          }
          await r.continue();
        });
        await page.goto(host.origin);
        for (const v of ['Carbon', 'Frost', 'System'])
          await page.getByText(v, { exact: true }).click();
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        if (paired) {
          const input = page.getByLabel('Pairing code', { exact: true });
          await input.press('Enter');
          await expect(page.getByRole('status')).toContainText('32 lowercase');
          await input.fill(host.issue());
          await button('Pair tab').click();
          await button('Older records').click();
          await expect(page.locator('li button')).toHaveCount(1);
          await page.locator('li button').click();
          await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
          await button('Refresh activity').click();
          await button('Review pin').click();
          await page.getByLabel('Terminal decision').waitFor();
          fixture.approve();
          await button('Submit approved pin').click();
          await expect(page.getByLabel('Selected operation')).toContainText('Queued');
          await button('Review cancellation').click();
          await expect(page.getByLabel('Terminal decision')).toContainText('Cancel queued pin');
          const review = page.getByLabel('Terminal decision');
          const outcome = page.getByLabel('Selected operation');
          fixture.decline('denied');
          await expect(review).toContainText('Declined in the terminal');
          await expect(button('Submit approved cancellation')).toHaveCount(0);
          const pending = fixture.requests[0]!;
          assert.equal(fixture.records.get(pending)?.state, 'queued');
          // Present an unrelated uncertain record. A new reconciliation
          // decision must be scoped to it, separate from the queued pin.
          const earlier = [...fixture.records.values()][0]!;
          const ref = earlier.operation;
          fixture.records.set(ref, {
            ...earlier,
            receipt: null,
            state: 'uncertain',
            recoverable: true,
          });
          await button('Refresh activity').click();
          await page.locator('li button').filter({ hasText: ref }).click();
          await expect(outcome).toContainText('Outcome unconfirmed');
          await button('Review reconciliation').click();
          await expect(review).toContainText('Reconcile record');
          await expect(review).toContainText(ref);
          fixture.decline('expired');
          await expect(review).toContainText('no longer active');
          await expect(button('Submit approved reconciliation')).toHaveCount(0);
          await button('Review reconciliation').click();
          await expect(review).toContainText('Check the target');
          fixture.approve();
          await expect(button('Submit approved reconciliation')).toBeEnabled();
          await expect(button('Review pin')).toBeDisabled();
          assert.deepEqual(fixture.requests, [pending]);
          await button('End session').click();
          await input.waitFor();
          assert.equal(fixture.tally().changes, 1);
          // A different tab lifetime must not retain selection or approval.
          // Exercise real events on the synthetic host, without a new write.
          fixture.records.clear();
          await input.fill(host.issue());
          await input.press('Enter');
          await expect(page.getByText(/No records on this page/)).toBeVisible();
          await expect(review).toHaveCount(0);
          await expect(outcome).toHaveCount(0);
          await page.evaluate(() => document.dispatchEvent(new Event('freeze')));
          await expect(input).toBeVisible();
          await expect(input).toHaveValue('');
          await expect(button('Review pin')).toHaveCount(0);
          assert.deepEqual(fixture.requests, [pending]);
          host.all();
          assert.deepEqual(host.ids(), []);
        } else {
          await button('Open details').click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          await dialog.evaluate((el) => el.dispatchEvent(new Event('close')));
          await expect(dialog).toBeVisible();
          await expect(button('Close details')).toHaveCount(1);
          await button('Close details').click();
          await expect(page.getByRole('dialog')).toHaveCount(0);
          const divider = page.getByRole('separator');
          await divider.focus();
          await page.setViewportSize({ width: 320, height: 760 });
          await expect(page.getByText(/up and down/)).toHaveCount(1);
          await expect(divider).toBeFocused();
          await button('Open details').focus();
          await page.setViewportSize({ width: 1024, height: 760 });
          await expect(page.getByText(/left and right/)).toHaveCount(1);
          await expect(button('Open details')).toBeFocused();
        }
        const ids: number[] = await page.evaluate(() =>
          Array.from(Reflect.get(globalThis, 'm182Hits') as Set<number>),
        );
        assert(ids.length > 0 && ids.length < 65536);
        ids.forEach((n) => observed.add(n));
        assert.deepEqual(errors, []);
      } finally {
        try {
          await tab?.close();
        } finally {
          await host.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  return observed;
}
