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
  // snapshots arrive as binary frames; control messages (welcome, pong) stay JSON text
  const frames = { binary: 0, text: 0 }
  page.on('websocket', (ws) => ws.on('framereceived', (fr) => (typeof fr.payload === 'string' ? frames.text++ : frames.binary++)))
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
  await page.waitForTimeout(2000)
  p = await me(page)
  // server ticks keep streaming (20 Hz). Not a benchmark: a loaded test machine delivers fewer per wall-clock
  // second, while the server's own step costs about 3 ms of its 50 ms budget
  expect(p.tick - t0).toBeGreaterThan(10)
  expect(frames.binary).toBeGreaterThan(20)
  expect(frames.text).toBeGreaterThan(0)
})

test('prediction: your own serpent turns before the server confirms it', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('play-quick')).toBeEnabled({ timeout: 30_000 })
  await page.getByTestId('name-input').fill('Lookahead')
  await expect(async () => {
    const respawn = page.getByTestId('respawn')
    if (await respawn.isVisible()) await respawn.click()
    else if (await page.getByTestId('play-quick').isVisible()) await page.getByTestId('play-quick').click()
    await expect(page.getByTestId('hud')).toBeVisible({ timeout: 20_000 })

    const box = (await page.getByTestId('game-canvas').boundingBox())!
    // settle heading down (toward the centre of the screen's lower half), then flip to up
    await page.mouse.move(box.width / 2, box.height / 2 + 250)
    await expect.poll(async () => {
      const q = await me(page)
      return q.alive ? Math.abs(q.angle - Math.PI / 2) : 0
    }, { timeout: 8_000 }).toBeLessThan(0.3)
    const watch = page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c = (window as any).__neurosnake
      const t0 = performance.now()
      const up = (a: number) => Math.abs(Math.atan2(Math.sin(a + Math.PI / 2), Math.cos(a + Math.PI / 2))) < 0.6
      return new Promise<{ shown: number; server: number; drawn: number; lead: number }>((resolve, reject) => {
        let shown = -1, drawn = 0, lead = 0
        const frame = () => {
          const net = c.net
          const p = net?.player
          if (!p?.alive) return reject(new Error('died'))
          const d = net.display
          if (d) {
            drawn++
            lead = Math.max(lead, Math.hypot(d.trail[0].x - p.trail[0].x, d.trail[0].y - p.trail[0].y))
            if (shown < 0 && up(d.angle)) shown = performance.now() - t0
          }
          if (up(p.angle)) return resolve({ shown, server: performance.now() - t0, drawn, lead })
          if (performance.now() - t0 > 8000) return reject(new Error('never turned'))
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      })
    })
    await page.mouse.move(box.width / 2, box.height / 2 - 250)
    const r = await watch
    // the drawn serpent turned first; the server's copy followed a buffer and a round trip later
    expect(r.drawn).toBeGreaterThan(0)
    expect(r.shown).toBeGreaterThanOrEqual(0)
    expect(r.shown).toBeLessThan(r.server)
    // ahead, but by a fraction of a second of movement, not a runaway guess
    expect(r.lead).toBeGreaterThan(0)
    expect(r.lead).toBeLessThan(400)
  }).toPass({ timeout: 90_000 })
  await page.waitForTimeout(1500)
  expect((await me(page)).online).toBe(true)
})

