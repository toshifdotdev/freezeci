import assert from 'node:assert/strict';
import { chromium, type Browser, type Request } from '@playwright/test';
import { dimensions, sha, type Entry } from './packet.mts';
import { listen, type Scenario, type View } from './viewer.mts';

export const sizes = [
  [1440, 900],
  [768, 1024],
  [390, 844],
  [320, 844],
] as const;

async function exercise(
  browser: Browser,
  view: View,
  width: number,
  height: number,
  scenario: Scenario,
  detail: string,
  frames: Entry[],
) {
  const host = await listen(view, scenario, detail);
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'light',
      serviceWorkers: 'block',
    });
    try {
      const issues: string[] = [];
      const scripts = new Set<string>();
      const checks: Promise<void>[] = [];
      let failed = 0;
      let interrupted: Request | undefined;
      let recovered = 0;
      let reloading = false;
      await context.routeWebSocket('**/*', (socket) => {
        issues.push('socket');
        void socket.close();
      });
      await context.route('**/*', async (intercept) => {
        const req = intercept.request();
        const url = new URL(req.url());
        if (
          url.origin !== host.origin ||
          req.method() !== 'GET' ||
          !view.read(url.pathname + url.search)
        ) {
          issues.push('request');
          await intercept.abort();
          return;
        }
        if (url.pathname.endsWith('.js')) scripts.add(url.pathname);
        await intercept.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      context.on('page', () => issues.push('popup'));
      page.on('worker', () => issues.push('worker'));
      page.on('pageerror', () => issues.push('page'));
      page.on('requestfailed', (req) => {
        if (req === interrupted && !reloading) {
          interrupted = undefined;
          return;
        }
        issues.push('transport');
      });
      let reported = false;
      page.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const target = msg.location().url === host.origin + detail;
        const unavailable =
          /^Failed to load resource: the server responded with a status of 503(?: \(Service Unavailable\))?$/.test(
            msg.text(),
          );
        if (scenario === 'fail-once' && !reloading && !reported && target && unavailable) {
          reported = true;
          return;
        }
        if (/Content Security Policy/i.test(msg.text())) issues.push('policy');
        else if (/MIME type/i.test(msg.text())) issues.push('mime');
        else if (unavailable) issues.push('unbound');
        else if (target) issues.push('resource');
        else issues.push('console');
      });
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (response.status() === 503 && path === detail && scenario === 'fail-once') {
          if (reloading || failed) issues.push('duplicate');
          if (
            response.headers()['content-type'] !== view.read(detail)?.type ||
            response.headers()['content-length'] !== '0' ||
            response.headers()['content-security-policy'] !== view.policy
          )
            issues.push('response');
          interrupted = response.request();
          failed++;
          return;
        }
        const afterReload = reloading;
        const asset = view.read(path);
        if (
          !asset ||
          response.status() !== 200 ||
          response.headers()['content-security-policy'] !== view.policy ||
          response.headers()['content-type'] !== asset.type
        ) {
          issues.push('response');
          return;
        }
        checks.push(
          response
            .body()
            .then((body) => {
              if (sha(body) !== sha(asset.body)) issues.push('bytes');
              else if (path === detail && afterReload) recovered++;
            })
            .catch(() => {
              issues.push('unreadable');
            }),
        );
      });
      const bar = page.getByRole('separator');
      const trigger = page.getByRole('button', { name: 'Open details' });
      const dialog = page.getByRole('dialog');
      const shot = async () => {
        const body = await page.screenshot({ type: 'png', scale: 'css' });
        const size = page.viewportSize();
        assert.deepEqual(dimensions(body), size);
        assert(frames.length < 96);
        assert(frames.reduce((n, e) => n + e.body.length, body.length) <= 48 * 1024 * 1024);
        frames.push({ name: 'frame-' + frames.length, body });
      };
      const settle = async () => {
        await bar.waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.waitForLoadState('networkidle');
        await Promise.all(checks);
        if (issues.length) console.log('review issue ' + issues[0]);
        assert.deepEqual(issues, []);
      };
      await page.goto(host.origin + '/');
      await settle();
      const initial = new Set(scripts);
      if (scenario === 'normal') {
        await shot();
        await page.keyboard.press('Tab');
        assert(
          await page
            .getByRole('link', { name: 'Skip to main' })
            .evaluate((e) => e === document.activeElement),
        );
        await shot();
        await page.keyboard.press('Enter');
        await page.emulateMedia({ colorScheme: 'dark' });
        await shot();
        for (const palette of ['Carbon', 'Frost']) {
          await page.getByText(palette, { exact: true }).click();
          await page
            .getByRole('radio', { name: palette, checked: true })
            .waitFor({ state: 'attached' });
          await page.mouse.move(0, 0);
          await shot();
          await bar.focus();
          await page.keyboard.press(width <= 704 ? 'ArrowDown' : 'ArrowRight');
          await shot();
          await trigger.focus();
          await shot();
          await page.keyboard.press('Enter');
          await dialog.waitFor();
          await shot();
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'detached' });
          assert(await trigger.evaluate((e) => e === document.activeElement));
        }
        if (width === 1440) {
          await bar.focus();
          for (const target of [704, 705, 704, 1440]) {
            await page.setViewportSize({ width: target, height });
            await page.waitForFunction((vertical) => {
              const el = document.activeElement;
              return (
                el?.getAttribute('role') === 'separator' &&
                el.getAttribute('aria-orientation') === (vertical ? 'horizontal' : 'vertical')
              );
            }, target <= 704);
            await shot();
          }
        }
        await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
        await trigger.focus();
        await shot();
      } else if (scenario === 'delay') {
        await trigger.click();
        const busy = page.getByRole('button', { name: 'Opening…' });
        await busy.waitFor();
        assert.equal(await busy.getAttribute('aria-disabled'), 'true');
        await page.keyboard.press('Enter');
        await shot();
        await dialog.waitFor();
        await shot();
      } else {
        await trigger.click();
        await page.getByRole('alert').filter({ hasText: 'Details could not load' }).waitFor();
        await shot();
        assert.equal(failed, 1);
        assert.equal(await dialog.count(), 0);
        await settle();
        reloading = true;
        await page.reload();
        await settle();
        await trigger.click();
        await dialog.waitFor();
        await shot();
      }
      await settle();
      assert.equal(recovered, scenario === 'fail-once' ? 1 : 0);
      assert.equal(host.faulted(), scenario !== 'normal');
      assert.equal(failed, scenario === 'fail-once' ? 1 : 0);
      const lazy = [...scripts].filter((route) => !initial.has(route));
      assert.equal(lazy.length, 1);
      return lazy[0]!;
    } finally {
      await context.close();
    }
  } finally {
    await host.close();
  }
}

export async function capture(view: View) {
  const browser = await chromium.launch({ headless: true });
  const frames: Entry[] = [];
  try {
    const routes = new Set<string>();
    for (const [width, height] of sizes) {
      console.log('review viewport ' + width);
      routes.add(await exercise(browser, view, width, height, 'normal', '', frames));
    }
    assert.equal(routes.size, 1);
    const detail = [...routes][0]!;
    for (const scenario of ['delay', 'fail-once'] as const) {
      console.log('review scenario ' + scenario);
      for (const width of [1440, 390])
        assert.equal(await exercise(browser, view, width, 844, scenario, detail, frames), detail);
    }
    return { frames, detail };
  } finally {
    await browser.close();
  }
}
