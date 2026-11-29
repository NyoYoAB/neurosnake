import { expect, test, type Page } from '@playwright/test'

type Probe = {
  alive: boolean
  mass: number
  angle: number
  x: number
  y: number
  fps: number
  bots: number
  food: number
  tick: number
}

// GPU-less CI runners render WebGL on the CPU: start at low quality there.
test.beforeEach(async ({ page }) => {
  if (process.env.CI) {
    await page.addInitScript(() => localStorage.setItem('ns.settings', JSON.stringify({ quality: 0, music: false })))
  }
})

/** Starts Solo Survival with a long shield from the very first tick, for scripted checks that a stray bot, pillar or
 *  lava pool must not cut short (on a loaded machine running at a dozen FPS, a bot can eat a fresh hatchling at once). */
async function startSolo(page: Page): Promise<void> {
  // shield the hatchling synchronously as it spawns, before the first tick
  await page.waitForFunction(() => !!(window as any).__neurosnake) // eslint-disable-line @typescript-eslint/no-explicit-any
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    if (c.__shieldWrapped) return
    c.__shieldWrapped = true
    const start = c.startSolo.bind(c)
    c.startSolo = (...args: unknown[]) => {
      start(...args)
      c.session.player.shieldTicks = 100000
    }
  })
  await page.getByTestId('play-solo').click()
  await expect(page.getByTestId('hud')).toBeVisible()
}

async function probe(page: Page): Promise<Probe> {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    const p = c.session.player
    return {
      alive: !!p?.alive,
      mass: p?.mass ?? 0,
      angle: p?.angle ?? 0,
      x: p?.trail[0].x ?? 0,
      y: p?.trail[0].y ?? 0,
      fps: Math.round(c.fps),
      bots: c.session.world.snakes.filter((s: { alive: boolean; isBot: boolean }) => s.alive && s.isBot).length,
      food: c.session.world.food.size,
      tick: c.session.world.tick,
    }
  })
}

test('menu renders with a live arena behind it', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('menu')).toBeVisible()
  await expect(page.getByTestId('game-canvas')).toBeVisible()
  const t0 = await page.evaluate(() => (window as any).__neurosnake.session.world.tick)
  await page.waitForTimeout(500)
  const t1 = await page.evaluate(() => (window as any).__neurosnake.session.world.tick)
  expect(t1).toBeGreaterThan(t0) // simulation is running in attract mode
})

test('solo: steer, boost, grow, die, respawn', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop control flow')
  await page.goto('/')
  await page.getByTestId('name-input').fill('E2E Viper')
  await page.getByTestId('play-solo').click()
  await expect(page.getByTestId('hud')).toBeVisible()
  await expect(page.getByTestId('leaderboard')).toContainText(/E2E Viper|You#\d+/)

  // keep the player alive while we test controls
  await page.evaluate(() => ((window as any).__neurosnake.session.player.shieldTicks = 100000))

  // mouse steering: aim straight down (+y) and the heading converges to +PI/2
  const box = (await page.getByTestId('game-canvas').boundingBox())!
  await page.mouse.move(box.width / 2, box.height / 2 + 250)
  await page.waitForTimeout(1500)
  let p = await probe(page)
  expect(Math.abs(p.angle - Math.PI / 2)).toBeLessThan(0.25)

  // keyboard steering overrides the mouse
  const before = p.angle
  await page.keyboard.down('KeyD')
  await page.waitForTimeout(300)
  await page.keyboard.up('KeyD')
  p = await probe(page)
  expect(p.angle).not.toBeCloseTo(before, 1)

  // boost: grant mass, hold Space, mass drains (food eaten on the way is counted back out)
  await page.evaluate(() => {
    const s = (window as any).__neurosnake.session.player
    s.mass = 150
    s.stats.foodEaten = 0
  })
  await page.keyboard.down('Space')
  await expect.poll(() => page.evaluate(() => (window as any).__neurosnake.session.player.boosting)).toBe(true)
  await expect
    .poll(() => page.evaluate(() => {
      const s = (window as any).__neurosnake.session.player
      return s.mass - s.stats.foodEaten
    }))
    .toBeLessThan(147)
  await page.keyboard.up('Space')
  p = await probe(page)

  // eating grows the snake: drop food right in front of the head
  const m0 = p.mass
  await page.evaluate(() => {
    const c = (window as any).__neurosnake
    const s = c.session.player
    const h = s.trail[0]
    for (let i = 1; i <= 6; i++) c.session.world.spawnFood(h.x + Math.cos(s.angle) * i * 12, h.y + Math.sin(s.angle) * i * 12, 3)
  })
  await page.waitForTimeout(600)
  p = await probe(page)
  expect(p.mass).toBeGreaterThan(m0 + 10)
  await expect(page.getByTestId('hud-mass')).not.toHaveText('0')

  // evolution: crossing a threshold updates the HUD stage
  await page.evaluate(() => ((window as any).__neurosnake.session.player.mass = 240))
  await expect(page.getByTestId('stage-name')).toHaveText('Predator')

  // die by steering into the wall
  await page.evaluate(() => {
    const c = (window as any).__neurosnake
    const s = c.session.player
    s.shieldTicks = 0
    c.session.world.killSnake(s, null, 'wall')
  })
  await expect(page.getByTestId('death-screen')).toBeVisible()
  await expect(page.getByTestId('death-screen')).toContainText('edge of the arena')
  await expect(page.getByTestId('death-mass')).toHaveText(/\d+/)

  // spectate then instant respawn with Enter
  await page.getByTestId('spectate-btn').click()
  await expect(page.getByTestId('spectate')).toBeVisible()
  await page.getByRole('button', { name: 'Respawn' }).click()
  await expect(page.getByTestId('hud')).toBeVisible()
  p = await probe(page)
  expect(p.alive).toBe(true)
  expect(p.mass).toBeLessThan(20)
})

