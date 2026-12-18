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

async function checkpoint(page: Page, primary: boolean) {
  const list = page.locator('.checkpoint-page');
  const review = page.locator('.checkpoint-review');
  const send = button(review, 'Request terminal approval');
  const cancel = button(review, 'Back to checkpoints');
  await button(list, 'Verify checkpoint').press('Enter');
  await expect(review).toContainText('Verification receipt only');
  await expect(send).toBeEnabled();
  await cancel.press('Enter');
  await button(list, primary ? 'Review branch' : 'Restore as new copy').press('Enter');
  await expect(review).toContainText('New working copy · Generation 1');
  await expect(review.getByRole('heading', { level: 2 })).toHaveText(
    primary ? 'Branch from checkpoint' : 'Restore as new copy',
  );
  await cancel.press('Enter');
  // Acknowledging the old deletion must not consent to a new request.
  await button(list, 'Review deletion').press('Enter');
  const consent = review.getByRole('checkbox');
  await expect(consent).not.toBeChecked();
  await expect(send).toBeDisabled();
  await consent.check();
  await expect(send).toBeEnabled();
  await interrupt(page, primary ? 'freeze' : 'pagehide');
  await expect(review).toHaveCount(0);
  await expect(page.locator('#pair-code')).toHaveValue('');
}

async function editBoundary(db: Locator) {
  const key = db.getByLabel('Debug key');
  const before = db.getByLabel('Expected value');
  const after = db.getByLabel('New value');
  const consent = db.getByRole('checkbox');
  await button(db, 'Add debug row').press('Enter');
  await expect(before).toHaveCount(0);
  await expect(after).toHaveValue('');
  await key.fill('2');
  await after.fill('0');
  await expect(consent).toBeDisabled();
  await key.fill('3');
  await expect(db.locator('.edit-diff del')).toHaveText('Absent');
  await consent.check();
  await expect(button(db, 'Request insert approval')).toBeEnabled();
  await key.fill('4');
  await expect(consent).not.toBeChecked();
  await consent.check();
  await button(db, 'Delete debug row').press('Enter');
  await expect(key).toHaveValue('');
  await expect(before).toHaveValue('');
  await expect(after).toHaveCount(0);
  await expect(consent).not.toBeChecked();
  await key.fill('99');
  await before.fill('10001');
  await expect(consent).toBeDisabled();
  await before.fill('10000');
  await expect(db.locator('.edit-diff ins')).toHaveText('Deleted');
  await consent.check();
  await expect(button(db, 'Request delete approval')).toBeEnabled();
  await button(db, 'Update original').press('Enter');
  await expect(key).toHaveCount(0);
  await expect(before).toHaveValue('');
  await expect(after).toHaveValue('');
  await expect(consent).not.toBeChecked();
  await expect(button(db, 'Request update approval')).toBeDisabled();
}

async function database(page: Page) {
  const db = page.locator('.db-query');
  await button(db, 'Temporary edit').press('Enter');
  await editBoundary(db);
  await button(db, 'Discard draft and return to read').press('Enter');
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

// The opt-in number shortcuts must leave form controls alone, move real focus
// when invoked from a panel and preserve the two distinct panes after swapping.
async function keyboardLayout(page: Page) {
  const bench = page.locator('.workbench');
  const preset = bench.getByRole('combobox', { name: 'Layout', exact: true });
  await preset.selectOption('Test Runner');
  const runner = bench.getByRole('region', { name: 'Rerun summary', exact: true });
  await expect(runner).toContainText('Original case');
  await runner.press('Alt+Shift+Digit2');
  await expect(runner).toBeFocused();
  const template = bench.locator('.bench-saved');
  await template.locator('summary').press('Enter');
  const keys = template.getByRole('checkbox');
  await expect(keys).not.toBeChecked();
  await keys.check();
  await template.locator('summary').press('Enter');
  await preset.press('Alt+Shift+Digit2');
  await expect(preset).toHaveValue('Test Runner');
  await runner.press('Alt+Shift+Digit2');
  const saved = bench.getByRole('region', { name: 'Saved state', exact: true });
  await expect(saved).toBeFocused();
  await expect(saved).toContainText('Signed by');
  await expect(preset).toHaveValue('Custom');
  await button(bench, 'Swap panels').press('Enter');
  await expect(bench.locator('.bench-slot').last().locator('.bench-tool')).toHaveAttribute(
    'aria-label',
    'Saved state',
  );
  await button(bench, 'Focus panel').press('Enter');
  await expect(bench.locator('.bench-tool')).toHaveCount(1);
  await expect(saved).toBeVisible();
  await button(bench, 'Show split').press('Enter');
  await expect(bench.locator('.bench-tool')).toHaveCount(2);
  await button(bench, 'Panels').press('Enter');
  const picker = bench.locator('.bench-switch select');
  await expect(picker).toHaveValue('saved');
  await picker.selectOption('failure');
  await expect(picker).toHaveValue('failure');
  await expect(bench.locator('.bench-tool')).toHaveCount(2);
  await button(bench, 'Panels').press('Enter');
  await expect(bench.locator('.bench-picker button[aria-pressed=true]')).toHaveAttribute(
    'aria-keyshortcuts',
    'Alt+Shift+1',
  );
}

export async function exerciseRecovery(page: Page, surface: Surface, primary: boolean) {
  const route = page.url();
  if (surface === 'restore') await restore(page, primary);
  else if (surface === 'checkpoint') await checkpoint(page, primary);
  else if (surface === 'storage') await storage(page, primary);
  else if (surface === 'diagnostic' && primary) await diagnostics(page);
  else if (surface === 'database' && !primary) await database(page);
  else if (surface === 'workbench' && primary) await keyboardLayout(page);
  else if (surface === 'logs') await logs(page, primary);
  else return;
  await expect(page).toHaveURL(route);
}
