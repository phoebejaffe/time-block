import { expect, test, type Locator } from '@playwright/test'

import { pauseClockAtCurrentTime } from './clock'

async function textLineBox(locator: Locator) {
  return locator.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node && !node.textContent?.trim()) node = walker.nextNode()
    if (!node) throw new Error('expected element to contain text')
    const range = document.createRange()
    range.selectNodeContents(node)
    const rect = range.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom }
  })
}

async function expectTextOnSameLine(locators: Locator[]) {
  const boxes = await Promise.all(locators.map((locator) => textLineBox(locator)))
  const tops = boxes.map((box) => box.top)
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(0.75)
}

test('only the current block shows progress and checked-off blocks recede', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/?e2e=running-block-list')
  await page.getByRole('button', { name: 'Start run' }).click()

  await expect(page.locator('.task-card-current')).toHaveCount(1)
  await expect(
    page.locator('.task-card-current > .task-card-progress'),
  ).toHaveCount(1)
  await expect(
    page.locator('[data-task-id]:not(.task-card-current) > .task-card-progress'),
  ).toHaveCount(0)
  await expect(
    page.locator('.task-card-current .task-title-text'),
  ).toHaveCSS(
    'color',
    /^color\(srgb 0\.05058\d* 0\.37098\d* 0\.29003\d*\)$/,
  )

  const first = page.locator('[data-task-id]').first()
  await first.locator('.task-done-btn').click()
  await expect(first).toHaveClass(/task-card-done/)

  for (const selector of [
    '.task-done-btn',
    '.task-title-text',
    '.task-duration',
    '.task-time',
    '.task-color-dot-btn',
    '.task-card-icons > .icon-btn',
  ]) {
    await expect(first.locator(selector).first()).toHaveCSS('opacity', '0.45')
  }
})

