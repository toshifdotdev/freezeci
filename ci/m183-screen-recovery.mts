// Synthetic lifecycle events in the in-memory screen harness. The paired
// transport and real browser connectivity are tested separately.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Surface } from './m183-product-plan.mts';

function button(root: Locator, name: string) {
  return root.getByRole('button', { name, exact: true });
}

async function interrupt(page: Page, event: 'offline' | 'pagehide' | 'freeze') {
  const workspace = page.locator('.workspace');
  await expect(workspace).toBeVisible();
  // Observe masking in the same turn, before the synthetic renewal can resolve.
  const masked = await workspace.evaluate((root, kind) => {
    if (kind === 'pagehide') {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    } else if (kind === 'freeze') document.dispatchEvent(new Event('freeze'));
    else window.dispatchEvent(new Event('offline'));
    return !root.isConnected || !!root.closest('[hidden]');
  }, event);
  expect(masked).toBe(true);
  if (event === 'offline') await expect(workspace).toBeVisible();
  else await expect(workspace).toHaveCount(0);
}

async function restore(page: Page, primary: boolean) {
  const review = page.locator('.restore-review');
  await review.getByRole('radio', { name: primary ? /App \+ database/ : /Database only/ }).check();
  await expect(button(review, 'Request terminal approval')).toBeEnabled();
  await interrupt(page, primary ? 'pagehide' : 'freeze');
  await expect(review).toHaveCount(0);
  await expect(page.locator('#response')).toHaveText(
    'Session closed. Pair again to check the latest records.',
  );
  const code = page.locator('#pair-code');
  await expect(code).toHaveValue('');
  await expect(code).toBeFocused();
}

async function storage(page: Page, primary: boolean) {
  const desk = page.locator('.storage-desk');
  const policy = desk.locator('.usage-policy');
  const capacity = policy.getByLabel('Capacity (bytes)');
  if (primary) await expect(desk.locator('aside')).toContainText('Protected or not yet due');
  else {
    await capacity.fill('650000000');
    await expect(policy.locator('code')).toContainText('review limits 650000000');
  }
  await interrupt(page, 'offline');
  await expect(desk.getByRole('alert')).toContainText('Storage information cleared');
  await expect(desk.locator('aside, .usage-policy, [aria-label="Storage views"]')).toHaveCount(0);
  await button(desk, 'Refresh usage').press('Enter');
  if (primary) {
    await expect(button(desk, 'Check paired capture')).toBeEnabled();
    await expect(desk.locator('aside')).toHaveCount(0);
    await button(desk, 'Usage history').press('Enter');
    const slider = desk.getByRole('slider', { name: 'Storage check' });
    await expect(slider).toHaveAttribute('max', '1');
    await expect(slider).toBeDisabled();
  } else {
    await policy.locator('summary').press('Enter');
    await expect(capacity).toHaveValue('1073741824');
    await expect(policy.locator('code')).toHaveCount(0);
    await expect(button(policy, 'Reset draft')).toBeDisabled();
  }
}

async function diagnostics(page: Page) {
  const desk = page.locator('.diagnostic-desk');
  const find = button(desk, 'Find affected operations');
  const issues = desk.locator('[aria-label="Affected operations"]');
  await button(desk, 'Recovery').press('Enter');
  await find.press('Enter');
  await expect(issues.locator('summary')).toContainText('restore-full · failed');
  await interrupt(page, 'offline');
  await expect(desk.getByRole('alert')).toHaveText('The check expired. Check this machine again.');
  await expect(issues).toHaveCount(0);
  await button(desk, 'Refresh quick checks').press('Enter');
  await expect(find).toBeEnabled();
  await expect(issues).toHaveCount(0);
  await button(desk, 'Check history').press('Enter');
  await expect(desk.locator('.run-row')).toHaveCount(1);
}

async function recoverWorkbench(page: Page) {
  const bench = page.locator('.workbench');
  const picker = bench.getByRole('combobox', { name: 'Working copy', exact: true });
  const copy = await picker.inputValue();
  expect(copy).not.toBe('');
  await interrupt(page, 'offline');
  await expect(bench).toContainText('Workbench cleared');
  await expect(bench.locator('.bench-context, .log-book, .db-query')).toHaveCount(0);
  await button(bench, 'Check again').press('Enter');
  await expect(picker).toHaveValue(copy);
}

async function database(page: Page) {
  const db = page.locator('.db-query');
  const filter = db.getByLabel('Filter field');
  await filter.selectOption('status');
  await db.getByLabel('Match exactly').fill('pending');
  await button(db, 'Read-only SQL').press('Enter');
  const query = db.getByRole('textbox', { name: 'Read-only SQL' });
  await expect(query).toHaveValue(/WHERE status = 'pending'/);
  await recoverWorkbench(page);
  await expect(button(db, 'Visual builder')).toHaveAttribute('aria-pressed', 'true');
  await expect(filter).toHaveValue('');
  await button(db, 'Read-only SQL').press('Enter');
  await expect(query).toHaveValue(
    'SELECT status, amount_cents\nFROM orders\nORDER BY stable_key ASC LIMIT 10',
  );
}

async function logs(page: Page, primary: boolean) {
  const viewer = page.getByRole('region', { name: 'Event viewer' });
  const search = viewer.getByRole('searchbox');
  if (primary) await expect(button(viewer, 'Bookmarks')).toHaveAttribute('aria-pressed', 'true');
  else await expect(search).toHaveValue('temporary update');
  await recoverWorkbench(page);
  await expect(button(viewer, 'Captured')).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toHaveValue('');
  if (primary) {
    await button(viewer, 'Timeline').press('Enter');
    await button(viewer, 'Bookmarks').press('Enter');
    await expect(viewer).toContainText('No matching events');
    await expect(viewer.locator('aside')).toHaveCount(0);
  }
}

export async function exerciseRecovery(page: Page, surface: Surface, primary: boolean) {
  const route = page.url();
  if (surface === 'restore') await restore(page, primary);
  else if (surface === 'storage') await storage(page, primary);
  else if (surface === 'diagnostic' && primary) await diagnostics(page);
  else if (surface === 'database' && !primary) await database(page);
  else if (surface === 'logs') await logs(page, primary);
  else return;
  await expect(page).toHaveURL(route);
}
