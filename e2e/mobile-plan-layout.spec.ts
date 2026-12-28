import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=mobile-layout')
  await expect(page.locator('.mobile-run-bar')).toBeVisible()
})

test('mobile layout stacks the run strip, plan pane, splitter, and calendar', async ({
  page,
}) => {
  const runBar = await page.locator('.mobile-run-bar').boundingBox()
  const sidebar = await page.locator('.task-sidebar').boundingBox()
  const split = await page.locator('.mobile-split').boundingBox()
  const main = await page.locator('.main-panel').boundingBox()
  expect(runBar).not.toBeNull()
  expect(sidebar).not.toBeNull()
  expect(split).not.toBeNull()
  expect(main).not.toBeNull()
  if (!runBar || !sidebar || !split || !main) return

  expect(runBar.y).toBeLessThan(sidebar.y)
  expect(sidebar.y + sidebar.height).toBeCloseTo(split.y, 0)
  expect(split.y + split.height).toBeCloseTo(main.y, 0)

  const metrics = await page.evaluate(() => {
    const lane = document.querySelector('.block-groups')
    const group = document.querySelector('[data-group-id="e2e-mobile-running"]')
    const list = document.querySelector(
      '[data-group-id="e2e-mobile-running"] .task-list',
    )
    if (!lane || !group || !list) return null
    return {
      laneClientHeight: lane.clientHeight,
      laneScrollHeight: lane.scrollHeight,
      groupHeight: group.getBoundingClientRect().height,
      listOverflowY: getComputedStyle(list).overflowY,
      listClientHeight: list.clientHeight,
      listScrollHeight: list.scrollHeight,
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return

  // A tall plan is capped inside the visible plan lane, with its own blocks
  // scrolling internally; the lane still scrolls to reveal additional plans.
  expect(metrics.groupHeight).toBeLessThan(metrics.laneClientHeight)
  const planLaneClearance = metrics.laneClientHeight - metrics.groupHeight
  expect(planLaneClearance).toBeGreaterThan(20)
  expect(planLaneClearance).toBeLessThan(31)
  expect(metrics.listScrollHeight).toBeGreaterThan(metrics.listClientHeight)
  expect(metrics.listOverflowY).toBe('auto')
  expect(metrics.laneScrollHeight).toBeGreaterThan(metrics.laneClientHeight)
})

test('running block list centers the current block', async ({ page }) => {
  await page.goto('/?e2e=mobile-layout-deep-run')
  await expect(page.locator('.mobile-run-bar')).toBeVisible()
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const list = document.querySelector(
          '[data-group-id="e2e-mobile-running"] .task-list',
        )
        const current = document.querySelector(
          '[data-group-id="e2e-mobile-running"] .task-card-current',
        )
        if (!list || !current) return Number.POSITIVE_INFINITY
        const listRect = list.getBoundingClientRect()
        const currentRect = current.getBoundingClientRect()
        return Math.abs(
          currentRect.top +
            currentRect.height / 2 -
            (listRect.top + listRect.height / 2),
        )
      }),
    )
    .toBeLessThan(16)
})

