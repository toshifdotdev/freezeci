// Synthetic lifecycle events in the in-memory screen harness. The paired
// transport and real browser connectivity are tested separately.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Scenario } from './m183-screen-port.mts';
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
    for (const [field, value, reason] of [
      ['Capacity (bytes)', '9007199254740992', 'Use positive whole numbers only.'],
      [
        'Free space reserve (bytes)',
        '536870911',
        'Keep at least 512 MiB free on the library volume.',
      ],
      ['Unpinned review (days)', '36501', 'The review interval cannot exceed 36,500 days.'],
      ['First warning (%)', '95', 'Keep the first warning below the critical warning'],
      ['Critical warning (%)', '101', 'Keep the first warning below the critical warning'],
    ] as const) {
      await policy.getByLabel(field, { exact: true }).fill(value);
      await expect(policy.getByRole('alert')).toContainText(reason);
      await expect(policy.locator('code')).toHaveCount(0);
      await button(policy, 'Reset draft').press('Enter');
      await expect(policy.getByRole('alert')).toHaveCount(0);
    }
    await capacity.fill('650000000');
    await expect(policy.getByRole('status')).toContainText('Critical threshold reached');
    await capacity.fill('750000000');
    await expect(policy.getByRole('status')).toContainText('Warning threshold reached');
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

