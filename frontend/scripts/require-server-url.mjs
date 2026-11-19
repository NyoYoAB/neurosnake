// The packaged iOS app has no same-origin server: refuse to build it without one.
const url = process.env.VITE_SERVER_URL
if (!url || !/^https:\/\//.test(url)) {
  console.error('Set VITE_SERVER_URL to your game server, e.g. VITE_SERVER_URL=https://play.example.com npm run build:ios')
  process.exit(1)
}