test('running schedule separates target controls from status and delay', async ({
  page,
}) => {
  const afternoon = new Date()
  afternoon.setHours(15, 0, 0, 0)
  await page.clock.install({ time: afternoon })
  const pinnedWeekday = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
  }).format(afternoon)
  const pinnedShortWeekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][
    afternoon.getDay()
  ]
  await page.goto('/?e2e=running-block-list')
  const planRow = page.locator('.stack-anchor > .stack-anchor-row').first()
  const planToggle = planRow.locator('.stack-anchor-toggle button')
  const planDay = planRow.locator(
    '.anchor-day-chip-inferred .anchor-day-chip-main',
  )
  const startTimeBeforeRun = planRow.getByRole('textbox', {
    name: 'List starts at',
  })
  const planTimeDisplay = planRow.locator('.stack-anchor-time-display')
  await expect(planToggle).toHaveCSS('text-decoration-line', 'underline')
  await expect(planDay).toBeVisible()
  await expect(startTimeBeforeRun).toHaveCSS('appearance', 'none')
  await expect(planTimeDisplay).toHaveCSS('text-decoration-line', 'underline')
  const planControlColor = await planTimeDisplay.evaluate(
    (element) => getComputedStyle(element).color,
  )
  for (const control of [planToggle, planDay]) {
    await expect(control).toHaveCSS('color', planControlColor)
  }
  await expect(
    planDay.locator('.anchor-day-chip-label'),
  ).toHaveCSS('text-decoration-line', 'underline')
  expect(
    await planToggle.evaluate(
      (element) => getComputedStyle(element, '::after').borderTopWidth,
    ),
  ).toBe('4px')
  expect(
    await planDay.evaluate(
      (element) => getComputedStyle(element, '::after').borderTopWidth,
    ),
  ).toBe('4px')
  await expectTextOnSameLine([
    planToggle,
    planRow.locator('.stack-anchor-at'),
    planTimeDisplay,
    planRow.locator('.stack-anchor-on'),
    planDay.locator('.anchor-day-chip-value'),
  ])

  await page.getByRole('button', { name: 'Start run' }).click()

  const row = page.locator('.stack-anchor > .stack-anchor-row').first()
  const intendedEnd = row.locator('.execution-intended-end')
  const anchorToggle = row.locator('.stack-anchor-toggle button')
  await expect(intendedEnd).toBeVisible()
  await expect(anchorToggle).toHaveText('Starts')
  await expect(anchorToggle).toHaveCSS('text-decoration-line', 'underline')
  await expect(intendedEnd.locator('.execution-intended-label')).toHaveText(
    'Goal:',
  )
  const startTime = row.getByRole('textbox', { name: 'List starts at' })
  const startDay = row.getByRole('button', {
    name: new RegExp(`Pinned to ${pinnedWeekday}`, 'i'),
  })
  const goalTime = intendedEnd.getByRole('textbox', {
    name: 'Intended end time',
  })
  const startTimeDisplay = row.locator('.stack-anchor-time-display').first()
  const goalTimeDisplay = intendedEnd.locator('.stack-anchor-time-display')
  const startDayValue = startDay.locator('.anchor-day-chip-value')
  const startDayLabel = startDayValue.locator('.anchor-day-chip-label')
  await expect(startTime).toBeVisible()
  await expect(goalTime).toBeVisible()
  await expect(startTimeDisplay).toHaveCSS(
    'text-decoration-line',
    'underline',
  )
  await expect(goalTimeDisplay).toHaveCSS('text-decoration-line', 'underline')
  await expect(startDay).toBeVisible()
  await expect(startDay).toHaveText(pinnedShortWeekday)
  await expect(startDayLabel).toHaveCSS('text-decoration-line', 'underline')
  await expect(startDay).toHaveCSS('font-weight', '400')
  const [scheduleFontSize, scheduleLineHeight] = await startTimeDisplay.evaluate(
    (element) => {
      const style = getComputedStyle(element)
      return [style.fontSize, style.lineHeight]
    },
  )
  for (const control of [
    anchorToggle,
    startDayLabel,
    intendedEnd.locator('.execution-intended-label'),
    goalTimeDisplay,
  ]) {
    await expect(control).toHaveCSS('font-size', scheduleFontSize)
    await expect(control).toHaveCSS('line-height', scheduleLineHeight)
  }
  for (const control of [
    anchorToggle,
    startTimeDisplay,
    startDayLabel,
    goalTimeDisplay,
  ]) {
    await expect(control).toHaveCSS('text-decoration-line', 'underline')
    await expect(control).toHaveCSS('text-underline-offset', '3px')
  }
  await expectTextOnSameLine([anchorToggle, startTimeDisplay, startDayValue])
  const [pinColor, dayTextColor] = await Promise.all([
    startDayValue.locator('svg').evaluate(
      (element) => getComputedStyle(element).color,
    ),
    startDayValue.locator('span').evaluate(
      (element) => getComputedStyle(element).color,
    ),
  ])
  expect(pinColor).not.toBe(dayTextColor)
  await expect(anchorToggle).toHaveCSS('opacity', '1')
  await expect(row.locator('.stack-anchor-at')).toHaveText('at')
  await expect(row.locator('.task-range')).toHaveCount(0)
  const intendedDay = intendedEnd.locator('.anchor-day-derived')
  const expectedDayOffset =
    (await goalTime.inputValue()) < (await startTime.inputValue()) ? '+1' : null
  if (expectedDayOffset) {
    await expect(intendedDay).toHaveText(expectedDayOffset)
  } else {
    await expect(intendedDay).toHaveCount(0)
  }
  const scheduleColor = await startTimeDisplay.evaluate(
    (element) => getComputedStyle(element).color,
  )
  for (const control of [anchorToggle, startDay, goalTimeDisplay]) {
    await expect(control).toHaveCSS('color', scheduleColor)
  }

  const endStatus = page.locator('.execution-end-row-ok')
  await expect(endStatus).toContainText('Ending on time')
  await expect(endStatus.locator('.execution-on-time-check')).toHaveText('✅')
  await expect(endStatus.locator('.execution-ending-copy strong')).toHaveCount(0)
  const delayed = endStatus.getByRole('button', { name: /delayed/i })
  await expect(delayed).toBeVisible()
  await expect(endStatus).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(endStatus).toHaveCSS('padding-top', '0px')
  const lateStatusStyles = await endStatus.evaluate((element) => {
    const probe = document.createElement('div')
    probe.className = 'execution-end-row execution-end-row-late'
    element.parentElement?.append(probe)
    const styles = getComputedStyle(probe)
    const colorProbe = document.createElement('span')
    colorProbe.style.color = 'var(--danger-ink)'
    probe.append(colorProbe)
    const result = {
      backgroundColor: styles.backgroundColor,
      borderTopWidth: styles.borderTopWidth,
      color: styles.color,
      expectedDangerColor: getComputedStyle(colorProbe).color,
      paddingTop: styles.paddingTop,
    }
    probe.remove()
    return result
  })
  expect(lateStatusStyles.backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(lateStatusStyles.borderTopWidth).toBe('0px')
  expect(lateStatusStyles.color).toBe(lateStatusStyles.expectedDangerColor)
  expect(lateStatusStyles.paddingTop).toBe('0px')

  const rowBox = await row.boundingBox()
  const goalBox = await intendedEnd.boundingBox()
  const statusBox = await endStatus.boundingBox()
  const delayedBox = await delayed.boundingBox()
  expect(rowBox).not.toBeNull()
  expect(goalBox).not.toBeNull()
  expect(statusBox).not.toBeNull()
  expect(delayedBox).not.toBeNull()
  if (!rowBox || !goalBox || !statusBox || !delayedBox) {
    throw new Error('Expected the execution row geometry to be measurable')
  }
  expect(
    Math.abs(goalBox.x + goalBox.width - (rowBox.x + rowBox.width)),
  ).toBeLessThanOrEqual(2)
  expect(delayedBox.x).toBeGreaterThanOrEqual(rowBox.x)
  expect(statusBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height)

  await delayed.click()
  await expect(page.locator('.task-card', { hasText: 'Delay' })).toHaveCount(1)
})

