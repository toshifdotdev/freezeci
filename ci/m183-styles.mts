// Offline comparison only. No canonical asset, package or visual reference is replaced.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import axe from 'axe-core';
import { inspectGallery } from './m183-gallery.mts';
import { gzipSync } from 'node:zlib';
import { serve } from '../tests/browser/static-host.ts';
import { build, sample, row } from '../tests/m182/fixture.ts';
import { snapshot, sha } from '../scripts/m18/assets.ts';
import { buildFor } from '../scripts/m18/spec.ts';
import { start } from '../apps/local-api/dist/host.js';

const env = process.env;
assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
const galleryOnly = process.argv.length === 3 && process.argv[2] === '--gallery';
if (galleryOnly) assert(['browser', 'live'].includes(env.FREEZECI_M182_TIER ?? ''));
else assert.equal(env.FREEZECI_M182_TIER, 'styles');
assert.equal(env.GITHUB_SHA, env.FREEZECI_APPROVED_SHA);
assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
assert.equal(
  env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main',
);
process.on('uncaughtException', (error) => {
  const location = /m183-styles\.mts:(\d{1,4}):\d+/.exec(error.stack ?? '');
  const code = ['TimeoutError', 'AssertionError', 'TypeError', 'Error'].indexOf(error.name);
  console.log('M183 styles failure', Number(location?.[1] ?? 0), code);
  process.exit(1);
});
const identity = buildFor(env.GITHUB_SHA!);
const read = (path: string) => readFileSync(path, 'utf8');
const app = 'frontend/apps/local-ui';
const fromApp = createRequire(resolve(app, 'package.json'));
const postcss = fromApp('postcss');
const hero = realpathSync(join(app, 'node_modules/@heroui/styles'));
const metadata = JSON.parse(read(join(hero, 'package.json')));
assert.equal(metadata.version, '3.2.9');
assert.equal(metadata.exports['./css'].style, './dist/index.css');
assert.equal(metadata.exports['./components/*.css'], './dist/components/*.css');
const animate = realpathSync(join(hero, '../../tw-animate-css'));
assert.equal(JSON.parse(read(join(animate, 'package.json'))).version, '1.4.0');
const imports = read(join(hero, 'dist/index.css'));
const parts = read(join(hero, 'dist/components/index.css'));
assert(imports.includes('./components/index.css'));
assert(parts.includes('./button.css'));
const active = parts.replace(/\/\*[\s\S]*?\*\//g, '');
const controls = (active.match(/@import /g) ?? []).length;
assert(controls > 1);
console.log('M183 styles imports', controls, 1);
const marker = 'm183-synthetic-only';
const root = mkdtempSync(join(tmpdir(), 'm183-styles-'));
const trial = join(root, 'trial');
const out = join(trial, app, 'out');
const gzip = (body: Buffer) => gzipSync(body, { level: 9 }).length;
const candidates = [
  '@layer theme, base, components, utilities;',
  '@import "tailwindcss" source(none);',
  '@import "tw-animate-css";',
  '@import "@heroui/styles/base" layer(base);',
  '@import "@heroui/styles/base/scrollbar.css" layer(base);',
  '@import "@heroui/styles/components/button.css" layer(components);',
  '@import "@heroui/styles/themes/default" layer(theme);',
  '@import "@heroui/styles/utilities";',
  '@import "@heroui/styles/variants";',
].join('\n');

function stage(selective: boolean, gallery: boolean) {
  const dst = join(trial, app);
  mkdirSync(dst, { recursive: true });
  const inputs = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', 'tsconfig.base.json'];
  const ui = join(trial, 'frontend');
  for (const name of inputs) cpSync(join('frontend', name), join(ui, name));
  mkdirSync(join(ui, 'packages'));
  for (const name of ['ui', 'contracts'])
    symlinkSync(resolve('frontend/packages', name), join(ui, 'packages', name), 'dir');
  mkdirSync(join(trial, 'node_modules'));
  symlinkSync(animate, join(trial, 'node_modules/tw-animate-css'), 'dir');
  symlinkSync(resolve(app, 'node_modules'), join(dst, 'node_modules'), 'dir');
  for (const name of ['tsconfig.json', 'postcss.config.mjs', 'package.json'])
    cpSync(join(app, name), join(dst, name));
  const config = read(join(app, 'next.config.mjs'));
  assert(config.includes("output: 'export',"));
  // The gallery has just one page. Keep the same release ID, module guards and CSS ordering.
  const routes = "['main-app', 'app/page', 'app/pair/page']";
  assert(config.includes(routes));
  writeFileSync(
    join(dst, 'next.config.mjs'),
    gallery ? config.replace(routes, "['main-app','app/page']") : config,
  );
  if (gallery) {
    mkdirSync(join(dst, 'app'));
    cpSync(join(app, 'app/layout.tsx'), join(dst, 'app/layout.tsx'));
    cpSync(join(app, 'dev/gallery/page.tsx'), join(dst, 'app/page.tsx'));
    mkdirSync(join(dst, 'src'));
  } else {
    for (const name of ['app', 'src'])
      cpSync(join(app, name), join(dst, name), { recursive: true });
  }
  const shell =
    read(join(app, 'app/shell.css')) +
    (gallery ? '\n' + read(join(app, 'dev/gallery/gallery.css')) : '');
  const full = "@import 'tailwindcss' source(none);\n@import '@heroui/styles';";
  assert(shell.startsWith(full + "\n@source '../src';"));
  writeFileSync(join(dst, 'app/shell.css'), selective ? shell.replace(full, candidates) : shell);
}

function command(path: string, receipt?: RegExp, count = 0) {
  try {
    const result = execFileSync(process.execPath, [resolve(path)], {
      cwd: trial,
      timeout: 180000,
      stdio: 'pipe',
      encoding: 'utf8',
      maxBuffer: 4096000,
    });
    const rows = receipt ? result.split('\n').filter((s) => receipt.test(s)) : [];
    assert.equal(rows.length, count);
    return rows;
  } catch (error) {
    const child = error as { stdout?: string; stderr?: string; code?: string };
    const reason = [
      'ETIMEDOUT',
      'Type error:',
      'Module not found',
      'Unexpected client payload',
      'Unsafe static export',
      'M18 policy',
      'TimeoutError',
      'AssertionError',
      'CssSyntaxError',
    ].findIndex((s) => [child.stdout, child.stderr, child.code].some((v) => v?.includes(s)));
    const stage = path.includes('export') ? 1 : path.includes('182') ? 3 : 2;
    console.log('M183 styles failure', stage, reason);
    throw error;
  }
}

type Assets = ReturnType<typeof snapshot>;
function pairedAssets() {
  const bundle = snapshot(out, build, undefined, true);
  const files = Object.fromEntries(
    Object.keys(bundle.manifest.entries).map((path) => {
      const { body, type } = bundle.read(path)!;
      return [path, { sha: sha(body), type, data: body.toString('base64') }];
    }),
  );
  const assets = { build, files, csp: bundle.manifest.csp };
  mkdirSync(join(trial, 'apps/local-api'), { recursive: true });
  writeFileSync(join(trial, 'apps/local-api/assets.json'), JSON.stringify(assets), { flag: 'wx' });
  return { bundle, assets };
}

function leaks(bundle: Assets, gallery: boolean) {
  let present = false;
  for (const path of Object.keys(bundle.manifest.entries)) {
    assert(!/gallery|fixture/i.test(path));
    if (bundle.read(path)!.body.includes(marker)) present = true;
  }
  assert.equal(present, gallery);
}

type Container = {
  name?: string;
  params?: string;
  selector?: string;
  parent?: Container;
};
type Rule = Container & {
  selector: string;
  toString(): string;
};
function rules(css: string[]) {
  const counts = new Map<string, number>();
  const occurrences = new Set<string>();
  const layers = new Set<string>();
  let overrides = 0;
  for (const source of css) {
    const sheet = postcss.parse(source);
    sheet.walkAtRules('layer', (layer: Container) => {
      const path = [];
      for (let outer = layer.parent; outer; outer = outer.parent)
        if (outer.name === 'layer') path.unshift(outer.params);
      for (const name of layer.params!.split(',')) {
        assert(name.trim());
        layers.add([...path, name.trim()].join('.'));
      }
    });
    sheet.walkRules((rule: Rule) => {
      const ancestors = [];
      for (let parent = rule.parent; parent; parent = parent.parent) {
        if (parent.selector) ancestors.unshift(['selector', parent.selector]);
        if (parent.name) ancestors.unshift([parent.name, parent.params]);
      }
      const id = sha(JSON.stringify([ancestors, rule.selector, rule.toString()]));
      const position = counts.get(id) ?? 0;
      occurrences.add(id + '/' + position);
      counts.set(id, position + 1);
      if (rule.selector.includes('.compat')) overrides += Buffer.byteLength(rule.toString());
    });
  }
  const total = occurrences.size;
  return { occurrences, layers, metrics: [total, total - counts.size, layers.size, overrides] };
}

function overlap(a: Set<string>, b: Set<string>) {
  const left = [...a].filter((item) => b.has(item));
  const right = [...b].filter((item) => a.has(item));
  return [left.length, Number(left.every((item, i) => item === right[i]))];
}

// A repeated matching occurrence contributes once per counterpart. Order still matters.
const example = rules(['@layer a,b;.a{x:1}.b{x:1}.a{x:1}']);
const reversed = rules(['@layer b,a;.b{x:1}.a{x:1}']);
assert.deepEqual(overlap(example.occurrences, reversed.occurrences), [2, 0]);
assert.deepEqual(overlap(example.layers, reversed.layers), [2, 0]);
const print = rules(['@media print{.a{x:1}}']);
assert.deepEqual(overlap(example.occurrences, print.occurrences), [0, 1]);
assert.deepEqual(overlap(example.occurrences, example.occurrences), [3, 1]);

type Point = {
  pixels: string;
  settled: string;
  repeated: string;
  style: string;
  geometry: string;
  focus: string;
  inputRegion?: string;
  actionRegion?: string;
};
function assertNoCode(page: Page) {
  return page.evaluate(() => {
    const fields = document.querySelectorAll<HTMLInputElement>('input:not([type=radio])');
    return Array.from(fields).every((field) => field.id === 'pair-code' && !field.value);
  });
}

type Clip = { x: number; y: number; width: number; height: number };
async function frame(page: Page, clip?: Clip) {
  assert(await assertNoCode(page));
  return sha(await page.screenshot({ animations: 'disabled', caret: 'hide', clip }));
}

// Separate late clips, never a crop of the original sample. No scrolling for a missing region.
async function focusRegion(page: Page, selector: string) {
  const bounds = await page.locator(selector).boundingBox();
  const viewport = page.viewportSize();
  assert(bounds && viewport);
  const x = Math.floor(bounds.x) - 6;
  const y = Math.floor(bounds.y) - 6;
  const width = Math.ceil(bounds.x + bounds.width) + 6 - x;
  const height = Math.ceil(bounds.y + bounds.height) + 6 - y;
  if (x < 0 || y < 0 || x + width > viewport.width || y + height > viewport.height) {
    return undefined;
  }
  return frame(page, { x, y, width, height });
}

async function painted(page: Page) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

async function capture(page: Page, narrow = false): Promise<Point> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  // No pairing code, journal, response or browser capture leaves the process.
  assert((await page.locator('input:not([type=radio])').count()) <= 1);
  if (await page.getByLabel('Pairing code', { exact: true }).count())
    assert.equal(await page.getByLabel('Pairing code', { exact: true }).inputValue(), '');
  // Keep the original comparison. Never select a matching frame or retry a mismatch.
  const pixels = await frame(page);
  const marks = await page.evaluate(() => {
    const elements = Array.from(
      document.querySelectorAll(
        'main,button,label,label span,input,dialog,h1,h2,[tabindex],[role=status],[role=alert]',
      ),
    );
    const style = elements.map((el) => {
      const s = getComputedStyle(el);
      return [
        s.display,
        s.color,
        s.backgroundColor,
        s.font,
        s.lineHeight,
        s.padding,
        s.border,
        s.outline,
        s.boxShadow,
        s.transition,
      ];
    });
    const geometry = elements.map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return [x, y, width, height, hit && el.contains(hit)];
    });
    const active = document.activeElement;
    const focus = [
      elements.indexOf(active!),
      active?.tagName,
      active?.matches(':focus-visible'),
      !!active?.querySelector(':scope > .focus-record'),
    ];
    return { style, geometry, focus };
  });
  // Fixed observation window, longer than the paired 120 ms transitions.
  await page.waitForTimeout(250);
  await painted(page);
  const settled = await frame(page);
  await painted(page);
  const repeated = await frame(page);
  const point: Point = {
    pixels,
    settled,
    repeated,
    style: sha(JSON.stringify(marks.style)),
    geometry: sha(JSON.stringify(marks.geometry)),
    focus: sha(JSON.stringify(marks.focus)),
  };
  if (narrow) {
    const input = await focusRegion(page, '#pair-code');
    const action = await focusRegion(page, 'button.action');
    if (input) point.inputRegion = input;
    if (action) point.actionRegion = action;
  }
  return point;
}

