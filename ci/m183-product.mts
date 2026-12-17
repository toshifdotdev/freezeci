// Offline only. No live host, protected session, evidence or configurable browser input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { serve } from '../tests/browser/static-host.ts';
import { snapshot, sha } from '../scripts/m18/assets.ts';
import { buildFor } from '../scripts/m18/spec.ts';
import { openAssets, servePreview, limit } from './m183-owner-assets.mts';
import { stored } from './m183-stored.mts';
import { stage } from './m183-stage.mts';
import { productPlan, type Surface } from './m183-product-plan.mts';
import { integrated, entry, expectedRoute, startView, interact } from './m183-scenes.mts';
import { stripped, packet, verifyPacket } from './m183-product-packet.mts';

let phase = 'identity';
type View = ReturnType<typeof productPlan>[number];
const app = 'frontend/apps/local-ui';

function prepare(trial: string, gallery: boolean, revision: string, owner = false) {
  phase = 'export';
  const hero = realpathSync(join(app, 'node_modules/@heroui/styles'));
  stage(trial, realpathSync(join(hero, '../../tw-animate-css')), gallery);
  const dir = join(trial, app);
  if (!gallery) {
    const client = join(dir, 'src/client.ts');
    renameSync(client, join(dir, 'src/port.ts'));
    cpSync(owner ? 'ci/m183-owner-port.mts' : 'ci/m183-product-port.mts', client, {
      errorOnExist: true,
      force: false,
    });
    // Every page, control and stylesheet must be the candidate, byte for byte.
    for (const sub of ['app', 'src']) {
      for (const file of readdirSync(join(app, sub), { recursive: true, encoding: 'utf8' })) {
        const source = join(app, sub, file);
        if (lstatSync(source).isDirectory() || source === join(app, 'src/client.ts')) continue;
        assert(
          lstatSync(source).isFile() &&
            readFileSync(source).equals(readFileSync(join(dir, sub, file))),
        );
      }
    }
  }
  if (owner) {
    // Disable device prompts in this copy only, including when browser
    // permission previously existed on the chosen loopback origin.
    const settings = join(dir, 'src/settings.tsx');
    const text = readFileSync(settings, 'utf8');
    const stub = text.replace(
      /Notification\.permission === 'default'\s*\? await Notification\.requestPermission\(\)\s*: Notification\.permission;/,
      "await Promise.resolve<NotificationPermission>('denied');",
    );
    assert.notEqual(stub, text);
    writeFileSync(settings, stub);
  }
  execFileSync(process.execPath, [resolve('scripts/m18/export.ts')], {
    cwd: trial,
    stdio: 'pipe',
    timeout: 165000,
    maxBuffer: 4096000,
  });
  const out = join(dir, 'out');
  const base = snapshot(out, buildFor(revision), readFileSync(join(trial, '.m18/digest'), 'utf8'));
  const paired = gallery ? null : snapshot(out, buildFor(revision), undefined, true);
  if (paired) {
    const body = Object.keys(paired.manifest.entries)
      .map((path) => paired.read(path)!.body.toString())
      .join('');
    assert(body.includes('2026-12-17T10:42:00Z'));
    assert(!body.includes('/local/v1/session/exchange') && !body.includes('X-Freezeci-Proof'));
  }
  return { base, paired };
}

async function select(page: Page, surface: Surface) {
  await page.locator('.compat').waitFor();
  if (surface === 'check') {
    await page.getByRole('separator').waitFor();
    return;
  }
  if (surface === 'gallery') {
    await page.locator('.g-shell[data-fixture="m183-synthetic-only"]').waitFor();
    return;
  }
  const input = page.locator('#pair-code');
  await input.waitFor();
  if (surface === 'pair') return;
  await input.fill('0'.repeat(32));
  await input.press('Enter');
  if (integrated(surface)) {
    await expect(input).toHaveCount(0);
    return startView(page, surface);
  }
  await page.locator('.activity ol li button').first().waitFor();
  await expect(input).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Local workspace' });
  if (surface === 'overview') {
    await nav.getByRole('button', { name: 'Overview' }).click();
    await page.getByRole('region', { name: 'Project status' }).waitFor();
  } else if (surface === 'appearance') {
    await nav.getByRole('button', { name: 'Appearance' }).click();
    await page.locator('[name="display-theme"]').first().waitFor({ state: 'attached' });
  } else if (surface === 'commands') {
    await page.locator('button.open-commands').click();
    await page.getByRole('dialog').waitFor();
  }
}

