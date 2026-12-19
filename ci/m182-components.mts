// Test-only instrumented component exercise, separate from immutable Next
// export measurements. No terminal, vault, approvals or real capabilities.
import { pairedWorkflow } from './paired-workflow.mts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { build as bundle } from 'esbuild';
import { chromium, expect, type BrowserContext } from '@playwright/test';
import { exerciseScreens } from './m183-component-screens.mts';

export async function exercise(sources: Map<string, string>, counter: string) {
  assert(
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      pairedWorkflow(process.env.GITHUB_WORKFLOW_REF),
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
    // React's act is development-only. Exercise real controls on a separate
    // offline page so test adapters never enter production or coverage bundles.
    const lab = await bundle({
      stdin: {
        contents: `
          import {useState} from 'react';
          import {within} from '@testing-library/dom';
          import {render, cleanup} from '@testing-library/react/pure';
          import userEvent from '@testing-library/user-event';
          import {Stepper} from '@freezeci/ui';
          function Example() {
            const [value, update] = useState(25);
            return <Stepper label="Pane" min={25} max={75} step={1} value={value} onChange={update}/>;
          }
          globalThis.checkControl = async () => {
            const user = userEvent.setup();
            const {container} = render(<Example/>);
            try {
              const controls = within(container);
              const field = controls.getByRole('spinbutton', {name:'Pane'});
              if (!controls.getByRole('button', {name:'Decrease Pane'}).disabled) return false;
              await user.click(controls.getByRole('button', {name:'Increase Pane'}));
              if (field.value !== '26') return false;
              await user.clear(field);
              await user.type(field, '99');
              if (field.getAttribute('aria-describedby') !== controls.getByRole('status').id) return false;
              await user.keyboard('{Escape}');
              return field.value === '26' && !controls.queryByRole('status');
            } finally {cleanup();}
          };
        `,
        loader: 'tsx',
        resolveDir: resolve('frontend/apps/local-ui'),
      },
      define: { 'process.env.NODE_ENV': '"development"' },
      platform: 'browser',
      jsx: 'automatic',
      bundle: true,
      write: false,
    });
    const isolated = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    try {
      const samplePage = await isolated.newPage();
      await samplePage.addScriptTag({ content: lab.outputFiles[0]!.text });
      assert.equal(
        await samplePage.evaluate(() => Reflect.get(globalThis, 'checkControl')()),
        true,
      );
      assert.equal(await samplePage.locator('body > div').count(), 0);
    } finally {
      await isolated.close();
    }
    for (const mode of ['paired', 'compatibility', 'screens'] as const) {
      const paired = mode !== 'compatibility';
      const screens = mode === 'screens';
      const code = await bundle({
        stdin: {
          contents:
            "import {createRoot} from 'react-dom/client';" +
            (screens
              ? "import {checkQueries} from '../../../ci/m183-query-cases.mts';globalThis.checkQueries=checkQueries;"
              : '') +
            (paired
              ? "import Page from './app/pair/page';"
              : "import {Compatibility as Page} from './src/compatibility';import {Hierarchy} from '@freezeci/ui';") +
            "createRoot(document.getElementById('mount')).render(<><Page versionLimit={1024}/>" +
            (paired
              ? ''
              : `<Hierarchy label="Sample" items={[{id:"a",label:"Folder",children:[{id:"c",label:"Child"}]},{id:"b",label:"Other"}]} onPick={()=>{}}/>`) +
            '</>);',
          loader: 'tsx',
          resolveDir: resolve('frontend/apps/local-ui'),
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
              // Resolve the fixture against the same generated browser contracts as client.ts.
              if (screens)
                build.onLoad({ filter: /\/m183-owner-port\.mts$/ }, ({ path }) => {
                  assert.equal(path, resolve('ci/m183-owner-port.mts'));
                  return {
                    contents: readFileSync(path, 'utf8'),
                    loader: 'ts',
                    resolveDir: resolve('frontend/apps/local-ui/src'),
                  };
                });
              build.onLoad({ filter: /\.[tj]sx?$/ }, ({ path }) => {
                // Instrument the same application as the protected case. Only
                // this second pass substitutes an uninstrumented, synthetic port.
                if (screens && path === resolve('frontend/apps/local-ui/src/client.ts'))
                  return {
                    contents: readFileSync('ci/m183-screen-port.mts', 'utf8'),
                    loader: 'ts',
                    resolveDir: resolve('ci'),
                  };
                const generated = resolve('frontend/packages/contracts/dist') + '/';
                if (path.startsWith(generated)) {
                  const leaf = path.slice(generated.length);
                  if (leaf === 'descriptor.js' || leaf === 'limit.js') return;
                  assert(
                    ['wire/local-web/v1/codec.js', 'wire/v1/json.js', 'wire/v1/errors.js'].includes(
                      leaf,
                    ),
                  );
                  const contents = sources.get(
                    resolve('packages/contracts/src', leaf.slice(5, -3) + '.ts'),
                  );
                  assert(contents);
                  return { contents, loader: 'js' };
                }
                if (path.includes('/packages/contracts/dist/')) throw Error('unmapped dependency');
                const contents = sources.get(path);
                if (contents) return { contents, loader: 'js' };
              });
            },
          },
        ],
      });
      const script = code.outputFiles[0]!.text;
      assert(script.includes(counter) && !script.includes('write.mjs'));
      if (screens) {
        assert(script.includes('2026-12-17T10:42:00Z') && !script.includes('X-Freezeci-Proof'));
        for (const id of await exerciseScreens(browser, production, script, style))
          observed.add(id);
        continue;
      }
      const created = Date.now() - 51;
      const fixture = sample(
        Array.from({ length: 51 }, (_, index) => {
          const item = row();
          // Keep two matches apart in both chronological and identifier order.
          const end = index === 6 || index === 31 ? 'feed00000000' : '000000000000';
          item.operation = index.toString(16).padStart(8, '0') + '-1111-4111-8111-' + end;
          item.receipt!.id = item.operation;
          item.created = created + index;
          return item;
        }),
      );
      let secondProject = false;
      let settingsDown = false,
        projectDown = false,
        changed = false;
      let lost = false,
        writes = 0;
      let release: (() => void) | undefined;
      const host = await start(
        {
          ...fixture.api,
          async list() {
            if (projectDown) throw Error('Synthetic overview interruption');
            return fixture.api.list();
          },
          async preferences(...args) {
            const result = await fixture.api.preferences(...args);
            if (settingsDown) throw Error('Synthetic preference interruption');
            if (changed && !args[2]) return { ...result, revision: '9'.repeat(64) };
            if (args[2]) {
              writes++;
              if (lost) {
                lost = false;
                throw Error('Synthetic lost reply');
              }
            } else if (writes === 1 && !release) {
              await new Promise<void>((resolve) => {
                release = resolve;
              });
            }
            return result;
          },
          check: async () => {
            const current = await fixture.api.check();
            return secondProject
              ? { ...current, project: 'reservation' as const, reason: 'hold' as const }
              : current;
          },
        },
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
        await expect(page.locator('.topline')).toBeVisible();
        await expect(page.locator('.topline :is(input,button,select,fieldset)')).toHaveCount(0);
        if (!paired)
          for (const v of ['Carbon', 'Frost', 'System'])
            await page.getByText(v, { exact: true }).click();
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        if (paired) {
          const input = page.getByLabel('Pairing code', { exact: true });
          // Repeat and IME composition must not submit even a valid code.
          const fresh = host.issue();
          await input.fill(fresh);
          await input.press('ArrowLeft');
          for (const condition of [{ repeat: true }, { isComposing: true }]) {
            await input.dispatchEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              bubbles: true,
              ...condition,
            });
            assert((await input.inputValue()) === fresh);
            assert.deepEqual(host.ids(), []);
          }
          await page.evaluate(() => window.dispatchEvent(new Event('offline')));
          await expect(input).toHaveValue('');
          await expect(input).toBeFocused();
          assert.deepEqual(host.ids(), []);
          await input.press('Enter');
          await expect(page.getByRole('status')).toContainText('32 lowercase');
          await input.fill(fresh);
          await button('Pair tab').click();
          const activity = page.getByRole('heading', { name: 'Capture activity' });
          await expect(activity).toBeVisible();
          const local = page.locator('.connection-strip');
          await expect(local).toContainText('Local host paired');
          // The runner namespace is offline even when loopback works.
          const actual = await page.evaluate(() => navigator.onLine);
          const hint = (online: boolean) =>
            online ? 'Network hint · online' : 'Network hint · offline';
          await expect(local).toContainText(hint(actual));
          const main = page.locator('main');
          const skip = page.getByRole('link', { name: 'Skip to main' });
          for (const inside of [true, false]) {
            await (inside ? button('Refresh activity') : skip).focus();
            const checked = page.waitForResponse(
              (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
            );
            // Observe the synchronous mask before any host response can re-render.
            const masked = await page.evaluate(() => {
              Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
              window.dispatchEvent(new Event('offline'));
              return document.querySelector('main > div')?.hasAttribute('hidden');
            });
            assert.equal(masked, true);
            await checked;
            await expect(activity).toBeVisible();
            await expect(inside ? main : skip).toBeFocused();
            await expect(local).toContainText(hint(false));
            await page.evaluate(() => {
              Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
              window.dispatchEvent(new Event('online'));
            });
            await expect(local).toContainText(hint(true));
            await page.evaluate(() => {
              Reflect.deleteProperty(navigator, 'onLine');
              window.dispatchEvent(new Event('online'));
            });
            await expect(local).toContainText(hint(actual));
            assert.equal(host.ids().length, 1);
            assert.deepEqual(fixture.requests, []);
          }
          await button('Find an operation').click();
          const searchBox = page.getByRole('searchbox');
          await searchBox.fill('not present');
          await button('Clear filters').click();
          await searchBox.fill('pin');
          await searchBox.press('ArrowLeft');
          await searchBox.dispatchEvent('keydown', {
            key: 'Escape',
            isComposing: true,
            bubbles: true,
          });
          await expect(searchBox).toHaveValue('pin');
          await searchBox.press('Escape');
          await page.getByLabel('Filter by outcome').selectOption('Queued');
          await expect(page.locator('li button')).toHaveCount(0);
          await expect(page.locator('.activity .index-art')).toHaveAttribute(
            'data-art',
            'filtered',
          );
          await button('Clear filters').click();
          await expect(searchBox).toBeFocused();
          await expect(page.locator('.activity .index-art')).toHaveCount(0);
          await expect(page.getByLabel('Filter by outcome')).toHaveValue('All outcomes');
          await button('Close filters').click();
          await button('Collapse navigation').click();
          const railHint = page.getByRole('tooltip');
          await button('Overview').hover();
          await expect(railHint).toHaveText('Overview');
          await railHint.hover();
          await expect(railHint).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(railHint).toHaveCount(0);
          await button('Expand navigation').focus();
          await page.keyboard.press('Tab');
          await expect(button('Overview')).toBeFocused();
          await expect(railHint).toHaveText('Overview');
          await page.keyboard.press('Escape');
          await expect(railHint).toHaveCount(0);
          await expect(button('Overview')).toBeFocused();
          await button('Expand navigation').click();
          await button('Minimize motion').click();
          await expect(page.locator('.workspace')).toHaveAttribute('data-motion', 'Reduced');
          const effects = await page.evaluateHandle(() => {
            const original = Element.prototype.animate;
            const targets: Element[] = [];
            Element.prototype.animate = function (...args) {
              if (this.matches('.view, nav [aria-current="page"] svg')) targets.push(this);
              return original.apply(this, args);
            };
            return { targets, original };
          });
          await button('Overview').click();
          assert.equal(await effects.evaluate(({ targets }) => targets.length), 0);
          await expect(page.getByLabel('Project status')).toContainText('not inspected');
          await expect(page.getByRole('heading', { name: 'This machine' })).toBeFocused();
          await button('Minimize motion').click();
          await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
          await button('View operations').click();
          await expect(button('Operations')).toHaveAttribute('aria-current', 'page');
          assert.equal(
            await effects.evaluate(({ targets, original }) => {
              Element.prototype.animate = original;
              return new Set(targets).size;
            }),
            2,
          );
          await effects.dispose();
          await button('Minimize motion').click();
          await page.keyboard.press('Control+k');
          const search = page.getByRole('combobox', { name: 'Search commands' });
          await expect(search).toBeFocused();
          const keyboard = page.getByRole('checkbox', {
            name: 'Enable Ctrl or Cmd + K in this tab',
          });
          await keyboard.uncheck();
          await expect(keyboard).toBeFocused();
          await expect(keyboard).toBeInViewport();
          await page.keyboard.press('Escape');
          await expect(search).toHaveCount(0);
          const trigger = page.locator('.open-commands');
          await expect(trigger).not.toHaveAttribute('aria-keyshortcuts');
          assert(
            await trigger.evaluate((el) =>
              el.dispatchEvent(
                new KeyboardEvent('keydown', {
                  key: 'k',
                  ctrlKey: true,
                  bubbles: true,
                  cancelable: true,
                }),
              ),
            ),
          );
          await expect(search).toHaveCount(0);
          await trigger.click();
          await expect(keyboard).not.toBeChecked();
          await keyboard.check();
          const commandList = page.getByRole('listbox', { name: 'Local commands' });
          for (const name of ['Go to', 'Review requests']) {
            await expect(
              commandList.getByRole('group', { name, exact: true }).getByRole('option'),
            ).toHaveCount(3);
          }
          await search.press('End');
          await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-reconcile');
          await search.press('Home');
          await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-overview');
          await search.fill('review requests');
          await expect(commandList.getByRole('option')).toHaveCount(3);
          await search.fill('history checkout');
          await expect(commandList.getByRole('option')).toHaveCount(1);
          await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-activity');
          await search.press('Home');
          await expect(search).toHaveValue('history checkout');
          assert.equal(await search.evaluate((el) => (el as HTMLInputElement).selectionStart), 0);
          await page.locator('dialog[open]').evaluate(
            (el) =>
              new Promise<void>((resolve) => {
                el.addEventListener('close', () => resolve(), { once: true });
                (el as HTMLDialogElement).close();
                document.querySelector<HTMLButtonElement>('.open-commands')!.click();
              }),
          );
          await expect(search).toHaveValue('');
          await expect(search).toBeFocused();
          await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-overview');
          await search.fill('missing');
          await expect(page.getByText(/No matching commands/)).toBeVisible();
          await expect(page.locator('.command-drawer footer')).not.toContainText('Enter');
          await search.press('Enter');
          await expect(search).toBeVisible();
          await search.fill('');
          await search.press('ArrowLeft');
          await search.dispatchEvent('keydown', { key: 'Enter', repeat: true, bubbles: true });
          await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
          const option = page.locator('#cmd-activity');
          await option.hover();
          await expect(option).toHaveAttribute('aria-selected', 'true');
          await option.dispatchEvent('pointermove', { bubbles: true });
          await search.press('ArrowUp');
          await search.press('ArrowUp');
          await search.press('Enter');
          await expect(search).toBeVisible();
          await search.press('ArrowDown');
          await search.fill('appearance');
          await search.press('Enter');
          const editor = page.locator('.appearance');
          await expect(page.locator('.view')).toContainText('Motion is reduced in this tab');
          const settingsSearch = editor.getByRole('searchbox', { name: 'Find a setting' });
          await settingsSearch.fill('row spacing');
          await expect(editor.locator('.display-row')).toHaveCount(1);
          await settingsSearch.press('Enter');
          await expect(editor.getByRole('radio', { name: 'Comfortable' })).toBeFocused();
          await editor.getByText('Compact', { exact: true }).click();
          await settingsSearch.fill('no such display option');
          await expect(editor).toContainText('No matching settings');
          await expect(button('Reset appearance')).toHaveCount(0);
          await expect(button('Review · 1 unsaved change')).toBeEnabled();
          await button('Motion').click();
          await expect(settingsSearch).toBeFocused();
          await expect(editor.locator('.display-row')).toHaveAttribute('data-setting', 'motion');
          await settingsSearch.press('Escape');
          await expect(editor.locator('.display-row')).toHaveCount(9);
          await expect(editor.getByRole('radio', { name: 'Compact' })).toBeChecked();
          await expect(button('Overview')).toHaveAttribute('aria-disabled', 'true');
          await button('Overview').evaluate((el) => (el as HTMLButtonElement).click());
          await expect(editor).toBeVisible();
          await button('Reset appearance').click();
          await expect(button('Validate changes')).toBeDisabled();
          await editor.getByText('Frost', { exact: true }).click();
          await editor.getByText('Spacious', { exact: true }).click();
          await expect(button('Compare previews')).toHaveAttribute('aria-expanded', 'false');
          await button('Compare previews').click();
          const comparison = editor.locator('.reading-comparison');
          await expect(comparison.locator('section')).toHaveCount(2);
          const before = comparison.getByLabel('Before editing', { exact: true });
          const proposed = comparison.getByLabel('Preview', { exact: true });
          await expect(before).toHaveAttribute('data-scheme', 'System');
          await expect(proposed).toHaveAttribute('data-density', 'Spacious');
          await expect(button('Overview')).toHaveAccessibleDescription(
            'Review or discard changes to continue.',
          );
          await button('Undo Density').click();
          await expect(editor.getByRole('radio', { name: 'Comfortable' })).toBeFocused();
          await expect(proposed).toHaveAttribute('data-density', 'Comfortable');
          await expect(proposed).toHaveAttribute('data-scheme', 'Frost');
          await button('Compare previews').click();
          await expect(comparison).toHaveCount(0);
          await editor.getByText('Spacious', { exact: true }).click();
          await editor.getByText('Reduced', { exact: true }).click();
          await page.getByRole('slider').press('ArrowLeft');
          await button('Increase First pane percentage').click();
          await button('Decrease First pane percentage').click();
          const numeric = page.getByRole('spinbutton');
          await numeric.fill('55.5');
          await expect(numeric).toHaveAttribute('aria-invalid', 'true');
          await expect(page.getByRole('slider')).toHaveValue('64');
          await numeric.press('Escape');
          await expect(numeric).toHaveValue('64');
          await numeric.press('ArrowLeft');
          await numeric.fill('55');
          await expect(page.getByRole('slider')).toHaveValue('55');
          await button('Validate changes').click();
          await expect(button('Save appearance')).toBeEnabled();
          lost = true;
          await button('Save appearance').click();
          try {
            await expect.poll(() => !!release).toBe(true);
            await expect(editor).toBeHidden();
            await page.emulateMedia({ colorScheme: 'dark' });
            await expect(page.locator('.topline fieldset')).toHaveCount(0);
            await expect(editor).toBeHidden();
          } finally {
            release?.();
          }
          await expect(editor).toContainText('Current values match');
          await expect(button('Save appearance')).toBeDisabled();
          await button('Discard changes').click();
          await expect(editor).toContainText('Draft discarded');
          await page.waitForResponse(
            (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
          );
          await button('Reset appearance').click();
          await button('Validate changes').click();
          await button('Save appearance').click();
          await expect(editor).toContainText('Appearance saved');
          assert.equal(writes, 2);
          await button('Operations').click();
          await page.waitForResponse(
            (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
          );
          await button('Find an operation').click();
          await searchBox.fill('feed00000000');
          const matches = page.locator('.activity li button');
          await expect(matches).toHaveCount(2);
          await matches.first().click();
          await expect(button('Next operation')).toBeEnabled();
          await button('Next operation').press('Enter');
          await expect(matches.last()).toHaveAttribute('aria-current', 'true');
          await expect(button('Previous operation')).toBeEnabled();
          await expect(button('Next operation')).toBeDisabled();
          await button('Back to row').click();
          await expect(matches.last()).toBeFocused();
          await button('Close filters').click();
          await button('Older records').click();
          await expect(page.locator('li button')).toHaveCount(1);
          await page.locator('li button').click();
          await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
          await button('Focus on details').click();
          await page.keyboard.press('ArrowLeft');
          await page.keyboard.press('Escape');
          await expect(button('Focus on details')).toBeFocused();
          await page.locator('.receipt').press('Escape');
          await expect(page.locator('li button[aria-current]')).toBeFocused();
          await button('Find an operation').click();
          await expect(searchBox).toBeFocused();
          await searchBox.fill('no visible record');
          await expect(page.locator('.outside-filter')).toContainText('outside these results');
          await expect(button('Next operation')).toHaveCount(0);
          await button('Back to list').click();
          await expect(button('Close filters')).toBeFocused();
          await page.locator('.receipt').press('Escape');
          await expect(button('Close filters')).toBeFocused();
          await button('Clear filters').click();
          await expect(searchBox).toBeFocused();
          await expect(page.locator('.outside-filter')).toHaveCount(0);
          await button('Close filters').click();
          await button('Focus on details').click();
          await button('Show operation list').click();
          await button('Resize panes').click();
          await page.getByLabel('List width').press('ArrowRight');
          await button('Use saved layout').click();
          await button('Refresh activity').click();
          const choose = async (id: string) => {
            await page.locator('.open-commands').click();
            await expect(search).toBeFocused();
            const option = commandList.locator('#cmd-' + id);
            await expect(option).toHaveAttribute('aria-disabled', 'false');
            // Hover changes the detail panel and can scroll the active option.
            // Observe that transition before committing a single pointer click.
            await option.hover();
            await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-' + id);
            await expect(option).toHaveAttribute('aria-selected', 'true');
            await option.click();
            await expect(search).toHaveCount(0);
          };
          await expect(button('New pin request')).toBeEnabled();
          await choose('activity');
          await choose('pin');
          await page.getByLabel('Terminal decision').waitFor();
          fixture.approve();
          await button('Submit approved pin').click();
          await expect(page.getByLabel('Selected operation')).toContainText('Queued');
          await expect(button('Review cancellation')).toBeEnabled();
          await choose('cancel');
          const review = page.getByLabel('Terminal decision');
          const outcome = page.getByLabel('Selected operation');
          const pending = fixture.requests[0]!;
          assert.equal(fixture.records.get(pending)?.action, 'pin');
          assert.equal(fixture.records.get(pending)?.state, 'queued');
          await expect(review.getByRole('heading')).toHaveText('Review operation cancellation');
          await expect(review.locator('.identifier').last()).toHaveText(
            'Affects operation · ' + pending,
          );
          fixture.decline('denied');
          await expect(review).toContainText('Declined in the terminal');
          await expect(button('Submit approved cancellation')).toHaveCount(0);
          assert.equal(fixture.records.get(pending)?.state, 'queued');
          // Reserve the last proof for revoke. Replenish before a new review.
          await page.waitForResponse(
            (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
          );
          // Present an unrelated uncertain record. A new reconciliation
          // decision must be scoped to it, separate from the queued pin.
          const earlier = [...fixture.records.values()][25]!;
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
          await expect(button('Review reconciliation')).toBeEnabled();
          await choose('reconcile');
          await expect(review).toContainText('Reconcile record');
          await expect(review).toContainText(ref);
          fixture.decline('expired');
          await expect(review).toContainText('no longer active');
          await expect(button('Submit approved reconciliation')).toHaveCount(0);
          await button('Review reconciliation').click();
          await expect(review).toContainText('Check the target');
          fixture.approve();
          await expect(button('Submit approved reconciliation')).toBeEnabled();
          await expect(button('New pin request')).toBeDisabled();
          assert.deepEqual(fixture.requests, [pending]);
          await button('End session').click();
          await input.waitFor();
          assert.equal(fixture.tally().changes, 1);
          // A different tab lifetime must not retain selection or approval.
          // Exercise real events on the synthetic host, without a new write.
          fixture.records.clear();
          host.all();
          secondProject = true;
          settingsDown = true;
          await input.fill(host.issue());
          await input.press('Enter');
          await expect(page.getByText(/No records on this page/)).toBeVisible();
          await expect(page.locator('.activity .index-art')).toHaveAttribute('data-art', 'empty');
          await expect(review).toHaveCount(0);
          await expect(outcome).toHaveCount(0);
          await expect(page.locator('.workspace .project')).toHaveText('Reservation / Operations');
          await expect(button('New pin request')).toHaveCount(0);
          const target = row();
          const refused = row();
          fixture.records.set(target.operation, target);
          await expect(page.locator('.view')).toContainText('Appearance could not load');
          const retrySettings = button('Appearance');
          await expect(retrySettings).toBeEnabled();
          await retrySettings.hover();
          await expect(page.getByRole('tooltip')).toHaveCount(0);
          await retrySettings.click();
          await expect(retrySettings).toHaveAttribute('aria-current', 'page');
          await expect(page.locator('.view')).toContainText(
            'Display settings could not be confirmed',
          );
          settingsDown = false;
          await button('Try again').click();
          await editor.getByText('Comparison', { exact: true }).click();
          changed = true;
          await button('Validate changes').click();
          await expect(editor).toContainText('Review a display conflict');
          await expect(button('Save appearance')).toBeDisabled();
          changed = false;
          settingsDown = true;
          await button('Discard changes').click();
          await expect(editor).toContainText('Display settings could not be confirmed');
          await expect(button('Discard changes')).toBeEnabled();
          settingsDown = false;
          await button('Discard changes').click();
          await expect(editor).toContainText('Draft discarded');
          assert.equal(writes, 2);
          projectDown = true;
          await button('Overview').click();
          await expect(page.locator('.view')).toContainText('Project check unavailable');
          projectDown = false;
          await button('Try again').click();
          await expect(page.getByLabel('Project status')).toContainText('1 operation');
          await expect(page.getByLabel('Project status')).not.toContainText('1 operations');
          await expect(page.getByLabel('Project status')).toContainText('Unavailable');
          await expect(page.getByLabel('Project status')).toContainText('Review required');
          projectDown = true;
          await button('Refresh overview').click();
          await expect(page.getByLabel('Project status')).toHaveCount(0);
          await expect(page.locator('.view')).toContainText('Project check unavailable');
          projectDown = false;
          await button('Try again').click();
          await expect(page.getByLabel('Project status')).toContainText('Reservation');
          assert.equal(writes, 2);
          await button('View operations').click();
          fixture.records.set(refused.operation, {
            ...refused,
            action: 'cancel',
            subject: target.operation,
            state: 'denied',
            receipt: { id: refused.operation, result: 'failed', reason: 'denied', exit: 3 },
          });
          await button('Refresh activity').click();
          await page.locator('li button').filter({ hasText: refused.operation }).click();
          await expect(outcome).toContainText('exit 3');
          await expect(outcome).toContainText('denied');
          await expect(outcome).toContainText(target.operation);
          await expect(page.locator('body')).not.toContainText(pending);
          await expect(button('Review cancellation')).toHaveCount(0);
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await expect(outcome).toBeVisible();
          await page.evaluate(() => document.dispatchEvent(new Event('freeze')));
          await expect(input).toBeVisible();
          await expect(input).toHaveValue('');
          await expect(button('New pin request')).toHaveCount(0);
          assert.deepEqual(fixture.requests, [pending]);
          host.all();
          assert.deepEqual(host.ids(), []);
        } else {
          const trigger = button('Open details');
          const opener = await trigger.elementHandle();
          assert(opener);
          await trigger.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          const native = await page.locator('dialog').elementHandle();
          assert(native);
          assert(await native.evaluate((el) => el.isConnected && el.matches('dialog[open]:modal')));
          const close = button('Close details');
          await expect(close).toBeFocused();
          console.log('M182 focus opened');
          await dialog.evaluate((el) => el.dispatchEvent(new Event('close')));
          await expect(dialog).toBeVisible();
          await expect(close).toHaveCount(1);
          assert(await native.evaluate((el) => el.isConnected && el.matches('dialog[open]:modal')));
          console.log('M182 focus stale');
          const event = await native.evaluateHandle((el) => {
            const result = { closed: false };
            el.addEventListener(
              'close',
              (e) => {
                result.closed = e.isTrusted && !el.hasAttribute('open');
              },
              { once: true },
            );
            return result;
          });
          await close.click();
          await expect(page.getByRole('dialog')).toHaveCount(0);
          // The role disappears on native close, possibly ahead of React teardown.
          const early = await page.evaluate(
            ([el, btn, info]) => [el.isConnected, info.closed, document.activeElement === btn],
            [native, opener, event] as const,
          );
          console.log('M182 focus hidden', ...early.map(Number));
          await expect(page.locator('dialog')).toHaveCount(0);
          assert(await native.evaluate((el) => !el.isConnected && !el.hasAttribute('open')));
          assert(await event.evaluate((result) => result.closed));
          console.log('M182 focus detached');
          await expect(trigger).toBeFocused();
          assert(await opener.evaluate((el) => el.isConnected && document.activeElement === el));
          console.log('M182 focus restored');
          const divider = page.getByRole('separator');
          await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
          const bar = await divider.elementHandle();
          assert(bar);
          const inspect = async (stage: 'before' | 'narrow' | 'wide') => {
            const state = await page.evaluate(
              ([el, btn]) => {
                const box = el.getBoundingClientRect();
                return [
                  el.isConnected,
                  el === document.querySelector('[role="separator"]'),
                  document.activeElement === el,
                  document.activeElement === btn,
                  document.hasFocus(),
                  el.getAttribute('aria-orientation') === 'horizontal',
                  box.width > 0 && box.height > 0,
                  document.styleSheets.length > 1,
                ];
              },
              [bar, opener] as const,
            );
            console.log('M182 focus', stage, ...state.map(Number));
            assert(state[0] && state[1] && state[4]);
            assert.equal(state[5], stage === 'narrow');
            assert(stage === 'wide' ? state[3] : state[2]);
          };
          await divider.focus();
          try {
            await expect(divider).toBeFocused();
          } finally {
            await inspect('before');
          }
          await page.setViewportSize({ width: 320, height: 760 });
          try {
            await expect(page.getByText(/up and down/)).toHaveCount(1);
            await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
            await expect(divider).toBeFocused();
          } finally {
            await inspect('narrow');
          }
          // Begin a separate trigger-preservation case only after divider success.
          await trigger.focus();
          await expect(trigger).toBeFocused();
          await page.setViewportSize({ width: 1024, height: 760 });
          try {
            await expect(page.getByText(/left and right/)).toHaveCount(1);
            await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
            await expect(trigger).toBeFocused();
          } finally {
            await inspect('wide');
          }
          const folder = page.getByRole('treeitem', { name: 'Folder' });
          await folder.focus();
          for (const key of [
            'ArrowRight',
            'ArrowRight',
            'Enter',
            'ArrowLeft',
            'ArrowLeft',
            'End',
            'Home',
            'ArrowDown',
            'ArrowUp',
            'o',
            'Space',
          ])
            await page.keyboard.press(key);
          await expect(page.getByRole('treeitem', { name: 'Other' })).toHaveAttribute(
            'aria-selected',
            'true',
          );
          await folder.click();
          const child = page.getByRole('treeitem', { name: 'Child' });
          await child.click();
          await page.keyboard.press('ArrowRight');
          await page.keyboard.press('Control+Home');
          await page.keyboard.press('Shift');
          await page.keyboard.press('z');
          await expect(child).toBeFocused();
          await expect(child).toHaveAttribute('aria-selected', 'true');
          await page.keyboard.press('ArrowDown');
          await expect(page.getByRole('treeitem', { name: 'Other' })).toBeFocused();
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
