import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// the game server (backend/) — the e2e suite runs its own instance on another port
const API = `127.0.0.1:${process.env.NS_API_PORT ?? 8000}`

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5420,
    // fail loudly instead of drifting to another port (and pointing at the wrong game server)
    strictPort: true,
    fs: { allow: ['..'] },
    proxy: {
      '/api': `http://${API}`,
      '/ws': { target: `ws://${API}`, ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 700 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
