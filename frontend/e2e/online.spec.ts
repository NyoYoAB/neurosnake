import { expect, test, type Page } from '@playwright/test'

// Online play against the real authoritative server started by playwright.config.ts.

test.beforeEach(async ({ page }) => {
  if (process.env.CI) {
    await page.addInitScript(() => localStorage.setItem('ns.settings', JSON.stringify({ quality: 0, music: false })))
  }
})

async function me(page: Page) {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    const p = c.session.player
    return { alive: !!p?.alive, angle: p?.angle ?? 0, id: p?.id ?? null, tick: c.session.world.tick, online: !!c.net }
  })
}

/** Bots on the server play for real and can eat a test player: respawn until the check passes. */
async function seenBy(viewer: Page, subject: Page, name: string) {
  await expect(async () => {
    const respawn = subject.getByTestId('respawn')
    if (await respawn.isVisible()) await respawn.click()
    await expect(viewer.getByTestId('leaderboard')).toContainText(name, { timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

test('quick play: join the server arena, steer, see live ranking', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  await page.goto('/')
  await expect(page.getByTestId('play-quick')).toBeEnabled()
  await page.getByTestId('name-input').fill('Netrunner')
  await page.getByTestId('play-quick').click()
  await expect(page.getByTestId('hud')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('net-info')).toContainText('ms')
  await expect(page.getByTestId('leaderboard')).toContainText(/\w+/)
  let p = await me(page)
  expect(p.online).toBe(true)
  // keep the serpent safe from bots during the check: aim at the centre and verify the server turns us
  const box = (await page.getByTestId('game-canvas').boundingBox())!
  await page.mouse.move(box.width / 2, box.height / 2 + 250)
  await expect.poll(async () => {
    const q = await me(page)
    return q.alive ? Math.abs(q.angle - Math.PI / 2) : 0
  }, { timeout: 8_000 }).toBeLessThan(0.3)
  const t0 = (await me(page)).tick
  await page.waitForTimeout(1000)
  p = await me(page)
  expect(p.tick - t0).toBeGreaterThan(12) // server ticks keep streaming (20 Hz)
})

test('private arena: create, share the code, a friend joins, leaving removes you', async ({ browser, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  const a = await browser.newPage()
  const b = await browser.newPage()
  try {
    await a.goto('/')
    await a.getByTestId('name-input').fill('Alpha')
    await expect(a.getByTestId('create-arena')).toBeEnabled()
    await a.getByTestId('create-arena').click()
    await expect(a.getByTestId('hud')).toBeVisible({ timeout: 20_000 })
    const code = (await a.getByTestId('arena-code-live').textContent())!.trim()
    expect(code).toMatch(/^[A-Z2-9]{6}$/)

    // the invite link pre-fills the code
    await b.goto(`/?arena=${code}`)
    await expect(b.getByTestId('arena-code')).toHaveValue(code)
    await b.getByTestId('name-input').fill('Bravo')
    await b.getByTestId('join-arena').click()
    await expect(b.getByTestId('hud')).toBeVisible({ timeout: 20_000 })
    await expect(b.getByTestId('arena-code-live')).toHaveText(code)

    // 8 bots + 2 humans: both players appear on each other's live leaderboard
    await seenBy(a, b, 'Bravo')
    await seenBy(b, a, 'Alpha')

    // leaving the arena removes the serpent for everybody
    await a.evaluate(() => (window as any).__neurosnake.toMenu())
    await expect(a.getByTestId('menu')).toBeVisible()
    await expect(b.getByTestId('leaderboard')).not.toContainText('Alpha', { timeout: 10_000 })
  } finally {
    await a.close()
    await b.close()
  }
})

test('wrong arena code shows a clear error', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  await page.goto('/')
  await page.getByTestId('arena-code').fill('ZZZZZZ')
  await page.getByTestId('join-arena').click()
  await expect(page.getByTestId('net-error')).toContainText('does not exist', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Back to menu' }).click()
  await expect(page.getByTestId('menu')).toBeVisible()
})

test('server offline: online buttons are disabled, solo still works', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort())
  await page.goto('/')
  await expect(page.getByTestId('play-quick')).toBeDisabled()
  await expect(page.getByTestId('play-quick')).toContainText('Server offline')
  await expect(page.getByTestId('create-arena')).toBeDisabled()
  await page.getByTestId('play-solo').click()
  await expect(page.getByTestId('hud')).toBeVisible()
})