async function gesture(page: Page, { surface, action }: View) {
  const primary = action === 1;
  if (!action) return;
  if (integrated(surface)) return interact(page, surface, primary);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  if (surface === 'check') {
    const open = button('Open details');
    if (primary) await open.click();
    else await open.press('Enter');
    await page.getByRole('dialog').waitFor();
  } else if (surface === 'pair') {
    if (primary) {
      await button('Pair tab').click();
      await expect(page.getByRole('status')).toContainText('32 lowercase');
    } else {
      await button('Pair tab').press('Shift+Tab');
      await expect(page.locator('#pair-code')).toBeFocused();
    }
  } else if (surface === 'activity') {
    const buttons = page.locator('.activity ol li button');
    if (primary) await buttons.first().click();
    else await buttons.nth(1).press('Enter');
    await expect(page.getByLabel('Selected operation')).toContainText(
      primary ? 'exit 0' : 'exit 4',
    );
  } else if (surface === 'overview') {
    if (primary) {
      const stamp = page.locator('.host-check time');
      const before = await stamp.getAttribute('datetime');
      assert(before);
      await button('Refresh overview').click();
      await expect(stamp).toHaveAttribute(
        'datetime',
        new Date(Date.parse(before) + 1000).toISOString(),
      );
    } else
      await page.getByRole('navigation').getByRole('button', { name: 'Operations' }).press('Enter');
    await (
      primary ? page.getByRole('region', { name: 'Project status' }) : page.locator('.activity')
    ).waitFor();
  } else if (surface === 'commands') {
    if (primary) {
      const search = page.locator('dialog[open] input[aria-activedescendant]');
      await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-overview');
      await page.keyboard.press('ArrowDown');
      await expect(search).toHaveAttribute('aria-activedescendant', 'cmd-activity');
    } else await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(primary ? 1 : 0);
  } else if (surface === 'appearance') {
    const value = primary ? 'Compact' : 'Spacious';
    const control = page.locator('input[name="display-density"][value="' + value + '"]');
    const choice = page.locator('label').filter({ has: control });
    await choice.click();
    await expect(control).toBeChecked();
  } else {
    if (primary) {
      await button('Inspect example').click();
      await page.getByRole('dialog').waitFor();
    } else {
      await button('Compare examples').click();
      await page.getByLabel('Pinned reference').waitFor();
    }
  }
}