test('real unscripted play: simulation keeps real time with 20 bots', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'desktop perf')
  await page.goto('/')
  await page.getByTestId('play-solo').click()
  await expect(page.getByTestId('hud')).toBeVisible()
  const box = (await page.getByTestId('game-canvas').boundingBox())!
  const start = await probe(page)
  const t0 = Date.now()
  // wander in a slow circle for 6 seconds with no assistance
  for (let i = 0; i < 30; i++) {
    const a = i * 0.25
    await page.mouse.move(box.width / 2 + Math.cos(a) * 200, box.height / 2 + Math.sin(a) * 200)
    await page.waitForTimeout(200)
  }
  const p = await probe(page)
  const tickRate = ((p.tick - start.tick) * 1000) / (Date.now() - t0)
  console.log(`[perf] sim tick rate ${tickRate.toFixed(1)} Hz, render ${p.fps} FPS`)
  expect(tickRate).toBeGreaterThan(18) // fixed 20 Hz step keeps up with the wall clock
  if (process.env.E2E_GPU) expect(p.fps).toBeGreaterThan(45)
  expect(p.bots).toBeGreaterThanOrEqual(12)
  expect(p.food).toBeGreaterThan(1000)
  // either still alive, or dead and shown the results screen: both are valid outcomes
  if (!p.alive) await expect(page.getByTestId('death-screen')).toBeVisible()
})

test('mobile: touch stick steers and boost button works', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch only')
  await page.goto('/')
  await startSolo(page)
  const canvas = page.getByTestId('game-canvas')
  const box = (await canvas.boundingBox())!
  // drag a virtual stick to the left (angle ~ PI)
  await canvas.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 120, clientY: box.height - 160, isPrimary: true })
  await canvas.dispatchEvent('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 40, clientY: box.height - 160, isPrimary: true })
  // poll rather than sleep: under parallel load a fixed wait can sample mid-turn
  await expect.poll(async () => Math.abs(Math.abs((await probe(page)).angle) - Math.PI), { timeout: 8_000 }).toBeLessThan(0.2)
  await expect(page.getByRole('button', { name: 'Boost', exact: true })).toBeVisible()
  await page.evaluate(() => ((window as any).__neurosnake.session.player.mass = 120))
  await page.getByRole('button', { name: 'Boost', exact: true }).dispatchEvent('pointerdown', { pointerType: 'touch' })
  await page.waitForTimeout(400)
  expect(await page.evaluate(() => (window as any).__neurosnake.session.player.boosting)).toBe(true)
})

test('classes: pick Titan, unleash the ability, see the cooldown', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('class-titan').click()
  await expect(page.getByTestId('class-titan')).toHaveAttribute('aria-checked', 'true')
  await startSolo(page)
  const btn = page.getByTestId('ability-btn')
  await expect(btn).toContainText('Titan')
  await expect(btn).toHaveClass(/ready/)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = await page.evaluate(() => (window as any).__neurosnake.session.player.cls)
  expect(cls).toBe(2)
  await btn.dispatchEvent('pointerdown')
  await expect
    .poll(() => page.evaluate(() => (window as any).__neurosnake.session.player?.abilityCd ?? 0)) // eslint-disable-line @typescript-eslint/no-explicit-any
    .toBeGreaterThan(0)
  await expect(btn).not.toHaveClass(/ready/)
  await expect(btn).toContainText(/\d+s/)
  // the choice is remembered for the next session
  await page.reload()
  await expect(page.getByTestId('class-titan')).toHaveAttribute('aria-checked', 'true')
})

