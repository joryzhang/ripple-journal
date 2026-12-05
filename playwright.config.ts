import { defineConfig } from '@playwright/test'

const deployedUrl = process.env.PLAYWRIGHT_BASE_URL

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 2,
  reporter: 'list',
  timeout: deployedUrl ? 60_000 : 35_000,
  expect: { timeout: deployedUrl ? 15_000 : 5_000 },
  use: {
    baseURL: deployedUrl || 'http://localhost:5173',
    headless: true,
    channel: 'chromium',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: deployedUrl
    ? undefined
    : {
        command: 'npm run dev',
        url: 'http://localhost:5173/login',
        reuseExistingServer: true,
      },
})
