// Fixed synthetic scene recipes. No URL, selector, text or script input comes from a reviewer.
import assert from 'node:assert/strict';
import { expect, type Page } from '@playwright/test';
import { discovery, tools, type Surface } from './m183-product-plan.mts';

export function integrated(surface: Surface) {
  return [...discovery, ...tools].some((name) => surface === name);
}
export function entry(surface: Surface) {
  return surface === 'config' || surface === 'setup' ? '/start/' : '/';
}
const routes = {
  setup: '/start/',
  history: '/investigations/',
  detail: '/investigation/',
  evidence: '/evidence/',
  restore: '/restore/',
  config: '/projects/',
  checkpoint: '/environments/',
  copies: '/environments/',
  workbench: '/workbench/',
  database: '/database/',
  logs: '/logs/',
  runner: '/runner/',
  storage: '/storage/',
  diagnostic: '/diagnostics/',
  settings: '/settings/',
} as const;
export function expectedRoute(surface: Surface) {
  if (!integrated(surface)) return '/';
  return routes[surface as keyof typeof routes];
}

export async function startView(page: Page, surface: Surface) {
  assert(integrated(surface));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  if (surface === 'setup' || surface === 'config') {
    await page.locator('.welcome .source-option').first().waitFor();
    if (surface === 'config') {
      await page.getByRole('button', { name: /Review a local project/ }).click();
      await button('Verify declarations').click();
      await button('Open configuration').click();
      await page.locator('.policy-studio').waitFor();
    }
    return;
  }
  const nav = page.getByRole('navigation', { name: 'Local workspace' });
  const open = async (name: string) => nav.getByRole('button', { name, exact: true }).click();
  await page.locator('.workspace').waitFor();
  const menu = page.getByRole('button', { name: /^Workspace menu ·/ });
  if (await menu.isVisible()) await menu.click();
  await nav.waitFor();
  if (['history', 'detail', 'evidence', 'restore'].includes(surface)) {
    await open('Investigations');
    const first = page
      .locator('.discovery .attempt-row')
      .filter({ hasText: 'PR 184' })
      .filter({ has: page.locator('.attempt-current').filter({ hasText: 'Failed' }) });
    await first.waitFor();
    if (surface === 'history') return;
    await first.click();
    await button('Open investigation').click();
    await button('Review restore').waitFor({ state: 'attached' });
    if (surface === 'evidence') {
      await page.getByRole('tab', { name: 'Evidence' }).click();
      const inspector = page.getByRole('region', { name: 'Evidence inspector' });
      await inspector.waitFor();
      await inspector.locator('.field-values').waitFor();
      const back = inspector.getByRole('button', { name: '← Components', exact: true });
      if (await back.isVisible()) await back.click();
      await inspector.getByRole('button', { name: /^Assertion/ }).click();
      await expect(inspector.locator('.field-values')).toContainText('mismatch');
    } else if (surface === 'restore') {
      await button('Review restore').click();
      await page.locator('.restore-review').waitFor();
    }
  } else if (surface === 'copies' || surface === 'checkpoint') {
    await open('Environments');
    await page.locator('.copy-row').first().waitFor();
    if (surface === 'checkpoint') {
      await page.getByRole('button', { name: /^Checkpoints/ }).click();
      await button('View lineage').waitFor();
    }
  } else if (surface === 'storage' || surface === 'diagnostic' || surface === 'settings') {
    const name =
      surface === 'storage' ? 'Storage' : surface === 'diagnostic' ? 'Diagnostics' : 'Settings';
    await open(name);
    await page
      .locator(
        surface === 'storage'
          ? '.storage-desk'
          : surface === 'diagnostic'
            ? '.diagnostic-desk'
            : 'nav[aria-label="Settings sections"]',
      )
      .waitFor();
  } else {
    await open('Workbench');
    await page.locator('.bench-context select').selectOption({ index: 1 });
    if (surface === 'database') {
      const stacked = page.viewportSize()!.width <= 768;
      const arrange = page.locator('.bench-arrange > summary');
      if (stacked) await arrange.press('Enter');
      await page.getByRole('combobox', { name: 'Layout', exact: true }).selectOption('Database');
      if (stacked) {
        await arrange.press('Enter');
        await page.keyboard.press('Control+Home');
        await arrange.blur();
      }
      await page.locator('.db-studio').waitFor();
    } else if (surface === 'logs' || surface === 'runner') {
      await page
        .locator('.bench-sections')
        .getByRole('button', {
          name: surface === 'logs' ? 'Logs and traces' : 'Test runner',
          exact: true,
        })
        .click();
      await page.locator(surface === 'logs' ? '.log-book' : '.run-desk').waitFor();
    }
  }
}