test('running Goal shows a small offset instead of a weekday for another day', async ({
  page,
}) => {
  await page.goto('/?e2e=running-block-list-next-day')
  await page.getByRole('button', { name: 'Start run' }).click()

  const intendedDay = page.locator('.execution-intended-end .anchor-day-derived')
  await expect(intendedDay).toHaveText('+1')
  await expect(intendedDay).toHaveAttribute(
    'title',
    '1 day after the start day',
  )
  const goalTimeDisplay = page.locator(
    '.execution-intended-end .stack-anchor-time-display',
  )
  const [offsetFontSize, goalTimeFontSize] = await Promise.all([
    intendedDay.evaluate((element) => getComputedStyle(element).fontSize),
    goalTimeDisplay.evaluate((element) => getComputedStyle(element).fontSize),
  ])
  expect(Number.parseFloat(offsetFontSize)).toBeLessThan(
    Number.parseFloat(goalTimeFontSize),
  )
})

test('current block progress animates with time but jumps after schedule edits', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() })
  await page.goto('/?e2e=running-block-list')
  // Install/pause only after the harness mounts — pausing fake timers
  // mid-boot stalls the lazy harness import and the page never renders.
  await expect(page.locator('.e2e-harness')).toHaveCount(1)
  await page.clock.install({ time: await page.evaluate(() => Date.now()) })
  await pauseClockAtCurrentTime(page)

  await page.evaluate(() => {
    const testWindow = window as Window & { progressTransitions?: number }
    testWindow.progressTransitions = 0
    document.addEventListener(
      'transitionstart',
      (event) => {
        if (
          event.propertyName === 'transform' &&
          event.target instanceof Element &&
          event.target.matches('.task-card-progress-fill')
        ) {
          testWindow.progressTransitions =
            (testWindow.progressTransitions ?? 0) + 1
        }
      },
      true,
    )
  })

  const transitionCount = () =>
    page.evaluate(
      () =>
        (window as Window & { progressTransitions?: number })
          .progressTransitions ?? 0,
    )

  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.locator('.task-card-progress-fill')).toHaveCount(1)
  await page.waitForTimeout(500)
  expect(await transitionCount()).toBe(0)

  await page.getByRole('button', { name: 'Extend first block' }).click()
  await page.waitForTimeout(500)
  expect(await transitionCount()).toBe(0)

  await page.clock.runFor(2_000)
  await expect.poll(transitionCount).toBe(1)
})
