// Search and investigation navigation use the real client state machine
// with synthetic records only. Do not submit changes to saved history.
import { expect, type Page, type Locator } from '@playwright/test';

function button(host: Page | Locator, name: string) {
  return host.getByRole('button', { name, exact: true });
}

function outcomes(sheet: Locator, name: string) {
  return sheet
    .getByRole('row')
    .filter({ has: sheet.page().getByRole('rowheader', { name, exact: true }) })
    .getByRole('cell');
}

async function inspectUnlinked(page: Page, partial: boolean) {
  const open = button(page.locator('.attempt-preview'), 'Open investigation');
  const area = page.locator('.investigation');
  const outcome = partial ? 'Capture failed' : 'Omitted from import';
  await open.press('Enter');
  await expect(area.locator('.assertion [data-result="failed"]')).toHaveText('Failed');
  await expect(button(area, 'Review restore')).toHaveCount(0);
  await area.getByRole('tab', { name: 'Attempts' }).press('Enter');
  await expect(area).toContainText('No unique signed comparison');
  const sheet = area.getByRole('table', { name: 'Recorded outcomes' });
  await expect(sheet.getByRole('columnheader')).toHaveText(['Observation', 'Original · Failed']);
  await expect(outcomes(sheet, 'Capture')).toHaveText(partial ? 'partial' : 'complete');
  await button(sheet, 'Inspect evidence').press('Enter');
  const inspector = area.locator('.inspector');
  const values = inspector.locator('.field-values');
  await expect(values).toContainText('Database snapshot');
  const back = button(inspector, '← Components');
  if (await back.isVisible()) await back.press('Enter');
  const tree = inspector.getByRole('navigation', { name: 'Evidence sources' });
  await tree
    .getByRole('button', { name: partial ? /^Browser trace/ : /^Application image/ })
    .press('Enter');
  await expect(values).toContainText(outcome);
  await expect(values).toContainText(partial ? 'timeout' : 'Full restore');
  await expect(button(inspector, 'Compare attempts →')).toHaveCount(0);
  await button(area, '← Investigations').press('Enter');
  await expect(open).toBeFocused();
  await open.press('Escape');
  await expect(page.locator('.attempt-preview')).toHaveCount(0);
}

export async function browseHistory(page: Page, primary: boolean) {
  const area = page.locator('.discovery');
  const rows = area.locator('.attempt-row');
  const dialog = area.locator('dialog[open]');
  const saved = button(area, 'Saved views');
  const filters = button(area, 'Filters');
  if (primary) {
    await filters.press('Enter');
    const pr = area.getByLabel('Pull request', { exact: true });
    const apply = button(area, 'Apply filters');
    await pr.fill('0123');
    await apply.click();
    await expect(area.getByRole('alert')).toContainText('Check the IDs');
    await pr.fill('183');
    const from = area.getByLabel('From (UTC)', { exact: true });
    const through = area.getByLabel('Through (UTC)', { exact: true });
    await from.fill('2026-12-17');
    await through.fill('2026-12-16');
    await apply.click();
    await expect(area.getByRole('alert')).toContainText('Check the IDs');
    await from.fill('2026-12-16');
    await area.getByRole('combobox', { name: 'Pin status' }).selectOption('true');
    await apply.click();
    await expect(area.getByRole('alert')).toHaveCount(0);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('PR 183');
    await expect(button(area, 'Pinned')).toHaveAttribute('aria-pressed', 'true');
    await filters.press('Enter');
    await expect(button(area, 'Remove From (UTC) filter')).toBeVisible();
    await expect(from).toHaveValue('2026-12-16');
    await expect(through).toHaveValue('2026-12-16');
    await pr.press('Escape');
    await expect(filters).toBeFocused();
    await saved.click();
    const name = dialog.getByRole('textbox');
    const review = button(dialog, 'Review saved view');
    await name.fill('Failed checkouts');
    await expect(review).toBeDisabled();
    await name.fill('Pinned on Wednesday');
    await expect(review).toBeEnabled();
    await button(dialog, 'Failed checkouts').click();
    await expect(dialog).toHaveCount(0);
    await expect(rows).toHaveCount(5);
    await rows.filter({ hasText: 'PR 182' }).press('Enter');
    await inspectUnlinked(page, true);
    await expect(rows).toHaveCount(5);
    await area.locator('.attempt-actions').first().click();
    await button(dialog, 'Find this PR').press('Enter');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('.attempt-current')).toHaveCount(2);
    await expect(rows.locator('.attempt-current')).toContainText(['Passed', 'Failed']);
  } else {
    await button(area, 'Collections').press('Enter');
    await button(dialog, 'Checkout review · 2').click();
    await expect(rows).toHaveCount(2);
    await expect(area.locator('.attempt-group')).toContainText('2 attempts on this page');
    await saved.click();
    await expect(dialog).toContainText('Clear the collection before saving');
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(saved).toBeFocused();
    await area.locator('.attempt-actions').last().click();
    await button(dialog, 'Manage collections').click();
    await expect(button(dialog, 'Remove from Checkout review')).toBeEnabled();
    const name = dialog.getByRole('textbox');
    await name.fill('!invalid');
    await expect(button(dialog, 'Review new collection')).toBeDisabled();
    await name.fill('New group');
    await expect(button(dialog, 'Review new collection')).toBeEnabled();
    await button(dialog, 'Close Collections').press('Enter');
    await button(area, 'Remove collection filter').click();
    await expect(rows).toHaveCount(7);
    await button(area, 'Pinned').click();
    await expect(rows).toHaveCount(2);
    await rows.filter({ hasText: 'PR 180' }).click();
    await button(area, 'Manage collections →').press('Enter');
    await expect(button(dialog, 'Add to Checkout review')).toBeVisible();
    await page.keyboard.press('Escape');
    await inspectUnlinked(page, false);
    await expect(rows).toHaveCount(2);
  }
}

