import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: 'http://127.0.0.1:4310', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  webServer: {
    command: 'node e2e/stand.ts',
    url: 'http://127.0.0.1:4310',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
