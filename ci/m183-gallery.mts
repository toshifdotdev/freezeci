// Exercise only the inert development export. No capture after entering synthetic text.
import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

export async function inspectGallery(page: Page) {
  await page.getByRole('button', { name: 'Search examples' }).click();
  await page.getByRole('searchbox').fill('recovery');
  await expect(page.locator('.g-sample')).toContainText('Recovery');
  await page.getByRole('button', { name: 'Pin reference' }).click();
  await page.getByRole('searchbox').fill('unknown');
  await expect(page.locator('.g-sample')).toHaveCount(2);
  await page.getByRole('button', { name: 'Inspect example' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'Preview options' }).click();
  await page.getByRole('spinbutton').fill('480');
  await expect(page.locator('.g-previews')).toHaveAttribute('data-width', '480');
  assert.equal(await page.locator('html').getAttribute('data-fault'), null);
}
