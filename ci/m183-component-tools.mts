// Extend the instrumented synthetic scenes after their first gesture. The
// receipt readers consume existing fixture results. No plan is submitted.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Surface } from './m183-product-plan.mts';

function button(root: Page | Locator, name: string) {
  return root.getByRole('button', { name, exact: true });
}
function workspace(page: Page) {
  return page.getByRole('navigation', { name: 'Local workspace' });
}
function copyPicker(page: Page) {
  return page.getByRole('combobox', { name: 'Working copy', exact: true });
}

async function inspectCopy(detail: Locator, full: boolean) {
  const tab = (name: string) => detail.getByRole('tab', { name, exact: true });
  const panel = detail.getByRole('tabpanel');
  await tab('Services').press('End');
  await expect(tab('Activity')).toBeFocused();
  await expect(panel).toHaveAccessibleName('Activity');
  await expect(panel).toContainText(full ? 'inspect · complete' : 'stop · complete');
  await tab('Activity').press('ArrowLeft');
  await expect(tab('Configuration')).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toContainText('Outbound blocked');
  await expect(panel).toContainText('Hidden');
  await expect(panel).toContainText(full ? 'Original build' : 'Excluded');
  await expect(panel).toContainText(full ? '30 min' : 'Off');
  await tab('Checkpoints').click();
  await expect(panel).toContainText('Source · Paired capture');
  await expect(button(panel, 'Open checkpoint history')).toBeEnabled();
  await tab('Logs').click();
  await expect(panel).toContainText('No service output is shown.');
  await expect(panel.locator('dd')).toHaveText(full ? ['7', '0', '0'] : ['4', '0', '3']);
  await tab('Resources').click();
  await expect(panel).toContainText('Live CPU and memory use are unknown');
  await expect(panel.locator('dd').nth(1)).toHaveText(
    full ? 'Database 384 MiB · App 192 MiB' : 'Database 384 MiB',
  );
  await tab('Resources').press('Home');
  await expect(tab('Overview')).toBeFocused();
  await tab('Overview').press('ArrowRight');
  await expect(tab('Services')).toBeFocused();
  await expect(panel).toContainText(full ? 'Private database listener' : 'Excluded');
}

