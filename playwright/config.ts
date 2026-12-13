import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { trialPath } from '@freezeci/engine';

const dir = trialPath(process.env.FZ_HOME ?? '', process.env.FZ_RUN ?? '');
export default defineConfig({
  testDir: '.',
  testMatch: 'checkout.spec.ts',
  outputDir: join(dir, 'browser'),
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  reporter: [['./reporter.ts']],
  workers: 1,
  retries: 1,
  repeatEach: 1,
  fullyParallel: false,
  forbidOnly: true,
  timeout: 240_000,
  expect: { timeout: 45_000 },
  globalTimeout: 660_000,
  use: {
    headless: true,
    launchOptions: { timeout: 150_000 },
    serviceWorkers: 'block',
    trace:
      process.env.FZ_TRACE === 'synthetic-only'
        ? {
            mode: 'retain-on-failure',
            screenshots: true,
            snapshots: true,
            sources: false,
            attachments: false,
          }
        : 'off',
    video: 'off',
    screenshot: 'off',
    viewport: { width: 1024, height: 768 },
    locale: 'en-US',
    timezoneId: 'UTC',
  },
});
