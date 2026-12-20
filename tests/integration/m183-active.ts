// Installed consumer, one real synthetic working copy. Metadata only.
// No prompt decisions, submission, local database reads or retained frames.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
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
  const usage = async (view: 'overview' | 'detail' | 'desk', limit: number, selector: string) => {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    // Keep the existing first-paint gate. Sample four more times in the same
    // foreground document without forcing GC or interacting with the app.
    const rows: number[][] = [];
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    const started = performance.now();
    const url = page.url();
    const anchor = page.locator(selector).first();
    for (let i = 0; i < 5; i++) {
      if (i) await delay(Math.max(0, started + i * 1000 - performance.now()));
      const elapsed = performance.now() - started;
      assert(elapsed >= i * 1000 - 5 && elapsed < i * 1000 + 500);
      const [{ usedSize }, { documents, nodes, jsEventListeners }] = await Promise.all([
        devtools.send('Runtime.getHeapUsage'),
        devtools.send('Memory.getDOMCounters'),
      ]);
      assert(page.url() === url && !page.workers().length && (await anchor.isVisible()));
      assert(
        await page.evaluate(
          (start) => !document.hidden && performance.timeOrigin === start,
          documentStart,
        ),
      );
      const row = [usedSize, documents, nodes, jsEventListeners];
      assert(row.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 9999999999));
      if (!i) assert(usedSize <= limit * 1048576);
      rows.push(row);
    }
    const pairs = rows[0]!.flatMap((_, i) => {
      const samples = rows.map((row) => row[i]!);
      return [samples.slice(-3).sort((a, b) => a - b)[1]!, Math.max(...samples)];
    });
    console.log('M183 samples', profile, view, rows.length, ...pairs, 'workers', 0);
    assert(pairs[0]! <= limit * 1048576);
    return rows[0]![0]!;
  };
  try {
    await expect(page.locator('.recent .attempt-row').first()).toBeVisible();
    const overview = await usage('overview', 60, '.recent .attempt-row');
    await go('Investigations');
    const attempt = page.locator('.discovery .attempt-row');
    await expect(attempt).toHaveCount(1);
    await attempt.click();
    await click('Open investigation');
    await expect(page.locator('.component-list')).toContainText('Signature verified');
    const detail = await usage('detail', 120, '.component-list');
    await go('Environments');
    await expect(page.locator('.copy-row')).toHaveCount(1);
    await expect(page.locator('.copy-detail')).toContainText('Generation 1');
    await click('Open workbench');
    const bench = page.locator('.workbench');
    await expect(bench.locator('.bench-context')).toContainText('Revision 0');
    await click('Lock copy');
    await expect(bench.locator('.bench-context select')).toBeDisabled();
    await bench.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Database');
    await expect(page).toHaveURL(origin + '/database/');
    await expect(bench).toContainText('Database access was not enabled in this terminal.');
    await expect(bench).toContainText(
      profile === 'checkout' ? 'PostgreSQL · Orders' : 'PostgreSQL · Inventory',
    );
    await expect(bench).not.toContainText(copy);
    await expect(bench).not.toContainText(capture);
    await expect(bench.locator('.db-studio')).toHaveCount(0);
    const desk = await usage('desk', 250, '.workbench .bench-context');
    await go('Storage');
    await expect(page.locator('.storage-desk')).toContainText('Whole library');
    await go('Diagnostics');
    const health = page.locator('.diagnostic-desk');
    await health.locator('summary').filter({ hasText: '1 paired tab' }).click();
    await expect(health).toContainText('for this capture only');
    await click('End session');
    await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
    await expect(page.locator('.workspace')).toHaveCount(0);
    // Preserve the point-in-time receipt for comparisons with earlier builds.
    console.log('M183 active', profile, overview, detail, desk, 1);
  } finally {
    await devtools.detach();
  }
}

// A separate installed session can prepare an edit, but the browser is
// restricted to read traffic, pairing and revocation. Never submit a plan.
export async function inspectDraft(page: Page, profile: 'checkout' | 'reservation') {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const rail = page.getByRole('navigation', { name: 'Local workspace' });
  await rail.getByRole('button', { name: 'Environments', exact: true }).click();
  await expect(page.locator('.copy-row')).toHaveCount(1);
  await expect(page.locator('.copy-detail')).toContainText('Generation 1');
  await button('Open workbench').click();
  const bench = page.locator('.workbench');
  await expect(bench.locator('.bench-context')).toContainText('Revision 0');
  await bench.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Database');
  const db = bench.locator('.db-query');
  const open = button('Temporary edit');
  await open.click();
  await expect(bench.locator('.bench-context select')).toBeDisabled();
  await expect(db).toContainText(
    profile === 'checkout' ? 'sales.orders.amount_cents' : 'warehouse.inventory.available',
  );
  const before = db.getByLabel('Expected value');
  const next = db.getByLabel('New value');
  const ack = db.getByRole('checkbox');
  await before.fill('10');
  await next.fill('10');
  await expect(ack).toBeDisabled();
  await next.fill('10001');
  await expect(ack).toBeDisabled();
  await next.fill('0');
  await ack.check();
  await expect(button('Request update approval')).toBeEnabled();
  await button('Add debug row').click();
  const key = db.getByLabel('Debug key');
  await expect(ack).not.toBeChecked();
  await expect(next).toHaveValue('');
  await next.fill('10000');
  await key.fill('2');
  await expect(ack).toBeDisabled();
  await key.fill('3');
  await expect(db.locator('h4')).toContainText(
    profile === 'checkout' ? 'Debug order 3' : 'SKU 1003',
  );
  await expect(db.locator('.edit-diff del')).toHaveText('Absent');
  await ack.check();
  await expect(button('Request insert approval')).toBeEnabled();
  await key.fill('4');
  await expect(ack).not.toBeChecked();
  await expect(button('Request insert approval')).toBeDisabled();
  await button('Delete debug row').click();
  await expect(key).toHaveValue('');
  await expect(before).toHaveValue('');
  await key.fill('4');
  await before.fill('5');
  await expect(db.locator('.edit-diff ins')).toHaveText('Deleted');
  await ack.check();
  await expect(button('Request delete approval')).toBeEnabled();
  await button('Discard draft and return to read').click();
  await expect(open).toBeFocused();
  await open.press('Enter');
  await expect(before).toHaveValue('');
  await expect(next).toHaveValue('');
  await expect(ack).toBeDisabled();
  await before.fill('25');
  await next.fill('26');
  await ack.check();
  await button('End session').click();
  await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
  await expect(page.locator('.workspace')).toHaveCount(0);
  await expect(page.locator('.edit-diff')).toHaveCount(0);
}