type Bundle = ReturnType<typeof snapshot>;
async function capture(browser: Browser, assets: Bundle, origin: string, view: View) {
  const { surface, action, width, height, colorScheme } = view;
  const point = (n: number) => {
    phase = ['view', surface, width, action, n].join('-');
  };
  point(1);
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme,
    timezoneId: 'UTC',
    locale: 'en-US',
    reducedMotion: 'no-preference',
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
  });
  try {
    const page = await context.newPage();
    let safe = true;
    const fail = () => {
      safe = false;
    };
    page
      .on('pageerror', fail)
      .on('popup', fail)
      .on('dialog', fail)
      .on('download', fail)
      .on('websocket', fail);
    page.setDefaultTimeout(5000);
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (
        req.method() !== 'GET' ||
        url.origin !== origin ||
        url.search ||
        url.hash ||
        !assets.read(url.pathname) ||
        req.frame() !== page.mainFrame()
      ) {
        fail();
        await route.abort();
        return;
      }
      await route.continue();
    });
    point(2);
    const response = await page.goto(origin + entry(surface));
    assert(response?.status() === 200);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    point(3);
    await select(page, surface);
    point(4);
    await settle(page);
    const events = await page.evaluateHandle(() => {
      const evidence = { pointer: 0, key: 0 };
      document.addEventListener(
        'pointerdown',
        (e) => {
          if (e.isTrusted) evidence.pointer++;
        },
        true,
      );
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.isTrusted) evidence.key++;
        },
        true,
      );
      return evidence;
    });
    point(5);
    await gesture(page, view);
    const { pointer, key } = await events.jsonValue();
    assert(action ? pointer + key > 0 : pointer + key === 0);
    point(6);
    await settle(page);
    if (surface === 'appearance' && action) {
      const selected = page.locator('label:has(input[name="display-density"]:checked)');
      await expect(selected).toBeInViewport({ ratio: 0.99 });
      assert(
        await selected.evaluate((label) => {
          const { x, y, width, height } = label.getBoundingClientRect();
          return label.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
      );
    }
    const check = async () => {
      assert(
        safe &&
          context.pages().length === 1 &&
          page.frames().length === 1 &&
          page.url() === origin + expectedRoute(surface),
      );
      assert(
        await page.evaluate(
          ({ width, height, dark, surface }) => {
            const text = document.body.innerText;
            return (
              window.innerWidth === width &&
              window.innerHeight === height &&
              devicePixelRatio === 1 &&
              document.visibilityState === 'visible' &&
              document.hasFocus() &&
              document.fonts.status === 'loaded' &&
              matchMedia('(prefers-color-scheme: dark)').matches === dark &&
              !document.querySelector(
                'iframe,video,img,object,embed,canvas,textarea,[contenteditable],html[data-fault]',
              ) &&
              !document.cookie &&
              !localStorage.length &&
              !sessionStorage.length &&
              !navigator.serviceWorker?.controller &&
              !!document.querySelector('.compat') &&
              text.length > 30 &&
              !/(?:[0-9a-f]{32}|https?:|[\\\\/](?:home|tmp|Users)[\\\\/]|bearer |private_canary|@github)/i.test(
                text,
              ) &&
              Array.from(document.querySelectorAll('input')).every(
                (field) =>
                  ['radio', 'checkbox'].includes(field.type) ||
                  (surface === 'appearance' &&
                    field.value === '65' &&
                    ((field.type === 'range' &&
                      field.getAttribute('aria-labelledby') === 'setting-split') ||
                      (field.type === 'number' &&
                        field.getAttribute('aria-label') === 'First pane percentage'))) ||
                  (surface === 'storage' &&
                    field.type === 'range' &&
                    field.getAttribute('aria-label') === 'Storage check' &&
                    field.value === '1') ||
                  (surface === 'gallery' &&
                    field.id === 'g-name' &&
                    field.value === 'checkout-pr184') ||
                  field.value === '',
              )
            );
          },
          { width, height, dark: colorScheme === 'dark', surface },
        ),
      );
    };
    await check();
    point(7);
    const frame = stripped(
      await page.screenshot({ type: 'png', fullPage: false, caret: 'hide', scale: 'css' }),
      width,
      height,
    );
    await check();
    return frame;
  } finally {
    await context.close();
  }
}
async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    const animations = document
      .getAnimations()
      .filter(
        (a) => a.playState === 'running' && Number(a.effect?.getComputedTiming().endTime) < 1000,
      );
    await Promise.allSettled(animations.map((a) => a.finished));
  });
}

