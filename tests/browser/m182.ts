import { pairedWorkflow } from '../../ci/paired-workflow.mts';
import { randomUUID } from 'node:crypto';
import { openWelcome } from '@freezeci/local/dashboard';
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { chromium, expect, type Page, type Browser, type BrowserContext } from '@playwright/test';
import axe from 'axe-core';
import { dropAccepted } from './m182-drop.ts';
import { snapshot } from '../../scripts/m18/assets.ts';
import { start, type Assets } from '../../apps/local-api/dist/host.js';
import { build, sample, row } from '../m182/fixture.ts';

const env = process.env;
assert(
  env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA &&
    pairedWorkflow(env.GITHUB_WORKFLOW_REF),
);
const assets: Assets = JSON.parse(readFileSync('apps/local-api/assets.json', 'utf8'));
assert.deepEqual(assets.build, build);
const inventory = snapshot('frontend/apps/local-ui/out', build, undefined, true);
assert.equal(inventory.manifest.csp, assets.csp);
assert(assets.csp.includes("connect-src 'self'") && assets.csp.includes("worker-src 'none'"));
const metrics = (page: Page) =>
  page.evaluate(() => {
    const resources = [
      ...performance.getEntriesByType('navigation'),
      ...performance.getEntriesByType('resource'),
    ] as PerformanceResourceTiming[];
    const sizes = (re: RegExp) =>
      resources.filter((r) => re.test(r.name)).reduce((n, r) => n + r.encodedBodySize, 0);
    return {
      transfer: resources.reduce((n, r) => n + r.transferSize, 0),
      css: sizes(/\.css$/),
      fonts: sizes(/\.woff2?$/),
      nodes: document.querySelectorAll('*').length,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
async function checkAxe(page: Page) {
  const result = await page.evaluate(async () => {
    const engine = Reflect.get(window, 'axe') as Pick<typeof axe, 'run'>;
    const results = await engine.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    });
    // Keep the selector, accessible name and rendered content on this page.
    // Only predeclared region names may enter the diagnostic channel.
    const regions = new Set<string>();
    for (const violation of results.violations) {
      if (violation.id !== 'color-contrast') continue;
      for (const finding of violation.nodes.slice(0, 8)) {
        const selector = finding.target[0];
        let element: Element | null = null;
        if (typeof selector === 'string') {
          try {
            element = document.querySelector(selector);
          } catch {
            // Unresolvable targets still fail the audit.
          }
        }
        const region = [
          'quiet-action',
          'action',
          'activity',
          'decision',
          'feedback',
          'focus-record',
          'topline',
          'intro',
        ].find((c) => element?.closest('.' + c));
        regions.add(region ?? 'other');
      }
    }
    return {
      ids: results.violations.map((v) => v.id),
      regions: [...regions],
      theme: document.querySelector('.paired')?.getAttribute('data-palette'),
    };
  });
  for (const region of result.regions) {
    if (result.theme && ['Frost', 'Carbon', 'System'].includes(result.theme))
      console.log('M182 contrast', result.theme, region);
  }
  for (const id of result.ids) if (/^[a-z0-9-]{1,60}$/.test(id)) console.log('M18 axe ' + id);
  assert.deepEqual(result.ids, []);
}
async function pair(page: Page, code: string) {
  const input = page.getByLabel('Pairing code', { exact: true });
  await input.fill(code);
  await input.press('Enter');
  await page.getByRole('heading', { name: 'Capture activity' }).waitFor();
  await expect(input).toHaveCount(0);
  await expect(page.locator('.workspace')).toHaveAttribute('data-density', 'Comfortable');
  await expect(page.locator('main')).toBeFocused();
}
async function unpaired(page: Page) {
  await page.getByRole('heading', { name: 'Pair this tab' }).waitFor();
  const input = page.getByLabel('Pairing code', { exact: true });
  await expect(input).toBeVisible();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(page.locator('.activity,.decision,.focus-record,.action-rail')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Pair tab', exact: true })).toBeEnabled();
}
async function clean(page: Page) {
  // Next 16.5.1 creates a live region using CSSOM after hydration. Pin its
  // exact host and shadow structure. No other element may carry a style.
  const cleanState = await page.evaluate(async () => {
    const hosts = document.querySelectorAll('next-route-announcer');
    const host = hosts.item(0);
    const shadow = host?.shadowRoot;
    const live = shadow?.firstElementChild;
    const expectStyle = document.createElement('div');
    expectStyle.style.cssText =
      'position:absolute;border:0;height:1px;margin:-1px;padding:0;width:1px;clip:rect(0 0 0 0);overflow:hidden;white-space:nowrap;word-wrap:normal';
    const styled = document.querySelectorAll('[style]');
    return {
      address: !location.search && !location.hash,
      cookies: !document.cookie,
      storage: !localStorage.length && !sessionStorage.length,
      databases: !(await indexedDB.databases()).length,
      cache: !(await caches.keys()).length,
      worker: !navigator.serviceWorker?.controller,
      contents: !document.querySelector('iframe,form,object,embed,input[type=password]'),
      styles: styled.length === 1 && styled.item(0) === host,
      announcer:
        hosts.length === 1 &&
        host.parentElement === document.body &&
        !host.childNodes.length &&
        host.attributes.length === 1 &&
        host.getAttribute('style') === 'position: absolute;' &&
        shadow?.childNodes.length === 1 &&
        live instanceof HTMLDivElement &&
        live.id === '__next-route-announcer__' &&
        live.role === 'alert' &&
        live.ariaLive === 'assertive' &&
        live.attributes.length === 4 &&
        !live.childNodes.length &&
        !live.shadowRoot &&
        live.getAttribute('style') === expectStyle.getAttribute('style'),
    };
  });
  assert(cleanState.address);
  assert(cleanState.cookies);
  assert(cleanState.storage);
  assert(cleanState.databases);
  assert(cleanState.cache);
  assert(cleanState.worker);
  assert(cleanState.contents);
  assert(cleanState.styles);
  assert(cleanState.announcer);
}
async function opened(
  context: BrowserContext,
  origin: string,
  issues: string[],
  scripts: Set<string>,
  entry: '/' | '/start/' | '/overview/' | '/investigations/' = '/',
) {
  await context.routeWebSocket('**/*', (socket) => {
    issues.push('socket');
    void socket.close();
  });
  context.on('serviceworker', () => issues.push('worker'));
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const isApi = url.pathname.startsWith('/local/v1/');
    const headers = await req.allHeaders();
    if (
      url.origin !== origin ||
      url.search ||
      url.hash ||
      !(
        assets.files[url.pathname] ||
        isApi ||
        (req.isNavigationRequest() &&
          req.method() === 'GET' &&
          (url.pathname === entry ||
            (entry === '/overview/' && url.pathname === '/investigations/')))
      ) ||
      (isApi &&
        ((req.method() !== 'GET' && headers.origin !== origin) ||
          headers.cookie ||
          headers.referer ||
          headers['x-freezeci-contract'] !== build.contract)) ||
      (!isApi && (headers.authorization || headers.cookie))
    ) {
      issues.push('network');
      await route.abort();
      return;
    }
    if (url.pathname.endsWith('.js')) scripts.add(url.pathname);
    await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', () => issues.push('page'));
  page.on('worker', () => issues.push('worker'));
  page.on('websocket', () => issues.push('socket'));
  page.on('console', (m) => {
    if (m.text() === 'policy-violation') issues.push('policy');
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && ![401, 404, 409].includes(res.status())) {
      console.log('M18 status', res.status(), res.request().resourceType());
      issues.push('reply');
    }
  });
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', () => console.error('policy-violation')),
  );
  const response = await page.goto(origin + entry);
  assert(response);
  assert.equal(response.status(), 200);
  assert.equal((await response.allHeaders())['content-security-policy'], assets.csp);
  await expect(page.getByLabel('Pairing code', { exact: true })).toBeEnabled();
  await expect(page.locator('.topline')).toBeVisible();
  await expect(page.locator('.topline :is(input,button,select,fieldset)')).toHaveCount(0);
  await expect(page.locator('.paired')).toHaveAttribute('data-palette', 'System');
  return page;
}
async function exercise(browser: Browser, width: number, height: number, audit: boolean) {
  const items = Array.from({ length: 51 }, row);
  // Ensure narrow rows cannot identify a receipt by a shared prefix.
  if (width === 320) {
    for (const [i, item] of items.slice(0, 2).entries()) {
      const id = 'db4d59ac-3210-4000-8000-00000000000' + i;
      items[i] = { ...item, operation: id, receipt: { ...item.receipt!, id } };
    }
  }
  const fixture = sample(items);
  const host = await start(fixture.api, assets, 0);
  let context: BrowserContext | undefined;
  const scripts = new Set<string>(),
    issues: string[] = [];
  try {
    context = await browser.newContext({
      viewport: { width, height },
      strictSelectors: true,
      bypassCSP: false,
      serviceWorkers: 'block',
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'dark',
      reducedMotion: 'reduce',
    });
    const page = await opened(context, host.origin, issues, scripts);
    async function skip() {
      const before = page.url();
      await page.getByRole('link', { name: 'Skip to main' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('main')).toBeFocused();
      assert.equal(page.url(), before);
    }
    if (audit) await page.evaluate(axe.source);
    const carbon = 'rgb(25, 27, 30)',
      frost = 'rgb(248, 250, 252)';
    for (const colorScheme of ['dark', 'light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('.paired')).toHaveCSS(
        'background-color',
        colorScheme === 'light' ? frost : carbon,
      );
      assert(!(await metrics(page)).overflow);
      if (audit) await checkAxe(page);
    }
    const entry = page.getByLabel('Pairing code', { exact: true });
    const submit = page.getByRole('button', { name: 'Pair tab', exact: true });
    await expect(page.getByText('Tab not paired', { exact: true })).toBeVisible();
    await expect(entry).toHaveAttribute('type', 'password');
    await expect(entry).toHaveAttribute('autocomplete', 'off');
    await expect(entry).toHaveAttribute('maxlength', '32');
    await expect(entry).toHaveAccessibleDescription(/32 characters.*60 seconds/);
    await expect(page.locator('.activity,.decision,.focus-record,.action-rail')).toHaveCount(0);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const fieldBox = await entry.boundingBox();
    const buttonBox = await submit.boundingBox();
    assert(fieldBox && buttonBox && fieldBox.height >= 44 && buttonBox.height >= 44);
    if (width <= 390) {
      assert(buttonBox.y >= fieldBox.y + fieldBox.height && buttonBox.x === fieldBox.x);
      assert(Math.abs(fieldBox.width - buttonBox.width) < 1);
    } else {
      assert(buttonBox.x >= fieldBox.x + fieldBox.width && Math.abs(buttonBox.y - fieldBox.y) < 1);
    }
    const help = page.locator('.pair-help summary');
    await help.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.pair-help details p')).toBeVisible();
    assert(!(await metrics(page)).overflow);
    await page.keyboard.press('Enter');
    await expect(page.locator('.pair-help details p')).toBeHidden();
    await skip();
    await page.getByRole('link', { name: 'Skip to main' }).focus();
    await page.keyboard.press('Tab');
    const input = page.getByLabel('Pairing code', { exact: true });
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('outline-width', '3px');
    await expect(input).toHaveCSS('outline-color', 'rgb(197, 180, 255)');
    await input.fill('abcd');
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toContainText('32 lowercase');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.fill('ABC');
    await expect(input).toHaveAttribute('aria-invalid', 'false');
    await expect(page.getByRole('status')).toBeEmpty();
    await submit.click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    assert.equal(host.ids().length, 0);
    assert.equal(fixture.tally().checks, 0);
    console.log('M182 phase browser-pair');
    const now = performance.now();
    const code = host.issue();
    const [firstPage] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === host.origin + '/local/v1/operations' && r.request().method() === 'GET',
      ),
      pair(page, code),
    ]);
    const elapsed = Math.round(performance.now() - now);
    assert.equal(host.ids().length, 1);
    await skip();
    await expect(page.getByRole('heading', { name: 'Capture activity' })).toBeVisible();
    assert.equal(firstPage.status(), 200);
    assert(!firstPage.headers()['content-encoding']);
    const bytes = (await firstPage.body()).length;
    assert(bytes > 0 && bytes <= 262144);
    assert.equal(bytes, Number(firstPage.headers()['content-length']));
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    assert(!(await page.content()).includes(code));
    await clean(page);
    const first = await metrics(page);
    assert(first.css && first.fonts && first.transfer && !first.overflow);
    const counts = Array.from(scripts, (path) => inventory.read(path)!.body);
    const gzip =
      inventory.manifest.inlineBytes +
      counts.reduce((n, r) => n + gzipSync(r, { level: 9 }).length, 0);
    const raw = inventory.manifest.inlineRaw + counts.reduce((n, r) => n + r.length, 0);
    assert(counts.length && gzip <= 350 * 1024);
    const action = (name: string) => page.getByRole('button', { name, exact: true });
    const activity = page.getByRole('heading', { name: 'Capture activity' });
    const offline = () => page.evaluate(() => window.dispatchEvent(new Event('offline')));
    if (!audit && width === 1440) {
      // Hold the real host's snapshot checks after request authentication.
      // Keep the browser's single network guard and its continuation intact.
      await action('Refresh activity').focus();
      const check = fixture.api.check;
      const pending: Array<() => void> = [];
      fixture.api.check = async () => {
        const current = await check();
        if (pending.length < 2)
          await new Promise<void>((resolve) => {
            pending.push(resolve);
          });
        return current;
      };
      try {
        console.log('M182 phase browser-mask');
        await offline();
        await expect.poll(() => pending.length).toBe(1);
        await expect(activity).toBeHidden();
        await expect(page.locator('main')).toBeFocused();
        const outside = page.getByRole('link', { name: 'Skip to main' });
        await outside.focus();
        await offline();
        console.log('M182 phase browser-recheck');
        pending[0]!();
        await expect.poll(() => pending.length).toBe(2);
        await expect(activity).toBeHidden();
        await expect(outside).toBeFocused();
        console.log('M182 phase browser-restore');
        pending[1]!();
        await expect(activity).toBeVisible();
        await expect(outside).toBeFocused();
      } finally {
        fixture.api.check = check;
        for (const resume of pending) resume();
      }
    } else {
      const checked = page.waitForResponse(
        (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
      );
      await offline();
      await checked;
    }
    await expect(activity).toBeVisible();
    const rows = page.locator('.activity ol li');
    await expect(rows).toHaveCount(50);
    await expect(page.locator('.record-cue')).toBeVisible();
    const columns = page.locator('.activity .column-names');
    if (await columns.isVisible()) {
      const headings = await columns.locator('span').allTextContents();
      assert.deepEqual(headings, ['Operation', 'Reference', 'Outcome', 'Created (UTC)']);
      const cells = rows.first().getByRole('button');
      for (const [i, selector] of ['.operation-name', 'code', 'strong', 'time'].entries()) {
        const title = await columns.locator('span').nth(i).boundingBox();
        const field = await cells.locator(selector).boundingBox();
        assert(title && field && field.x >= title.x - 2 && field.x < title.x + title.width);
      }
    } else if (width <= 390) await expect(page.locator('.empty-receipt')).toBeHidden();
    if (!audit) console.log('M182 page', width, await rows.count(), bytes);
    await action('Older records').click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole('button').click();
    await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
    await expect(page.getByLabel('Selected operation').locator('.receipt-id')).toHaveCount(1);
    await expect(page.locator('.record-cue')).toHaveCount(0);
    await expect(page.getByLabel('Selected operation')).toContainText('Decision unavailable');
    if (!audit) {
      await action('Focus on details').click();
      await expect(rows.first()).toBeHidden();
      await expect(page.locator('.receipt')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(action('Focus on details')).toBeFocused();
      await expect(rows.first()).toBeVisible();
      if (width === 1440) {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await action('Minimize motion').click();
        await expect(action('Resize panes')).toHaveCSS('transition-duration', '0s');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await action('Minimize motion').click();
        await action('Resize panes').click();
        const widthInput = page.getByLabel('List width');
        await widthInput.press('ArrowLeft');
        await expect(widthInput).toHaveValue('64');
        await action('Use saved layout').click();
        await expect(widthInput).toHaveCount(0);
      }
    }
    await action('Refresh activity').click();
    await expect(rows).toHaveCount(50);
    if (audit) {
      for (const colorScheme of ['light', 'dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('.topline fieldset')).toHaveCount(0);
        await expect(page.locator('.paired')).toHaveCSS(
          'background-color',
          colorScheme === 'light' ? frost : carbon,
        );
        const ink = await page.locator('.paired').evaluate((el) => getComputedStyle(el).color);
        const secondary = page.locator('button.quiet-action:enabled');
        await expect(secondary).toHaveCount(3);
        assert(
          await secondary.evaluateAll(
            (items, color) =>
              items.length === 3 && items.every((el) => getComputedStyle(el).color === color),
            ink,
          ),
        );
        await checkAxe(page);
      }
    }
    if (!audit && (width === 1440 || width === 320)) {
      const record = (index: number) => rows.nth(index).getByRole('button');
      await record(0).click();
      await expect(action('Previous operation')).toBeDisabled();
      await expect(action('Next operation')).toBeEnabled();
      await action('Next operation').click();
      await expect(record(1)).toHaveAttribute('aria-current', 'true');
      const panel = page.locator('.receipt');
      await expect(panel).toBeFocused();
      if (width === 1440) {
        await expect(panel).toHaveCSS('position', 'sticky');
        await page.setViewportSize({ width, height: 300 });
        await expect(panel).not.toHaveCSS('position', 'sticky');
        await page.setViewportSize({ width, height });
        await expect(panel).toHaveCSS('position', 'sticky');
        await expect(panel).toBeFocused();
      } else {
        await expect(panel).not.toHaveCSS('position', 'sticky');
      }
      const selectedId = await record(1).locator('code').innerText();
      await expect(panel).toContainText(selectedId);
      const samePrefix = (await rows.locator('code').allTextContents()).filter((id) =>
        id.startsWith(selectedId.slice(0, 8)),
      );
      if (width === 320) assert.equal(samePrefix.length, 2);
      if (samePrefix.length === 1)
        await expect(panel.locator('.short-id')).toHaveText(selectedId.slice(0, 8) + '…');
      else await expect(panel.locator('.short-id')).toHaveCount(0);
      await action('Back to row').click();
      await expect(record(1)).toBeFocused();
      await action('Previous operation').click();
      await expect(record(0)).toHaveAttribute('aria-current', 'true');
      await expect(panel).toBeFocused();
      await expect(action('Previous operation')).toBeDisabled();
      assert(!(await metrics(page)).overflow);
      await action('Find an operation').click();
      await page.getByRole('searchbox').fill('no-such-operation');
      await expect(rows).toHaveCount(0);
      await action('Clear filters').click();
      await expect(rows).toHaveCount(50);
      await page.getByLabel('Filter by outcome').selectOption('Failed');
      await expect(rows).toHaveCount(0);
      await action('Close filters').click();
      await expect(rows).toHaveCount(50);
      await action('Overview').click();
      await expect(page.getByLabel('Project status')).toContainText('not inspected');
      await expect(page.getByLabel('Project status')).toContainText('More than 50 operations');
      await expect(page.getByLabel('Project status')).toContainText('From local operation records');
      await expect(page.locator('.host-check time')).toHaveText(/ UTC$/);
      assert(!(await metrics(page)).overflow);
      await page.keyboard.press('Control+k');
      const query = page.getByRole('combobox', { name: 'Search commands' });
      await expect(query).toBeFocused();
      const drawer = page.getByRole('dialog', { name: 'Commands' });
      const bounds = await drawer.boundingBox();
      assert(bounds && Math.abs(bounds.x + bounds.width - width) < 1 && bounds.y === 0);
      if (width === 320) assert.equal(bounds.width, 320);
      await expect(drawer.locator('.command-scope')).toContainText('Overview');
      if (width === 320) await page.setViewportSize({ width, height: 480 });
      await query.press('End');
      await expect(drawer.locator('.command-count')).toContainText('6 of 6');
      await expect(drawer.locator('[role="option"][aria-selected="true"]')).toBeInViewport({
        ratio: 0.99,
      });
      await expect(query).toBeFocused();
      await expect(query).toBeInViewport({ ratio: 0.99 });
      if (width === 320) await page.setViewportSize({ width, height });
      await query.fill('activity');
      await expect(query).toHaveAttribute('aria-activedescendant', 'cmd-activity');
      await query.fill('cancel');
      await expect(page.getByRole('option')).toHaveAttribute('aria-disabled', 'true');
      await query.press('Enter');
      await expect(query).toBeVisible();
      await query.press('Escape');
      await expect(query).toBeHidden();
      await page.getByRole('button', { name: /Search commands/ }).click();
      await expect(query).toHaveValue('');
      await query.fill('theme');
      await query.press('Enter');
      const compact = page.getByRole('radio', { name: 'Compact', exact: true });
      await expect(compact).not.toBeChecked();
      const settingsSearch = page.getByRole('searchbox', { name: 'Find a setting' });
      await settingsSearch.fill('dark');
      await expect(page.locator('.display-row')).toHaveAttribute('data-setting', 'theme');
      assert(!(await metrics(page)).overflow);
      await action('Clear search').click();
      await expect(settingsSearch).toBeFocused();
      if (width === 1440) {
        const portable = page.locator('.portable-view');
        await portable.locator('summary').click();
        const code = portable.getByRole('textbox');
        for (const invalid of [
          'FC2/Frost/Compact/100/System',
          'FC1/Frost/Compact/100/System/admin',
          'FC1/Frost/Compact/101/System',
        ]) {
          await code.fill(invalid);
          await action('Preview display code').click();
          await expect(code).toHaveValue('');
          await expect(portable).toContainText('Invalid display code');
          await expect(compact).not.toBeChecked();
        }
        await code.fill('FC1/Frost/Compact/100/Reduced');
        await action('Preview display code').click();
        await expect(compact).toBeChecked();
        await expect(action('Save appearance')).toBeDisabled();
        await action('Discard changes').click();
        await expect(compact).not.toBeChecked();
        if (await portable.locator('input').isVisible()) await portable.locator('summary').click();
        await settingsSearch.focus();
      }
      await page.getByText('Compact', { exact: true }).click();
      // Compare computed styles in the actual export. The isolated React
      // harness exercises the draft and keyboard state without application CSS.
      const editor = page.locator('.appearance');
      await editor.getByText('Frost', { exact: true }).click();
      await action('Compare previews').click();
      const comparison = editor.locator('.reading-comparison');
      const original = comparison.getByLabel('Before editing', { exact: true });
      const proposed = comparison.getByLabel('Preview', { exact: true });
      await expect(proposed).toHaveCSS('color-scheme', 'light');
      await expect(proposed.locator('.sample-summary')).toHaveText(/^[1-8] of 8 rows fit/);
      if (width === 1440) {
        await expect(original.locator('.sample-summary')).toContainText('6 of 8 rows fit');
        await expect(proposed.locator('.sample-summary')).toContainText('7 of 8 rows fit');
      }
      await expect(action('Replay motion')).toHaveAttribute('aria-disabled', 'true');
      await expect(editor).toContainText('Your device requests reduced motion.');
      await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
      await expect(editor).toContainText('Forced colors are active.');
      await expect(action('Replay motion')).toHaveAttribute('aria-disabled', 'true');
      await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
      await expect(action('Replay motion')).toHaveAttribute('aria-disabled', 'false');
      const replay = await proposed.evaluateHandle((el) => {
        const events: string[] = [];
        el.addEventListener('animationstart', (event) => {
          if (event instanceof AnimationEvent) events.push(event.animationName);
        });
        return events;
      });
      await action('Replay motion').click();
      await expect.poll(() => replay.evaluate((events) => events.length)).toBe(1);
      await expect(comparison).toHaveAttribute('data-playing', 'false');
      assert.deepEqual(await replay.evaluate((events) => events), ['reveal-edge']);
      await replay.dispose();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(action('Replay motion')).toHaveAttribute('aria-disabled', 'true');
      const background = await original.evaluate((el) => getComputedStyle(el).backgroundColor);
      await expect(proposed).not.toHaveCSS('background-color', background);
      const inset = await original
        .locator('li')
        .first()
        .evaluate((el) => getComputedStyle(el).paddingTop);
      await expect(proposed.locator('li').first()).not.toHaveCSS('padding-top', inset);
      assert(!(await metrics(page)).overflow);
      await action('Undo Density').click();
      await expect(proposed.locator('li').first()).toHaveCSS('padding-top', inset);
      if (width === 1440)
        await expect(proposed.locator('.sample-summary')).toContainText('6 of 8 rows fit');
      await action('Undo Theme').click();
      await expect(proposed).toHaveCSS('background-color', background);
      await expect(
        editor
          .locator('[data-setting="theme"]')
          .getByRole('radio', { name: 'System', exact: true }),
      ).toBeFocused();
      await action('Compare previews').click();
      await page.getByText('Compact', { exact: true }).click();
      await expect(action('Operations')).toHaveAttribute('aria-disabled', 'true');
      await expect(action('Save appearance')).toBeDisabled();
      await action('Validate changes').click();
      await expect(action('Save appearance')).toBeEnabled();
      assert(!(await metrics(page)).overflow);
      const summary = editor.locator('.display-summary');
      if (width === 1440) {
        await expect(summary).toHaveCSS('position', 'sticky');
        // Check every edge and hit-test the painted bar. Fractional CSS
        // dimensions can round differently in an intersection ratio.
        await expect(summary).toBeVisible();
        const box = await summary.boundingBox();
        assert(box && box.width > 0 && box.height > 0);
        assert(box.x >= 0 && box.y >= 0);
        assert(box.x + box.width <= width && box.y + box.height <= height);
        assert(
          await summary.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return [rect.left + 2, rect.right - 2].every((x) =>
              [rect.top + 2, rect.bottom - 2].every((y) =>
                el.contains(document.elementFromPoint(x, y)),
              ),
            );
          }),
        );
        const reviewTitle = editor.getByRole('heading', { name: 'Review display changes' });
        await expect(reviewTitle).toBeFocused();
        const heading = await reviewTitle.boundingBox();
        assert(heading && heading.y >= box.y + box.height && heading.y + heading.height <= height);
        for (const control of [settingsSearch, action('Review · 1 unsaved change')]) {
          assert(
            await control.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              return el.contains(
                document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
              );
            }),
          );
        }
      } else {
        await expect(summary).toHaveCSS('position', 'sticky');
        const smallBox = await summary.boundingBox();
        const targetBox = await editor
          .getByRole('heading', { name: 'Review display changes' })
          .boundingBox();
        assert(
          smallBox &&
            targetBox &&
            smallBox.y >= 0 &&
            targetBox.y >= smallBox.y + smallBox.height &&
            targetBox.y + targetBox.height <= height,
        );
        await expect(action('Review · 1 unsaved change')).toBeInViewport({ ratio: 1 });
      }
      await settingsSearch.fill('font');
      await expect(editor.locator('.display-row')).toHaveCount(3);
      await action('Save appearance').click();
      await expect(page.getByRole('status')).toContainText('Appearance saved');
      await action('Operations').click();
      await expect(rows).toHaveCount(50);
      await action('Appearance').click();
      await expect(compact).toBeChecked();
      await expect(settingsSearch).toHaveValue('');
      await page.getByText('Spacious', { exact: true }).click();
      await action('Discard changes').click();
      await expect(compact).toBeChecked();
      await action('Operations').click();
      await expect(activity).toBeVisible();
      await clean(page);
      assert.equal(fixture.requests.length, 0);
      await page.waitForResponse(
        (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
      );
    }
    await page.emulateMedia({ forcedColors: 'active' });
    await action('New pin request').focus();
    assert.equal(
      await action('New pin request').evaluate((el) => getComputedStyle(el).transform),
      'none',
    );
    assert(!(await metrics(page)).overflow);
    await page.emulateMedia({ forcedColors: 'none' });
    console.log('M182 phase browser-review');
    await action('New pin request').press('Enter');
    await expect(page.getByLabel('Terminal decision')).toContainText('0123456789ab');
    assert.equal(fixture.tally().changes, 0);
    if (audit) await checkAxe(page);
    fixture.approve();
    await action('Submit approved pin').waitFor();
    await action('Submit approved pin').click();
    await expect(page.getByLabel('Selected operation')).toContainText('Queued');
    const id = fixture.requests[0]!;
    assert.equal(fixture.requests.length, 1);
    const next = row();
    next.operation = id;
    next.receipt!.id = id;
    fixture.records.set(id, next);
    await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
    assert.equal(fixture.tally().changes, 1);
    if (audit) await checkAxe(page);
    await clean(page);
    const cdp = await context.newCDPSession(page);
    const heap: number[] = [];
    for (let i = 0; i < 3; i++) {
      await delay(1000);
      const memory = await cdp.send('Runtime.getHeapUsage');
      heap.push(memory.usedSize);
    }
    await cdp.detach();
    const middle = heap.sort((a, b) => a - b)[1]!;
    if (!audit) assert(middle <= 60 * 1048576);
    assert.equal(context.pages().length, 1);
    assert.deepEqual(issues, []);
    assert.equal(counts.length, scripts.size);
    await action('End session').click();
    await unpaired(page);
    await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
    assert.equal(host.ids().length, 0);
    await expect(rows).toHaveCount(0);
    await expect(page.locator('li button')).toHaveCount(0);
    await expect(page.locator('.pair-steps [aria-current="step"]')).toBeVisible();
    if (!audit)
      console.log(
        'M182 view',
        width,
        height,
        gzip,
        raw,
        first.transfer,
        first.css,
        first.fonts,
        elapsed,
        middle,
        heap[2],
        first.nodes,
      );
    else console.log('M182 axe', width, 8, middle);
  } finally {
    try {
      await context?.close();
    } finally {
      await host.close();
    }
    for (const issue of new Set(issues)) console.log('M182 issue ' + issue);
  }
  assert.deepEqual(issues, []);
  assert(fixture.tally().closed);
}
async function interruptions(browser: Browser) {
  for (const mode of [
    'revoke',
    'hidden',
    'offline',
    'freeze',
    'history',
    'delayed',
    'lost',
    'absent',
    'trust',
    'disconnect',
  ] as const) {
    const fixture = sample(),
      host = await start(fixture.api, assets, 0);
    let context: BrowserContext | undefined;
    const issues: string[] = [];
    try {
      context = await browser.newContext({ serviceWorkers: 'block', bypassCSP: false });
      const page = await opened(context, host.origin, issues, new Set());
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await pair(page, host.issue());
      console.log('M182 phase fault-' + mode);
      if (mode === 'delayed') {
        let seen!: () => void;
        const started = new Promise<void>((r) => {
          seen = r;
        });
        let resume!: () => void;
        const release = new Promise<void>((r) => {
          resume = r;
        });
        await page.route('**/local/v1/capabilities', async (route) => {
          seen();
          await release;
          await route.abort().catch(() => {});
        });
        await Promise.race([
          started,
          delay(6000).then(() => {
            throw Error('renewal absent');
          }),
        ]);
        await button('End session').click();
        try {
          await page.getByText('This tab was revoked.').waitFor();
        } finally {
          resume();
        }
        assert.equal(host.ids().length, 0);
      } else if (mode === 'absent' || mode === 'lost' || mode === 'disconnect') {
        await button('New pin request').click();
        await page.getByLabel('Terminal decision').waitFor();
        fixture.approve();
        let count = 0;
        const retries: number[] = [];
        if (mode === 'disconnect') {
          await page.route('**/events', async (route) => {
            count++;
            retries.push(performance.now());
            if (count <= 2) await route.abort();
            else await route.fallback();
          });
        } else if (mode === 'absent')
          await page.route('**/local/v1/operations', async (route) => {
            if (route.request().method() !== 'POST') return route.fallback();
            count++;
            await route.abort();
          });
        if (mode === 'lost') {
          const label = await page
            .getByLabel('Terminal decision')
            .locator('.identifier')
            .textContent();
          const id = /^New operation · ([a-f0-9-]{36})$/.exec(label ?? '')?.[1];
          assert(id);
          await dropAccepted(page, host.origin, id);
          assert.deepEqual(fixture.requests, [id]);
        } else await button('Submit approved pin').click();
        if (mode === 'absent') {
          await button('Check outcome').click();
          await expect(page.getByRole('status')).toContainText('still unknown');
          await expect(button('New pin request')).toBeDisabled();
          assert.equal(fixture.tally().changes, 0);
        } else {
          await expect.poll(() => fixture.tally().changes).toBe(1);
          if (mode === 'disconnect') {
            await expect.poll(() => count, { timeout: 8000 }).toBe(3);
            const delays = retries.slice(1).map((v, i) => Math.ceil(v - retries[i]!));
            assert.equal(delays.length, 2);
            assert(delays[0]! >= 449 && delays[1]! >= 899);
            console.log('M182 reconnect', count, ...delays);
          }
          await expect(page.getByLabel('Selected operation')).toContainText('Queued');
          assert.equal(fixture.requests.length, 1);
        }
        if (mode === 'absent') assert.equal(count, 1);
        await button('End session').click();
      } else if (mode === 'hidden' || mode === 'history' || mode === 'freeze') {
        await page.evaluate((kind) => {
          if (kind === 'history')
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
          else if (kind === 'hidden') {
            Object.defineProperty(document, 'visibilityState', {
              value: 'hidden',
              configurable: true,
            });
            document.dispatchEvent(new Event('visibilitychange'));
            Reflect.deleteProperty(document, 'visibilityState');
          } else document.dispatchEvent(new Event('freeze'));
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        }, mode);
      } else if (mode === 'offline') await context.setOffline(true);
      else if (mode === 'trust') fixture.deny();
      else host.all();
      await unpaired(page);
      if (!['hidden', 'offline', 'freeze', 'history'].includes(mode)) {
        assert.equal(host.ids().length, 0);
      }
      assert(![...fixture.records.keys()].some((id) => page.url().includes(id)));
      assert.deepEqual(issues, []);
    } finally {
      try {
        await context?.close();
      } finally {
        await host.close();
      }
      for (const issue of new Set(issues)) console.log('M182 issue ' + issue);
    }
    assert.equal(host.ids().length, 0);
  }
}

