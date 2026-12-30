import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './packages/studio/e2e', globalSetup: './packages/studio/test/build.ts', timeout: 45000, retries: process.env.CI ? 1 : 0, workers: 1, use: { headless: true, screenshot: 'only-on-failure', viewport: { width: 1600, height: 1100 } }, projects: [{ name: 'chromium', use: { browserName: 'chromium' } }] });
