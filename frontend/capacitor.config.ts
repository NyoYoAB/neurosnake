import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Native iOS shell. The game files ship inside the app (Solo works offline); online play
 * talks to the server set at build time with VITE_SERVER_URL (see `npm run build:ios`).
 * The server must list `capacitor://localhost` in NS_ALLOWED_ORIGINS.
 */
const config: CapacitorConfig = {
  appId: 'com.neurosnake.game',
  appName: 'NeuroSnake',
  webDir: 'dist',
  backgroundColor: '#070818',
  ios: {
    contentInset: 'never',
    scrollEnabled: false,
    preferredContentMode: 'mobile',
  },
}

export default config
