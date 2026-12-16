import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

const limits = { palette: 100, input: 100, navigation: 200, theme: 350 };
type Task = keyof typeof limits;

// Start on a trusted browser event. Observe the requested state through a
// second frame in the same page. Never export DOM text or request parameters.
async function sample(
  page: Page,
  profile: 'checkout' | 'reservation',
  task: Task,
  intent: () => Promise<void>,
  theme?: string,
) {
  const meter = await page.evaluateHandle(
    ({ task, theme }) => {
      let done: (value: number) => void;
      const result = new Promise<number>((resolve) => {
        done = resolve;
      });
      let frame = 0;
      const kind = task === 'input' ? 'input' : 'keydown';
      const timer = setTimeout(() => {
        stop();
        done(-1);
      }, 10000);
      function stop() {
        window.removeEventListener(kind, start, true);
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      }
      function start(event: Event) {
        if (!event.isTrusted) return;
        if (event instanceof KeyboardEvent) {
          const key = task === 'palette' ? 'k' : task === 'navigation' ? 'Enter' : ' ';
          if (event.key !== key || (task === 'palette' && !event.ctrlKey)) return;
        }
        const began = event.timeStamp;
        window.removeEventListener(kind, start, true);
        let previous = '';
        function read() {
          const root = document.querySelector<HTMLElement>('.workspace');
          if (!root || document.hidden || root.closest('[hidden]')) return '';
          if (task === 'theme') {
            const style = getComputedStyle(root);
            if (
              root.dataset.theme !== theme ||
              style.colorScheme !== (theme === 'Frost' ? 'light' : 'dark')
            )
              return '';
            return (
              style.color + getComputedStyle(document.querySelector('.paired')!).backgroundColor
            );
          }
          const dialog = root.querySelector('dialog[open]');
          if (task === 'navigation') {
            const find = root.querySelector<HTMLButtonElement>('.activity .jump');
            return !dialog &&
              find &&
              !find.disabled &&
              find.getClientRects().length &&
              root.querySelector('nav [aria-current="page"]')?.textContent?.trim() === 'Operations'
              ? 'operations'
              : '';
          }
          const field = dialog?.querySelector<HTMLInputElement>('[role=combobox]');
          if (!field || document.activeElement !== field || !field.getClientRects().length)
            return '';
          const selected = dialog?.querySelector<HTMLElement>('[role=option][aria-selected=true]');
          if (
            !selected ||
            !selected.getClientRects().length ||
            selected.getAttribute('aria-disabled') === 'true'
          )
            return '';
          return task === 'palette' && !field.value
            ? 'ready'
            : field.value === 'history' && selected.id === 'cmd-activity'
              ? 'filtered'
              : '';
        }
        function tick() {
          const current = read();
          if (current && current === previous) {
            const elapsed = performance.now() - began;
            stop();
            done(Math.ceil(elapsed));
          } else {
            previous = current;
            frame = requestAnimationFrame(tick);
          }
        }
        frame = requestAnimationFrame(tick);
      }
      window.addEventListener(kind, start, true);
      return { result, stop };
    },
    { task, theme },
  );
  try {
    await intent();
    const ms = await meter.evaluate((m) => m.result);
    if (!(ms > 0 && ms <= 10000)) {
      console.log('M183 paint', profile, task, 'incomplete');
      throw Error('Missing painted state for ' + task);
    }
    return ms;
  } finally {
    await meter.evaluate((m) => m.stop());
    await meter.dispose();
  }
}

export async function workspaceTimings(
  page: Page,
  profile: 'checkout' | 'reservation',
  saved: 'Carbon' | 'Frost',
) {
  const editor = page.locator('.appearance');
  const other = saved === 'Carbon' ? 'Frost' : 'Carbon';
  const readings: Record<Task, number[]> = { palette: [], input: [], navigation: [], theme: [] };
  const run = async () => {
    await page.locator('.view').focus();
    readings.palette.push(
      await sample(page, profile, 'palette', () => page.keyboard.press('Control+k')),
    );
    readings.input.push(
      await sample(page, profile, 'input', () => page.keyboard.insertText('history')),
    );
    readings.navigation.push(
      await sample(page, profile, 'navigation', () => page.keyboard.press('Enter')),
    );
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(editor).toBeVisible();
  };
  // The existing installed journey has exercised the command, navigation,
  // and editor before these measured slots. Warm both preview directions.
  const radio = (name: string) => editor.getByRole('radio', { name, exact: true });
  for (const choice of [other, saved]) {
    await radio(choice).press('Space');
    await expect(radio(choice)).toBeChecked();
  }
  for (let i = 0; i < 30; i++) {
    await run();
    for (const theme of [other, saved]) {
      const control = radio(theme);
      await control.focus();
      if (theme === other)
        readings.theme.push(
          await sample(page, profile, 'theme', () => page.keyboard.press('Space'), theme),
        );
      else await page.keyboard.press('Space');
      await expect(control).toBeChecked();
    }
    await expect(editor.getByRole('button', { name: 'Save appearance' })).toBeDisabled();
  }

  for (const task of Object.keys(limits) as Task[]) {
    const values = readings[task].sort((a, b) => a - b);
    assert.equal(values.length, 30);
    const over = values.filter((v) => v > limits[task]).length;

    console.log(
      'M183 paint',
      profile,
      task,
      30,
      values[0],
      (values[14]! + values[15]!) / 2,
      values[28],
      values[29],
      over,
    );
  }
}
