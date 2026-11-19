import { defineConfig, devices } from '@playwright/test'

// outside the range Vite drifts into when 5420 is busy, so a stray dev server is never mistaken for ours
const PORT = Number(process.env.E2E_PORT ?? 5431)
const API_PORT = Number(process.env.E2E_API_PORT ?? 8011)
const PYTHON = process.env.E2E_PYTHON ?? (process.platform === 'win32' ? '.venv\\Scripts\\python.exe' : '.venv/bin/python')

export default defineConfig({
  testDir: './e2e',
  timeout: process.env.CI ? 120_000 : 60_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  webServer: [
    {
      // authoritative game server with a throwaway database
      command: `${PYTHON} -m uvicorn app.main:app --host 127.0.0.1 --port ${API_PORT}`,
      cwd: '../backend',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: {
        NS_SECRET: 'e2e-secret',
        NS_DATABASE_URL: 'sqlite+aiosqlite:///./e2e.db',
        NS_ALLOWED_ORIGINS: `http://localhost:${PORT},http://127.0.0.1:${PORT}`,
      },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: `npx vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      env: { NS_API_PORT: String(API_PORT) },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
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