export async function interact(page: Page, surface: Surface, primary: boolean) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const target = () => {
    switch (surface) {
      case 'setup':
        return page.getByRole('button', { name: primary ? /^Checkout/ : /^Inventory reservation/ });
      case 'history':
        return button(primary ? 'Filters' : 'Group by PR');
      case 'detail':
        return page.getByRole('tab', { name: primary ? 'Findings' : 'Attempts' });
      case 'evidence':
        return primary ? button('JSON') : page.locator('.inspector .field-values button').first();
      case 'restore':
        return page.getByRole('radio', { name: primary ? /Database only/ : /App \+ database/ });
      case 'config':
        return primary
          ? button('YAML')
          : page
              .getByRole('navigation', { name: 'Configuration settings' })
              .getByRole('button', { name: 'Application', exact: true });
      case 'checkpoint':
        return button(primary ? 'View lineage' : 'Verify checkpoint');
      case 'copies':
        return primary ? page.locator('.copy-row').first() : button('Cards');
      case 'workbench':
        return primary ? button('Lock copy') : page.locator('.bench-arrange > summary');
      case 'database':
        return primary ? button('Lock copy') : page.locator('.bench-arrange > summary');
      case 'logs':
        return button(primary ? 'Timeline' : 'Trace');
      case 'runner':
        return page
          .getByRole('group', { name: 'Runner view' })
          .getByRole('button', { name: primary ? 'History' : 'Compare', exact: true });
      case 'storage':
        return button(primary ? 'Usage history' : 'Space map');
      case 'diagnostic':
        return button(primary ? 'Recovery' : 'Check history');
      case 'settings':
        return page
          .locator('nav[aria-label="Settings sections"]')
          .getByRole('button', { name: primary ? 'Security' : 'About', exact: true });
      default:
        throw Error('Unapproved gesture');
    }
  };
  if (primary) await target().click();
  else await target().press('Space');
  if (surface === 'restore') await expect(target()).toBeChecked();
  if (surface === 'setup') await button('Verify declarations').waitFor();
  if (surface === 'config')
    await expect(target()).toHaveAttribute(primary ? 'aria-pressed' : 'aria-current', 'true');
  if (['logs', 'runner', 'diagnostic'].includes(surface))
    await expect(target()).toHaveAttribute('aria-pressed', 'true');
  if (surface === 'storage') {
    await expect(target()).toHaveAttribute('aria-pressed', 'true');
    await page
      .locator(primary ? '.storage-desk [aria-label="Storage check"]' : '.storage-desk .space-map')
      .waitFor();
  }
  if (surface === 'copies') {
    if (primary) await page.locator('.copy-layout[data-split="true"] .copy-detail').waitFor();
    else await expect(target()).toHaveAttribute('aria-pressed', 'true');
  }
  if (surface === 'history')
    await expect(target()).toHaveAttribute(primary ? 'aria-expanded' : 'aria-pressed', 'true');
  if (surface === 'settings') await expect(target()).toHaveAttribute('aria-current', 'true');
  if (surface === 'checkpoint')
    await button(primary ? 'Hide lineage' : 'Back to checkpoints')
      .first()
      .waitFor({ state: 'attached' });
  if (surface === 'evidence') await expect(target()).toHaveAttribute('aria-pressed', 'true');
  if (surface === 'workbench' || surface === 'database') {
    if (primary) await button('Unlock copy').waitFor();
    else await expect(page.locator('.bench-arrange')).toHaveAttribute('open', '');
  }
  if (surface === 'detail') await expect(target()).toHaveAttribute('aria-selected', 'true');
}
