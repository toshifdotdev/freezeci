import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'sample.spec.ts',
  reporter: [['./reporter.ts']],
  workers: 1,
  outputDir: process.env.FZ_OUTPUT!,
  timeout: 60000,
  globalTimeout: 600000,
  retries: Number(process.env.FZ_RETRIES),
  forbidOnly: true,
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  use: { serviceWorkers: 'block', trace: 'off', video: 'off', screenshot: 'off', headless: true },
});