test('private arena: create, share the code, a friend joins, leaving removes you', async ({ browser, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  const a = await browser.newPage()
  const b = await browser.newPage()
  try {
    await a.goto('/')
    await a.getByTestId('name-input').fill('Alpha')
    // first paint waits for the WebGL client; on a 2-CPU CI runner with software rendering that can take a while
    await expect(a.getByTestId('create-arena')).toBeEnabled({ timeout: 20_000 })
    await a.getByTestId('create-arena').click()
    await expect(a.getByTestId('hud')).toBeVisible({ timeout: 20_000 })
    const code = (await a.getByTestId('arena-code-live').textContent())!.trim()
    expect(code).toMatch(/^[A-Z2-9]{6}$/)

    // the invite link pre-fills the code
    await b.goto(`/?arena=${code}`)
    await expect(b.getByTestId('arena-code')).toHaveValue(code, { timeout: 20_000 })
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

test('accounts: create one from the guest, sign out, sign back in on a fresh device', async ({ page, browser, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  const username = 'e2e' + Math.random().toString(36).slice(2, 10)
  const password = 'a-long-test-passphrase'
  await page.goto('/')
  await expect(page.getByTestId('play-quick')).toBeEnabled({ timeout: 20_000 })
  const btn = page.getByTestId('account-btn')
  await expect(btn).toHaveText('Sign in')
  await btn.click()
  await page.getByTestId('tab-create').click()
  await page.getByTestId('account-username').fill(username)
  await page.getByTestId('account-password').fill('short')
  await page.getByTestId('account-submit').click()
  // the browser's own validation stops a too-short password before it is sent
  await expect(page.getByTestId('account-name')).toBeHidden()
  await page.getByTestId('account-password').fill(password)
  await page.getByTestId('account-submit').click()
  await expect(page.getByTestId('account-name')).toHaveText(username)
  await expect(page.getByTestId('account-name')).toHaveText(username)
  await page.getByTestId('sign-out').click()
  await expect(page.getByTestId('account-username')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('account')).toBeHidden()
  await expect(btn).toHaveText('Sign in')

  // a fresh device (no stored session): wrong password first, then the right one
  const ctx = await browser.newContext()
  const other = await ctx.newPage()
  await other.goto('/')
  await expect(other.getByTestId('play-quick')).toBeEnabled({ timeout: 20_000 })
  await other.getByTestId('account-btn').click()
  await other.getByTestId('account-username').fill(username)
  await other.getByTestId('account-password').fill('not-the-password')
  await other.getByTestId('account-submit').click()
  await expect(other.getByTestId('account-error')).toContainText('Wrong username or password')
  await other.getByTestId('account-password').fill(password)
  await other.getByTestId('account-submit').click()
  await expect(other.getByTestId('account-name')).toHaveText(username)
  await other.mouse.click(5, 5)
  await expect(other.getByTestId('account-btn')).toHaveText(`@${username}`)
  // the session survives a reload and is confirmed by the server
  await other.reload()
  await expect(other.getByTestId('account-btn')).toHaveText(`@${username}`, { timeout: 20_000 })
  await ctx.close()
})

test('progression: an online life earns server XP, shown on death and in the match history', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('play-quick')).toBeEnabled({ timeout: 20_000 })
  await page.getByTestId('name-input').fill('Climber')
  await page.getByTestId('play-quick').click()
  await expect(page.getByTestId('hud')).toBeVisible({ timeout: 20_000 })
  // swim straight out to the arena wall (anything that eats us on the way ends the life just as well)
  const box = (await page.getByTestId('game-canvas').boundingBox())!
  await expect(async () => {
    if (await page.getByTestId('death-screen').isVisible()) return
    const head = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const p = (window as any).__neurosnake.session.player
      return p?.alive ? p.trail[0] : null
    })
    if (head) {
      const d = Math.hypot(head.x, head.y) || 1
      await page.mouse.move(box.width / 2 + (head.x / d) * 300, box.height / 2 + (head.y / d) * 300)
    }
    await expect(page.getByTestId('death-screen')).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 90_000 })
  await expect(page.getByTestId('death-xp')).toHaveText(/^\+\d+ XP$/)
  const gained = Number((await page.getByTestId('death-xp').textContent())!.replace(/\D/g, ''))
  // how rewards render: whether this short life earned one depends on the day's missions, so feed the
  // client's award handler a sample (the server side is covered by test_awards_reach_the_player_over_the_socket)
  await page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__neurosnake.net.onAward({
      missions: [{ title: 'Play 3 online lives', reward: 40 }],
      achievements: [{ key: 'first_blood', name: 'First Blood' }],
      level: 2,
      levelUp: true,
    }),
  )
  await expect(page.getByTestId('awards')).toContainText('First Blood')
  await expect(page.getByTestId('awards')).toContainText('Play 3 online lives')
  await expect(page.getByTestId('awards')).toContainText('Level 2')
  await page.getByTestId('to-menu').click()
  // the menu loads the server's record: level chip, then the history with this life on top
  await expect(page.getByTestId('level-chip')).toContainText('Lv 1')
  await page.getByTestId('level-chip').click()
  await expect(page.getByTestId('history-level')).toContainText('1')
  const row = page.getByTestId('history-table').locator('tbody tr').first()
  await expect(row).toContainText(`+${gained}`)
  await expect(row).toContainText('Quick')
  // today's missions and the achievement list, as the server reports them
  await expect(page.getByTestId('chip-missions')).toHaveText(/^[0-3]\/3$/)
  await page.getByTestId('tab-missions').click()
  await expect(page.getByTestId('mission')).toHaveCount(3)
  await expect(page.getByTestId('missions')).toContainText('midnight UTC')
  await page.getByTestId('tab-achievements').click()
  await expect(page.getByTestId('achievement')).toHaveCount(13)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('history')).toBeHidden()
  // the season board names the season and shows this player's own place
  await expect(page.getByTestId('season-name')).toContainText(/^Season [0-9]+/)
  await expect(page.getByTestId('board-you')).toContainText(/#[0-9]+/)
  await page.getByTestId('board-all').click()
  await expect(page.getByTestId('board-all')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('board-list')).toBeVisible()
})