async function copies(page: Page, primary: boolean) {
  const detail = page.getByRole('region', { name: 'Selected working copy' });
  const cards = page.getByRole('group', { name: 'Working copies' });
  if (primary) {
    await expect(button(detail, 'Review database read')).toBeEnabled();
    await detail.getByRole('tab', { name: 'Overview' }).press('ArrowRight');
    const services = detail.getByRole('tabpanel', { name: 'Services' });
    await expect(services).toContainText('Copy only · No published port');
    await inspectCopy(detail, true);
    await services.press('Escape');
    const first = cards.getByRole('button', { name: /Copy 01/ });
    await expect(first).toBeFocused();
    await first.press('ArrowDown');
    await expect(cards.getByRole('button', { name: /Copy 02/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(detail).toContainText('Copy revision 1');
    await expect(detail).toContainText('Reading requires a running, verified copy');
    await expect(button(detail, 'Review database read')).toHaveCount(0);
  } else {
    await expect(cards.locator('.copy-recorded').first()).toBeVisible();
    await expect(cards.locator('.copy-verified')).toHaveText('Verified');
    const inspect = page
      .locator('.copy-intro')
      .getByRole('button', { name: 'Inspect Copy 01', exact: true });
    await expect(inspect).toBeVisible();
    await inspect.press('Enter');
    await expect(detail.getByRole('heading', { level: 2 })).toHaveText('Copy 01');
    await detail.getByRole('heading', { level: 2 }).press('Escape');
    await cards.getByRole('button', { name: /Copy 03/ }).press('Enter');
    await detail.getByRole('tab', { name: 'Services' }).click();
    await inspectCopy(detail, false);
    const manage = detail.getByRole('region', { name: 'Manage working copy' });
    const remove = manage.getByRole('button', { name: /^Remove/ });
    await remove.press('Enter');
    await expect(manage).toContainText('Copy 03 · Generation 1 · Revision 0');
    const approval = button(manage, 'Request terminal approval');
    const consent = manage.getByRole('checkbox');
    await expect(approval).toBeDisabled();
    await consent.check();
    await expect(approval).toBeEnabled();
    await button(manage, 'Back to copy').press('Enter');
    await expect(remove).toBeFocused();
    await remove.press('Enter');
    await expect(consent).not.toBeChecked();
    await expect(approval).toBeDisabled();
    await manage.getByRole('heading', { name: 'Review remove' }).press('Escape');
    await expect(remove).toBeFocused();
    await remove.press('Escape');
    await expect(button(page, 'Cards')).toHaveAttribute('aria-pressed', 'true');
  }
}

async function workbench(page: Page, primary: boolean) {
  const bench = page.locator('.workbench');
  if (primary) {
    await expect(copyPicker(page)).toBeDisabled();
    const divider = bench.getByRole('separator', { name: 'Resize workbench panels' });
    const source = bench.locator('.bench-slot').first();
    const width = () => source.evaluate((node) => node.getBoundingClientRect().width);
    const start = await width();
    await divider.press('ArrowLeft');
    await expect.poll(width).toBeLessThan(start - 8);
    // Wait for the resize observer to record the applied split before stacking.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const adjusted = await width();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(bench.locator('.bench-switch')).toBeVisible();
    await expect(copyPicker(page)).toBeVisible();
    await expect(copyPicker(page).locator('option:checked')).toHaveText(
      'Copy 01 · Gen 1 · Recorded running',
    );
    await expect(bench.locator('.bench-saved')).toBeHidden();
    await expect(bench.getByRole('combobox', { name: 'Layout', exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(divider).toBeVisible();
    // Ratio retention is rounded to a whole percentage point.
    await expect.poll(async () => Math.abs((await width()) - adjusted)).toBeLessThan(8);
    await bench.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Application');
    const app = bench.getByRole('region', { name: 'Application', exact: true });
    const replace = app.getByRole('button', { name: /^Replace build/ });
    await replace.press('Enter');
    await expect(app).toContainText('Generation 2 · Retry build');
    const approval = button(app, 'Request terminal approval');
    const ack = app.getByRole('checkbox', { name: /previous volume will be retired/ });
    await expect(approval).toBeDisabled();
    await ack.check();
    await expect(approval).toBeEnabled();
    await ack.press('Escape');
    await expect(replace).toBeFocused();
    await replace.press('Enter');
    await expect(ack).not.toBeChecked();
    await expect(approval).toBeDisabled();
    await button(app, 'Back to runtime').click();
    await expect(replace).toBeFocused();
    for (const action of ['app inspect', 'app files', 'app preview', 'app prepare']) {
      const option = app.locator('[data-command="' + action + '"]');
      const label = (await option.locator('strong').textContent())!.trim();
      await option.press('Enter');
      const title = app.getByRole('heading', { name: label, exact: true });
      await expect(title).toBeFocused();
      await expect(ack).toHaveCount(0);
      await expect(approval).toBeEnabled();
      await title.press('Escape');
      await expect(option).toBeFocused();
    }
    await button(bench, 'Unlock copy').press('Enter');
    await copyPicker(page).selectOption({ label: 'Copy 03 · Gen 1 · Recorded stopped' });
    await expect(app).toContainText('Database-only copy');
    await expect(replace).toHaveCount(0);
  } else {
    const arrange = bench.locator('.bench-arrange');
    await expect(arrange.getByLabel('First panel')).toBeInViewport();
    const half = button(arrange, '50 / 50');
    await half.press('Space');
    await expect(half).toHaveAttribute('aria-pressed', 'true');
    await arrange.getByLabel('First panel').selectOption('events');
    const template = bench.locator('.bench-saved');
    await template.locator('summary').press('Enter');
    await button(template, 'Save template').press('Enter');
    await expect(template).toContainText('Timeline / Working copy');
    await button(bench, 'Reset layout').press('Enter');
    const panels = bench.locator('.bench-tool');
    await expect(panels).toHaveAttribute('aria-label', 'Test outcome');
    await button(template, 'Apply template').press('Enter');
    await expect(panels).toHaveAttribute('aria-label', 'Timeline');
    await expect(panels).toContainText('Snapshot recorded');
    await button(template, 'Forget template').press('Enter');
    await expect(button(template, 'Apply template')).toBeDisabled();
  }
}

async function database(page: Page, primary: boolean) {
  const db = page.locator('.db-query');
  if (!primary) {
    await page.locator('.bench-arrange > summary').press('Enter');
    await expect(page.locator('.bench-switch select')).toHaveValue('database');
    const edit = button(db, 'Temporary edit');
    await edit.press('Enter');
    await expect(copyPicker(page)).toBeDisabled();
    await db.getByLabel('Expected value').fill('2400');
    const next = db.getByLabel('New value');
    const confirm = db.getByRole('checkbox');
    await next.fill('2400');
    await expect(confirm).toBeDisabled();
    await next.fill('2402');
    await expect(db.locator('.edit-diff ins')).toHaveText('2402');
    await confirm.check();
    const approval = button(db, 'Request update approval');
    await expect(approval).toBeEnabled();
    await next.fill('2403');
    await expect(confirm).not.toBeChecked();
    await expect(approval).toBeDisabled();
    await button(db, 'Discard draft and return to read').press('Enter');
    await expect(edit).toBeFocused();
    await expect(copyPicker(page)).toBeEnabled();
    return;
  }

  const read = button(db, 'Review read');
  await button(db, 'Jump to review ↓').press('Enter');
  await expect(db.getByRole('group', { name: 'Read review' })).toBeFocused();
  await expect(read).toBeInViewport();
  await db.getByLabel('Filter field').selectOption('status');
  await expect(read).toBeDisabled();
  await db.getByLabel('Match exactly').fill('pending');
  await button(db, 'Read-only SQL').press('Enter');
  const sql = db.getByRole('textbox', { name: 'Read-only SQL' });
  await expect(sql).toHaveValue(/WHERE status = 'pending'/);
  await sql.fill('SELECT status FROM payments ORDER BY stable_key DESC LIMIT 21');
  await expect(read).toBeDisabled();
  await sql.fill('SELECT status FROM payments ORDER BY stable_key DESC LIMIT 1');
  await button(db, 'Visual builder').press('Enter');
  const table = db.getByRole('combobox', { name: 'Table', exact: true });
  await expect(table).toHaveValue('payments');
  await expect(db.getByLabel('Page size')).toHaveValue('1');
  await button(page, 'Unlock copy').press('Enter');
  await copyPicker(page).selectOption({ label: 'Copy 02 · Gen 1 · Recorded running' });
  await expect(db).toContainText('Latest update · committed · Revision 1');
  await expect(table).toHaveValue('orders');
  await expect(read).toBeEnabled();

  // A previous read is tied to its own revision, even after switching copies.
  await button(workspace(page), 'Operations').press('Enter');
  const query = page
    .locator('.activity')
    .getByRole('button', { name: /Browse database page/ })
    .filter({ has: page.locator('time[datetime="2026-12-17T10:41:00.000Z"]') });
  await query.click();
  await expect(query).toHaveAttribute('aria-current', 'true');
  const receipt = page.getByRole('region', { name: 'Approved database record' });
  await button(receipt, 'View approved page').click();
  await expect(receipt).toContainText('Generation 1 · Revision 0');
  // A compact receipt presents fields instead of a scrollable table.
  // Expand the receipt before interacting with its column headings.
  await expect(receipt.locator('.receipt-fields')).toContainText('pending');
  await button(page, 'Focus on details').click();
  await expect(button(page, 'Show operation list')).toHaveAttribute('aria-pressed', 'true');
  const grid = receipt.getByRole('region', { name: 'Selected columns' });
  await expect(grid).toBeVisible();
  await expect(grid.getByRole('cell')).toHaveText(['pending', '2400']);
  const amount = grid.locator('thead button').filter({ hasText: 'amount_cents' });
  await expect(amount).toHaveAccessibleName('Pin amount_cents');
  await amount.press('Enter');
  await expect(amount).toHaveAttribute('aria-pressed', 'true');
  await expect(grid.getByRole('cell')).toHaveText(['2400', 'pending']);
  await button(receipt, 'JSON').press('Enter');
  expect(JSON.parse(await receipt.locator('pre').innerText())).toEqual({
    status: 'pending',
    amount_cents: 2400,
  });
  await button(receipt, 'Clear page').click();
  await expect(receipt).toContainText('Record cleared');
  await expect(receipt.locator('.db-page')).toHaveCount(0);
  await readReceipts(page);
  // A comparison has no database destination. Revisit the original query
  // and verify that returning to it does not reissue its one-use result.
  await expect(button(page, 'Open Database')).toHaveCount(0);
  await query.click();
  await expect(query).toHaveAttribute('aria-current', 'true');
  await button(receipt, 'View approved page').click();
  await expect(receipt).toContainText('No result available in this tab');
  await expect(receipt.locator('.db-page, .receipt-fields, pre')).toHaveCount(0);
  await button(page, 'Open Database').press('Enter');
  await expect(copyPicker(page)).toHaveValue('');
}

// The approved records on this tab each have a separate one-use response.
// Moving the selection must unmount the prior record, including its JSON.
async function readReceipts(page: Page) {
  await button(page, 'Show operation list').click();
  const list = page.locator('.activity');
  const service = list.getByRole('button', { name: /Service check events/ });
  await service.click();
  await expect(service).toHaveAttribute('aria-current', 'true');
  const events = page.getByRole('region', { name: 'Approved service checks' });
  await button(events, 'View service checks').click();
  await expect(events.locator('dt')).toHaveCount(7);
  await expect(events.locator('dd').nth(1)).toHaveText('pass · 812 ms');
  await button(events, 'Clear checks').press('Enter');
  await expect(events.locator('dl')).toHaveCount(0);
  await expect(events).toContainText('Record cleared');
  const next = button(page, 'Next operation');
  await next.click();
  const compared = page.getByRole('region', { name: 'Approved comparison' });
  await button(compared, 'View approved comparison').click();
  const grid = compared.getByRole('region', { name: 'Record comparison' });
  await expect(grid).toContainText('1 of 2 fields differ');
  await expect(grid.getByRole('cell')).toHaveText(['2400', '2402']);
  await expect(button(grid, 'Previous')).toBeDisabled();
  await expect(button(grid, 'Next')).toBeDisabled();
  await grid.getByLabel('Show unchanged fields').check();
  await expect(grid.getByRole('cell')).toHaveText(['pending', 'pending', '2400', '2402']);
  await next.click();
  await expect(compared).toHaveCount(0);
  const fact = page.getByRole('region', { name: 'Approved database record' });
  await button(fact, 'View approved record').click();
  await expect(fact.locator('dd')).toHaveText(['pending', '2400']);
  await button(fact, 'JSON').press('Enter');
  expect(JSON.parse(await fact.locator('pre').innerText())).toEqual({
    status: 'pending',
    amount_cents: 2400,
  });
  await button(fact, 'JSON').press('Escape');
  await expect(fact).toContainText('Record cleared');
  await expect(fact.locator('pre, dl')).toHaveCount(0);
  await button(page, 'Previous operation').click();
  await button(compared, 'View approved comparison').click();
  await expect(compared).toContainText('No result available in this tab');
  await expect(grid).toHaveCount(0);
}

async function logs(page: Page, primary: boolean) {
  const viewer = page.getByRole('region', { name: 'Event viewer' });
  const details = viewer.locator('aside');
  if (primary) {
    await expect(details.locator('dt')).toContainText(['Expected', 'Observed', 'Assertion']);
    await button(viewer, 'Compare events').press('Enter');
    const events = viewer.getByRole('group', { name: 'Events', exact: true });
    await events.getByRole('button', { name: /checkout-confirms/ }).press('ArrowDown');
    await expect(details).toContainText('Export started');
    await expect(details).toContainText('Time difference · 60 ms');
    await button(viewer, 'Bookmark').press('Enter');
    await viewer.getByLabel('Event service').selectOption('database');
    await expect(viewer).toContainText('Selected event is outside this view');
    await button(viewer, 'Show matching events').press('Enter');
    await expect(details).toContainText('Snapshot recorded');
    await viewer.getByRole('searchbox').fill('no such event');
    await button(viewer, 'Clear filters').press('Enter');
    await button(viewer, 'Bookmarks').press('Enter');
    await expect(events.getByRole('button')).toHaveCount(1);
    await expect(details).toContainText('Export started');
  } else {
    await expect(viewer.locator('.trace-availability strong')).toHaveText(
      'Playwright trace excluded by policy.',
    );
    await expect(details).toContainText('Reason · policy');
    const filters = button(viewer, 'Filters');
    await expect(viewer.getByLabel('Event service')).toBeHidden();
    await filters.press('Enter');
    await expect(filters).toHaveAttribute('aria-expanded', 'true');
    await expect(viewer.getByLabel('Event service')).toBeVisible();
    await filters.press('Enter');
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await viewer.getByRole('button', { name: /^Event \d+ details/ }).press('Enter');
    await expect(details.getByRole('heading', { name: 'Event details' })).toBeFocused();
    await button(viewer, 'Live').press('Enter');
    await button(viewer, 'Pause follow').press('Enter');
    await expect(viewer).toContainText('Selection paused');
    await button(viewer, 'End view').press('Enter');
    await expect(details).toHaveCount(0);
    await button(viewer, 'Reopen latest records').press('Enter');
    await expect(details).toContainText('Last recorded activity');
    await copyPicker(page).selectOption({ label: 'Copy 02 · Gen 1 · Recorded running' });
    await viewer.getByRole('searchbox').fill('temporary update');
    await expect(details).toContainText('Revision 1');
  }
}

async function runner(page: Page, primary: boolean) {
  const desk = page.getByRole('region', { name: 'Test runner' });
  if (primary) {
    await button(desk, 'Monitor').press('Enter');
    await desk.getByRole('button', { name: /Read history/ }).press('Enter');
    const receipt = page.getByRole('region', { name: 'Approved run history' });
    await button(receipt, 'View history and compare').click();
    await button(receipt, 'Revisit comparison').press('Enter');
    await receipt.getByLabel('Only differences').check();
    const compared = receipt.locator('.run-compare');
    await expect(compared).toContainText('Matching failure');
    await expect(compared).toContainText('Passed');
    await expect(compared).not.toContainText('Application build');
    await receipt.getByLabel('Against').selectOption({ label: 'Run 03' });
    await expect(receipt).toContainText('No differences in the displayed inputs or results.');
    await button(receipt, 'Clear this view').click();
    await expect(receipt).toContainText('Record cleared');
    await expect(compared).toHaveCount(0);
    await button(page, '← Resume Test runner').press('Enter');
    await expect(desk).toContainText('Original image · Generation 1 · Revision 0');
  } else {
    await expect(desk).toContainText('open the receipt once');
    await expect(button(desk, 'Review history access')).toBeEnabled();
    await button(desk, 'Setup').press('Enter');
    await button(desk, 'Jump to summary ↓').press('Enter');
    await expect(desk.getByRole('heading', { name: 'What will run' })).toBeFocused();
    await desk.getByRole('radio', { name: /Clean profile seed/ }).check();
    await expect(desk.locator('aside')).toContainText('Clean profile seed');
    await copyPicker(page).selectOption({ label: 'Copy 03 · Gen 1 · Recorded stopped' });
    await expect(desk).toContainText('This copy has no application');
    await expect(button(desk, 'Review rerun')).toBeDisabled();
    await expect(desk.getByRole('radio', { name: /Captured snapshot/ })).toBeChecked();
    await button(desk, 'Compare').press('Enter');
    await expect(button(desk, 'Review history access')).toBeDisabled();
  }
}

async function storage(page: Page, primary: boolean) {
  const desk = page.locator('.storage-desk');
  const detail = desk.locator('aside');
  if (primary) {
    const slider = desk.getByRole('slider', { name: 'Storage check' });
    await expect(slider).toBeDisabled();
    await button(desk, 'Refresh usage').press('Enter');
    await expect(slider).toBeEnabled();
    await slider.press('End');
    await expect(detail).toContainText('Unchanged');
    await slider.press('Home');
    await expect(detail).toContainText('First check');
    await button(desk, 'Table').press('Enter');
    await expect(
      desk.getByRole('group', { name: 'Select an observation' }).getByRole('button'),
    ).toHaveCount(2);
    await button(desk, 'Cleanup').press('Enter');
    await button(desk, 'Check paired capture').click();
    await expect(detail).toContainText('Protected or not yet due');
    await expect(detail.locator('.usage-figure')).toHaveText('0 B');
    await expect(desk).toContainText('Shared · keep');
    await expect(detail).not.toContainText('review cleanup');
  } else {
    await expect(desk.locator('.space-map text').first()).toHaveCSS('fill', 'rgb(255, 255, 255)');
    await expect(desk.locator('.usage-line[data-slot] > span:first-child').first()).toHaveCSS(
      'color',
      'rgb(255, 255, 255)',
    );
    await desk.getByRole('button', { name: /^Database snapshots/ }).press('Enter');
    await expect(desk.getByRole('button', { name: /^Database snapshots/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(detail.getByRole('heading', { name: 'Whole library' })).toBeVisible();
    await expect(detail.locator('.usage-figure')).toHaveText('9,437,184 B');
    await expect(desk.locator('.usage-line[aria-pressed=true] .usage-share')).toHaveText(
      '1.49% of stored bytes',
    );
    await button(desk, 'Limits and location').press('Enter');
    const preview = desk.locator('.usage-policy');
    await preview.locator('summary').press('Enter');
    const capacity = preview.getByLabel('Capacity (bytes)');
    await capacity.fill('1');
    await expect(preview.getByRole('alert')).toContainText('below the measured commitments');
    await expect(preview.locator('code')).toHaveCount(0);
    await capacity.fill('650000000');
    await expect(preview.getByRole('status')).toContainText('Critical threshold reached');
    await button(preview, 'Reset draft').press('Enter');
    await expect(capacity).toHaveValue('1073741824');
    await expect(preview.getByRole('status')).toHaveCount(0);
  }
}

async function diagnostic(page: Page, primary: boolean) {
  const desk = page.locator('.diagnostic-desk');
  if (primary) {
    await button(desk, 'Find affected operations').click();
    const issues = desk.getByRole('region', { name: 'Affected operations' });
    await expect(issues.locator('summary')).toContainText('restore-full · failed');
    await issues.locator('summary').press('Enter');
    await expect(issues.getByText(/Check the exact generation/)).toBeVisible();
    await button(desk, 'Report').press('Enter');
    const preview = button(desk, 'Preview selected fields');
    await desk.getByLabel('Library state').uncheck();
    await expect(preview).toBeDisabled();
    await desk.getByLabel('Available disk space').check();
    await preview.click();
    const report = desk.locator('aside pre');
    expect(JSON.parse(await report.innerText())).toEqual({
      health: null,
      operations: null,
      availableMiB: 12384,
      copiesNeedingAttention: null,
    });
    await desk.getByLabel('Operation counts').check();
    await expect(report).toHaveCount(0);
  } else {
    await button(desk, 'Refresh quick checks').press('Enter');
    await expect(desk.locator('.run-row')).toHaveCount(2);
    await expect(desk.locator('.run-row').first()).toContainText('Library · ready');
    await button(desk, 'Clear check history').press('Enter');
    await expect(desk).toContainText('Check history cleared');
    await button(desk, 'Health').press('Enter');
    await expect(button(desk, 'Open environments')).toBeVisible();
    await desk.getByRole('button', { name: /Library disk/ }).press('Enter');
    const disk = desk.getByRole('button', { name: /Library disk/ });
    await expect(disk).toContainText('12,384 MiB free');
    await expect(disk).toHaveAccessibleDescription(/Allow at least 512 MiB free/);
    const note = desk.locator('.health-note');
    await expect(note).toBeVisible();
    await expect(note).toContainText('Allow at least 512 MiB free');
    await expect(button(note, 'Open storage')).toBeVisible();
    await button(desk, 'Compatibility').press('Enter');
    await expect(desk).toContainText('PostgreSQL 17');
  }
}

async function settingsControls(page: Page, index: Locator, sections: Locator) {
  await button(sections, 'Capture').press('Enter');
  await expect(index.locator('code')).toHaveText('freezeci ui --root .');
  await button(sections, 'About').press('Enter');
  await expect(index).toContainText('Local API v1');
  const shortcuts = button(sections, 'Keyboard shortcuts');
  await shortcuts.press('Enter');
  await shortcuts.press('Enter');
  await expect(
    index.getByRole('heading', { name: 'Keyboard shortcuts', exact: true }),
  ).toBeFocused();
  const trigger = page.locator('.open-commands');
  const toggle = index.getByRole('checkbox', { name: /Open commands/ });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(trigger).not.toHaveAttribute('aria-keyshortcuts');
  await toggle.check();
  await expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Control+k Meta+k');
  const radios = index.getByRole('radio');
  await expect(radios).toHaveCount(3);
  await radios.nth(1).check();
  await expect(radios.nth(1)).toBeChecked();
  await radios.nth(2).check();
  await expect(radios.nth(1)).not.toBeChecked();
  await expect(radios.nth(2)).toBeChecked();
  await radios.first().check();
  await button(sections, 'Notifications').press('Enter');
  await expect(index).toContainText('Generic status only');
  const allow = button(index, 'Allow desktop alerts for this tab');
  const message = index.getByRole('status');
  // A disposable document-local stand-in. Never request a browser permission
  // or construct a real OS notification on the hosted machine.
  for (const outcome of ['denied', 'unavailable', 'granted'] as const) {
    await page.evaluate((value) => {
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: {
          permission: 'default',
          requestPermission: async () => {
            if (value === 'unavailable') throw new Error('Unavailable');
            return value;
          },
        },
      });
    }, outcome);
    await allow.press('Enter');
    await expect(message).toHaveText(
      outcome === 'denied'
        ? 'No permission granted. Alerts remain off.'
        : outcome === 'unavailable'
          ? 'Desktop alerts are unavailable in this browser.'
          : 'Alerts on for this tab only.',
    );
  }
  await button(index, 'Turn off desktop alerts').press('Enter');
  await expect(message).toHaveText(
    'Alerts off for this tab. Manage device permission in your browser.',
  );
  await expect(allow).toBeEnabled();
}

async function settings(page: Page, primary: boolean) {
  const index = page.locator('.settings-index');
  const sections = index.getByRole('navigation', { name: 'Settings sections' });
  if (primary) {
    await expect(button(index, 'Disconnect this tab')).toHaveAccessibleDescription(
      /ends access in this tab/,
    );
    await button(index, 'Check current access').press('Enter');
    await expect(index).toContainText('Selected capture');
    await expect(index).toContainText('1 of 4');
    await button(sections, 'Privacy').press('Enter');
    await button(sections, 'Security').press('Enter');
    await expect(index).not.toContainText('Selected capture');
    await button(sections, 'Appearance').press('Enter');
    await button(index, 'Edit appearance →').press('Enter');
    await page.getByRole('radio', { name: 'Compact', exact: true }).press('Space');
    const save = button(page, 'Save appearance');
    await expect(save).toBeDisabled();
    await expect(button(workspace(page), 'Settings')).toBeDisabled();
    await button(page, 'Validate changes').click();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.locator('.settings-scope')).toContainText('Saved on this machine');
    await button(workspace(page), 'Settings').press('Enter');
    await button(sections, 'Appearance').press('Enter');
    await expect(index.locator('dl')).toContainText('Compact');
    await settingsControls(page, index, sections);
  } else {
    const all = button(index, 'All 15 sections');
    await expect(all).toBeVisible();
    await all.press('Space');
    await expect(sections.getByRole('button')).toHaveCount(15);
    await expect(button(index, 'Collapse')).toHaveAttribute('aria-expanded', 'true');
    await button(index, 'Collapse').press('Enter');
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    const search = index.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('missing setting');
    await expect(index.getByRole('status')).toHaveText('No matching settings.');
    await button(index, 'Clear search').press('Enter');
    await search.fill('minimize decorative');
    await expect(sections.getByRole('button')).toHaveText(['Performance']);
    await button(sections, 'Performance').press('Enter');
    await expect(button(sections, 'Performance')).toBeInViewport({ ratio: 0.95 });
    await expect(index.getByRole('heading', { name: 'Performance', exact: true })).toBeFocused();
    await expect(search).toHaveValue('');
    await index.getByLabel('Minimize motion in this tab').check();
    await expect(page.locator('.workspace')).toHaveAttribute('data-motion', 'Reduced');
    await button(sections, 'Accessibility').press('Enter');
    await expect(index).toContainText('Reduced for this tab');
  }
}

export async function exerciseTools(page: Page, surface: Surface, primary: boolean) {
  switch (surface) {
    case 'copies':
      return copies(page, primary);
    case 'workbench':
      return workbench(page, primary);
    case 'database':
      return database(page, primary);
    case 'logs':
      return logs(page, primary);
    case 'runner':
      return runner(page, primary);
    case 'storage':
      return storage(page, primary);
    case 'diagnostic':
      return diagnostic(page, primary);
    case 'settings':
      return settings(page, primary);
    default:
      throw Error('Unsupported tool surface');
  }
}
