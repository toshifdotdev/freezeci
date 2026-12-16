// Unrelated interaction rehearsal only. The caller admits the job and validates the PNG.
import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { chromium, type Page } from '@playwright/test';

type Shape = 'circle' | 'square';
type Step = { action: 'click-circle' | 'click-square' | 'tab' | 'enter'; target: Shape };
// Only fixed stage names may reach the caller. Never surface page data or exceptions.
export let renderStage = 'plan';
const viewport = { width: 640, height: 360 };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Shape rehearsal rejected');
}

// Snapshot plain data once, before any browser work. Never forward an input string to the page.
function plan(actions: readonly string[]): Step[] {
  check(!isProxy(actions) && Array.isArray(actions) && actions.length <= 2);
  check(Object.getPrototypeOf(actions) === Array.prototype);
  check(Reflect.ownKeys(actions).length === actions.length + 1);
  const steps: Step[] = [];
  let focus: Shape | undefined;
  for (let i = 0; i < actions.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(actions, i);
    check(entry && Object.hasOwn(entry, 'value'));
    const action: unknown = entry.value;
    if (action === 'click-circle') focus = 'circle';
    else if (action === 'click-square') focus = 'square';
    else if (action === 'tab') {
      check(focus !== 'square');
      focus = focus ? 'square' : 'circle';
    } else check(action === 'enter' && focus);
    steps.push({ action, target: focus });
  }
  return steps;
}

export function validateActions(actions: readonly string[]): void {
  plan(actions);
}

const css = `
* { box-sizing: border-box }
body { margin: 0; color: #172b48; background: #eef3fa; text-align: center }
h1 { margin: 0; height: 90px; font: bold 32px/90px sans-serif }
main { display: grid; grid-template-columns: 224px 224px; justify-content: center; gap: 48px }
button { display: block; width: 224px; height: 156px; margin: 0; padding: 0; border: 2px solid #72859f;
  appearance: none; outline: 0 solid transparent;
  border-radius: 12px; background: white; color: inherit; font: bold 24px/32px sans-serif }
button:focus { outline: 4px solid #173a99; outline-offset: 4px }
button::before { content: ""; display: block; width: 68px; height: 68px; margin: 0 auto 14px }
#circle::before { border-radius: 50%; background: #087f75 }
#square::before { background: #aa4c1c }
p { margin: 20px 0 0; font: 22px/44px sans-serif }
output { font-weight: bold; font-variant-numeric: tabular-nums }
`;
const digest = createHash('sha256').update(css).digest('base64');
const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-${digest}'`;

function fixture(circle: number, square: number) {
  return (
    '<html lang="en"><head><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"><style>' +
    css +
    '</style></head><body><h1>Pick a shape</h1><main>' +
    '<section><button id="circle" type="button">Circle</button>' +
    '<p>Count <output for="circle">' +
    circle +
    '</output></p></section><section><button id="square" type="button">Square</button>' +
    '<p>Count <output for="square">' +
    square +
    '</output></p></section></main></body></html>'
  );
}