async function build(scene: string, revision: string, run: string, dry: boolean) {
  const extended = !scene.startsWith('review-');
  const paths = dry ? [scene, scene.replaceAll('0', '1'), scene.replaceAll('0', '2')] : [scene];
  const sets = paths.map((path) => ({
    path,
    views: productPlan(path),
    frames: new Array<Buffer>(),
  }));
  const failures = new Map<Surface, string>();
  for (const gallery of extended ? [false] : [false, true]) {
    const trial = mkdtempSync(join(tmpdir(), 'm183-review-'));
    try {
      const { base, paired } = prepare(trial, gallery, revision, extended);
      phase = 'browser';
      const browser = await chromium.launch();
      try {
        for (const source of [base, paired]) {
          if (!source || (extended && source === base)) continue;
          const assets: Bundle = extended
            ? { ...source, read: (path: string) => source.read(path === '/start/' ? '/' : path) }
            : source;
          const host = await serve(assets, false);
          try {
            for (const { views, frames } of sets)
              for (const view of views) {
                if (
                  (view.surface === 'gallery') !== gallery ||
                  (view.surface !== 'check' && !gallery) !== (source === paired)
                )
                  continue;
                if (failures.has(view.surface)) continue;
                if (!failures.size) assert.equal(view.name, views[frames.length]!.name);
                try {
                  frames.push(await capture(browser, assets, host.origin, view));
                } catch (error) {
                  // A dry run can report one failing step per surface. Never
                  // construct a packet from a partial inventory.
                  if (!dry) throw error;
                  failures.set(view.surface, phase);
                }
              }
          } finally {
            await host.close();
          }
        }
      } finally {
        await browser.close();
      }
    } finally {
      rmSync(trial, { recursive: true });
      assert(!existsSync(trial));
    }
  }
  if (failures.size) {
    phase = Array.from(failures.values()).join(',');
    throw new Error('Incomplete review');
  }
  phase = 'packet';
  let selected: Buffer | undefined;
  for (const { path, frames } of sets) {
    const request = { revision, run, path };
    const bytes = packet(request, frames);
    const digest = sha(bytes);
    assert.deepEqual(verifyPacket(request, bytes, digest), frames);
    assert.throws(() =>
      verifyPacket(
        { ...request, revision: revision === '0'.repeat(40) ? '1'.repeat(40) : '0'.repeat(40) },
        bytes,
        digest,
      ),
    );
    const bad = Buffer.from(bytes);
    bad[0] = 0;
    assert.throws(() => verifyPacket(request, bad, sha(bad)));
    if (path === scene) selected = bytes;
  }
  assert(selected);
  return selected;
}
async function preview(revision: string) {
  // A fresh job creates .m18 during the normal offline export. Keep the
  // trial path stable across runners for the prior-digest comparison.
  const trial = resolve('.m18/owner');
  assert(realpathSync('.m18') === resolve('.m18'));
  mkdirSync(trial, { mode: 0o700 });
  const before = lstatSync(trial);
  try {
    const { paired } = prepare(trial, false, revision, true);
    assert(paired);
    phase = 'packet';
    const members = Object.keys(paired.manifest.entries)
      .sort()
      .map((route) => ({
        name: route === '/' ? 'index.html' : route.slice(1),
        bytes: paired.read(route)!.body,
      }));
    const raw = stored(members, limit);
    phase = 'view-owner-0-0-1';
    const assets = openAssets(raw, sha(raw), revision);
    assert.equal(
      assets.csp,
      paired.manifest.csp.replace("connect-src 'self'", "connect-src 'none'"),
    );
    assert.throws(() => openAssets(raw, sha('unexpected'), revision));
    const damaged = Buffer.from(raw);
    damaged[30] = 0;
    assert.throws(() => openAssets(damaged, sha(damaged), revision));
    phase = 'browser';
    const server = await servePreview(assets);
    try {
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({
          serviceWorkers: 'block',
          acceptDownloads: false,
          permissions: [],
          viewport: { width: 1440, height: 900 },
        });
        const page = await context.newPage();
        let valid = true;
        const reject = () => {
          valid = false;
        };
        page
          .on('pageerror', reject)
          .on('dialog', reject)
          .on('download', reject)
          .on('popup', reject)
          .on('websocket', reject);
        page.setDefaultTimeout(8000);
        await context.route('**/*', async (route) => {
          const request = route.request(),
            url = new URL(request.url());
          if (
            request.method() !== 'GET' ||
            url.origin !== server.origin ||
            url.search ||
            url.hash ||
            !assets.files.has(url.pathname) ||
            request.frame() !== page.mainFrame()
          ) {
            reject();
            await route.abort();
          } else await route.continue();
        });
        assert.equal((await page.goto(server.origin))?.status(), 200);
        phase = 'view-owner-0-0-2';
        const field = page.locator('#pair-code');
        await field.fill('0'.repeat(32));
        await field.press('Enter');
        const nav = page.getByRole('navigation', { name: 'Local workspace' });
        await nav.waitFor();
        for (const [name, selector] of [
          ['Investigations', '.discovery .attempt-row'],
          ['Environments', '.copy-row'],
          ['Storage', '.storage-desk'],
          ['Appearance', '[name="display-theme"]'],
        ] as const) {
          phase =
            'view-' +
            (name === 'Investigations'
              ? 'history'
              : name === 'Environments'
                ? 'copies'
                : name.toLowerCase()) +
            '-0-0-3';
          await nav.getByRole('button', { name, exact: true }).click();
          await page.locator(selector).first().waitFor({ state: 'attached' });
        }
        assert(valid);
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
    return raw;
  } finally {
    const after = lstatSync(trial);
    assert(after.isDirectory() && after.dev === before.dev && after.ino === before.ino);
    rmSync(trial, { recursive: true });
    assert(!existsSync(trial));
  }
}

async function review() {
  const [revision, run, path, identity, mode] = process.argv.slice(2);
  assert(revision && run && path && identity);
  assert.match(run, /^[1-9]\d{0,15}$/);
  assert.match(revision, /^[a-f0-9]{40}$/);
  const owner = path === 'owner-dry' || /^owner-[a-f0-9]{64}$/.test(path);
  if (!owner) productPlan(path);
  assert(
    process.version === 'v22.23.2' &&
      process.env.GITHUB_SHA === revision &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted',
  );
  const work = '/tmp/freezeci-182-' + run;
  assert(tmpdir() === work + '/tmp' && readFileSync(work + '/.owned', 'utf8') === revision);
  assert(
    owner
      ? mode === (path === 'owner-dry' ? 'all' : 'preview')
      : mode === 'all' || mode === 'chosen',
  );
  const stage = '/home/runner/work/_temp/m183-' + run + '-1';
  function reserved() {
    const meta = lstatSync(stage, { bigint: true });
    assert(realpathSync(stage) === stage && meta.dev + ':' + meta.ino === identity);
    assert(
      meta.isDirectory() &&
        meta.uid === BigInt(process.getuid!()) &&
        (meta.mode & 0o777n) === 0o700n,
    );
    assert.deepEqual(readdirSync(stage), []);
  }
  phase = 'reservation';
  reserved();
  if (!owner && mode === 'all') assert(productPlan(path).every((v) => v.action === 0));
  const archive = owner
    ? await preview(revision)
    : await build(path, revision, run, mode === 'all');
  if (mode === 'preview') assert.equal(path, 'owner-' + sha(archive));
  phase = 'complete';
  reserved();
  const out = join(stage, 'synthetic-ui.zip');
  writeFileSync(out, archive, { flag: 'wx', mode: 0o400 });
  const info = lstatSync(out);
  assert(
    info.isFile() &&
      info.nlink === 1 &&
      info.uid === process.getuid!() &&
      info.size === archive.length,
  );
  assert(realpathSync(out) === out && readFileSync(out).equals(archive));
  assert.deepEqual(readdirSync(stage), ['synthetic-ui.zip']);
  console.log(
    sha(archive),
    archive.length,
    owner ? sha(revision) : sha(JSON.stringify(productPlan(path))),
  );
}
try {
  await review();
} catch {
  console.log('reject', phase);
  process.exitCode = 1;
}