test('very short running plans clip timing rows inside the plan card', async ({
  page,
}) => {
  const group = page.locator(
    '.block-group[data-group-id="e2e-mobile-running"]',
  )
  const anchor = group.locator(':scope > .stack-anchor')
  const status = anchor.locator('.execution-end-row')
  const list = group.locator(':scope > .task-list')
  await expect(status).toBeVisible()

  await group.evaluate((el) => {
    el.style.maxHeight = '72px'
  })

  const geometry = await page.evaluate(() => {
    const anchor = document.querySelector(
      '.block-group[data-group-id="e2e-mobile-running"] > .stack-anchor',
    )
    const status = anchor?.querySelector('.execution-end-row')
    const group = anchor?.parentElement
    const list = group?.querySelector('.task-list')
    if (!anchor || !status || !group || !list) return null
    return {
      statusBottom: status.getBoundingClientRect().bottom,
      groupBottom: group.getBoundingClientRect().bottom,
      listTop: list.getBoundingClientRect().top,
      overflow: getComputedStyle(group).overflow,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  expect(geometry.overflow).toBe('clip')
  expect(geometry.statusBottom).toBeGreaterThan(geometry.groupBottom)
  expect(geometry.listTop).toBeGreaterThanOrEqual(geometry.statusBottom)
  await expect(list).toHaveCSS('min-height', '0px')
})

test('mobile calendar toolbar is compact with borderless date navigation', async ({
  page,
}) => {
  const toolbar = await page.locator('.calendar-toolbar').boundingBox()
  const arrows = page.locator(
    '.calendar-nav-btn:not(.calendar-today-btn)',
  )
  expect(toolbar).not.toBeNull()
  if (!toolbar) return
  expect(toolbar.height).toBeLessThan(36)
  await expect(arrows).toHaveCount(2)
  for (const arrow of await arrows.all()) {
    await expect(arrow).toHaveCSS('border-width', '0px')
  }
})

test('new-user help nudge is suppressed', async ({ page }) => {
  await expect(page.locator('.help-nudge')).toHaveCount(0)
})

test('calendar commit action shares the mobile add row', async ({ page }) => {
  const group = page.locator('[data-group-id="e2e-mobile-running"]')
  const row = group.locator('.task-new-row')
  const commit = row.locator('.task-new-commit')
  await expect(commit).toBeVisible()
  await expect(group.locator('.block-group-footer .task-new-commit')).toHaveCount(0)

  const geometry = await row.evaluate((el) => {
    const triggers = [...el.querySelectorAll('.task-new-trigger')].map((node) =>
      node.getBoundingClientRect(),
    )
    const commitRect = el.querySelector('.task-new-commit')?.getBoundingClientRect()
    if (triggers.length < 2 || !commitRect) return null
    const centerY = (rect: DOMRect) => rect.top + rect.height / 2
    return {
      triggerCenterYs: triggers.map(centerY),
      commitCenterY: centerY(commitRect),
      lastTriggerRight: triggers.at(-1)?.right ?? 0,
      commitLeft: commitRect.left,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  for (const centerY of geometry.triggerCenterYs) {
    expect(Math.abs(centerY - geometry.commitCenterY)).toBeLessThan(1)
  }
  expect(geometry.commitLeft).toBeGreaterThan(geometry.lastTriggerRight)
})

test('mobile calendar extends into the bottom safe area', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'safe-area inset emulation uses a Chromium DevTools protocol command',
  )

  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { bottom: 34 },
  })

  await expect
    .poll(() =>
      page.evaluate(() => {
        const probe = document.createElement('div')
        probe.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)'
        document.body.appendChild(probe)
        const inset = getComputedStyle(probe).paddingBottom
        probe.remove()
        return inset
      }),
    )
    .toBe('34px')

  const geometry = await page.evaluate(() => {
    const app = document.querySelector('.app')
    const main = document.querySelector('.main-panel')
    if (!app || !main) return null
    return {
      appPaddingBottom: getComputedStyle(app).paddingBottom,
      mainBottom: main.getBoundingClientRect().bottom,
      viewportHeight: window.innerHeight,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  expect(geometry.appPaddingBottom).toBe('0px')
  expect(geometry.mainBottom).toBeCloseTo(geometry.viewportHeight, 0)
})

test('compact run bar centers the current block over segmented plan progress', async ({
  page,
}) => {
  const blockProgress = page.getByRole('progressbar', {
    name: 'Current block progress',
  })
  const planProgress = page.getByRole('progressbar', {
    name: 'Whole plan progress',
  })
  await expect(blockProgress).toBeVisible()
  await expect(planProgress).toBeVisible()

  const blockNow = Number(await blockProgress.getAttribute('aria-valuenow'))
  expect(blockNow).toBeGreaterThan(35)
  expect(blockNow).toBeLessThan(75)
  await expect(planProgress).toHaveAttribute('aria-valuemax', '14')
  await expect(planProgress).toHaveAttribute('aria-valuenow', '1')

  const segments = page.locator('.mobile-run-bar .run-tray-seg')
  await expect(segments).toHaveCount(14)
  const surface = await page.locator('.mobile-run-bar').evaluate((bar) => {
    const style = getComputedStyle(bar)
    const liveDot = bar.querySelector('.mobile-run-bar-live-dot')
    if (!liveDot) throw new Error('Expected the mobile run light')
    return {
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      boxShadow: style.boxShadow,
      liveDotColor: getComputedStyle(liveDot).backgroundColor,
    }
  })
  expect(surface.backgroundColor).toBe('rgb(243, 243, 242)')
  expect(surface.backgroundImage).toBe('none')
  expect(surface.boxShadow).toContain('0px 3px 8px')
  expect(surface.boxShadow).toContain('rgba(255, 255, 255, 0.22)')
  expect(surface.liveDotColor).toBe('rgb(234, 88, 12)')

  const segmentColors = await segments.evaluateAll((nodes) =>
    nodes.slice(0, 4).map((node) =>
      getComputedStyle(node).getPropertyValue('--run-tray-segc').trim(),
    ),
  )
  expect(segmentColors).toEqual(['#d97706', '#2563eb', '#be185d', '#0f6e56'])

  const geometry = await page.evaluate(() => {
    const bar = document.querySelector('.mobile-run-bar')
    const plan = document.querySelector('.mobile-run-bar-plan-name')
    const title = document.querySelector('.mobile-run-bar-title')
    if (!bar || !plan || !title) return null
    const barRect = bar.getBoundingClientRect()
    const planRect = plan.getBoundingClientRect()
    const titleRect = title.getBoundingClientRect()
    return {
      barCenter: barRect.left + barRect.width / 2,
      titleCenter: titleRect.left + titleRect.width / 2,
      planLeft: planRect.left,
      barLeft: barRect.left,
      titleWeight: Number(getComputedStyle(title).fontWeight),
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  expect(Math.abs(geometry.titleCenter - geometry.barCenter)).toBeLessThan(2)
  expect(geometry.planLeft).toBeLessThan(geometry.barLeft + 32)
  expect(geometry.titleWeight).toBeGreaterThanOrEqual(700)
})

test('mobile plan lane fills its pane without a soft edge mask', async ({
  page,
}) => {
  const lane = page.locator('.block-groups')
  const geometry = await lane.evaluate((el) => {
    const sidebar = document.querySelector('.task-sidebar')
    if (!sidebar) return null
    const laneRect = el.getBoundingClientRect()
    const sidebarRect = sidebar.getBoundingClientRect()
    const style = getComputedStyle(el)
    return {
      laneTop: laneRect.top,
      laneBottom: laneRect.bottom,
      sidebarTop: sidebarRect.top,
      sidebarBottom: sidebarRect.bottom,
      mask: style.maskImage !== 'none' ? style.maskImage : style.webkitMaskImage,
    }
  })
  expect(geometry).not.toBeNull()
  if (!geometry) return
  expect(geometry.laneTop).toBeCloseTo(geometry.sidebarTop, 0)
  expect(geometry.laneBottom).toBeCloseTo(geometry.sidebarBottom, 0)
  expect(geometry.mask).toBe('none')

  await lane.evaluate((el) => {
    el.scrollTop = 150
  })
  const scrolledMask = await lane.evaluate((el) => {
    const style = getComputedStyle(el)
    return style.maskImage !== 'none' ? style.maskImage : style.webkitMaskImage
  })
  expect(scrolledMask).toBe('none')
})

test('splitter drag resizes the calendar share and press feedback does not move layout', async ({
  page,
}) => {
  const split = page.locator('.mobile-split')
  const sidebar = page.locator('.task-sidebar')
  const main = page.locator('.main-panel')
  await expect(split).toHaveAttribute('aria-valuemin', '10')
  await expect(split).toHaveAttribute('aria-valuemax', '85')
  const before = Number(await split.getAttribute('aria-valuenow'))
  const box = await split.boundingBox()
  const sidebarBefore = await sidebar.boundingBox()
  const mainBefore = await main.boundingBox()
  expect(box).not.toBeNull()
  expect(sidebarBefore).not.toBeNull()
  expect(mainBefore).not.toBeNull()
  if (!box || !sidebarBefore || !mainBefore) return

  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(page.locator('body')).toHaveClass(/is-split-dragging/)
  const pressed = await split.evaluate((el) => ({
    layoutHeight: el.offsetHeight,
    transform: getComputedStyle(el).transform,
  }))
  expect(pressed.layoutHeight).toBeCloseTo(box.height, 1)
  expect(pressed.transform).not.toBe('none')
  await page.mouse.move(x, y - 100, { steps: 6 })
  await page.mouse.up()

  await expect
    .poll(async () => Number(await split.getAttribute('aria-valuenow')))
    .toBeGreaterThan(before)
  await expect
    .poll(async () => (await main.boundingBox())?.height ?? 0)
    .toBeGreaterThan(mainBefore.height + 40)
  await expect
    .poll(
      async () => (await sidebar.boundingBox())?.height ?? sidebarBefore.height,
    )
    .toBeLessThan(sidebarBefore.height - 40)
})

test('tapping the compact bar opens the run sheet as a top overlay', async ({
  page,
}) => {
  await page.locator('.mobile-run-bar').click()
  const dock = page.locator('.mobile-run-sheet-dock')
  await expect(dock).toBeVisible()
  await expect(dock).toContainText('Launch block 1')

  await expect(dock.locator('.run-sheet-list')).toHaveCount(0)
  await expect(dock).toContainText('Launch block 2')
  await expect(dock).toContainText('Launch block 3')
  await expect(dock).toContainText('Launch block 4')
  await expect(dock).toContainText('Launch block 5')
  await expect(dock).toContainText('Launch block 6')
  await expect(dock).not.toContainText('Launch block 7')
  await expect(dock).not.toContainText('of 14 complete')
  const currentSummary = dock.locator('.run-sheet-summary-current')
  await expect(currentSummary.locator('.run-sheet-eyebrow')).toHaveCount(0)
  await expect(currentSummary.locator('.run-sheet-hero-meta')).toHaveCount(0)
  await expect(currentSummary.locator('.run-sheet-summary-time')).not.toBeEmpty()
  await expect(currentSummary).toContainText('Launch block 2')

  const geometry = await dock.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const bar = el.querySelector('.run-sheet-hero-bar')?.getBoundingClientRect()
    return {
      top: rect.top,
      height: rect.height,
      width: rect.width,
      barWidth: bar?.width ?? 0,
      zIndex: Number(getComputedStyle(el).zIndex),
    }
  })
  expect(geometry.top).toBeLessThanOrEqual(1)
  expect(geometry.height).toBeGreaterThan(220)
  expect(geometry.height).toBeLessThan(500)
  expect(geometry.zIndex).toBeGreaterThanOrEqual(60)
  expect(geometry.width - geometry.barWidth).toBeLessThan(30)

  await page.keyboard.press('Escape')
  await expect(dock).toHaveCount(0)

  await page.locator('.mobile-run-bar').click()
  await expect(dock).toBeVisible()
  await dock.getByRole('button', { name: 'Collapse run details' }).click()
  await expect(dock).toHaveCount(0)

  await page.locator('.mobile-run-bar').click()
  await expect(dock).toBeVisible()
  const viewport = page.viewportSize()
  await page.mouse.click(10, (viewport?.height ?? 800) - 4)
  await expect(dock).toHaveCount(0)
})

test('starting a plan centers it in the mobile plan lane', async ({ page }) => {
  await page.goto('/?e2e=mobile-centering')
  const target = page.locator('.block-group[data-group-id="e2e-mobile-collapsed"]')
  await expect(target).toBeVisible()

  await target.scrollIntoViewIfNeeded()
  await target.getByRole('button', { name: 'Start plan' }).click()
  await expect(target.getByRole('button', { name: 'End plan' })).toBeVisible()
  await page.waitForTimeout(900)

  const metrics = await page.evaluate(() => {
    const lane = document.querySelector('.block-groups')
    const target = document.querySelector('.block-group[data-group-id="e2e-mobile-collapsed"]')
    if (!lane || !target) return null
    const laneRect = lane.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    return {
      laneCenter: laneRect.top + laneRect.height / 2,
      targetCenter: targetRect.top + targetRect.height / 2,
      laneHeight: laneRect.height,
      targetHeight: targetRect.height,
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return
  expect(Math.abs(metrics.targetCenter - metrics.laneCenter)).toBeLessThan(36)
})

test('dragging the splitter into the bottom collapse zone reveals the floating calendar button', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const floatingToggle = page.locator('.cal-toggle-floating')
  await expect(page.locator('.mobile-split')).toBeVisible()
  await expect(page.locator('.main-panel')).toBeVisible()
  await expect(floatingToggle).toHaveCount(0)

  const split = page.locator('.mobile-split')
  const splitBefore = Number(await split.getAttribute('aria-valuenow'))
  const box = await split.boundingBox()
  const viewport = page.viewportSize()
  expect(box).not.toBeNull()
  expect(viewport).not.toBeNull()
  if (!box || !viewport) return

  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()

  const collapseZoneStart = viewport.height * 0.8
  const separatorCenter = async () => {
    const currentBox = await split.boundingBox()
    return currentBox ? currentBox.y + currentBox.height / 2 : 0
  }
  const separatorOffset = async (pointerY: number) =>
    (await separatorCenter()) - pointerY
  const paneAnimationCounts = async () =>
    page.evaluate(() => ({
      split:
        document.querySelector('.mobile-split')?.getAnimations().length ?? 0,
      panel:
        document.querySelector('.main-panel')?.getAnimations().length ?? 0,
    }))

  await page.mouse.move(x, collapseZoneStart - 1, { steps: 5 })
  await expect(page.locator('body')).not.toHaveClass(/is-split-collapse-armed/)
  const entryY = collapseZoneStart + 2
  await page.evaluate((offsetY) => {
    const testWindow = window as Window & { entryOffsets?: number[] }
    const separator = document.querySelector('.mobile-split')
    if (!separator) return
    testWindow.entryOffsets = []
    const started = performance.now()
    const sample = () => {
      const rect = separator.getBoundingClientRect()
      testWindow.entryOffsets?.push(rect.top + rect.height / 2 - offsetY)
      if (performance.now() - started < 860) {
        requestAnimationFrame(sample)
      }
    }
    requestAnimationFrame(sample)
  }, entryY)
  await page.mouse.move(x, entryY)
  await expect(page.locator('body')).toHaveClass(/is-split-collapse-armed/)
  await page.waitForTimeout(860)
  const entryOffsets = await page.evaluate(
    () => (window as Window & { entryOffsets?: number[] }).entryOffsets ?? [],
  )
  const settledEntryOffset = entryOffsets[entryOffsets.length - 1] ?? 0
  const peakEntryOffset = Math.max(...entryOffsets)
  expect(settledEntryOffset).toBeGreaterThan(40)
  expect(settledEntryOffset).toBeLessThan(65)
  expect(peakEntryOffset).toBeLessThan(settledEntryOffset + 2)

  const settledEntryCenter = await separatorCenter()
  const amplifiedY = entryY + 10
  await page.mouse.move(x, amplifiedY, { steps: 4 })
  await page.waitForTimeout(1200)
  const amplifiedCenterDelta = (await separatorCenter()) - settledEntryCenter
  expect(amplifiedCenterDelta).toBeGreaterThan(24)
  expect(amplifiedCenterDelta).toBeLessThan(36)

  const pullY = collapseZoneStart + viewport.height * 0.2 * 0.35
  await page.mouse.move(x, pullY, { steps: 5 })
  await expect(page.locator('body')).toHaveClass(/is-split-collapse-armed/)
  await expect
    .poll(async () => Number(await split.getAttribute('aria-valuenow')))
    .toBeLessThan(10)
  await expect(split).toHaveAttribute('aria-valuemin', '0')
  await expect.poll(async () => separatorOffset(pullY)).toBeGreaterThan(45)

  await page.mouse.move(x, collapseZoneStart - 30, { steps: 4 })
  await expect(page.locator('body')).not.toHaveClass(/is-split-collapse-armed/)
  await expect
    .poll(async () => Number(await split.getAttribute('aria-valuenow')))
    .toBeGreaterThanOrEqual(10)
  await expect(split).toHaveAttribute('aria-valuemin', '10')

  await page.mouse.move(x, viewport.height - 4, { steps: 8 })
  await expect(page.locator('body')).toHaveClass(/is-split-collapse-armed/)
  await page.mouse.up()

  const collapseAnimationCounts = await paneAnimationCounts()
  expect(collapseAnimationCounts.split).toBeGreaterThan(0)
  expect(collapseAnimationCounts.panel).toBeGreaterThan(0)
  await expect(split).toHaveCount(0)
  await expect(page.locator('.main-panel')).toBeHidden()
  await expect(floatingToggle).toBeVisible()
  await expect(floatingToggle).toHaveCSS('animation-duration', '0.3s')

  const toggleBox = await floatingToggle.boundingBox()
  expect(toggleBox).not.toBeNull()
  if (!toggleBox) return
  expect(toggleBox.x + toggleBox.width).toBeGreaterThan(viewport.width - 120)
  expect(toggleBox.y + toggleBox.height).toBeGreaterThan(viewport.height - 80)

  const viewportHeight = await page.evaluate(() => window.innerHeight)
  const sidebarBox = await page.locator('.task-sidebar').boundingBox()
  expect(sidebarBox).not.toBeNull()
  if (!sidebarBox) return
  expect(sidebarBox.y + sidebarBox.height).toBeCloseTo(viewportHeight, 0)

  await floatingToggle.click()
  const entryAnimationCounts = await paneAnimationCounts()
  expect(entryAnimationCounts.split).toBeGreaterThan(0)
  expect(entryAnimationCounts.panel).toBeGreaterThan(0)
  await expect(floatingToggle).toHaveCount(0)
  await expect(page.locator('.mobile-split')).toBeVisible()
  await expect(page.locator('.main-panel')).toBeVisible()
  await expect(page.locator('.mobile-split')).toHaveAttribute(
    'aria-valuenow',
    String(splitBefore),
  )
})

test('separator Escape hides the calendar for keyboard users', async ({
  page,
}) => {
  const split = page.locator('.mobile-split')
  await split.focus()
  await page.keyboard.press('Escape')

  await expect(split).toHaveCount(0)
  await expect(page.locator('.main-panel')).toBeHidden()
  await expect(page.locator('.cal-toggle-floating')).toBeVisible()
  await expect(page.locator('.cal-toggle-floating')).toBeFocused()

  await page.locator('.cal-toggle-floating').click()
  await expect(page.locator('.mobile-split')).toBeVisible()
  await expect(page.locator('.main-panel')).toBeVisible()
})