// Exercise the real setup service on the same protected loopback and exported
// browser bundle as the activity flow. Only the optional disposable synthetic workspace is opened.
async function firstRun(browser: Browser, root?: string) {
  const session = await openWelcome(root, () => true);
  const host = await start(session, assets, 0);
  let context: BrowserContext | undefined;
  const issues: string[] = [];
  try {
    context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const page = await opened(context, host.origin, issues, new Set(), '/start/');
    const input = page.getByLabel('Pairing code', { exact: true });
    await input.fill(host.issue());
    await input.press('Enter');
    const local = page.getByRole('button', { name: /Review a local project/ });
    const adoption = page.locator('.welcome .exchange-panel');
    await adoption.locator('summary').click();
    await adoption.getByRole('button', { name: '2 · Review' }).click();
    await expect(adoption).toContainText('freezeci exchange adopt');
    await adoption.getByRole('button', { name: '3 · Outcome' }).click();
    await adoption.getByRole('combobox').selectOption('interrupted');
    await expect(adoption).toContainText('freezeci storage recover OPERATION');
    await expect(adoption.locator('input')).toHaveCount(0);
    await adoption.locator('summary').click();
    if (root) {
      await local.click();
      await expect(page.getByRole('heading', { name: 'checkout', exact: true })).toBeFocused();
      const trace = page.locator('dl > div').filter({ hasText: 'Browser trace' });
      await expect(trace).toContainText('Built-in default');
      await expect(trace).toContainText('Excluded');
      await expect(page.locator('dl > div').filter({ hasText: 'CI capture' })).toContainText(
        'freezeci.yaml',
      );
      await expect(page.locator('.welcome')).not.toContainText('test-db-reader');
      await page.getByRole('button', { name: 'Verify declarations' }).click();
      await expect(page.locator('.next-source')).toContainText('Declarations unchanged');
      await page.evaluate(axe.source);
      await checkAxe(page);
      await clean(page);
      await page.getByRole('button', { name: /Choose a source/ }).click();
      await local.click();
      await expect(trace).toBeVisible();
      writeFileSync(root + '/package.json', '{}');
      await page.getByRole('button', { name: 'Verify declarations' }).click();
      await expect(page.locator('.welcome [role="alert"]')).toContainText('Selection changed');
      await expect(page.locator('.welcome dl')).toHaveCount(0);
      await expect(local).toBeFocused();
    } else {
      await expect(local).toBeDisabled();
      await page.evaluate(axe.source);
      await checkAxe(page);
      await clean(page);
      for (const [name, width, palette] of [
        ['Checkout', 320, 'Carbon'],
        ['Inventory reservation', 1440, 'Frost'],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: palette === 'Carbon' ? 'dark' : 'light' });
        const option = page.getByRole('button', { name: new RegExp(name) });
        await option.click();
        await expect(page.getByRole('heading', { name, exact: true })).toBeFocused();
        await page.getByRole('button', { name: 'Verify declarations' }).click();
        await expect(page.locator('.next-source')).toBeFocused();
        await expect(page.locator('.next-source')).toContainText('Sample definition checked');
        await expect(page.locator('.next-source')).toContainText(
          'capture run --profile ' + (width === 320 ? 'checkout' : 'reservation'),
        );
        assert(!(await metrics(page)).overflow);
        await checkAxe(page);
        await page.getByRole('button', { name: /Choose a source/ }).click();
        await expect(option).toBeFocused();
      }
    }
    await page.getByRole('button', { name: 'End session' }).click();
    await unpaired(page);
    await expect(page.locator('.welcome')).toHaveCount(0);
    assert.equal(host.ids().length, 0);
    assert.deepEqual(issues, []);
  } finally {
    try {
      await context?.close();
    } finally {
      await host.close();
    }
  }
}

