import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: Number(process.env.PW_WORKERS ?? 2),
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5177',
    trace: 'on-first-retry',
    launchOptions: {
      slowMo: Number(process.env.PW_SLOW_MO ?? 0),
    },
  },
  webServer: {
    command: 'VITE_E2E=true npm run dev -- --host 127.0.0.1 --port 5177',
    url: 'http://127.0.0.1:5177',
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'desktop-chromium',
      testMatch: /(time-entry|desktop-run-layout)\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        locale: 'en-US',
      },
    },
    {
      name: 'desktop-webkit',
      testMatch: /(time-entry|desktop-run-layout)\.spec\.ts/,
      use: {
        ...devices['Desktop Safari'],
        locale: 'en-US',
      },
    },
    {
      name: 'mobile-chromium',
      testIgnore: /(time-entry|desktop-run-layout)\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
        hasTouch: true,
      },
    },
    {
      name: 'mobile-webkit',
      testIgnore: /(time-entry|desktop-run-layout)\.spec\.ts/,
      use: {
        ...devices['iPhone 13'],
        hasTouch: true,
      },
    },
  ],
})