test('friends: add by username, accept, see them playing and join their arena', async ({ browser, isMobile }) => {
  test.skip(!!isMobile, 'desktop flow')
  // two browsers on a GPU-less CI runner: every menu renders a live arena, so keep only one page busy at a time
  test.setTimeout(180_000)
  const tag = Math.random().toString(36).slice(2, 8)
  const users = { a: `fa${tag}`, b: `fb${tag}` }
  const ctxA = await browser.newContext()
  const ctxB = await browser.newContext()
  const a = await ctxA.newPage()
  const b = await ctxB.newPage()
  // the account and session live in the context's storage, so a parked page loses nothing
  const park = (page: typeof a) => page.goto('about:blank')
  const createAccount = async (page: typeof a, user: string) => {
    await page.goto('/')
    await expect(page.getByTestId('play-quick')).toBeEnabled({ timeout: 30_000 })
    await page.getByTestId('account-btn').click()
    await page.getByTestId('tab-create').click()
    await page.getByTestId('account-username').fill(user)
    await page.getByTestId('account-password').fill('friendly-passphrase')
    await page.getByTestId('account-submit').click()
    await expect(page.getByTestId('account-name')).toHaveText(user, { timeout: 20_000 })
    await page.keyboard.press('Escape')
  }
  try {
    await createAccount(b, users.b)
    await park(b)

    // A asks B
    await createAccount(a, users.a)
    await a.getByTestId('friends-btn').click()
    await a.getByTestId('friend-name').fill(users.b)
    await a.getByTestId('friend-add').click()
    await expect(a.getByTestId('friend-msg')).toContainText(`Request sent to ${users.b}`, { timeout: 20_000 })
    await expect(a.getByTestId('friend-outgoing')).toContainText(users.b, { timeout: 20_000 })
    await park(a)

    // B sees the request on the menu badge and accepts
    await b.goto('/')
    await expect(b.getByTestId('friends-btn')).toContainText('1', { timeout: 30_000 })
    await b.getByTestId('friends-btn').click()
    await b.getByTestId(`accept-${users.a}`).click()
    await expect(b.getByTestId(`friend-${users.a}`)).toBeVisible({ timeout: 15_000 })
    await b.keyboard.press('Escape')

    // B plays; A sees it and follows into the same arena
    await b.getByTestId('play-quick').click()
    await expect(b.getByTestId('hud')).toBeVisible({ timeout: 30_000 })
    const room = await b.evaluate(() => (window as any).__neurosnake.net.room) // eslint-disable-line @typescript-eslint/no-explicit-any
    await a.goto('/')
    await expect(a.getByTestId('play-quick')).toBeEnabled({ timeout: 30_000 })
    await a.getByTestId('friends-btn').click()
    await expect(a.getByTestId(`friend-${users.b}`)).toContainText('In Quick Play', { timeout: 30_000 })
    await a.getByTestId(`join-${users.b}`).click()
    await expect(a.getByTestId('hud')).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => a.evaluate(() => (window as any).__neurosnake.net?.room), { timeout: 15_000 }).toBe(room) // eslint-disable-line @typescript-eslint/no-explicit-any
  } finally {
    await ctxA.close()
    await ctxB.close()
  }
})