test('evolution choice and Predator Instinct', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard flow; touch is covered by the buttons being tappable')
  await page.goto('/')
  await page.getByTestId('play-solo').click()
  await expect(page.getByTestId('hud')).toBeVisible()
  // grow past the Hunter threshold
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (window as any).__neurosnake.session.player
    p.shieldTicks = 100000 // a bot must not end the run mid-check
    p.mass = 61
  })
  const offer = page.getByTestId('evo-offer')
  await expect(offer).toBeVisible()
  await expect(offer.locator('.evo-card')).toHaveCount(3)
  const firstName = await offer.locator('.evo-card b').first().textContent()
  await page.keyboard.press('Digit1')
  await expect(offer).toBeHidden()
  await expect(page.getByTestId('evo-owned')).toContainText(firstName!)
  await expect
    .poll(() => page.evaluate(() => (window as any).__neurosnake.session.player.ups.reduce((a: number, b: number) => a + b, 0))) // eslint-disable-line @typescript-eslint/no-explicit-any
    .toBe(1)

  const instinct = page.getByTestId('instinct-btn')
  await expect(instinct).toHaveClass(/ready/)
  await page.keyboard.press('KeyR')
  await expect(instinct).toHaveClass(/active/)
  await expect(instinct).not.toHaveClass(/active/, { timeout: 6000 })
  await expect(instinct).toContainText(/\d+s/)
})

test('energy storm warning and a mutation unleashed with F', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard flow')
  await page.goto('/')
  await page.getByTestId('class-titan').click()
  await startSolo(page)
  // a storm forms right on top of us
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    const h = c.session.player.trail[0]
    const st = c.session.world.spawnStorm(h.x, h.y, 2000)
    st.vx = st.vy = 0
  })
  await expect(page.getByTestId('feed')).toContainText('energy storm')
  await expect(page.getByTestId('storm-warn')).toBeVisible({ timeout: 8000 })

  // hold Energy Burst, then unleash it
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (window as any).__neurosnake.session.player
    p.mutHold = 600
    p.mut = 2
  })
  const btn = page.getByTestId('mutation-btn')
  await expect(btn).toContainText('Energy Burst')
  await page.keyboard.press('KeyF')
  await expect(btn).toBeHidden()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect(await page.evaluate(() => (window as any).__neurosnake.session.player.mut)).toBe(-1)
})

test('biome terrain: a portal jump, the region toast and a lava death', async ({ page, isMobile }) => {
  test.skip(isMobile, 'scripted placement')
  await page.goto('/')
  await startSolo(page)
  // head straight into the inner gate east of the core; it links to the far west (Volcanic Rift)
  const box = page.viewportSize()!
  await page.mouse.move(box.width - 20, box.height / 2)
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    // record every toast: bot kill messages can push it out of the 5-line feed under load
    const seen: string[] = ((window as any).__toasts = [])
    const push = c.pushFeed.bind(c)
    c.pushFeed = (text: string) => (seen.push(text), push(text))
    const s = c.session
    const me = s.player
    // record our portal jumps as they happen
    const warps: { x0: number; x1: number }[] = ((window as any).__warps = [])
    const step = s.world.step.bind(s.world)
    s.world.step = () => {
      step()
      for (const e of s.world.events) if (e.type === 'warp' && e.id === me.id) warps.push(e)
    }
    // we are now in the core (whatever biome we spawned in): the region hint is skipped when hopping straight
    // back to the previous region, and the HUD samples biomes too coarsely to be sure to see our short stay here
    c.lastBiome = 0
    c.prevBiome = -1
    const gate = s.world.terrain.portals[0]
    const x = gate.x - gate.r - 6
    me.trail = Array.from({ length: 30 }, (_, i) => ({ x: x - i * 4, y: gate.y }))
    me.trailLen = 116
    me.prevX = x
    me.prevY = gate.y
    me.angle = me.targetAngle = 0
    me.shieldTicks = 100000
  })
  await expect.poll(() => page.evaluate(() => (window as any).__warps.length)).toBeGreaterThan(0) // eslint-disable-line @typescript-eslint/no-explicit-any
  const warp = await page.evaluate(() => (window as any).__warps[0]) // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(warp.x0).toBeGreaterThan(400) // in through the east gate...
  expect(warp.x1).toBeLessThan(-2000) // ...out on the far west side
  await expect.poll(() => page.evaluate(() => (window as any).__toasts.join('|'))).toContain('Volcanic Rift') // eslint-disable-line @typescript-eslint/no-explicit-any
  await expect(page.getByTestId('hud')).toHaveAttribute('data-biome', 'Volcanic Rift')

  // a hatchling that wanders into lava does not come back
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).__neurosnake.session
    const me = s.player
    const l = s.world.terrain.lava[0]
    me.trail = Array.from({ length: 30 }, (_, i) => ({ x: l.x - i * 4, y: l.y }))
    me.prevX = l.x
    me.prevY = l.y
    me.mass = 12
    me.shieldTicks = 0
  })
  await expect(page.getByText('BURNED')).toBeVisible()
  await expect(page.getByText('You were consumed by lava')).toBeVisible()
})

