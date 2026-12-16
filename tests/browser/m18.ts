import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { gzipSync } from 'node:zlib';
import { chromium, type Browser, type Request } from '@playwright/test';
import axe from 'axe-core';
import { negotiate } from '@freezeci/contracts/local-web/v1';
import { buildFor } from '../../scripts/m18/spec.ts';
import { snapshot, sha } from '../../scripts/m18/assets.ts';
import { serve } from './static-host.ts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'linux')
  throw new Error('Hosted browser required');
const build = buildFor(process.env.GITHUB_SHA ?? '');
const digest = readFileSync('.m18/digest', 'utf8');
assert.equal(sha(readFileSync('.m18/manifest.json')), digest);
const assets = snapshot('frontend/apps/local-ui/out', build, digest);
const host = await serve(assets);
let browser: Browser | undefined;

async function denied(path: string, status: number, headers = {}, method = 'GET') {
  await new Promise<void>((resolve, reject) => {
    const req = request(host.origin, { path, headers, method, timeout: 3000 }, (res) => {
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      res.on('end', () => {
        if (res.statusCode === status && bytes === 0 && !res.headers['access-control-allow-origin'])
          resolve();
        else reject(new Error('Unexpected denial'));
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function exercise(instance: Browser, width: number, height: number) {
  const context = await instance.newContext({
    viewport: { width, height },
    locale: 'en-US',
    timezoneId: 'UTC',
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: width <= 390 ? 'reduce' : 'no-preference',
    bypassCSP: false,
    serviceWorkers: 'block',
  });
  const issues: string[] = [];
  let completedDetail: string | undefined;
  console.log('M18 view ' + width);
  try {
    await context.routeWebSocket('**/*', (socket) => {
      issues.push('socket attempted');
      void socket.close();
    });
    context.on('serviceworker', () => issues.push('service worker'));
    let opened = false;
    context.on('page', (page) => {
      if (opened) issues.push('unexpected page');
      opened = true;
      page.on('worker', () => issues.push('worker'));
      page.on('pageerror', () => issues.push('script error'));
      page.on('console', (msg) => {
        if (
          /^M18 policy (?:style|script|connect|img|font|worker)-src(?:-attr|-elem)? (?:inline|eval|other)$/.test(
            msg.text(),
          )
        )
          console.log(msg.text());
        if (msg.type() === 'error' || msg.text() === 'policy-violation')
          issues.push('browser error');
      });
    });
    const scripts = new Set<string>();
    const completed = new Set<string>();
    context.on('requestfinished', (req) => completed.add(new URL(req.url()).pathname));
    context.on('requestfailed', () => issues.push('asset aborted'));
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (
        url.origin !== host.origin ||
        req.method() !== 'GET' ||
        !assets.read(url.pathname + url.search)
      ) {
        issues.push('forbidden request');
        console.log(
          'M18 request ' +
            (url.origin !== host.origin
              ? 'foreign'
              : url.search
                ? 'query'
                : url.pathname.endsWith('.txt')
                  ? 'rsc'
                  : url.pathname.endsWith('.ico')
                    ? 'icon'
                    : 'unknown'),
        );
        await route.abort();
        return;
      }
      if (url.pathname.endsWith('.js')) scripts.add(url.pathname);
      await route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('websocket', () => issues.push('upgrade'));
    page.on('response', (response) => {
      if (!response.ok()) {
        console.log('M18 status ' + response.status() + ' ' + response.request().resourceType());
        issues.push('asset failed');
      }
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        console.error('policy-violation');
        console.error(
          'M18 policy ' +
            event.effectiveDirective +
            ' ' +
            (event.blockedURI === 'inline'
              ? 'inline'
              : event.blockedURI === 'eval'
                ? 'eval'
                : 'other'),
        );
        document.documentElement.dataset.violation = 'true';
      });
    });
    const res = await page.goto(host.origin + '/');
    assert.equal(res?.status(), 200);
    assert.equal(res?.headers()['content-security-policy'], assets.manifest.csp);
    assert.equal(
      res?.headers()['permissions-policy'],
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()',
    );
    assert.equal(res?.headers()['referrer-policy'], 'no-referrer');
    assert.equal(res?.headers()['x-frame-options'], 'DENY');
    assert.equal(res?.headers()['x-content-type-options'], 'nosniff');
    assert.equal(res?.headers()['cross-origin-resource-policy'], 'same-origin');
    assert.match(assets.manifest.csp, /connect-src 'none'/);
    assert.doesNotMatch(assets.manifest.csp, /unsafe-|https?:|blob:|data:|\*/);
    console.log('M18 phase browser-navigation');
    const bar = page.getByRole('separator', { name: 'Resize panels' });
    await bar.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForLoadState('networkidle');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const observed = await page.evaluate(() => {
      const rows = [
        ...performance.getEntriesByType('navigation'),
        ...performance.getEntriesByType('resource'),
      ] as PerformanceResourceTiming[];
      return {
        transfer: rows.reduce((sum, e) => sum + e.transferSize, 0),
        css: rows
          .filter((e) => e.name.endsWith('.css'))
          .reduce((sum, e) => sum + e.decodedBodySize, 0),
        fonts: rows
          .filter((e) => /\.woff2?$/.test(e.name))
          .reduce((sum, e) => sum + e.decodedBodySize, 0),
      };
    });
    console.log('M18 resources ' + observed.transfer + ' ' + observed.fonts + ' ' + observed.css);
    assert.equal(await page.locator('head style#react-aria-pressable-style').count(), 1);
    assert(observed.transfer > 0 && observed.fonts > 0 && observed.css > 0);
    const initial = new Set(scripts);
    assert([...initial].every((path) => completed.has(path)));
    const raw =
      assets.manifest.inlineRaw +
      [...initial].reduce((n, path) => n + assets.read(path)!.body.length, 0);
    let size = assets.manifest.inlineBytes;
    for (const route of initial) size += gzipSync(assets.read(route)!.body, { level: 9 }).length;
    console.log('M18 initial ' + initial.size + ' ' + size);
    assert(initial.size && size <= 350 * 1024);
    const background = () =>
      page.locator('.compat').evaluate((e) => getComputedStyle(e).backgroundColor);
    console.log('M18 phase browser-shell');
    const skip = page.getByRole('link', { name: 'Skip to main' });
    await page.keyboard.press('Tab');
    assert(
      await skip.evaluate(
        (el) => el.matches(':focus-visible') && el.getBoundingClientRect().top >= 0,
      ),
    );
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement === document.querySelector('main'));
    await page.keyboard.press('Tab');
    assert(await bar.evaluate((el) => el.matches(':focus-visible')));
    await page.keyboard.press('Tab');
    assert(
      await page
        .getByRole('button', { name: 'Open details' })
        .evaluate((el) => el.matches(':focus-visible')),
    );
    console.log('M18 phase browser-palette');
    const systemLight = await background();
    await page.emulateMedia({ colorScheme: 'dark' });
    const systemDark = await background();
    assert.notEqual(systemLight, systemDark);
    for (const palette of ['Carbon', 'Frost']) {
      await page.locator('label').filter({ hasText: palette }).click();
      assert.equal(await background(), palette === 'Carbon' ? systemDark : systemLight);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await bar.focus();
      const before = await bar.boundingBox();
      const axis = width <= 704 ? 'y' : 'x';
      await page.keyboard.press(width <= 704 ? 'ArrowDown' : 'ArrowRight');
      await page.waitForFunction(
        ({ axis, position }) =>
          document.querySelector('[role="separator"]')?.getBoundingClientRect()[axis] !== position,
        { axis, position: before![axis] } as const,
      );
      assert(
        await page.locator('.marker').evaluate((node) => {
          const parent = node.parentElement!.getBoundingClientRect();
          const marker = node.getBoundingClientRect();
          return (
            marker.left >= parent.left &&
            marker.right <= parent.right &&
            marker.top >= parent.top &&
            marker.bottom <= parent.bottom
          );
        }),
      );
      const trigger = page.getByRole('button', { name: 'Open details' });
      if (palette === 'Carbon') assert.deepEqual(scripts, initial);
      if (width <= 390) {
        await trigger.hover();
        assert(
          await trigger.evaluate((el) => {
            const css = getComputedStyle(el);
            return (
              css.transitionDuration === '0s' &&
              css.transform === 'none' &&
              css.animationName === 'none'
            );
          }),
        );
      }
      console.log('M18 phase browser-dialog');
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog').waitFor();
      assert.match(await page.getByRole('dialog').innerText(), /limited to 1024 bytes/);
      const close = page.getByRole('button', { name: 'Close details' });
      assert(await close.evaluate((e) => document.activeElement === e));
      for (const key of ['Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        // A native dialog can cross the browser chrome between tab cycles.
        if (await page.evaluate(() => document.activeElement === document.body))
          await page.keyboard.press(key);
        assert(await close.evaluate((e) => document.activeElement === e));
      }
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      assert(await trigger.evaluate((e) => document.activeElement === e));
    }
    const lazy = [...scripts].filter((path) => !initial.has(path));
    assert(lazy.length && lazy.every((path) => completed.has(path)));
    const detail = lazy.filter((path) => assets.read(path)!.body.includes('Compatibility details'));
    assert.equal(detail.length, 1);
    const delta = lazy.reduce(
      (n, path) => n + gzipSync(assets.read(path)!.body, { level: 9 }).length,
      0,
    );
    const other = width > 704 ? 390 : 1440;
    const details = page.getByRole('button', { name: 'Open details' });
    for (const target of [other, width]) {
      assert(await details.evaluate((el) => document.activeElement === el));
      await page.setViewportSize({ width: target, height });
      await page.waitForFunction(
        (orientation) =>
          document.querySelector('[role="separator"]')?.getAttribute('aria-orientation') ===
          orientation,
        target > 704 ? 'vertical' : 'horizontal',
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      assert(await details.evaluate((el) => document.activeElement === el));
    }
    await page.keyboard.press('Shift+Tab');
    for (const target of [other, width]) {
      const previous = await bar.elementHandle();
      assert(previous);
      try {
        assert(await previous.evaluate((el) => document.activeElement === el));
        await page.setViewportSize({ width: target, height });
        const vertical = target > 704;
        // Wait for React and panel registration, not just the CSS media query.
        await page.waitForFunction(
          (orientation) =>
            document.querySelector('[role="separator"]')?.getAttribute('aria-orientation') ===
            orientation,
          vertical ? 'vertical' : 'horizontal',
        );
        assert(await previous.evaluate((el) => el.isConnected));
        assert(
          await previous.evaluate((el) => el === document.querySelector('[role="separator"]')),
        );
        await page.waitForFunction(
          () => document.activeElement?.getAttribute('role') === 'separator',
        );
        assert(await previous.evaluate((el) => el === document.activeElement));
        const box = await bar.boundingBox();
        assert(
          box &&
            box.height > 0 &&
            box.width > 0 &&
            (vertical ? box.height > box.width : box.width > box.height),
        );
        const axis = vertical ? 'x' : 'y';
        await page.keyboard.press(vertical ? 'ArrowLeft' : 'ArrowUp');
        await page.waitForFunction(
          ({ axis, position }) => {
            const el = document.querySelector('[role="separator"]');
            return (
              el && document.activeElement === el && el.getBoundingClientRect()[axis] < position
            );
          },
          { axis, position: box[axis] } as const,
        );
      } finally {
        await previous.dispose();
      }
    }
    assert.equal(await page.locator('html').getAttribute('data-violation'), null);
    await page.reload();
    await bar.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-violation'), null);
    assert.deepEqual(issues, []);
    console.log(
      'M18 browser',
      width,
      height,
      'gzip',
      size,
      'raw',
      raw,
      'transfer',
      observed.transfer,
      'css',
      observed.css,
      'fonts',
      observed.fonts,
      'lazy',
      delta,
    );
    completedDetail = detail[0];
  } finally {
    await context.close();
    for (const reason of new Set(issues)) console.log('M18 issue ' + reason);
  }
  assert.deepEqual(issues, []);
  assert(completedDetail);
  return completedDetail;
}

// Deliberately withhold the on-demand chunk in a separate disposable
// context. A timeout, unrelated failed request or fatal page error fails.
async function missingChunk(instance: Browser, detail: string) {
  const context = await instance.newContext({
    serviceWorkers: 'block',
    bypassCSP: false,
    reducedMotion: 'reduce',
  });
  let armed = false;
  let blocked: Request | undefined;
  let observed = false;
  context.on('requestfailed', (req) => {
    if (req !== blocked || observed) unexpected.push('unrelated failure');
    else observed = true;
  });
  context.on('response', (res) => {
    if (!res.ok()) unexpected.push('bad response');
  });
  const unexpected: string[] = [];
  try {
    await context.routeWebSocket('**/*', (socket) => {
      unexpected.push('socket');
      void socket.close();
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (
        url.origin !== host.origin ||
        req.method() !== 'GET' ||
        !assets.read(url.pathname + url.search)
      ) {
        unexpected.push('network');
        await route.abort();
      } else if (armed && !blocked && req.resourceType() === 'script' && url.pathname === detail) {
        blocked = req;
        await route.abort('failed');
      } else await route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => unexpected.push('crash'));
    page.on('console', (msg) => {
      if (msg.text() === 'policy-violation') unexpected.push('csp');
    });
    await page.addInitScript(() =>
      document.addEventListener('securitypolicyviolation', () => console.error('policy-violation')),
    );
    await page.goto(host.origin);
    await page.getByRole('separator').waitFor();
    await page.waitForLoadState('networkidle');
    const trigger = page.getByRole('button', { name: 'Open details' });
    await trigger.focus();
    armed = true;
    await page.keyboard.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'Details could not load' }).waitFor();
    assert(blocked && observed);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert(await trigger.evaluate((e) => document.activeElement === e));
    armed = false;
    await page.reload();
    await page.getByRole('separator').waitFor();
    assert.equal(await page.getByRole('main').getByRole('alert').count(), 0);
    await trigger.click();
    await page.getByRole('dialog').waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(unexpected, []);
  } finally {
    await context.close();
  }
}

// Test injection is confined to a different browser context. This never
// supplies the clean CSP, dependency or size observations above.
async function audit(instance: Browser) {
  const context = await instance.newContext({ serviceWorkers: 'block', bypassCSP: false });
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === host.origin && assets.read(url.pathname + url.search))
        await route.continue();
      else await route.abort();
    });
    await context.routeWebSocket('**/*', (socket) => {
      void socket.close();
    });
    const page = await context.newPage();
    await page.goto(host.origin);
    await page.getByRole('separator').waitFor();
    await page.evaluate(axe.source);
    for (const [width, height] of [
      [1440, 900],
      [768, 1024],
      [390, 844],
      [320, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const palette of ['Carbon', 'Frost']) {
        await page.locator('label').filter({ hasText: palette }).click();
        for (const open of [false, true]) {
          if (open) {
            await page.getByRole('button', { name: 'Open details' }).click();
            await page.getByRole('dialog').waitFor();
          }
          const violations = await page.evaluate(async () => {
            const auditor: unknown = Reflect.get(window, 'axe');
            if (
              typeof auditor !== 'object' ||
              auditor === null ||
              !('run' in auditor) ||
              typeof auditor.run !== 'function'
            )
              throw new Error('Accessibility engine unavailable');
            const result = await (auditor as Pick<typeof axe, 'run'>).run(document, {
              runOnly: {
                type: 'tag',
                values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
              },
            });
            return result.violations.map((v) => v.id);
          });
          for (const rule of violations)
            if (/^[a-z0-9-]{1,64}$/.test(rule)) console.log('M18 axe ' + rule);
          assert.deepEqual(violations, []);
          if (open) {
            await page.keyboard.press('Escape');
            await page.getByRole('dialog').waitFor({ state: 'detached' });
          }
        }
      }
    }
  } finally {
    await context.close();
  }
}

try {
  const ids = new Set<string>();
  const challenges = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const response = await fetch(host.origin + '/local/v1/version', { redirect: 'error' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const id = response.headers.get('x-request-id');
    assert(id && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
    ids.add(id);
    const version = negotiate(build, new Uint8Array(await response.arrayBuffer()));
    assert(version);
    challenges.add(version.challenge);
  }
  assert.equal(ids.size, 2);
  assert.equal(challenges.size, 2);
  await denied('/', 403, { host: 'localhost' });
  await denied('/', 403, { origin: 'https://invalid.example' });
  await denied('/', 403, { 'sec-fetch-site': 'cross-site' });
  await denied('/', 403, { 'x-forwarded-host': 'localhost' });
  const navigation = await fetch(host.origin + '/', {
    redirect: 'error',
    headers: { 'Upgrade-Insecure-Requests': '1' },
  });
  assert.equal(navigation.status, 200);
  assert.deepEqual(Buffer.from(await navigation.arrayBuffer()), assets.read('/')!.body);
  await denied('/', 403, { 'upgrade-insecure-requests': '0' });
  await denied('/', 403, { 'upgrade-insecure-requests': ['1', '1'] });
  await denied('/', 403, { 'upgrade-insecure-requests': '1', upgrade: 'websocket' });
  await denied('/', 403, { 'upgrade-something': '1' });
  await denied('/', 403, { connection: 'keep-alive, Upgrade' });
  await denied('/', 403, { connection: 'Upgrade', upgrade: 'websocket' });
  await denied('/', 405, {}, 'POST');
  await denied('/', 403, { 'content-length': '0' });
  for (const path of [
    '/local/v1/session',
    '/%2e%2e/x',
    '/?private=1',
    '/index.html',
    '/.env',
    '/_next/static/missing.js',
  ])
    await denied(path, 404);
  browser = await chromium.launch({ headless: true });
  const chunks = new Set<string>();
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [390, 844],
    [320, 844],
  ] as const)
    chunks.add(await exercise(browser, width, height));
  assert.equal(chunks.size, 1);
  console.log('M18 phase browser-recovery');
  await missingChunk(browser, [...chunks][0]!);
  console.log('M18 phase browser-axe');
  await audit(browser);
} finally {
  try {
    await browser?.close();
  } finally {
    await host.close();
  }
}