async function longHeading(page: Page) {
  // Stress the existing flow only on the instrumented copy, after all interaction samples.
  return page.getByRole('heading', { level: 1 }).evaluate((heading) => {
    const original = Array.from(heading.childNodes);
    const line = heading.getBoundingClientRect().height;
    try {
      heading.textContent = 'Synthetic diagnostic '.repeat(20) + 'W'.repeat(96);
      const root = document.documentElement;
      const taller = heading.getBoundingClientRect().height > line;
      return { taller, overflow: root.scrollWidth > root.clientWidth };
    } finally {
      heading.replaceChildren(...original);
    }
  });
}

type Kind = 'compat' | 'paired' | 'gallery';
type Range = { start: number; end: number };
function union(text: string, ranges: Range[]) {
  let end = 0;
  let bytes = 0;
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    assert(r.start >= 0 && r.end <= text.length);
    if (r.end > end) bytes += Buffer.byteLength(text.slice(Math.max(r.start, end), r.end));
    end = Math.max(end, r.end);
  }
  return bytes;
}

async function exercise(
  browser: Browser,
  kind: Kind,
  assets: Assets,
  host: { origin: string; issue?: () => string; all?: () => void },
  index: number,
) {
  const points: Point[] = [];
  let scripted: Point | undefined;
  const bodies = new Map<string, string>();
  let order: string[] | undefined;
  const coverage = new Map<string, Range[]>();
  const metrics: number[][] = [];
  let audits = 0;
  let overflow = 0;
  const transitions = [0, 0, 0];
  const issues = new Set<string>();
  for (const width of [1440, 768, 390, 320]) {
    const options = {
      viewport: { width, height: width === 1440 ? 900 : width === 768 ? 1024 : 844 },
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'light',
      deviceScaleFactor: 1,
      reducedMotion: width < 400 ? 'reduce' : 'no-preference',
      serviceWorkers: 'block',
      bypassCSP: false,
    } as const;
    const context = await browser.newContext(options);
    const instrumented = await browser.newContext(options);
    let blocked = false;
    let deniedAsset = '';
    let networkError = false;
    const guarded = async (owner: typeof context) => {
      const page = await owner.newPage();
      page.setDefaultTimeout(7000);
      page.on('pageerror', () => issues.add('page'));
      page.on('websocket', () => issues.add('socket'));
      page.on('worker', () => issues.add('worker'));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        if (
          owner === instrumented &&
          blocked &&
          !networkError &&
          m.location().url === deniedAsset &&
          m.text().includes('net::ERR_FAILED')
        ) {
          networkError = true;
          return;
        }
        issues.add('console');
      });
      page.on('request', (req) => {
        const url = new URL(req.url());
        if (
          url.origin !== host.origin ||
          (!assets.read(url.pathname + url.search) &&
            !(kind === 'paired' && url.pathname.startsWith('/local/v1/')))
        )
          issues.add('request');
      });
      await owner.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', () =>
          document.documentElement.setAttribute('data-fault', 'true'),
        );
      });
      return page;
    };
    try {
      const page = await guarded(context);
      const ready = async () => {
        await page.locator('.compat').waitFor();
        if (kind === 'compat') await page.getByRole('separator').waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
      };
      const before = performance.now();
      const response = await page.goto(host.origin);
      assert.equal(response?.status(), 200);
      await ready();
      const timing = () =>
        page.evaluate(() =>
          (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter((r) => /\.(css|js)$/.test(r.name))
            .map((r) => [new URL(r.name).pathname, r.transferSize, r.decodedBodySize] as const),
        );
      assert.equal(await page.locator('html').getAttribute('data-fault'), null);
      const cold = await timing();
      await page.locator('label').filter({ hasText: 'Carbon' }).click();
      await expect(page.locator('.compat')).toHaveAttribute('data-palette', 'Carbon');
      const usable = Math.ceil(performance.now() - before);
      const css = cold.filter(([name]) => name.endsWith('.css'));
      const js = cold.filter(([name]) => name.endsWith('.js'));
      assert(css.length && js.length);
      const sheets = await page.evaluate(() =>
        Array.from(document.styleSheets).flatMap((sheet) =>
          sheet.href && !sheet.disabled ? [new URL(sheet.href).pathname] : [],
        ),
      );
      assert.deepEqual([...sheets].sort(), css.map(([path]) => path).sort());
      if (order) assert.deepEqual(sheets, order);
      order = sheets;
      let compressed = 0;
      for (const [name, , decoded] of css) {
        const { body } = assets.read(name)!;
        assert.equal(decoded, body.length);
        compressed += gzip(body);
        bodies.set(sha(body), body.toString());
      }
      const initial = js.reduce((n, [name]) => n + gzip(assets.read(name)!.body), 0);
      const gzipJs = initial + assets.manifest.inlineBytes;
      assert(gzipJs <= 358400);
      await page.reload();
      await ready();
      const warm = (await timing()).filter(([name]) => name.endsWith('.css'));
      assert.equal(warm.length, css.length);
      const inline = await page.locator('#react-aria-pressable-style').textContent();
      assert(inline);
      metrics.push([
        css.length,
        css.reduce((n, item) => n + item[2], 0),
        compressed,
        gzipJs,
        css.reduce((n, item) => n + item[1], 0),
        warm.reduce((n, item) => n + item[1], 0),
        warm.filter((item) => !item[1]).length,
        Buffer.byteLength(inline),
        js.length,
        css.length - new Set(css.map(([path]) => path)).size,
        usable,
      ]);
      const theme = async (name: string) => {
        await page.locator('label').filter({ hasText: name }).click();
        await expect(page.locator('.compat')).toHaveAttribute('data-palette', name);
      };
      for (const name of ['Carbon', 'Frost', 'System']) {
        await theme(name);
        points.push(await capture(page));
      }
      await page.emulateMedia({ colorScheme: 'dark' });
      points.push(await capture(page));
      const action = page.locator('button.action').first();
      const narrow = kind === 'paired' && width === 320;
      if (narrow) {
        // Preserve the exact original focus sequence as a distinct observation.
        await page.keyboard.press('Tab');
        await action.focus();
        await expect(action).toBeFocused();
        scripted = await capture(page, true);
        await page.keyboard.press('Shift+Tab');
        await expect(page.getByLabel('Pairing code', { exact: true })).toBeFocused();
      }
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        if (await action.evaluate((el) => el === document.activeElement)) break;
      }
      await expect(action).toBeFocused();
      assert(
        await action.evaluate((el) => {
          const s = getComputedStyle(el);
          return (
            el.matches(':focus-visible') &&
            s.outlineStyle !== 'none' &&
            parseFloat(s.outlineWidth) >= 2
          );
        }),
      );
      points.push(await capture(page, narrow));
      await action.hover();
      await page.mouse.down();
      points.push(await capture(page));
      await page.mouse.up();
      if (kind === 'compat') {
        await page.getByRole('dialog').waitFor();
        await expect(page.getByRole('dialog').getByRole('button')).toBeFocused();
        points.push(await capture(page));
        await page.keyboard.press('Escape');
        await expect(action).toBeFocused();
      } else if (kind === 'paired') {
        await expect(page.getByRole('status')).toContainText('32 lowercase');
        const input = page.getByLabel('Pairing code', { exact: true });
        await expect(input).toBeFocused();
        points.push(await capture(page));
        await input.fill(host.issue!());
        await input.press('Enter');
        const button = page.locator('ol li').first().getByRole('button');
        await button.click();
        await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
        await expect(page.locator('div[tabindex="-1"]:has(> .focus-record)')).toBeFocused();
        points.push(await capture(page));
      } else {
        await expect(page.getByRole('status')).toHaveText('Presses 1');
        await expect(page.getByRole('button', { name: 'Disabled' })).toBeDisabled();
        points.push(await capture(page));
      }
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      points.push(await capture(page));
      assert.equal(await page.locator('html').getAttribute('data-fault'), null);
      if (kind === 'gallery' && width === 1440) await inspectGallery(page);
      // Coverage runs on its own page so instrumentation cannot affect the comparison.
      const probe = await guarded(instrumented);
      await probe.coverage.startCSSCoverage({ resetOnNavigation: false });
      await probe.goto(host.origin);
      if (kind === 'compat') await probe.getByRole('separator').waitFor();
      const events = await probe.evaluateHandle(() => {
        const seen = [false, false, false];
        const types = ['transitionrun', 'transitionend', 'transitioncancel'];
        types.forEach((type, i) => {
          document.addEventListener(type, (event) => {
            if (event.target instanceof Element && event.target.matches('button,#pair-code'))
              seen[i] = true;
          });
        });
        return seen;
      });
      for (const name of ['Carbon', 'Frost', 'System']) {
        await probe.locator('label').filter({ hasText: name }).click();
        await expect(probe.locator('.compat')).toHaveAttribute('data-palette', name);
        await painted(probe);
        await probe.waitForTimeout(250);
      }
      const seen = await events.jsonValue();
      await events.dispose();
      seen.forEach((present, i) => {
        if (present) transitions[i]! |= 1 << (metrics.length - 1);
      });
      const primary = probe.locator('button.action').first();
      await primary.focus();
      await primary.hover();
      await probe.emulateMedia({ colorScheme: 'dark' });
      await probe.mouse.down();
      await painted(probe);
      await probe.mouse.up();
      if (kind === 'compat') {
        await probe.getByRole('dialog').waitFor();
        await probe.keyboard.press('Escape');
        // Escape hides the native role before the close handler unmounts the component.
        await probe.locator('dialog').waitFor({ state: 'detached' });
        await expect(primary).toBeFocused();
      }
      await primary.press('Enter');
      if (kind === 'compat') {
        await probe.getByRole('dialog').waitFor();
        const detail = Object.keys(assets.manifest.entries).filter((name) => {
          return name.endsWith('.js') && assets.read(name)!.body.includes('Compatibility details');
        });
        assert.equal(detail.length, 1);
        assert.equal(await probe.locator('html').getAttribute('data-fault'), null);
        await probe.reload();
        await probe.getByRole('separator').waitFor();
        deniedAsset = host.origin + detail[0];
        await probe.route(deniedAsset, async (route) => {
          assert(!blocked);
          blocked = true;
          await route.abort('failed');
        });
        await primary.press('Enter');
        const alert = probe.getByRole('main').getByRole('alert');
        await expect(alert).toContainText('Details could not load');
        assert(blocked);
        await expect(primary).toBeFocused();
        points.push(await capture(probe));
      }
      if (kind === 'paired') {
        const code = probe.getByLabel('Pairing code', { exact: true });
        await code.fill(host.issue!());
        await code.press('Enter');
        await probe.locator('ol li').first().getByRole('button').click();
        await probe.getByLabel('Selected operation').waitFor();
      }
      await probe.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      await probe.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
      const stress = await longHeading(probe);
      assert(stress.taller);
      if (stress.overflow) overflow |= 1 << (metrics.length - 1);
      assert.equal(await probe.locator('html').getAttribute('data-fault'), null);
      for (const entry of await probe.coverage.stopCSSCoverage()) {
        if (!entry.url.endsWith('.css')) continue;
        const id = sha(entry.text);
        assert(bodies.has(id));
        coverage.set(id, [...(coverage.get(id) ?? []), ...entry.ranges]);
      }
      if (kind === 'gallery') {
        // Keep axe out of the coverage population, including its own temporary styles.
        const audit = await guarded(instrumented);
        await audit.goto(host.origin);
        await audit.evaluate(axe.source);
        for (const name of ['Carbon', 'Frost', 'System']) {
          await audit.locator('label').filter({ hasText: name }).click();
          await expect(audit.locator('.compat')).toHaveAttribute('data-palette', name);
          // Scan the settled palette once. A live transition needs separate contrast review.
          await painted(audit);
          await audit.waitForFunction(() =>
            Array.from(document.querySelectorAll('button')).every((button) =>
              button.getAnimations().every((a) => !(a instanceof CSSTransition)),
            ),
          );
          const violations = await audit.evaluate(async () => {
            const engine = Reflect.get(window, 'axe') as Pick<typeof axe, 'run'>;
            const result = await engine.run(document, {
              runOnly: {
                type: 'tag',
                values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
              },
            });
            return result.violations.length;
          });
          assert.equal(violations, 0);
          audits++;
        }
        assert.equal(await audit.locator('html').getAttribute('data-fault'), null);
      }
    } finally {
      try {
        await instrumented.close();
      } finally {
        await context.close();
        host.all?.();
      }
    }
  }
  assert.equal(issues.size, 0);
  const worst = metrics[0]!.map((_, i) => Math.max(...metrics.map((m) => m[i]!)));
  let used = 0;
  for (const [id, text] of bodies) used += union(text, coverage.get(id) ?? []);
  assert(used > 0);
  assert(order);
  assert.equal(audits, kind === 'gallery' ? 12 : 0);
  const parsed = rules(order.map((path) => assets.read(path)!.body.toString()));
  console.log('M183 styles bytes', index, kind, ...worst);
  console.log(
    'M183 styles usage',
    index,
    kind,
    bodies.size,
    coverage.size,
    used,
    ...parsed.metrics,
    audits,
    overflow,
    ...transitions,
  );
  return { points, worst, parsed, scripted };
}

