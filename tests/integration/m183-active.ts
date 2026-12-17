// Installed consumer, one real synthetic working copy. Metadata only.
// No prompt decisions, submission, local database reads or retained frames.
import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';

export async function inspectActiveCopy(
  page: Page,
  profile: 'checkout' | 'reservation',
  capture: string,
  copy: string,
) {
  const rail = page.getByRole('navigation', { name: 'Local workspace' });
  const go = async (name: string) => rail.getByRole('button', { name, exact: true }).click();
  const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
  const devtools = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const usage = async (limit: number) => {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const { usedSize } = await devtools.send('Runtime.getHeapUsage');
    assert(Number.isSafeInteger(usedSize) && usedSize > 0 && usedSize <= limit * 1048576);
    return usedSize;
  };
  try {
    await expect(page.locator('.recent .attempt-row').first()).toBeVisible();
    const overview = await usage(60);
    await go('Investigations');
    const attempt = page.locator('.discovery .attempt-row');
    await expect(attempt).toHaveCount(1);
    await attempt.click();
    await click('Open investigation');
    await expect(page.locator('.component-list')).toContainText('Signature verified');
    const detail = await usage(120);
    await go('Environments');
    await expect(page.locator('.copy-row')).toHaveCount(1);
    await expect(page.locator('.copy-detail')).toContainText('Generation 1');
    await click('Open workbench');
    const bench = page.locator('.workbench');
    await expect(bench.locator('.bench-context')).toContainText('Revision 0');
    await click('Lock copy');
    await expect(bench.locator('.bench-context select')).toBeDisabled();
    await bench.locator('.bench-bar > label select').selectOption('Database');
    await expect(page).toHaveURL(origin + '/database/');
    await expect(bench).toContainText('Database access was not enabled in this terminal.');
    await expect(bench).toContainText(
      profile === 'checkout' ? 'PostgreSQL · Orders' : 'PostgreSQL · Inventory',
    );
    await expect(bench).not.toContainText(copy);
    await expect(bench).not.toContainText(capture);
    await expect(bench.locator('.db-studio')).toHaveCount(0);
    const desk = await usage(250);
    await go('Storage');
    await expect(page.locator('.storage-desk')).toContainText('Whole library');
    await go('Diagnostics');
    const health = page.locator('.diagnostic-desk');
    await health.locator('summary').filter({ hasText: '1 paired tab' }).click();
    await expect(health).toContainText('for this capture only');
    await click('End session');
    await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
    await expect(page.locator('.workspace')).toHaveCount(0);
    // Point-in-time observations only. Stabilized and peak samples remain separate.
    console.log('M183 active', profile, overview, detail, desk, 1);
  } finally {
    await devtools.detach();
  }
}