async function capture(page: Page, steps: Step[]) {
  renderStage = 'document';
  await page.setContent('<!doctype html>' + fixture(0, 0));
  const journal = await page.evaluateHandle(() => {
    const events: string[] = [];
    for (const type of ['pointerdown', 'pointerup', 'focusin', 'keydown', 'keyup', 'click']) {
      document.addEventListener(type, (event) => {
        const target = event.target;
        if (!event.isTrusted || !(target instanceof HTMLElement)) {
          events.push('denied');
          return;
        }
        const item = type + ':' + target.id;
        if (event instanceof KeyboardEvent) events.push(item + ':' + event.key);
        else if (
          type === 'click' &&
          event instanceof MouseEvent &&
          target === document.activeElement
        )
          events.push(item + ':' + event.detail);
        else if (type === 'focusin') events.push(item);
        else if (event instanceof PointerEvent && event.pointerType === 'mouse' && !event.button)
          events.push(item);
        else events.push('denied');
      });
    }
    document.addEventListener('securitypolicyviolation', () => events.push('denied'));
    for (const button of Array.from(document.querySelectorAll('button'))) {
      const count = button.parentElement!.querySelector('output')!;
      button.addEventListener('click', () => {
        count.textContent = String(Number(count.textContent) + 1);
      });
    }
    return events;
  });
  const expected: string[] = [];
  const counts = { circle: 0, square: 0 };
  let focus = '';
  async function verify() {
    renderStage = 'page';
    check(page.url() === 'about:blank' && page.frames().length === 1);
    check(page.context().pages().length === 1 && page.context().pages()[0] === page);
    const valid = await page.evaluate(
      ({ html, active }) => {
        const placed = (id: string, left: number) => {
          const button = document.getElementById(id)!;
          const rect = button.getBoundingClientRect();
          if (rect.width !== 224 || rect.height !== 156) return 'size';
          if (rect.x !== left) return 'horizontal';
          if (rect.y !== 90) return 'vertical';
          if (document.elementFromPoint(left + 112, 168) !== button) return 'hit';
          if (getComputedStyle(button).outlineWidth !== (id === active ? '4px' : '0px'))
            return 'outline';
          return undefined;
        };
        if (document.documentElement.outerHTML !== html) return 'markup';
        if (
          !document.hasFocus() ||
          document.activeElement !== (active ? document.getElementById(active) : document.body)
        )
          return 'focus';
        if (innerWidth !== 640 || innerHeight !== 360 || devicePixelRatio !== 1) return 'viewport';
        if (scrollX || scrollY) return 'scroll';
        if (document.getAnimations().length) return 'animation';
        if (getComputedStyle(document.querySelector('main')!).display !== 'grid') return 'cascade';
        return placed('circle', 72) ?? placed('square', 344) ?? 'valid';
      },
      { html: fixture(counts.circle, counts.square), active: focus },
    );
    if (valid !== 'valid') {
      renderStage = valid;
      check(false);
    }
    renderStage = 'events';
    check(JSON.stringify(await journal.jsonValue()) === JSON.stringify(expected));
  }
  await verify();
  for (const { action, target } of steps) {
    renderStage = 'input';
    if (action === 'tab') {
      expected.push('keydown:' + focus + ':Tab', 'focusin:' + target, 'keyup:' + target + ':Tab');
      await page.keyboard.press('Tab');
    } else if (action === 'enter') {
      expected.push(
        'keydown:' + focus + ':Enter',
        'click:' + focus + ':0',
        'keyup:' + focus + ':Enter',
      );
      await page.keyboard.press('Enter');
    } else {
      expected.push('pointerdown:' + target);
      if (target !== focus) expected.push('focusin:' + target);
      expected.push('pointerup:' + target, 'click:' + target + ':1');
      await page.mouse.click(target === 'circle' ? 184 : 456, 168);
    }
    if (action !== 'tab') counts[target]++;
    focus = target;
    await verify();
  }
  renderStage = 'snapshot';
  const frame = await page.screenshot({
    type: 'png',
    clip: { x: 0, y: 0, ...viewport },
    caret: 'initial',
    scale: 'css',
  });
  await verify();
  await journal.dispose();
  renderStage = 'snapshot';
  check(frame.length >= 1024 && frame.length <= 65536);
  return frame;
}

async function isolated(steps: Step[]) {
  const { HOME, TMPDIR } = process.env;
  check(HOME && TMPDIR);
  let rejected = false;
  const deny = () => {
    rejected = true;
  };
  let frame: Buffer;
  renderStage = 'launch';
  const browser = await chromium.launch({
    headless: true,
    timeout: 15000,
    env: { HOME, TMPDIR, LANG: 'C.UTF-8', PATH: '/usr/bin:/bin' },
  });
  try {
    renderStage = 'context';
    const context = await browser.newContext({
      viewport,
      screen: viewport,
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      colorScheme: 'light',
      reducedMotion: 'reduce',
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    try {
      context.setDefaultTimeout(5000);
      context.on('request', deny);
      context.on('serviceworker', deny);
      context.on('weberror', deny);
      await context.route(/.*/, (route) => {
        deny();
        return route.abort('blockedbyclient');
      });
      await context.routeWebSocket(/.*/, (socket) => {
        deny();
        return socket.close();
      });
      const page = await context.newPage();
      context.on('page', deny);
      page.on('frameattached', deny);
      page.on('framenavigated', deny);
      page.on('worker', deny);
      page.on('websocket', deny);
      page.on('download', deny);
      page.on('crash', deny);
      page.on('dialog', (dialog) => {
        deny();
        void dialog.dismiss().catch(deny);
      });
      frame = await capture(page, steps);
      renderStage = 'close';
    } finally {
      await context.close();
    }
    check(!browser.contexts().length && browser.isConnected());
  } finally {
    await browser.close();
  }
  renderStage = 'boundary';
  check(!browser.isConnected() && !rejected);
  return frame;
}

export async function render(actions: readonly string[]): Promise<Buffer> {
  renderStage = 'plan';
  return isolated(plan(actions));
}