type Outcome = Awaited<ReturnType<typeof exercise>>;
const results = new Map<string, Outcome>();
function compare(kind: Kind, index: number, base: Outcome, test: Outcome) {
  assert.equal(test.points.length, base.points.length);
  const stride = kind === 'gallery' ? 8 : 9;
  assert.equal(base.points.length, stride * 4);
  const changes = (['pixels', 'geometry', 'style', 'focus'] as const).map(
    (key) => base.points.filter((p, i) => p[key] !== test.points[i]![key]).length,
  );
  if (kind === 'paired') {
    const keys = [
      'pixels',
      'settled',
      'repeated',
      'geometry',
      'style',
      'focus',
      'inputRegion',
      'actionRegion',
    ] as const;
    const difference = (a: Point, b: Point) =>
      keys.reduce((bits, key, i) => bits | (Number(a[key] !== b[key]) << i), 0);
    assert(base.scripted && test.scripted);
    const left = base.points[3 * stride + 4]!;
    const right = test.points[3 * stride + 4]!;
    const observed = [base.scripted, test.scripted, left, right];
    console.log(
      'M183 styles narrow',
      index,
      difference(base.scripted, test.scripted),
      difference(left, right),
      difference(base.scripted, left),
      difference(test.scripted, right),
      Number(observed.every((p) => p.inputRegion)),
      Number(observed.every((p) => p.actionRegion)),
    );
  }
  const delta = [1, 2, 3].map((i) => test.worst[i]! - base.worst[i]!);
  console.log(
    'M183 styles compare',
    index,
    kind,
    base.points.length,
    ...changes,
    ...delta,
    ...overlap(base.parsed.occurrences, test.parsed.occurrences),
    ...overlap(base.parsed.layers, test.parsed.layers),
  );
  // Two 18-bit masks per observation, viewport first then state. No image digests in logs.
  const mask = (diff: (a: Point, b: Point) => boolean) => {
    const bits = [0, 0];
    base.points.forEach((point, i) => {
      if (diff(point, test.points[i]!)) bits[Math.floor(i / 18)]! |= 1 << (i % 18);
    });
    return bits;
  };
  console.log(
    'M183 styles frames',
    index,
    kind,
    ...mask((a, b) => a.pixels !== b.pixels),
    ...mask((a, b) => a.settled !== b.settled),
    ...mask((a, b) => a.repeated !== b.repeated),
    ...mask((a) => a.pixels !== a.settled),
    ...mask((_, b) => b.pixels !== b.settled),
    ...mask((a, b) => a.settled !== a.repeated || b.settled !== b.repeated),
  );
}