async function compareAttempts(page: Page) {
  const area = page.locator('.investigation');
  const sheet = area.getByRole('table', { name: 'Recorded outcomes' });
  await button(area, 'Attempts').press('Enter');
  await expect(sheet.getByRole('columnheader')).toHaveText([
    'Observation',
    'Original · Failed',
    'Retry 1 · Passed',
  ]);
  await expect(outcomes(sheet, 'Observed status')).toHaveText(['Failed', 'Passed']);
  await expect(outcomes(sheet, 'Assertion')).toHaveText(['mismatch', 'matched']);
  await expect(outcomes(sheet, 'Present by size')).toHaveText(['2 of 3', '2 of 3']);
  await button(sheet, 'Open retry 1').press('Enter');
  await expect(area.locator('.assertion dd')).toHaveText(['Passed', 'Passed']);
  await expect(area.locator('.source-marks')).toHaveCount(0);
  await expect(button(area, 'Review restore')).toHaveCount(0);
  await area.getByRole('tab', { name: 'Activity' }).press('Enter');
  await expect(area).toContainText('Pair with this exact attempt');
  await expect(area).not.toContainText('Operation exit');
  await area.getByRole('tab', { name: 'Findings' }).press('Enter');
  await expect(area.locator('.case-journal')).toContainText('Baseline · Retry 1 · passed');
  await expect(button(area, 'Review history access')).toHaveCount(0);
  await button(area, 'Source evidence').press('Enter');
  const values = area.locator('.field-values');
  await expect(values).toContainText('Database snapshot');
  await expect(values.getByRole('button', { name: /^Recorded Bytes/ }).locator('code')).toHaveText(
    '8400',
  );
  await button(area, 'Compare attempts →').press('Enter');
  // Even when entered from the retry, the original keeps the first column.
  await expect(outcomes(sheet, 'Evidence')).toHaveText(['Open original', 'Inspect evidence']);
  await expect(outcomes(sheet, 'Observed status')).toHaveText(['Failed', 'Passed']);
  await button(sheet, 'Open original').press('Enter');
  await expect(area.locator('.assertion dd')).toHaveText(['Passed', 'Failed']);
  await expect(button(area, 'Review restore')).toBeVisible();
}

export async function revisitInvestigation(page: Page, primary: boolean) {
  const area = page.locator('.investigation');
  const section = (name: string) => area.getByRole('tab', { name, exact: true });
  const timeline = area.locator('.capture-path');
  const events = area.locator('.history-events');
  const active = events.locator('p[aria-live="polite"] strong');
  const snapshot = events.getByRole('button', { name: /Snapshot/ });
  await section('Activity').click();
  await expect(area).toContainText('Operation exit 0');
  await button(area, 'Snapshot').click();
  await expect(section('Overview')).toHaveAttribute('aria-selected', 'true');
  await expect(snapshot).toHaveAttribute('aria-pressed', 'true');
  await snapshot.press('ArrowUp');
  await expect(active).toBeVisible();
  await expect(active).toHaveText('DB export started');
  if (primary) {
    await expect(timeline).toBeVisible();
    await expect(timeline).toContainText('Before snapshot');
  } else await expect(timeline).toBeHidden();
  await page.keyboard.press('ArrowDown');
  await expect(snapshot).toBeFocused();
  await events.getByRole('button', { name: /Cleanup · succeeded/ }).click();
  await expect(active).toBeVisible();
  await expect(active).toHaveText('Cleanup · succeeded');
  if (primary) {
    await expect(timeline).toContainText('Cleanup succeeded');
    await expect(timeline).toContainText('Recorded · present by size');
  }
  await button(area, 'Bookmark event').click();
  await snapshot.click();
  await expect(active).toHaveText('Snapshot');
  await section('Findings').click();
  const question = area.getByRole('combobox', { name: 'Question' });
  const prediction = area.getByRole('combobox', { name: 'Prediction' });
  await prediction.selectOption('pass');
  await expect(area).toContainText('An inconclusive result leaves the question open');
  await question.selectOption(primary ? 'application' : 'repeat');
  await expect(prediction).toHaveValue('');
  await expect(area).not.toContainText('An inconclusive result');
  const copy = area.getByRole('combobox', { name: 'Source copy' });
  const history = button(area, 'Review history access');
  await copy.selectOption({ label: 'Copy 1 · Gen 1 · Rev 0' });
  await expect(history).toBeEnabled();
  await copy.selectOption({ label: 'Copy 3 · Gen 1 · Rev 0' });
  await expect(history).toBeDisabled();
  await expect(area).toContainText('A running full copy');
  const marks = area.locator('.source-marks');
  await marks.locator('summary').press('Enter');
  await button(marks, 'Cleanup · succeeded').press('Enter');
  await expect(active).toBeVisible();
  await expect(active).toHaveText('Cleanup · succeeded');
  await button(area, 'Remove event bookmark').click();
  await expect(marks).toHaveCount(0);
  await button(area, 'Bookmark event').press('Enter');
  await section('Findings').press('Enter');
  await expect(question).toHaveValue('database');
  await expect(copy).toHaveValue('');
  await compareAttempts(page);
}