async function changedHealth(page: Page) {
  const desk = page.locator('.diagnostic-desk');
  await button(desk, 'Health').press('Enter');
  const refresh = button(desk, 'Refresh quick checks');
  const rows = desk.locator('.health-entry .run-row');
  await observe(page, 'attention-needed');
  await refresh.press('Enter');
  await expect(rows.first()).toContainText('1 uncertain');
  await expect(rows.nth(1)).toContainText('Review required');
  await expect(rows.nth(2)).toContainText('2 need attention');
  await expect(rows.nth(3)).toContainText('515 MiB free');
  await rows.first().press('Enter');
  await expect(desk.locator('#selected-check-guidance')).toContainText('Check the signed receipt');
  await expect(button(desk, 'Open operations')).toBeVisible();
  await observe(page, 'original');
  await observe(page, 'limited-access');
  await refresh.press('Enter');
  await expect(rows.first()).toContainText('Not inspected');
  await expect(rows.nth(1)).toContainText('Unknown');
  await desk.locator('summary').press('Enter');
  await expect(desk.locator('details')).toContainText('2 paired tabs');
  await expect(desk.locator('details')).toContainText('Working copy receipts off.');
  await expect(desk).not.toContainText('515 MiB free');
  await observe(page, 'original');
  for (const [scenario, message] of [
    ['pending-operation', 'Operation pending'],
    ['pinned-capture', 'Pinned'],
  ] as const) {
    await observe(page, scenario);
    await refresh.press('Enter');
    await expect(rows.filter({ hasText: 'Evidence library' })).toContainText(message);
    await observe(page, 'original');
  }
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
  await expect(button(list, 'Verify checkpoint')).toBeFocused();
  await button(list, primary ? 'Review branch' : 'Restore as new copy').press('Enter');
  await expect(review).toContainText('New working copy · Generation 1');
  await expect(review.getByRole('heading', { level: 2 })).toHaveText(
    primary ? 'Branch from checkpoint' : 'Restore as new copy',
  );
  await cancel.press('Enter');
  await expect(button(list, primary ? 'Review branch' : 'Restore as new copy')).toBeFocused();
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

async function removalConsent(page: Page, primary: boolean) {
  const rows = page.locator('.copy-row');
  const last = rows.last();
  const detail = page.locator('.copy-detail');
  const manage = detail.locator('.manage-copy');
  const remove = manage.locator('[data-review="env remove"]');
  const confirm = manage.getByRole('checkbox');
  const send = button(manage, 'Request terminal approval');
  await expect(rows).toHaveCount(3);
  if (primary) await detail.getByRole('heading', { level: 2 }).press('Escape');
  await rows.first().press('End');
  await expect(last).toBeFocused();
  await last.press('ArrowDown');
  await expect(last).toBeFocused();
  await last.press('Enter');
  await expect(detail.getByRole('heading', { level: 2 })).toBeFocused();
  await remove.press('Enter');
  await expect(manage).toContainText('Removing the volume permanently discards');
  await expect(send).toBeDisabled();
  await confirm.check();
  await expect(send).toBeEnabled();
  await confirm.press('Escape');
  await remove.press('Escape');
  await rows.last().press('Home');
  await expect(rows.first()).toBeFocused();
  await expect(manage).toHaveCount(0);
  await rows.first().press('End');
  await last.press('Enter');
  await remove.press('Enter');
  await expect(confirm).not.toBeChecked();
  await expect(send).toBeDisabled();
  await confirm.check();
  await interrupt(page, primary ? 'pagehide' : 'freeze');
  await expect(manage).toHaveCount(0);
  await expect(page.locator('#pair-code')).toHaveValue('');
}

async function replacementConsent(page: Page) {
  const bench = page.locator('.workbench');
  const picker = bench.getByRole('combobox', { name: 'Working copy', exact: true });
  await picker.selectOption({ label: 'Copy 01 · Gen 1 · Recorded running' });
  await bench.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Application');
  const panel = bench.locator('.bench-application');
  const replace = panel.locator('[data-command="app replace"]');
  const send = button(panel, 'Request terminal approval');
  const consent = panel.getByRole('checkbox');
  await replace.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Replace build' })).toBeFocused();
  await expect(send).toBeDisabled();
  await consent.check();
  await expect(send).toBeEnabled();
  await picker.selectOption({ label: 'Copy 02 · Gen 1 · Recorded running' });
  await expect(send).toHaveCount(0);
  await replace.press('Enter');
  await expect(panel).toContainText('Committed rows retained');
  await expect(consent).not.toBeChecked();
  await expect(send).toBeDisabled();
  await picker.selectOption('');
  await expect(bench).toContainText('No working copy selected');
  await expect(replace).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await bench.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Debugging');
  await expect(bench).toContainText('Assertion values are unavailable');
  await button(bench, 'View captured events →').press('Enter');
  await expect(page).toHaveURL(/\/logs\/$/);
  await expect(bench.locator('.log-book')).toBeVisible();
  await expect(picker).toHaveValue('');
  await button(bench.locator('.bench-sections'), 'Workbench').press('Enter');
  await expect(bench).toContainText('No working copy selected');
  await expect(picker).toHaveValue('');
}

async function validateReadScope(db: Locator) {
  const send = button(db, 'Review read');
  const fields = db.getByRole('group', { name: 'Selected fields' });
  const status = fields.getByRole('checkbox', { name: 'status', exact: true });
  const amount = fields.getByRole('checkbox', { name: 'amount_cents', exact: true });
  const filter = db.getByLabel('Filter field');
  const value = db.getByLabel('Match exactly');
  await filter.selectOption('status');
  await value.fill('Unreviewed value');
  await expect(send).toBeDisabled();
  await expect(db).toContainText('Enter a lowercase status token');
  await status.uncheck();
  await expect(value).toHaveCount(0);
  await expect(filter).toHaveValue('');
  await amount.uncheck();
  await expect(send).toBeDisabled();
  await expect(db).toContainText('Select at least one field');
  await amount.check();
  await filter.selectOption('amount_cents');
  await value.fill('2147483648');
  await expect(db).toContainText('Enter a whole number in the PostgreSQL integer range');
  await expect(send).toBeDisabled();
  await value.fill('-2147483648');
  await db.getByLabel('Stable order').selectOption('desc');
  await db.getByLabel('Page size').selectOption('20');
  await expect(send).toBeEnabled();
  await button(db, 'Read-only SQL').press('Enter');
  const query = db.getByRole('textbox', { name: 'Read-only SQL' });
  const valid =
    'SELECT amount_cents\nFROM orders\nWHERE amount_cents = -2147483648\nORDER BY stable_key DESC LIMIT 20';
  await expect(query).toHaveValue(valid);
  for (const invalid of [
    'SELECT sku FROM inventory ORDER BY stable_key ASC LIMIT 1',
    valid.replace('LIMIT 20', 'LIMIT 21'),
    valid.replace('SELECT amount_cents', 'SELECT status'),
    valid.replace('SELECT amount_cents', 'SELECT amount_cents, amount_cents'),
    valid.replace('-2147483648', "'123'"),
    valid.replace('stable_key', 'amount_cents'),
    valid + '; SELECT status FROM orders',
    valid.replace('DESC', ''),
    valid.replace('ORDER BY', 'ORDER'),
    valid.replace(' = ', ' '),
    valid.replace('WHERE', 'HAVING'),
    valid.replace('FROM', 'JOIN'),
    valid.replace('LIMIT 20', 'LIMIT 01'),
  ]) {
    await query.fill(invalid);
    await expect(send).toBeDisabled();
    await expect(db).toContainText('Unsupported query');
  }
  await button(db, 'Restore builder selection').press('Enter');
  await expect(query).toHaveValue(valid);
  await expect(send).toBeEnabled();
  await query.fill(
    "SELECT status FROM orders WHERE status = 'pending' ORDER BY stable_key ASC LIMIT 1",
  );
  await expect(send).toBeEnabled();
  await button(db, 'Visual builder').press('Enter');
  await expect(status).toBeChecked();
  await expect(amount).not.toBeChecked();
  await expect(filter).toHaveValue('status');
  await expect(value).toHaveValue('pending');
  await expect(db.getByLabel('Page size')).toHaveValue('1');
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

async function withdrawnDatabase(page: Page) {
  const desk = page.locator('.workbench');
  const old = desk.locator('.db-query');
  const fallback = button(desk, 'Review database read');
  const recover = button(desk, 'Review ticket recovery');
  const conditions: [Scenario, string][] = [
    ['unverified-copy', 'Choose a verified, running copy'],
    ['pending-writer', 'Recovery never repeats the edit'],
    ['pending-reader', 'Ask the terminal owner to review database recovery'],
    ['facts-only', 'Request one masked record for this tab'],
    ['no-reads', 'Database access was not enabled in this terminal'],
  ];
  for (const [scenario, detail] of conditions) {
    await interrupt(page, 'offline');
    await expect(desk).toContainText('Workbench cleared');
    await observe(page, scenario);
    await button(desk, 'Check again').press('Enter');
    await expect(desk).toContainText(detail);
    await expect(old).toHaveCount(0);
    await expect(desk.getByRole('textbox', { name: 'Read-only SQL' })).toHaveCount(0);
    await expect(button(desk, 'Temporary edit')).toHaveCount(0);
    await expect(button(desk, 'Review read')).toHaveCount(0);
    if (scenario === 'pending-writer') await expect(recover).toBeEnabled();
    else await expect(recover).toHaveCount(0);
    if (scenario === 'facts-only') await expect(fallback).toBeEnabled();
    else await expect(fallback).toHaveCount(0);
    await observe(page, 'original');
  }
}

async function database(page: Page) {
  const db = page.locator('.db-query');
  await button(db, 'Temporary edit').press('Enter');
  await editBoundary(db);
  await button(db, 'Discard draft and return to read').press('Enter');
  await validateReadScope(db);
  const filter = db.getByLabel('Filter field');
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

async function observe(page: Page, scenario: Scenario) {
  const priorUsed = await page.evaluate(
    (next) => Reflect.get(globalThis, 'selectObservation')(next),
    scenario,
  );
  if (scenario === 'original') expect(priorUsed).toBe(true);
}

// Change a single observation after the first verified load. Check the
// specific refusal AND the absence of data from the previous selection.
async function changedEvidence(page: Page, primary: boolean, reader: boolean) {
  const area = page.locator('.investigation');
  const tab = (name: string) => area.getByRole('tab', { name, exact: true });
  const outcome = area.locator('.assertion dd');
  if (reader) {
    await tab('Overview').press('Enter');
    await area
      .locator('.history-events')
      .getByRole('button', { name: /Snapshot/ })
      .press('Enter');
  }
  await expect(outcome).toHaveText(['Passed', 'Failed']);
  const scenarios: [Scenario, string][] = reader
    ? [[primary ? 'different-size' : 'different-digest', 'Evidence']]
    : [
        [primary ? 'changed-order' : 'other-manifest', 'Activity'],
        [primary ? 'other-retry' : 'other-copy', primary ? 'Attempts' : 'Activity'],
      ];
  for (const [scenario, name] of scenarios) {
    await button(area, 'Bookmark event').press('Enter');
    await expect(area.locator('.source-marks')).toHaveCount(1);
    await observe(page, scenario);
    await tab(name).press('Enter');
    const alert = area.getByRole('alert');
    await expect(alert).toContainText('These details could not be verified');
    await expect(page).toHaveURL(reader ? /\/evidence\/$/ : /\/investigation\/$/);
    await expect(
      area.locator('.source-marks,.assertion,.field-values,.exchange-panel'),
    ).toHaveCount(0);
    await expect(button(area, 'Review restore')).toHaveCount(0);
    await observe(page, 'original');
    await button(alert, 'Check again').press('Enter');
    await expect(outcome).toHaveText(['Passed', 'Failed']);
    await expect(page).toHaveURL(/\/investigation\/$/);
    await expect(tab('Overview')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('Overview')).toBeFocused();
    await expect(tab('Overview')).toBeInViewport({ ratio: 0.98 });
    await expect(area.locator('.source-marks')).toHaveCount(0);
  }
  if (reader) {
    await tab('Evidence').press('Enter');
    await expect(area.locator('.inspector')).toBeVisible();
    return;
  }
  await observe(page, 'missing-times');
  await tab('Activity').press('Enter');
  await expect(area).toContainText('Operation exit 0');
  await tab('Overview').press('Enter');
  const events = area.locator('.history-events');
  await expect(events).toContainText('The order of export and cleanup has not been verified');
  await expect(events.getByRole('heading', { name: 'Order unknown' })).toBeVisible();
  await events.getByRole('button', { name: /Snapshot/ }).click();
  await expect(events.locator('p[aria-live]')).toContainText('Time unknown');
  if (primary) {
    const tracks = area.locator('.capture-path');
    await expect(tracks).toContainText('Order unknown');
    await events.getByRole('button', { name: /DB export finished/ }).click();
    await expect(tracks).toContainText('Export finished · snapshot time unknown');
  }
  await observe(page, 'original');
  await restoreAvailability(area, primary);
}

// Same signed manifest, different observation of local bytes. Never request
// an approval. Check the exact mode choices and return focus after dismissal.
async function restoreAvailability(area: Locator, missingDatabase: boolean) {
  const page = area.page();
  await observe(page, missingDatabase ? 'missing-database' : 'wrong-image-size');
  await area.getByRole('tab', { name: 'Activity', exact: true }).press('Enter');
  await expect(area).toContainText('Operation exit 0');
  await area.getByRole('tab', { name: 'Overview', exact: true }).press('Enter');
  await expect(area.locator('.assertion dd')).toHaveText(['Passed', 'Failed']);
  const trigger = button(area, 'Review restore');
  await trigger.press('Enter');
  const review = area.locator('.restore-review');
  const full = review.getByRole('radio', { name: /App \+ database/ });
  const only = review.getByRole('radio', { name: /Database only/ });
  const approval = button(review, 'Request terminal approval');
  await expect(full).toBeDisabled();
  await expect(approval).toBeDisabled();
  await expect(review.locator('.restore-route')).toContainText('Test outcome · Failed');
  await expect(review.locator('dl dd')).toHaveText([
    'Verified',
    missingDatabase ? 'Unavailable' : 'Present',
    missingDatabase ? 'Present' : 'Unavailable',
    'Private loopback only',
    'Choose a mode',
  ]);
  if (missingDatabase) {
    await expect(only).toBeDisabled();
    await expect(review).toContainText('A database snapshot is required.');
  } else {
    await expect(review).toContainText('App image unavailable');
    await expect(only).toBeEnabled();
    await only.check();
    await expect(approval).toBeEnabled();
    await expect(review).toContainText('New database copy');
    await expect(review).toContainText('512 MiB');
  }
  await review.getByRole('heading', { level: 1 }).press('Escape');
  await expect(review).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await observe(page, 'original');
}

// A refused refresh must drop the previous list. A changed collection must
// also lose its revision, while ordinary retries must keep their filters.
async function historyRecovery(page: Page, primary: boolean) {
  const area = page.locator('.discovery');
  const rows = area.locator('.attempt-row');
  const dialog = area.locator('.saved-project[open]');
  const saved = button(area, 'Saved views');
  await expect(rows).toHaveCount(2);
  await observe(page, primary ? 'missing-organizer' : 'unavailable-organizer');
  await saved.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText(
    primary ? '--project-history and --organize' : 'Saved items are unavailable',
  );
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await observe(page, 'original');
  await page.keyboard.press('Escape');
  await expect(saved).toBeFocused();
  if (!primary) {
    await button(area, 'Collections').press('Enter');
    await button(dialog, 'Checkout review · 2').press('Enter');
    await expect(button(area, 'Remove collection filter')).toBeVisible();
    await expect(saved).toBeEnabled();
  }
  const cases: [Scenario, string][] = [
    [
      'expired-search',
      primary ? 'History changed or the page expired' : 'History or collection membership changed',
    ],
    primary
      ? ['lost-project', 'Project history is unavailable']
      : ['unavailable-search', 'Unable to load this page'],
  ];
  for (const [scenario, message] of cases) {
    const collection = !primary && scenario === 'expired-search';
    await observe(page, scenario);
    await button(area, 'Refresh history').press('Enter');
    await expect(area.getByRole('alert')).toContainText(message);
    await expect(rows).toHaveCount(0);
    await expect(saved).toBeDisabled();
    await expect(area.getByRole('heading', { name: 'History unavailable' })).toBeFocused();
    await observe(page, 'original');
    await button(area, collection ? 'Restart without collection' : 'Restart search').press('Enter');
    await expect(rows).toHaveCount(primary ? 2 : 7);
    await expect(area.getByRole('alert')).toHaveCount(0);
    await expect(button(area, 'Remove collection filter')).toHaveCount(0);
    if (primary) await expect(rows.locator('.attempt-current')).toContainText(['Passed', 'Failed']);
  }
}

async function changedRunner(page: Page, primary: boolean) {
  const bench = page.locator('.workbench');
  const picker = bench.getByRole('combobox', { name: 'Working copy', exact: true });
  if (!primary) await picker.selectOption({ label: 'Copy 01 · Gen 1 · Recorded running' });
  await expect(picker.locator('option:checked')).toHaveText('Copy 01 · Gen 1 · Recorded running');
  await expect(button(bench, 'Review rerun')).toBeEnabled();
  if (primary) {
    await button(bench, 'Lock copy').press('Enter');
    await expect(picker).toBeDisabled();
    await expect(button(bench, 'Unlock copy')).not.toHaveAttribute('aria-pressed');
  }
  await interrupt(page, 'offline');
  await expect(bench).toContainText('Workbench cleared');
  await expect(bench.locator('.bench-context')).toHaveCount(0);
  await observe(page, primary ? 'new-generation' : 'new-revision');
  await button(bench, 'Check again').press('Enter');
  await expect(picker).toHaveValue('');
  await expect(bench).toContainText('The selected copy changed or is no longer available');
  if (primary) {
    await expect(bench).toContainText('Unlock the selection');
    await expect(picker).toBeDisabled();
    await button(bench, 'Unlock copy').press('Enter');
    await expect(picker).toBeEnabled();
  }
  await expect(bench).toContainText('Choose a current copy to continue.');
  const desk = bench.getByRole('region', { name: 'Test runner' });
  await expect(desk).toContainText('Choose a full working copy');
  await expect(button(desk, 'Review rerun')).toBeDisabled();
  await observe(page, 'original');
  await interrupt(page, 'offline');
  await observe(page, 'no-copies');
  await button(bench, 'Check again').press('Enter');
  await expect(picker.locator('option')).toHaveCount(1);
  await expect(button(desk, 'Review rerun')).toBeDisabled();
  await observe(page, 'original');
}

async function receiptGuidance(page: Page) {
  const rail = page.getByRole('navigation', { name: 'Local workspace' });
  await button(rail, 'Operations').press('Enter');
  const refresh = page.getByRole('button', { name: 'Refresh activity', exact: true });
  const activity = page.locator('.activity');
  const rows = activity.locator('li button');
  const receipt = page.getByRole('region', { name: 'Selected operation' });
  const notes: [string, string][] = [
    ['A new read needs separate approval', 'cancelled · exit 130'],
    ['confirms the export was aborted', 'Reconciliation complete'],
    ['confirms local publication despite the earlier error', 'Reconciliation complete'],
    ['Encrypted archive written locally', 'complete · exit 0'],
    ['Do not overwrite a destination', 'failed · exit'],
    ['confirmed a retained copy', 'Reconciliation complete'],
    ['confirmed removal. No restore was repeated', 'Reconciliation complete'],
    ['review closed before restore started', 'failed · exit'],
    ['A separate reconciliation', 'complete · exit 0'],
    ['Never repeat a change', 'Reconciliation complete'],
    ['Verification does not carry over', 'complete · exit 0'],
    ['An open lead does not confirm a cause', 'complete · exit 0'],
    ['Review replacement separately', 'complete · exit 0'],
    ['The generation changed', 'complete · exit 0'],
    ['No interactive access was granted', 'complete · exit 0'],
    ['No file contents were returned', 'complete · exit 0'],
    ['Inspect retained checkpoints', 'failed · exit'],
    ['No change applied', 'failed · exit'],
    ['preserves the browser exit even when the test fails', 'complete · exit 1'],
  ];
  await observe(page, 'recovery-receipts');
  await refresh.press('Enter');
  await expect(rows).toHaveCount(notes.length);
  for (const [index, [note, result]] of notes.entries()) {
    await rows.nth(index).press('Enter');
    await expect(receipt.locator('.receipt-note')).toContainText(note);
    await expect(receipt.locator('.receipt-result')).toContainText(result);
    await expect(
      receipt.getByRole('button', { name: /^View (approved |service checks|history and compare)/ }),
    ).toHaveCount(0);
  }
  await observe(page, 'original');
  const hints = [
    'Do not reapply the edit',
    'Do not reapply the edit',
    'Do not resend the archive',
    'Inspect this generation',
    'Inspect this generation',
    'Do not submit again',
    'This will never repeat the request',
  ];
  await observe(page, 'uncertain-records');
  await refresh.press('Enter');
  await expect(rows).toHaveCount(hints.length);
  for (const [index, hint] of hints.entries()) {
    const row = rows.nth(index);
    const operation = await row.locator('code').innerText();
    await row.press('Enter');
    await expect(receipt.locator('code').first()).toHaveText(operation);
    await expect(receipt).toContainText(hint);
    await expect(receipt.locator('.receipt-result')).toHaveCount(0);
    await expect(button(receipt, 'Review reconciliation')).toHaveCount(
      index === hints.length - 1 ? 1 : 0,
    );
  }
  const id = await receipt.locator('code').first().innerText();
  await observe(page, 'original');
  await observe(page, 'unavailable-record');
  await button(receipt, 'Check this operation').press('Enter');
  const pending = page.locator('.decision').filter({ hasText: 'Pending outcome' });
  const retry = button(pending, 'Check outcome');
  await expect(pending).toContainText(id);
  await expect(receipt).toHaveCount(0);
  await expect(refresh).toBeDisabled();
  await retry.press('Enter');
  await expect(page.locator('.feedback')).toContainText('Outcome still unknown');
  await expect(pending).toContainText(id);
  await expect(refresh).toBeDisabled();
  await observe(page, 'original');
  await observe(page, 'uncertain-records');
  await retry.press('Enter');
  await expect(receipt).toContainText(id);
  await expect(receipt).toContainText(hints.at(-1)!);
  await expect(pending).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await observe(page, 'original');
  await refresh.press('Enter');
  await expect(receipt).toHaveCount(0);
  await expect(rows.first()).toContainText('Browse database page');
  await button(rail, 'Settings').press('Enter');
}

export async function exerciseRecovery(page: Page, surface: Surface, primary: boolean) {
  const route = page.url();
  if (['workbench', 'database', 'logs', 'runner'].includes(surface)) {
    await expect(page.locator('.bench-copy-label')).toBeVisible();
    await expect(page.locator('.bench-copy-label')).toHaveText('Working copy');
    if (!primary) {
      await expect(page.locator('.rail-mark svg')).toBeVisible();
      await expect(page.locator('.workspace-menu')).toBeVisible();
      await expect(page.locator('.topline')).toBeHidden();
      await expect(page.locator('.open-commands .search-label')).toBeVisible();
      await expect(page.getByRole('button', { name: 'End session', exact: true })).toBeVisible();
    }
  }
  if (surface === 'detail' || surface === 'evidence')
    await changedEvidence(page, primary, surface === 'evidence');
  else if (surface === 'history') await historyRecovery(page, primary);
  else if (surface === 'settings' && primary) await receiptGuidance(page);
  else if (surface === 'runner') await changedRunner(page, primary);
  else if (surface === 'restore') await restore(page, primary);
  else if (surface === 'checkpoint') await checkpoint(page, primary);
  else if (surface === 'storage') await storage(page, primary);
  else if (surface === 'diagnostic') await (primary ? diagnostics(page) : changedHealth(page));
  else if (surface === 'database' && !primary) {
    await database(page);
    await withdrawnDatabase(page);
  } else if (surface === 'copies') await removalConsent(page, primary);
  else if (surface === 'workbench' && primary) {
    await keyboardLayout(page);
    await replacementConsent(page);
  } else if (surface === 'logs') await logs(page, primary);
  else return;
  await expect(page).toHaveURL(route);
}