// Only the native source is simulated. Requests still use the protected
// companion, real tab authority, opaque handles and the shipped application.
async function historyRoute(browser: Browser) {
  const fixture = sample();
  const current = await fixture.api.check();
  fixture.api.check = async () => ({ ...current, history: true, workingCopies: true });
  const anchor = randomUUID();
  const localCopy = randomUUID();
  let stored = 6000000000;
  fixture.api.storage = async () => ({
    images: 4000000000,
    databases: 2000000000,
    logical: stored,
    uniquePayload: stored,
    deduplicationSavings: 0,
    physical: stored,
    reserved: 100000000,
    capacity: 10000000000,
    minimumFree: 536870912,
    recoveryHeadroom: 4194304,
    available: 9900000000 - stored,
    diskFree: 20000000000,
    workingVolumesLastObserved: 0,
    checkpoints: 0,
    pinned: 0,
    staged: 0,
    quarantined: 0,
    pendingDeletion: 0,
    backup: 0,
    totalLibrary: stored,
    externalStaging: 0,
    residualFiles: 0,
    missingOrWrongLength: 0,
    transferReservations: 0,
    retentionDays: 7,
    warningPercent: 80,
    criticalPercent: 95,
  });
  let running = false,
    listed = true;
  const restorePoint = randomUUID();
  fixture.api.checkpoints = async () => ({
    compareRows: false,
    more: false,
    items: listed
      ? [
          {
            id: restorePoint,
            number: 1,
            label: 'before-edit',
            generation: 2,
            revision: 1,
            created: 1,
            bytes: 4096,
            mode: 'database-only',
            replacement: false,
            parent: null,
            ancestor: false,
            dependents: 0,
          },
        ]
      : [],
  });
  fixture.api.environments = async () => ({
    capture: anchor,
    checkpoints: true,
    more: false,
    items: [
      {
        copy: localCopy,
        generation: 2,
        revision: 1,
        number: 1,
        mode: 'database-only',
        phase: running ? 'running' : 'stopped',
        recovery: 'none',
        lastActive: 1,
        verified: false,
        modified: true,
        verifiedAt: null,
        diskBytes: 4194304,
        edits: 1,
        replacement: false,
        editDatabase: false,
        lastEdit: null,
        reviewDatabase: false,
        reviewFacts: false,
        origin: 'original',
        fromGeneration: null,
        lastAction: 'restore',
        outcome: 'complete',
        verification: { passed: 3, failed: 0, skipped: 1 },
        reviewRuns: false,
        reviewLogs: false,
        reviewApplication: false,
        prepared: null,
        controls: running ? ['env stop'] : ['env resume', 'env remove'],
        idleMinutes: 0,
      },
    ],
  });
  const native = randomUUID(),
    project = randomUUID(),
    investigation = randomUUID(),
    imageId = randomUUID();
  let searches = 0;
  fixture.api.saved = async () => ({
    revision: '5'.repeat(64),
    views: [],
    collections: [{ name: 'Checkout review', size: 1 }],
  });
  let showAnchor = false;
  fixture.api.pairedCapture = (capture) => capture === anchor;
  fixture.api.canRestore = (capture) => capture === anchor;
  const filters: string[] = [];
  fixture.api.search = async (_gate, _epoch, _revision, query) => {
    if (query.collection) filters.push(query.collection.name);
    else if (query.repository === '718') filters.push(query.revision ?? String(query.pullRequest));
    searches++;
    return {
      revision: current.revision,
      observedAt: Date.now(),
      items:
        query.pinned === true
          ? []
          : [
              {
                id: showAnchor ? anchor : native,
                project,
                manifest: (showAnchor ? 'e' : 'c').repeat(64),
                investigation,
                created: new Date(1).toISOString(),
                reviewAt: Date.now() + 60000,
                saved: 2,
                relationship: 'none',
                related: null,
                comparisonOf: null,
                repository: showAnchor ? null : '718',
                branch: null,
                revision: 'b'.repeat(40),
                pullRequest: showAnchor ? null : 184,
                run: null,
                test: 'checkout-confirms',
                pinned: false,
                status: 'failed',
                completeness: 'complete',
                availability: showAnchor ? 'original' : 'database-only',
                trust: 'verified',
                retry: 0,
              },
            ],
      next: null,
    };
  };

  const source = randomUUID();
  const entry = {
    id: source,
    role: 'database',
    requiredFor: 'both',
    state: 'present',
    reason: null,
    bytes: 12,
    sha256: 'f'.repeat(64),
  } as const;
  fixture.api.inspect = async (_gate, _revision, id) => {
    assert.equal(id, showAnchor ? anchor : native);
    return {
      timing: {
        detectedAt: 1,
        exportStart: 1,
        snapshotAt: 1,
        exportEnd: 2,
        cleanupStart: null,
        cleanupEnd: null,
        before: null,
        after: null,
        cleanup: 'unknown',
        writes: 'unknown',
        order: 'unproved',
      },
      status: 'failed',
      test: 'checkout-confirms',
      origin: showAnchor ? 'local' : 'github-actions',
      selection: showAnchor ? 'original' : 'database-only',
      retry: 0,
      expected: 'passed',
      assertion: 'mismatch',
      created: 1,
      finalized: 2,
      reviewAt: 3,
      completeness: 'complete',
      pinned: false,
      manifest: (showAnchor ? 'e' : 'c').repeat(64),
      signer: 'd'.repeat(64),
      components: [
        entry,
        { ...entry, id: imageId, role: 'image', requiredFor: 'full', state: 'omitted' },
      ],
    };
  };
  const host = await start(fixture.api, assets, 0);
  const issues: string[] = [];
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
    });
    const scripts = new Set<string>();
    const page = await opened(context, host.origin, issues, scripts, '/overview/');
    const field = page.getByLabel('Pairing code', { exact: true });
    await field.fill(host.issue());
    await field.press('Enter');
    await expect(page.getByRole('heading', { name: 'This machine', exact: true })).toBeVisible();
    await expect(page.locator('.activity')).toHaveCount(0);
    await page.evaluate(axe.source);
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const first = page.locator('.recent .attempt-row').first();
    await expect(first).toContainText('checkout-confirms');
    await expect(page.locator('.host')).toBeVisible();
    assert.equal(page.url(), host.origin + '/overview/');
    assert(
      scripts.size > 0 &&
        inventory.manifest.inlineBytes +
          Array.from(scripts).reduce(
            (total, path) => total + gzipSync(inventory.read(path)!.body, { level: 9 }).length,
            0,
          ) <=
          350 * 1024,
    );
    const count = searches;
    const selectedAt = await page.evaluate(() => performance.now());
    await first.click();
    const preview = page.locator('.attempt-preview');
    await expect(preview.locator('.layer-stack')).toContainText('Not transferred');
    if (selectedAt < 5000 && (await page.evaluate(() => performance.now())) < 9000)
      assert.equal(searches, count);
    await checkAxe(page);
    await page.keyboard.press('Escape');
    await expect(first).toBeFocused();
    await first.click();
    await click('Open investigation');
    await expect(page.locator('.investigation .component-list')).toContainText(
      'Signature verified',
    );
    assert.equal(page.url(), host.origin + '/investigation/');
    const exposure = page.locator('.investigation .exchange-panel');
    await exposure.locator('summary').click();
    await expect(exposure).toContainText('Application image bytes stay behind');
    await exposure.getByRole('radio', { name: 'Outcome log' }).check();
    await expect(exposure).toContainText('No original objects');
    await expect(exposure.getByRole('button', { name: 'Review terminal steps' })).toHaveCount(0);
    await exposure.locator('summary').click();
    const events = page.locator('.history-events');
    await expect(events.getByRole('heading', { name: 'Order unknown' })).toBeVisible();
    const tracks = page.locator('.capture-tracks');
    await expect(tracks).toBeVisible();
    await expect(tracks).toContainText('Order unknown');
    await events.getByRole('button', { name: /DB export finished/ }).click();
    await expect(tracks).toContainText('Recorded · present by size');
    await events.getByRole('button', { name: /Cleanup started/ }).click();
    await expect(events.locator('[aria-live]')).toContainText('Time unknown');
    await events.getByRole('button', { name: /Snapshot/ }).click();
    await expect(page.locator('.layer-stack [aria-pressed="true"]')).toContainText('Database');
    await expect(page.getByRole('button', { name: 'View working copies →' })).toHaveCount(0);
    await click('Bookmark event');
    await page.locator('.open-commands').click();
    const commands = page.getByRole('dialog', { name: 'Commands' });
    await expect(commands).toBeVisible();
    await expect(commands.getByRole('group', { name: 'Go to' })).toBeVisible();
    await expect(commands.getByRole('group', { name: 'Review requests' })).toHaveCount(0);
    await expect(commands.locator('#cmd-pin')).toHaveCount(0);
    await click('Close commands');
    const layer = page.locator('.layer-stack button').filter({ hasText: 'App image' });
    await layer.click();
    await expect(layer).toHaveAttribute('aria-pressed', 'true');
    await expect(events.locator('[aria-pressed="true"]')).toContainText('Snapshot');
    await expect(page.locator('.selected-layer')).toContainText('No capture time linked');
    await page.getByRole('tab', { name: 'Evidence' }).click();
    await expect(
      page.getByRole('heading', { name: 'Application image', exact: true }),
    ).toBeVisible();
    assert.equal(page.url(), host.origin + '/evidence/');
    const inspector = page.getByRole('region', { name: 'Evidence inspector' });
    const read = inspector.locator('.reader');
    const divider = inspector.getByRole('separator', { name: 'Components width' });
    await expect(read).toContainText('Omitted from import');
    await click('Bookmark component');
    const marks = page.locator('.source-marks');
    await expect(marks.locator('summary')).toContainText('Bookmarks · 2');
    await marks.locator('summary').click();
    await marks.getByRole('button', { name: 'Snapshot' }).click();
    await expect(events.locator('[aria-pressed="true"]')).toContainText('Snapshot');
    await marks.locator('summary').click();
    await marks.getByRole('button', { name: /Application image/ }).click();
    await expect(read).toContainText('Omitted from import');
    await click('Remove bookmark');
    await divider.press('ArrowRight');
    await expect(divider).toHaveAttribute('aria-valuenow', '40');
    await divider.press('Enter');
    await expect(divider).toHaveAttribute('aria-valuenow', '35');
    await read.getByRole('button', { name: /Recorded SHA-256/ }).click();
    await click('JSON');
    await expect(read.locator('[data-current="true"]')).toContainText('recordedSHA256');
    const projection = JSON.parse(await read.locator('pre').innerText());
    assert.deepEqual(Object.keys(projection), [
      'component',
      'availability',
      'requiredFor',
      'recordedBytes',
      'attempt',
      'recordedSHA256',
    ]);
    assert.equal(projection.component, 'Application image');
    await click('Properties');
    await expect(read).toContainText('Not verified');
    await click('Fields');
    await click('Layers');
    await inspector.locator('.layer-stack button').filter({ hasText: 'Database' }).click();
    await expect(read).toContainText('Size alone cannot confirm integrity');
    await click('Focus reader');
    await expect(read.locator('h2')).toBeFocused();
    await click('Next →');
    await expect(read.locator('h2')).toHaveText('Assertion');
    await expect(read.locator('.reader-limit')).toContainText('Assertion values were not retained');
    await expect(read.locator('.field-values [data-observed]')).toHaveAttribute(
      'data-observed',
      'failed',
    );
    await expect(read.locator('h2')).toBeFocused();
    await click('Next →');
    await expect(read.locator('h2')).toHaveText('Manifest summary');
    await click('← Previous');
    await page.keyboard.press('Escape');
    await expect(inspector.getByRole('button', { name: 'Focus reader' })).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await click('← Components');
    const selectedSource = inspector.locator('.source-tree [aria-pressed="true"]');
    await expect(selectedSource).toBeFocused();
    await selectedSource.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(read.locator('h2')).toHaveText('Manifest summary');
    await expect(read.locator('h2')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(selectedSource).toBeFocused();
    await inspector.locator('.source-tree button').filter({ hasText: 'Application image' }).click();
    await expect(read).toContainText('Omitted from import');
    assert(!(await metrics(page)).overflow);
    await checkAxe(page);
    await clean(page);
    await click('← Recent failures');
    assert.equal(page.url(), host.origin + '/overview/');
    await page
      .locator('.recent')
      .getByRole('button', { name: /All investigations/ })
      .click();
    await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
    await click('Filters');
    const actions = page.getByRole('button', { name: /Actions for checkout-confirms/ });
    await actions.click();
    const menu = page.getByRole('dialog', { name: 'checkout-confirms', exact: true });
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(actions).toBeFocused();
    await expect(page.locator('#history-filters')).toBeVisible();
    await click('Filters');
    await actions.click();
    await menu.getByRole('button', { name: 'Preview attempt' }).click();
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Review pin in terminal →' })).toHaveCount(0);
    await expect(preview).toContainText('Only an eligible local capture');
    expect(fixture.requests).toHaveLength(0);
    await expect(page.locator('.discovery form')).toHaveAttribute('autocomplete', 'off');
    await expect(page.locator('.discovery form[action]')).toHaveCount(0);
    await click('All results for PR 184 →');
    await expect.poll(() => filters.at(-1)).toBe('184');
    await page.locator('.discovery .attempt-row').click();
    await click('All results for commit bbbbbbbb →');
    await expect.poll(() => filters.at(-1)).toBe('b'.repeat(40));
    await click('Saved views');
    const dialog = page.getByRole('dialog', { name: 'Saved views' });
    await expect(dialog.getByLabel('Name the applied filters')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Saved views', exact: true })).toBeFocused();
    await click('Collections');
    await click('Close Collections');
    await expect(page.getByRole('button', { name: 'Collections', exact: true })).toBeFocused();
    await click('Collections');
    await click('Checkout review · 1');
    await expect.poll(() => filters.at(-1)).toBe('Checkout review');
    await expect(page.getByRole('button', { name: 'Remove collection filter' })).toBeVisible();
    await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
    assert.equal(page.url(), host.origin + '/investigations/');
    assert(!(await metrics(page)).overflow);
    await click('End session');
    await unpaired(page);
    await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
    await expect(page.locator('.recent,.discovery,.investigation')).toHaveCount(0);
    assert.equal(host.ids().length, 0);
    // The browser may restore only the public address. Even re-pairing
    // at this destination starts with fresh search criteria.
    await field.fill(host.issue());
    await field.press('Enter');
    await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Remove collection filter' })).toHaveCount(0);
    await page.goBack();
    await unpaired(page);
    assert.equal(page.url(), host.origin + '/overview/');
    await expect(page.locator('.recent,.discovery,.investigation')).toHaveCount(0);
    host.all();
    await page.goForward();
    assert.equal(page.url(), host.origin + '/investigations/');
    await expect(field).toHaveValue('');
    await expect(page.locator('.workspace')).toHaveCount(0);
    // After revocation, present only the enrolled local original on the
    // fresh tab. The imported PR was never a valid launch target.
    showAnchor = true;
    const fresh = await page.reload();
    assert(
      fresh &&
        fresh.status() === 200 &&
        (await fresh.allHeaders())['content-security-policy'] === assets.csp,
    );
    await expect(field).toHaveValue('');
    await expect(page.locator('.workspace')).toHaveCount(0);
    await expect(field).toBeEnabled();
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('.paired')).toHaveCSS('color-scheme', 'light');
    await field.fill(host.issue());
    await field.press('Enter');
    await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
    running = true;
    const workspaceMenu = page.getByRole('button', { name: /^Workspace menu ·/ });
    const navigate = async (name: string) => {
      await expect(workspaceMenu).toHaveAttribute('aria-expanded', 'false');
      await workspaceMenu.click();
      await page
        .getByRole('navigation', { name: 'Local workspace' })
        .getByRole('button', { name, exact: true })
        .click();
      await expect(workspaceMenu).toHaveAttribute('aria-expanded', 'false');
    };
    await workspaceMenu.press('Enter');
    await expect(workspaceMenu).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('navigation', { name: 'Local workspace' })).toBeVisible();
    assert(!(await metrics(page)).overflow);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(workspaceMenu).toBeFocused();
    await navigate('Environments');
    await page.getByRole('button', { name: /^Checkpoints .*Copy 01/ }).click();
    await click('Reset selected copy');
    const review = page.locator('.checkpoint-review');
    await review.getByRole('radio').last().check();
    await review.getByRole('checkbox').check();
    await expect(review.getByRole('button', { name: 'Request terminal approval' })).toBeEnabled();
    listed = false;
    await expect(review).toHaveCount(0, { timeout: 15000 });
    await click('Duplicate copy');
    await expect(review).toBeVisible();
    running = false;
    await expect(review).toHaveCount(0, { timeout: 15000 });
    assert.equal(fixture.requests.length, 0);
    await click('Back to copies');
    await expect(page.locator('.copy-row')).toContainText('Copy 01');
    assert.equal(page.url(), host.origin + '/environments/');
    await page
      .locator('.copy-intro')
      .getByRole('button', { name: 'Inspect Copy 01', exact: true })
      .click();
    await expect(page.locator('.copy-diagram')).toContainText('PostgreSQL');
    await expect(page.locator('.environments')).not.toContainText(localCopy);
    const manage = page.getByRole('region', { name: 'Manage working copy' });
    await manage.getByRole('button', { name: /^Remove/ }).click();
    const submitRemoval = manage.getByRole('button', { name: 'Request terminal approval' });
    await expect(submitRemoval).toBeDisabled();
    await manage.getByRole('checkbox').check();
    await expect(submitRemoval).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(manage.getByRole('button', { name: /^Remove/ })).toBeFocused();
    assert.equal(fixture.requests.length, 0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.copy-row')).toBeFocused();
    await click('Open workbench');
    await expect(page.locator('.bench-context')).toContainText('Revision 1');
    assert.equal(page.url(), host.origin + '/workbench/');
    await expect(page.locator('.workbench')).not.toContainText(localCopy);
    await expect(page.locator('.workbench')).not.toContainText(anchor);
    await click('Lock copy');
    await expect(page.locator('.bench-context select')).toBeDisabled();
    await click('Unlock copy');
    await expect(page.locator('.bench-context select')).toBeEnabled();
    const arrange = page.locator('.bench-arrange');
    const options = arrange.locator(':scope > summary');
    const presets = page.getByRole('combobox', { name: 'Layout', exact: true });
    await expect(presets).toHaveCount(0);
    await options.click();
    await arrange.getByLabel('First panel').selectOption('copy');
    await expect(arrange.getByLabel('Second panel')).toHaveValue('failure');
    await arrange.getByRole('button', { name: '35 / 65' }).click();
    const selector = page.locator('.bench-context select');
    await selector.selectOption('');
    await expect(presets).toHaveValue('Custom');
    await selector.selectOption({ index: 1 });
    await expect(presets).toHaveValue('Custom');
    await expect(page.locator('.bench-context')).toContainText('Revision 1');
    await presets.selectOption('Database');
    await options.click();
    const sections = page.getByRole('navigation', { name: 'Investigation tools' });
    await sections.getByRole('button', { name: 'Logs and traces' }).click();
    await expect(sections.getByRole('button', { name: 'Logs and traces' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await selector.selectOption('');
    await click('Live');
    await selector.selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await click('Pause follow');
    await expect(page.getByRole('button', { name: 'Resume follow' })).toBeVisible();
    await sections.getByRole('button', { name: 'Workbench' }).click();
    await options.click();
    await expect(presets).toHaveValue('Database');
    assert.equal(page.url(), host.origin + '/database/');
    const layout = page.locator('.bench-saved');
    await layout.locator('summary').click();
    await click('Save template');
    await expect(layout).toContainText('Database / Changes');
    await expect(layout).not.toContainText(localCopy);
    await click('Reset layout');
    await click('Apply template');
    await expect(page.locator('.bench-tool').first()).toContainText('Database');
    await click('Reset layout');
    await expect(page.locator('.bench-tool').first()).toContainText('Test outcome');
    await navigate('Storage');
    await click('Usage history');
    const slider = page.getByRole('slider', { name: 'Storage check' });
    await expect(slider).toBeDisabled();
    stored += 100000000;
    await click('Refresh usage');
    await expect(slider).toHaveValue('2');
    await expect(page.locator('.storage-desk aside')).toContainText('+100 MB');
    await slider.press('ArrowLeft');
    await expect(page.locator('.storage-desk aside')).toContainText('First check');
    await click('Table');
    await expect(page.locator('.storage-desk .usage-line')).toHaveCount(2);
    await click('Limits and location');
    await page.locator('.usage-policy summary').click();
    const percent = page.getByLabel('First warning (%)');
    await percent.fill('95');
    await expect(page.locator('.usage-policy [role="alert"]')).toContainText('below');
    await percent.fill('75');
    await expect(page.locator('.usage-policy code')).toHaveText(
      'review limits 10000000000 536870912 7 75 95',
    );
    await click('Reset draft');
    await expect(percent).toHaveValue('80');
    await expect(page.locator('.usage-policy code')).toHaveCount(0);
    await navigate('Settings');
    await click('Notifications');
    await expect(page.locator('.settings-index')).toContainText('Generic status only');
    await expect(
      page.getByRole('button', { name: 'Allow desktop alerts for this tab' }),
    ).toBeEnabled();
    await page.getByRole('searchbox', { name: 'Search settings' }).fill('Security');
    await click('Check current access');
    await expect(page.locator('.settings-index')).toContainText('1 of 4');
    await expect(page.locator('.settings-index')).not.toContainText(anchor);
    await navigate('Diagnostics');
    await click('Recovery');
    await click('Find affected operations');
    await expect(page.getByRole('region', { name: 'Affected operations' })).toContainText(
      '0 pending, uncertain or failed',
    );
    await click('Report');
    await click('Preview selected fields');
    const fields = page.locator('.diagnostic-desk pre');
    await expect(fields).toContainText('"health"');
    await expect(fields).not.toContainText(anchor);
    await expect(fields).not.toContainText('sessions');
    await expect(fields).not.toContainText('epoch');
    await click('Check history');
    await expect(fields).toHaveCount(0);
    assert.equal(fixture.requests.length, 0);
    await navigate('Investigations');
    await page.locator('.discovery .attempt-row').click();
    await click('Open investigation');
    await click('Review restore');
    assert.equal(page.url(), host.origin + '/restore/');
    const submitRestore = page.getByRole('button', { name: 'Request terminal approval' });
    await expect(submitRestore).toBeDisabled();
    await expect(page.getByRole('radio', { name: /App \+ database/ })).toBeDisabled();
    await page.getByRole('radio', { name: /Database only/ }).check();
    await expect(submitRestore).toBeEnabled();
    await expect(page.locator('.restore-review')).toContainText('512 MiB');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Review restore' })).toBeFocused();
    await click('← Investigations');
    // Returning to a fresh list retains the preview. A second row click
    // would collapse it and hide the action under test.
    await expect(page.locator('.discovery .attempt-row')).toHaveAttribute('aria-expanded', 'true');
    await expect(
      preview.getByRole('button', { name: 'Open investigation', exact: true }),
    ).toBeFocused();
    // Let the protected session renew the nonces spent on the read previews.
    // Keep the final nonce reserved for revocation.
    await page.waitForResponse(
      (r) => r.url() === host.origin + '/local/v1/capabilities' && r.status() === 200,
    );
    await preview.getByRole('button', { name: 'Review pin in terminal →', exact: true }).click();
    await expect(page.getByLabel('Terminal decision')).toContainText('0123456789ab');
    fixture.approve();
    await expect(page.getByRole('button', { name: 'Submit approved pin' })).toBeVisible();
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.tally().changes, 0);
    await click('End session');
    await unpaired(page);
    await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
    assert.equal(host.ids().length, 0);
    assert.deepEqual(issues, []);
  } finally {
    try {
      await context?.close();
    } finally {
      await host.close();
    }
  }
}

const browser = await chromium.launch({ headless: true });
try {
  const views = [
    [1440, 900],
    [768, 1024],
    [390, 844],
    [320, 844],
  ] as const;
  for (const [w, h] of views) await exercise(browser, w, h, false);
  for (const [w, h] of views) await exercise(browser, w, h, true);
  await firstRun(browser);
  const root = 'review-' + randomUUID().slice(0, 16);
  const input = {
    'package.json': JSON.stringify({
      name: 'checkout',
      devDependencies: { pg: '1', '@playwright/test': '1' },
    }),
    'compose.yaml': 'services:\n  orders:\n    image: postgres:17\n  store:\n    build: .\n',
    'freezeci.yaml': readFileSync('docs/examples/checkout.yaml', 'utf8').replace(
      '  trace: excluded\n',
      '',
    ),
  };
  mkdirSync(root, { mode: 0o700 });
  const created: string[] = [];
  try {
    for (const [file, contents] of Object.entries(input)) {
      const path = root + '/' + file;
      writeFileSync(path, contents, { flag: 'wx', mode: 0o600 });
      created.push(path);
    }
    await firstRun(browser, root);
    assert.equal(readFileSync(root + '/freezeci.yaml', 'utf8'), input['freezeci.yaml']);
  } finally {
    for (const file of created) unlinkSync(file);
    rmdirSync(root);
  }
  await historyRoute(browser);
  console.log('M182 setup samples 2 workspace 1 recent 1 layers 2 axe 6');
  await interruptions(browser);
  console.log('M182 browser clean 4 axe 32 faults 10');
} finally {
  await browser.close();
}
