// Continue from the two screen gestures against the runner's in-memory port.
// Review plans and consent affordances without sending an approval request.
import { expect, type Page } from '@playwright/test';
import type { Surface } from './m183-product-plan.mts';
import { browseHistory, revisitInvestigation } from './m183-component-history.mts';

async function inspectSources(page: Page, primary: boolean) {
  const inspector = page.locator('.inspector');
  const button = (name: string) => inspector.getByRole('button', { name, exact: true });
  const heading = inspector.locator('.reader h2');
  const fields = inspector.locator('.field-values');
  const previous = button('← Previous');
  const focus = button('Focus reader');
  await focus.press('Enter');
  await expect(heading).toBeFocused();
  await previous.press('Enter');
  await expect(heading).toHaveText('Application image');
  await expect(fields).toContainText('Full restore');
  await previous.press('Enter');
  await expect(heading).toHaveText('Database snapshot');
  await expect(heading).toBeFocused();
  await expect(previous).toBeDisabled();
  await expect(fields).toContainText('Both restore modes');
  await expect(fields.getByRole('button', { name: /^Recorded Bytes/ }).locator('code')).toHaveText(
    '7400',
  );
  if (primary) {
    await expect(inspector.locator('.source-properties')).toContainText('Size checked only');
  } else {
    await button('Properties').press('Enter');
    await expect(inspector.locator('.source-properties')).toContainText('Size checked only');
    await button('Fields').press('Enter');
  }
  await page.keyboard.press('Escape');
  await expect(focus).toBeFocused();
  const tree = inspector.getByRole('navigation', { name: 'Evidence sources' });
  const database = tree.getByRole('button', { name: /^Database snapshot/ });
  if (primary) {
    const split = inspector.getByRole('separator', { name: 'Components width' });
    await split.press('End');
    await split.press('ArrowRight');
    await expect(split).toHaveAttribute('aria-valuenow', '45');
    await split.press('Home');
    await expect(split).toHaveAttribute('aria-valuenow', '25');
    await button('Reset split').press('Enter');
    await expect(split).toHaveAttribute('aria-valuenow', '35');
  } else {
    await focus.press('Escape');
    await expect(database).toBeFocused();
    await expect(heading).toHaveCount(0);
  }
  await database.press('End');
  const trace = tree.getByRole('button', { name: /^Browser trace/ });
  await expect(trace).toBeFocused();
  await trace.press('Enter');
  await expect(fields).toContainText('Excluded by policy');
  await expect(fields).not.toContainText('Database snapshot');
  await button('Bookmark component').press('Enter');
  await button('View manifest summary →').press('Enter');
  await expect(heading).toHaveText('Manifest summary');
  await expect(fields).toContainText('complete');
  await expect(button('Remove bookmark')).toHaveCount(0);
  await button('Compare attempts →').press('Enter');
  await expect(page.getByRole('table', { name: 'Recorded outcomes' })).toBeVisible();
  const marks = page.locator('.source-marks');
  await marks.locator('summary').press('Enter');
  await marks.getByRole('button', { name: 'Browser trace · Component 3' }).press('Enter');
  await expect(heading).toHaveText('Browser trace');
  await expect(fields).toContainText('Excluded by policy');
  await button('Remove bookmark').press('Enter');
  await expect(marks).toHaveCount(0);
}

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
      await expect(page.locator('.session-scope span').first()).toBeVisible();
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
        const commit = area.getByRole('textbox', { name: 'Commit · 40 lowercase hex digits' });
        await commit.fill('wrong');
        await expect(area.locator('.commit-format')).toBeVisible();
        await button('Apply filters').click();
        await expect(area.getByRole('alert')).toContainText('Check the IDs');
        await commit.fill('');
        await area.getByRole('combobox', { name: 'Outcome' }).selectOption('passed');
        await button('Apply filters').click();
        await expect(area.getByRole('alert')).toHaveCount(0);
        await expect(area.locator('.attempt-current').first()).toContainText('Passed');
        await button('Remove Outcome filter').click();
      } else {
        await page.setViewportSize({ width: 768, height: 960 });
        const compact = area.locator('.attempt-row .attempt-compact').first();
        await expect(compact).toBeVisible();
        await expect(compact.locator('code')).toHaveText(/^[a-f0-9]{8}$/);
        await expect(compact).toContainText(/Evidence \d+ saved/);
        await page.setViewportSize({ width: 320, height: 640 });
        await expect(button('Refresh history').locator('span')).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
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
      if (!primary) {
        await page.setViewportSize({ width: 320, height: 640 });
        await expect(page.getByRole('tab', { name: 'Findings' })).toBeInViewport({ ratio: 0.98 });
        await page.setViewportSize({ width: 390, height: 844 });
      }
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
      await expect(inspector.locator('.field-instructions')).toContainText('then open JSON');
      if (!primary) {
        await expect(inspector.locator('.reader-context')).toHaveCount(0);
        await expect(page.getByRole('tab', { name: 'Evidence', selected: true })).toBeVisible();
      }
      await expect(inspector.locator('.reader-limit strong')).toHaveText('mismatch');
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
      await inspectSources(page, primary);
      break;
    }
    case 'restore': {
      const route = page.locator('.restore-route');
      const full = 'New app and database copy';
      const database = 'New database copy';
      await expect(route).toContainText(primary ? database : full);
      await expect(route).toContainText('Plaintext volume');
      const warning = page.locator('#restore-retention');
      await expect(warning).toContainText('plaintext database');
      await expect(warning).toBeVisible();
      expect(
        await warning.evaluate((el) => {
          const choices = el.parentElement?.querySelector('.restore-modes');
          return (
            choices && el.getBoundingClientRect().bottom <= choices.getBoundingClientRect().top
          );
        }),
      ).toBe(true);
      await expect(page.locator('.restore-footer')).toContainText('match the reference');
      await expect(page.locator('.restore-modes label:has(:checked)')).toContainText(
        primary ? '512 MiB peak' : '1 GiB peak',
      );
      await page
        .getByRole('radio', { name: primary ? /App \+ database/ : /Database only/ })
        .check();
      await expect(route).toContainText(primary ? full : database);
      await expect(request).toBeEnabled();
      await button('Back to investigation').click();
      await expect(page.locator('.restore-review')).toHaveCount(0);
      await button('Review restore').click();
      await expect(page.locator('.restore-review input:checked')).toHaveCount(0);
      await expect(page.locator('.restore-footer')).toContainText(
        'Choose an available restore mode',
      );
      await expect(request).toBeDisabled();
      break;
    }
    case 'config': {
      if (primary) await button('Builder').click();
      const nav = page.getByRole('navigation', { name: 'Configuration settings' });
      const more = nav.getByRole('button', { name: 'More sections' });
      const choose = async (name: string) => {
        const item = nav.getByRole('button', { name, exact: true });
        if (!(await item.isVisible())) await more.click();
        await item.click();
        await expect(item).toHaveAttribute('aria-current', 'true');
      };
      await expect(page.locator('.welcome ol li:nth-child(2) svg')).toHaveCount(1);
      if (!primary) {
        await expect(page.locator('.policy-grid .host-warning')).toContainText(
          'Image identity is unverified',
        );
        await page.setViewportSize({ width: 320, height: 640 });
        const progress = page.locator('.welcome .setup-count');
        await expect(progress).toBeVisible();
        await expect(progress).toContainText('Paired · Step 3 of 3');
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        await expect(nav.getByRole('button')).toHaveCount(3);
        await more.press('Space');
        await expect(nav.getByRole('button')).toHaveCount(11);
        expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await nav.getByRole('button', { name: 'Fewer sections' }).press('Enter');
        await expect(more).toBeFocused();
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await choose('Storage');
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
      const storage = nav.getByRole('button', { name: 'Storage' });
      await expect(storage).toHaveAttribute('aria-current', 'true');
      await expect(storage).toBeInViewport({ ratio: 0.98 });
      const studio = page.locator('.policy-studio');
      const aside = studio.locator('aside');
      await choose('Privacy');
      await expect(studio.getByLabel('Request trace eligibility')).toBeDisabled();
      await choose('Capture');
      await studio.getByLabel('Request CI capture for unexpected failures').uncheck();
      await expect(aside).toContainText('Unsaved changes');
      await expect(aside).not.toContainText('Host validated');
      if (primary) {
        await choose('Advanced');
        const ms = studio.getByRole('spinbutton', { name: /Export timeout/ });
        await ms.fill('');
        await expect(ms).toHaveAttribute('aria-invalid', 'true');
        await expect(button('Review changes')).toBeDisabled();
        await button('YAML').press('Enter');
        await expect(studio.locator('pre')).toHaveCount(0);
        await expect(studio).toContainText('Complete the alias and numeric limits');
        await button('Builder').click();
        await ms.fill('9000');
      } else {
        await choose('Testing');
        await studio.getByLabel('Include passing retry comparisons').uncheck();
      }
      await button('YAML').press('Enter');
      await expect(studio.locator('pre')).toContainText('ci: disabled');
      await expect(studio.locator('pre')).toContainText(
        primary ? 'exportMs: 9000' : 'retryComparison: false',
      );
      await button('Review changes').click();
      const diff = studio.locator('.policy-diff');
      await expect(aside).toContainText('Host validated');
      if (primary) {
        await expect(diff.locator('pre')).toContainText('--no-ci --no-trace --days 3');
        await expect(diff.locator('pre')).toContainText('--export-ms 9000');
        await expect(diff.locator('pre')).not.toContainText('--apply');
      } else {
        await expect(diff).toContainText('Manual patch only');
        await expect(diff).toContainText('freezeci config validate --root .');
        await expect(diff.locator('pre')).toHaveCount(0);
      }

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
        await expect(button('Reset to original')).toHaveAccessibleDescription(
          /Reset replaces Copy 01 with the original capture/,
        );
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
      await expect(page.locator('.checkpoint-page article')).toContainText('Recorded means saved');
      const source = page.locator('.checkpoint-page article .copy-facts div').filter({
        has: page.getByText('Source copy', { exact: true }),
      });
      await expect(source.locator('dd')).toHaveText('Copy ID withheld from this tab');
      const guide = page.locator('.checkpoint-source');
      await guide.locator('summary').press('Enter');
      await expect(guide.locator('p')).toBeVisible();
      await expect(guide.locator('code')).toHaveText([
        'freezeci checkpoint list --json',
        'data.next',
        '--cursor',
        'created',
        'source.copy',
      ]);
      await guide.locator('summary').press('Enter');
      await expect(guide.locator('p')).toBeHidden();
      await expect(page.locator('.checkpoint-page article')).toContainText(
        'Revision numbers are local to each copy and generation',
      );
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
