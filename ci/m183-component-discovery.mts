// Continue from the two screen gestures against the runner's in-memory port.
// Review plans and consent affordances without sending an approval request.
import { expect, type Page } from '@playwright/test';
import type { Surface } from './m183-product-plan.mts';
import { browseHistory, revisitInvestigation } from './m183-component-history.mts';

export async function exerciseDiscovery(page: Page, surface: Surface, primary: boolean) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const request = button('Request terminal approval');
  switch (surface) {
    case 'setup': {
      await button('Verify declarations').click();
      const result = page.locator('.next-source');
      await expect(result).toContainText('Sample definition checked');
      await expect(result).toContainText('--profile ' + (primary ? 'checkout' : 'reservation'));
      await expect(result).toContainText('Execution requires separate approval');
      await button('← Choose a source').click();
      await expect(result).toHaveCount(0);
      await expect(page.locator('.source-option')).toHaveCount(3);
      const adoption = page.locator('.welcome .exchange-panel');
      const header = adoption.locator('summary');
      await header.press('Enter');
      await expect(adoption).toContainText('Never trust keys supplied solely by the archive');
      await button('2 · Review').click();
      await expect(adoption).toContainText('Inspect without adopting');
      await button('3 · Outcome').click();
      const observed = adoption.getByRole('combobox');
      await observed.selectOption('interrupted');
      await expect(adoption).toContainText('Never retry an uncertain adoption');
      await expect(adoption).toContainText('freezeci storage recover OPERATION');
      await observed.selectOption(primary ? 'mismatch' : 'supplement');
      await expect(adoption).toContainText(
        primary ? 'Do not add trust to clear an error' : 'Compare the original witness',
      );
      await expect(adoption).not.toContainText('freezeci storage recover OPERATION');
      await header.press('Enter');
      await expect(adoption.locator('select')).toHaveCount(0);
      break;
    }
    case 'history': {
      const area = page.locator('.discovery');
      if (primary) {
        const commit = area.getByPlaceholder('40 lowercase hex digits');
        await commit.fill('wrong');
        await button('Apply filters').click();
        await expect(area.getByRole('alert')).toContainText('Check the IDs');
        await commit.fill('');
        await area.getByRole('combobox', { name: 'Outcome' }).selectOption('passed');
        await button('Apply filters').click();
        await expect(area.getByRole('alert')).toHaveCount(0);
        await expect(area.locator('.attempt-current').first()).toContainText('Passed');
        await button('Remove Outcome filter').click();
      } else {
        const term = page.getByRole('searchbox', { name: 'Search investigations' });
        await term.fill('no-such-build');
        await term.press('Enter');
        await expect(area.getByRole('heading', { name: 'No matching attempts' })).toBeVisible();
        await expect(area.locator('.attempt-row')).toHaveCount(0);
        await button('Clear all').click();
        await expect(term).toHaveValue('');
      }
      await expect(area.locator('.attempt-row').first()).toBeVisible();
      await browseHistory(page, primary);
      break;
    }
    case 'detail': {
      const tab = page.getByRole('tab', { selected: true });
      await tab.press('Home');
      await expect(tab).toHaveText('Overview');
      await expect(tab).toBeFocused();
      await expect(page.locator('.assertion [data-result="failed"]')).toContainText('Failed');
      await button('Bookmark event').click();
      await expect(page.locator('.source-marks summary')).toContainText('Bookmarks · 1');
      await button('Remove event bookmark').click();
      await expect(page.locator('.source-marks')).toHaveCount(0);
      const exposure = page.locator('.investigation .exchange-panel');
      await exposure.locator('summary').press('Enter');
      const review = button('Request encrypted export review');
      await expect(review).toBeVisible();
      await exposure.getByRole('radio', { name: 'Database only' }).check();
      await expect(exposure).toContainText('Application image bytes stay behind');
      await expect(review).toHaveCount(0);
      await button('Review terminal steps').click();
      await expect(exposure).toContainText('exchange export CAPTURE --mode database-only');
      await exposure
        .getByRole('radio', { name: primary ? 'Diagnostic summary' : 'Component inventory' })
        .check();
      await expect(exposure).toContainText('Cannot restore from a report');
      await expect(exposure).not.toContainText('exchange export CAPTURE');
      await button('Review terminal steps').click();
      await expect(exposure).toContainText(
        'exchange report CAPTURE --kind ' + (primary ? 'diagnostic' : 'table'),
      );
      await expect(review).toHaveCount(0);
      await exposure.locator('summary').press('Enter');
      await expect(exposure).not.toContainText('exchange report CAPTURE');
      await revisitInvestigation(page, primary);
      break;
    }
    case 'evidence': {
      const inspector = page.locator('.inspector');
      if (primary) await button('Fields').click();
      const status = inspector.locator('[data-observed="failed"]');
      await expect(status).toContainText('failed');
      if (primary) await status.click();
      await button('JSON').click();
      const json = inspector.locator('.safe-json');
      await expect(json).toContainText('"assertion": "mismatch"');
      await expect(json.locator('[data-current="true"]')).toContainText(
        primary ? '"recordedStatus"' : '"test"',
      );
      await button('Fields').click();
      const current = inspector.locator('.field-values [aria-pressed="true"]');
      await current.click();
      await expect(current).toHaveCount(0);
      await expect(inspector.locator('.reader-limit')).toContainText('not retained');
      break;
    }
    case 'restore': {
      const route = page.locator('.restore-route');
      const full = 'New app and database copy';
      const database = 'New database copy';
      await expect(route).toContainText(primary ? database : full);
      await page
        .getByRole('radio', { name: primary ? /App \+ database/ : /Database only/ })
        .check();
      await expect(route).toContainText(primary ? full : database);
      await expect(request).toBeEnabled();
      await button('Back to investigation').click();
      await expect(page.locator('.restore-review')).toHaveCount(0);
      await button('Review restore').click();
      await expect(page.locator('.restore-review input:checked')).toHaveCount(0);
      await expect(request).toBeDisabled();
      break;
    }
    case 'config': {
      if (primary) await button('Builder').click();
      const nav = page.getByRole('navigation', { name: 'Configuration settings' });
      await nav.getByRole('button', { name: 'Storage' }).click();
      const days = page.getByRole('spinbutton', { name: /Unpinned review age/ });
      await days.fill(primary ? '8' : '0');
      await expect(days).toHaveAttribute('aria-invalid', 'true');
      await expect(button('Review changes')).toBeDisabled();
      await days.fill('3');
      await expect(days).toHaveAttribute('aria-invalid', 'false');
      await button('Review changes').click();
      await expect(page.locator('.policy-studio aside')).toContainText('Host validated');
      await expect(page.locator('.policy-days')).toContainText('7 days → 3 days');
      await button('← Discovery').click();
      await button('Keep editing').click();
      await button('Builder').click();
      await expect(days).toHaveValue('3');
      await button('← Discovery').click();
      await button('Discard draft').click();
      await expect(page.locator('.policy-studio')).toHaveCount(0);
      await expect(page).toHaveURL(/\/start\/$/);
      break;
    }
    case 'checkpoint': {
      if (primary) {
        await button('Save checkpoint').click();
        const label = page.getByRole('textbox', { name: /Checkpoint label/ });
        await label.fill('Bad label');
        await expect(label).toHaveAttribute('aria-invalid', 'true');
        await expect(request).toBeDisabled();
        await label.fill('before-reset');
        await expect(request).toBeEnabled();
      } else {
        await button('Back to checkpoints').click();
        await button('Reset to original').click();
        const discard = page.getByRole('radio', { name: /Discard uncheckpointed/ });
        await discard.check();
        const consent = page.getByRole('checkbox', { name: /current generation/ });
        await expect(request).toBeDisabled();
        await consent.check();
        await expect(request).toBeEnabled();
        await page.getByRole('radio', { name: /Save a safety checkpoint/ }).check();
        await discard.check();
        await expect(consent).not.toBeChecked();
        await expect(request).toBeDisabled();
      }
      await button('Back to checkpoints').click();
      await expect(request).toHaveCount(0);
      await expect(button('Verify checkpoint')).toBeVisible();
      const list = page.getByRole('group', { name: 'Saved checkpoints' }).getByRole('button');
      const peer = page.locator('.checkpoint-pair select');
      await expect(button('Review comparison')).toBeDisabled();
      await peer.selectOption({ index: 1 });
      await expect(page.locator('.checkpoint-pair')).toContainText(
        'Approval required to read both snapshots',
      );
      await button('Review comparison').click();
      const comparison = page.locator('.checkpoint-review');
      await expect(comparison).toContainText('Only totals reach this tab');
      await comparison.getByRole('combobox', { name: 'Show', exact: true }).selectOption('orders');
      const number = comparison.getByLabel('Page', { exact: true });
      await number.fill('12');
      await expect(request).toBeDisabled();
      await comparison.getByLabel('Record set').selectOption('all');
      await expect(number).toHaveValue('1');
      await number.fill('11');
      await expect(request).toBeEnabled();
      await number.press('Escape');
      await expect(comparison).toHaveCount(0);
      await list.nth(1).click();
      await expect(peer).toHaveValue('');
      await expect(button('Review deletion')).toBeDisabled();
      await list.first().click();
      await button('Review deletion').click();
      await expect(request).toBeDisabled();
      await comparison.getByRole('checkbox').check();
      await expect(request).toBeEnabled();
      await button('Back to checkpoints').click();
      await expect(request).toHaveCount(0);
      break;
    }
    default:
      throw Error('Unrecognized discovery screen');
  }
}