async function measure(index: number, selective: boolean, gallery: boolean) {
  console.log('M183 styles stage', index, 1);
  stage(selective, gallery);
  command('scripts/m18/export.ts');
  console.log('M183 styles stage', index, 2);
  const bundle = snapshot(out, identity, read(join(trial, '.m18/digest')));
  leaks(bundle, gallery);
  if (!gallery) {
    const canonical = JSON.parse(read('apps/local-api/assets.json'));
    for (const entry of Object.values<{ data: string }>(canonical.files))
      assert(!Buffer.from(entry.data, 'base64').includes(marker));
  }
  const browser = await chromium.launch();
  try {
    const kind = gallery ? 'gallery' : 'compat';
    const fixture = await serve(bundle, !gallery);
    try {
      if (gallery) {
        assert.throws(() => leaks(bundle, false));
        const denied = await fetch(fixture.origin + '/local/v1/version');
        assert.equal(denied.status, 404);
      }
      results.set(kind + index, await exercise(browser, kind, bundle, fixture, index));
    } finally {
      await fixture.close();
    }
    if (gallery) return;
    console.log('M183 styles stage', index, 3);
    const paired = pairedAssets();
    leaks(paired.bundle, false);
    assert(!paired.bundle.read('/gallery/'));
    const operation = '10000000-0000-4000-8000-000000000001';
    const item = row();
    item.operation = operation;
    item.receipt!.id = operation;
    item.created = 1780000000000;
    const host = await start(sample([item]).api, paired.assets, 0);
    try {
      const outcome = await exercise(browser, 'paired', paired.bundle, host, index);
      results.set('paired' + index, outcome);
    } finally {
      await host.close();
    }
  } finally {
    await browser.close();
  }
  // Fresh original suites include axe, failure paths, interception and lost replies.
  if (index <= 1) {
    console.log('M183 styles stage', index, 4);
    const rows = command('tests/browser/m18.ts', /^M18 browser /, 4);
    const lazy = rows.map((row) => Number(/ lazy (\d{1,7})$/.exec(row)?.[1]));
    assert(lazy.every((value) => value > 0));
    command('tests/browser/m182.ts', /^M182 browser clean 4 axe 32 faults 10$/, 1);
    console.log('M183 styles regression', index, 1, Math.max(...lazy));
  }
}

