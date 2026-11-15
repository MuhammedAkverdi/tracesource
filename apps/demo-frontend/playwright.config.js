import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './src/__tests__/browser',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'list',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    }
  ],
  webServer: process.env.SKIP_WEBSERVER ? undefined : {
    command: 'node test-server.cjs',
    url: 'http://localhost:5174',
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