test('the Apex: warning, health bar, a safe bite on its tail, then it leaves', async ({ page, isMobile }) => {
  test.skip(isMobile, 'scripted placement')
  await page.goto('/')
  await startSolo(page)
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (window as any).__neurosnake
    const seen: string[] = ((window as any).__toasts = []) // eslint-disable-line @typescript-eslint/no-explicit-any
    const push = c.pushFeed.bind(c)
    c.pushFeed = (text: string) => (seen.push(text), push(text))
    c.session.player.shieldTicks = 100000
    c.session.world.nextApexTick = c.session.world.tick + 6 * 20 + 20
  })
  await expect.poll(() => page.evaluate(() => (window as any).__toasts.join('|'))).toContain('is coming') // eslint-disable-line @typescript-eslint/no-explicit-any
  const bar = page.getByTestId('apex-bar')
  await expect(bar).toBeVisible({ timeout: 10000 })
  await expect(bar).toContainText('Abyssal Wyrm')

  // put our head on its golden tail: a bite, not a death
  const before = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).__neurosnake.session
    const a = s.world.apex
    const me = s.player
    me.shieldTicks = 0
    const p = a.trail[a.trail.length - 4], q = a.trail[a.trail.length - 5]
    const ang = Math.atan2(p.y - q.y, p.x - q.x) + Math.PI / 2
    me.trail = Array.from({ length: 30 }, (_, i) => ({ x: p.x - Math.cos(ang) * i * 4, y: p.y - Math.sin(ang) * i * 4 }))
    me.prevX = p.x
    me.prevY = p.y
    me.angle = me.targetAngle = ang
    // Observe the precise tick of our bite. Remaining in the Apex's body after
    // that tick can legitimately kill the player; that is not an unsafe bite.
    const step = s.world.step.bind(s.world)
    s.world.step = () => {
      step()
      if (s.world.events.some((e: { type: string; id?: number }) => e.type === 'bite' && e.id === me.id)) {
        ;(window as any).__apexBite = { alive: me.alive, mass: a.mass }
      }
    }
    return a.mass
  })
  await expect.poll(() => page.evaluate(() => (window as any).__apexBite?.alive)).toBe(true) // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(await page.evaluate(() => (window as any).__apexBite.mass)).toBeLessThan(before) // eslint-disable-line @typescript-eslint/no-explicit-any

  // time is up: it returns to the deep
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = (window as any).__neurosnake.session.world
    w.apexUntil = w.tick
  })
  await expect(bar).toBeHidden()
  await expect.poll(() => page.evaluate(() => (window as any).__toasts.join('|'))).toContain('returns to the deep') // eslint-disable-line @typescript-eslint/no-explicit-any
})

test('cosmetics: unlockable skins stay locked until earned, and earned ones can be worn offline', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop flow')
  await page.goto('/')
  const locked = page.getByTestId('skin-12')
  await expect(locked).toHaveAttribute('data-locked', 'true')
  await expect(page.getByTestId('skin-0')).toHaveAttribute('aria-checked', 'true')
  // looking at a locked skin shows what earns it, without wearing it
  await locked.click()
  await expect(page.getByTestId('skin-name')).toContainText('Wyrmscale')
  await expect(page.getByTestId('skin-name')).toContainText('Reach level 10')
  await expect(locked).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByTestId('skin-0')).toHaveAttribute('aria-checked', 'true')

  // skins the server confirmed earlier are remembered for offline play
  await page.evaluate(() => localStorage.setItem('ns.skins', JSON.stringify([12])))
  await page.reload()
  await expect(page.getByTestId('skin-12')).toHaveAttribute('data-locked', 'false')
  await page.getByTestId('skin-12').click()
  await expect(page.getByTestId('skin-12')).toHaveAttribute('aria-checked', 'true')
  await startSolo(page)
  expect(await page.evaluate(() => (window as any).__neurosnake.session.player.skin)).toBe(12) // eslint-disable-line @typescript-eslint/no-explicit-any
})