try {
  if (galleryOnly) {
    leaks(snapshot(resolve(app, 'out'), identity, read('.m18/digest')), false);
    const canonical = JSON.parse(read('apps/local-api/assets.json'));
    for (const entry of Object.values<{ data: string }>(canonical.files))
      assert(!Buffer.from(entry.data, 'base64').includes(marker));
  }
  for (const index of galleryOnly ? [4] : [0, 1, 2, 3, 4, 5]) {
    try {
      await measure(index, [1, 2, 5].includes(index), index >= 4);
    } finally {
      if (existsSync(trial)) rmSync(trial, { recursive: true });
      assert(!existsSync(trial));
    }
  }
  if (!galleryOnly) {
    for (const kind of ['compat', 'paired'] as const) {
      compare(kind, 1, results.get(kind + 0)!, results.get(kind + 1)!);
      compare(kind, 2, results.get(kind + 3)!, results.get(kind + 2)!);
      compare(kind, 3, results.get(kind + 0)!, results.get(kind + 3)!);
      compare(kind, 4, results.get(kind + 1)!, results.get(kind + 2)!);
    }
    compare('gallery', 5, results.get('gallery4')!, results.get('gallery5')!);
  }
} finally {
  rmSync(root, { recursive: true });
  assert(!existsSync(root));
}
console.log('M183 styles summary', results.size, 0);
