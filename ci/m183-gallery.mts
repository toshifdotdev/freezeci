// Exercise only the inert development export. No capture after entering synthetic text.
import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

export async function inspectGallery(page: Page) {
  const inspect = page.getByRole('button', { name: 'Inspect example' });
  const close = page.getByRole('button', { name: 'Close inspector' });
  await expect(page.getByRole('button', { name: 'Edit example', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Search examples' }).click();
  await page.getByRole('searchbox').fill('recovery');
  await expect(page.locator('.g-sample')).toContainText('Recovery');
  await expect(page.locator('.g-sample .fc-notice')).toContainText('Connection restored');
  await page.getByRole('button', { name: 'Compare examples' }).click();
  await page.getByRole('searchbox').fill('unknown');
  await expect(page.locator('.g-sample')).toHaveCount(2);
  await inspect.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport({ ratio: 1 });
  const readings = page.locator('.g-measurements section');
  await expect(readings).toHaveCount(2);
  await expect(readings.first()).toContainText('Reference');
  await expect(readings.last()).toContainText('Preview');
  await expect(readings.locator('dl > div:last-child dd')).toHaveText([
    'Manual check',
    'Manual check',
  ]);
  await page.getByText('Variants and keyboard order', { exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/1 detail row\b/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(inspect).toBeFocused();
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
  await inspect.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(readings.locator('dl > div:last-child dd')).toHaveText([/ to 1$/, / to 1$/]);
  const values = await readings.locator('dl > div:last-child dd').allTextContents();
  assert(
    values.length === 2 &&
      values.every((value) => value.endsWith(' to 1') && Number.parseFloat(value) > 4.5),
  );
  await page.getByText('Explore separate API examples', { exact: true }).click();
  const explorer = page.getByLabel('Synthetic API explorer');
  await explorer.getByLabel('Example response').selectOption('4');
  await expect(explorer.locator('pre')).toContainText('"reason": "conflict"');
  await expect(explorer).toContainText('fresh read');
  await explorer.locator('pre').scrollIntoViewIfNeeded();
  await expect(close).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(inspect).toBeFocused();
  await inspect.click();
  await expect(close).toBeFocused();
  await close.click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(inspect).toBeFocused();
  await page.getByRole('button', { name: 'Preview options' }).click();
  await expect(page.getByRole('button', { name: 'Replay entrance' })).toBeDisabled();
  await page.getByRole('spinbutton').fill('480');
  await expect(page.locator('.g-previews')).toHaveAttribute('data-width', '480');
  await page.getByRole('button', { name: 'Remove reference' }).click();
  const search = page.getByRole('searchbox');
  for (const [term, illustration] of [
    ['Machine overview', 'empty'],
    ['Filtered', 'filtered'],
    ['Disconnected', 'disconnected'],
  ] as const) {
    await search.fill(term);
    await expect(page.locator('.g-live .index-art')).toHaveAttribute('data-art', illustration);
  }
  await search.fill('Product symbols');
  const key = page.locator('.g-live .g-symbols');
  await key.getByRole('button', { name: '16 px' }).click();
  await expect(key.locator('svg[width="16"]')).toHaveCount(6);
  await key.getByRole('checkbox').check();
  await expect(key).toHaveAttribute('data-mono', 'true');
  await key.getByRole('button', { name: '48 px' }).click();
  await expect(key.locator('svg[width="48"]')).toHaveCount(6);
  const pin = page.getByRole('button', { name: 'Compare examples' });
  const unpin = page.getByRole('button', { name: 'Remove reference' });
  const frozen = page.getByRole('region', { name: 'Pinned reference' });
  await pin.click();
  await expect(frozen.getByRole('checkbox')).toBeChecked();
  await expect(frozen.getByRole('checkbox')).toBeDisabled();
  await key.getByRole('button', { name: '16 px' }).click();
  await expect(frozen.locator('.g-symbols svg[width="48"]')).toHaveCount(6);
  await expect(key.locator('svg[width="16"]')).toHaveCount(6);
  await key.getByRole('checkbox').uncheck();
  await search.fill('disconnected');
  await expect(key).toHaveCount(0);
  await page.getByRole('button', { name: 'Match reference' }).click();
  await expect(unpin).toBeFocused();
  await expect(page.getByRole('button', { name: 'Match reference' })).toBeDisabled();
  await expect(key.locator('svg[width="48"]')).toHaveCount(6);
  await expect(search).toHaveValue('');
  await expect(key.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Reset display' }).click();
  await expect(key.getByRole('checkbox')).not.toBeChecked();
  await expect(key.locator('svg[width="24"]')).toHaveCount(6);
  await expect(page.locator('.g-previews')).toHaveAttribute('data-width', '1120');
  await expect(frozen).toHaveCount(0);
  await search.fill('Saved evidence');
  await expect(key).toHaveCount(0);
  const scene = page.locator('.g-live');
  await expect(scene).toContainText('All three restoration checks passed');
  await scene.getByRole('button', { name: 'Database snapshot' }).click();
  await expect(scene).toContainText('3.9 MiB');
  await scene.getByRole('button', { name: 'Text only' }).click();
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  const started = scene.evaluateHandle((el) => {
    const observed = new Set<string>();
    el.addEventListener('animationstart', (event) => {
      if (event instanceof AnimationEvent) observed.add(event.animationName);
    });
    return observed;
  });
  const observed = await started;
  await page.getByRole('button', { name: 'Replay entrance' }).click();
  const textOnly = scene.getByRole('button', { name: 'Text only' });
  await textOnly.focus();
  await expect(scene).toHaveAttribute('data-replay', 'false');
  assert(await observed.evaluate((names) => names.has('checkpoint') && names.has('copy-edge')));
  await observed.dispose();
  await expect(textOnly).toBeFocused();
  await expect(scene.locator('.g-layers svg')).toHaveCount(0);
  await expect(scene).toContainText('3.9 MiB');
  await pin.click();
  await scene.getByRole('button', { name: 'Application image' }).click();
  await expect(scene).toContainText('76.6 MiB');
  await expect(frozen).toContainText('3.9 MiB');
  await expect(frozen.getByRole('button', { name: 'Text only' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(frozen.getByRole('button', { name: 'Database snapshot' })).toBeDisabled();
  await textOnly.click();
  await expect(scene.locator('.g-layers svg')).toHaveCount(1);
  await page.getByRole('button', { name: 'Match reference' }).click();
  await expect(scene.locator('.g-layers svg')).toHaveCount(0);
  await expect(scene).toContainText('3.9 MiB');
  await unpin.click();
  await search.fill('Saved evidence');
  await page.getByLabel('Matching examples').selectOption('1');
  await expect(scene).toContainText('Copy status unknown');
  await expect(scene.getByRole('progressbar')).toHaveAttribute('value', '1');
  await expect(scene.getByRole('progressbar')).toHaveAttribute('max', '3');
  await expect(scene.locator('.g-copy')).toHaveCount(0);
  await pin.click();
  await search.fill('unmatched search');
  await unpin.press('Enter');
  await expect(search).toBeFocused();
  await expect(pin).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Inspect example' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Match reference' })).toHaveCount(0);
  await expect(frozen).toHaveCount(0);
  assert.equal(await page.locator('html').getAttribute('data-fault'), null);
}
