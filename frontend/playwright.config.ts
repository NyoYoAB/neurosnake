import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT ?? 5421)

export default defineConfig({
  testDir: './e2e',
  timeout: process.env.CI ? 120_000 : 60_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    {
      name: 'desktop-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1366, height: 820 },
        launchOptions: { args: process.env.E2E_NO_GPU ? ['--disable-gpu'] : ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=default'] },
      },
    },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'], deviceScaleFactor: process.env.CI ? 1 : devices['Pixel 7'].deviceScaleFactor } },
  ],
})
