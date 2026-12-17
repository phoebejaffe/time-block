import { expect, test } from '@playwright/test'
import { wallClockMinutesFromDay } from '../src/lib/calendarOccurrences'
import { formatCalendarDay, shortWeekday } from '../src/lib/tasks'

function wallClockDurationMinutes(startMs: number, endMs: number): number {
  const start = new Date(startMs)
  return (
    wallClockMinutesFromDay(endMs, start) -
    wallClockMinutesFromDay(start, start)
  )
}

/**
 * Toggling Starts ↔ Ends on a midnight-crossing plan moves the calendar view
 * to the new anchor's day while keeping the resolved stack (and its pushed
 * events) on the same calendar days.
 */
test.describe('overnight plan anchor toggle', () => {
  test('view follows the anchor day and pushed events stay tracked', async ({
    page,
  }) => {
    const afternoon = new Date()
    afternoon.setHours(15, 0, 0, 0)
    await page.clock.install({ time: afternoon })
    await page.goto('/?e2e=toggle-day')

    const today = new Date(afternoon)
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)

    const title = page.locator('.calendar-title')
    const commit = page.locator('.task-new-commit')
    const toEnds = page.getByRole('button', { name: /tap to anchor from end/ })
    const toStarts = page.getByRole('button', {
      name: /tap to anchor from start/,
    })

    // Starts at 22:00 today — the stack ends 00:30 tomorrow.
    await expect(title).toHaveText(formatCalendarDay(today))
    await expect(commit).toHaveText(/Update calendar/)

    // Ends: the anchor lands on tomorrow, so the view follows — the stack
    // (22:00 → 00:30) and its pushed events stay on the same days.
    await toEnds.click()
    await expect(title).toHaveText(formatCalendarDay(tomorrow))
    await expect(commit).toHaveText(/Update calendar/)

    // Starts again: the anchor lands back on today, and the view follows back.
    await toStarts.click()
    await expect(title).toHaveText(formatCalendarDay(today))
    await expect(commit).toHaveText(/Update calendar/)
  })

  test('a floating overnight occurrence appears on both viewed days', async ({
    page,
  }) => {
    const afternoon = new Date()
    afternoon.setHours(15, 0, 0, 0)
    await page.clock.install({ time: afternoon })
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event')).toHaveCount(4)

    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.locator('.task-event')).toHaveCount(4)
    await expect(page.locator('.task-new-commit')).toHaveText(/Update calendar/)
    await page.getByRole('button', { name: 'Plan options' }).click()
    await expect(
      page.getByRole('menuitem', { name: 'Delete from calendar' }),
    ).toBeEnabled()
    await page.keyboard.press('Escape')

    const today = new Date().getDate()
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const instances = await page.locator('.task-event').evaluateAll((els) =>
      els.map((el) => ({
        taskId: el instanceof HTMLElement ? el.dataset.taskId : undefined,
        startMs: Number(
          el instanceof HTMLElement ? el.dataset.startMs : Number.NaN,
        ),
      })),
    )
    const firstTaskInstances = instances.filter(
      (instance) => instance.taskId === instances[0]?.taskId,
    )
    expect(firstTaskInstances).toHaveLength(2)
    expect(
      firstTaskInstances
        .map((instance) => new Date(instance.startMs).getDate())
        .sort((a, b) => a - b),
    ).toEqual([today, tomorrow.getDate()].sort((a, b) => a - b))
    expect(
      new Set(
        firstTaskInstances.map((instance) => {
          const start = new Date(instance.startMs)
          return `${start.getHours()}:${start.getMinutes()}`
        }),
      ).size,
    ).toBe(1)
  })

  test('the commit modal remains an update after navigating away', async ({
    page,
  }) => {
    const afternoon = new Date()
    afternoon.setHours(15, 0, 0, 0)
    await page.clock.install({ time: afternoon })
    await page.goto('/?e2e=toggle-day-sidebar')

    await page.getByRole('button', { name: 'Next' }).click()
    await page.locator('.block-group .task-new-commit').first().click()

    const dialog = page.getByRole('dialog', { name: 'Update calendar' })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole('checkbox', { name: 'E2E Calendar' }),
    ).toBeChecked()
    await expect(
      dialog.getByRole('button', { name: /Update calendar/ }),
    ).toBeEnabled()
  })

  test('only overflow gutter labels are marked as adjacent days', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.fc-timegrid-slots tr')).toHaveCount(108)

    const classesAt = async (rowIndex: number) =>
      page
        .locator('.fc-timegrid-slots tr')
        .nth(rowIndex)
        .locator('td')
        .first()
        .evaluate((el) => [...el.classList].sort())

    // The timeline opens two hours before the logical day and half an hour
    // after it (rounded to 1am). Rows are 15 minutes.
    expect(await classesAt(0)).toContain(
      'calendar-previous-day-slot-label-cell',
    )
    expect(await classesAt(8)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await classesAt(96)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await classesAt(104)).toContain('calendar-next-day-slot-label-cell')

    const iconCountAt = async (rowIndex: number) =>
      page
        .locator('.fc-timegrid-slots tr')
        .nth(rowIndex)
        .locator('.calendar-adjacent-slot-icon')
        .count()
    expect(await iconCountAt(0)).toBe(0)
    expect(await iconCountAt(8)).toBe(0)
    expect(await iconCountAt(96)).toBe(0)
    expect(await iconCountAt(104)).toBe(0)

    const colorsAt = async (rowIndex: number) =>
      page
        .locator('.fc-timegrid-slots tr')
        .nth(rowIndex)
        .locator('td')
        .first()
        .evaluate((el) => {
          const label = el.querySelector('.calendar-adjacent-slot-label')
          return {
            background: getComputedStyle(el).backgroundColor,
            text: label ? getComputedStyle(label).color : '',
          }
        })
    const previousColors = await colorsAt(0)
    const nextColors = await colorsAt(104)
    expect(previousColors.background).not.toBe(nextColors.background)
    expect(previousColors.text).not.toBe(nextColors.text)
  })

  test('dragging one rendered occurrence commits the whole floating plan once', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 700 })
    await page.goto('/?e2e=toggle-day')
    await page.addStyleTag({
      content: '.e2e-harness { width: 1100px !important; }',
    })
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))

    const windEvents = page.locator('.task-event', { hasText: 'Wind down' })
    await expect(windEvents).toHaveCount(2)
    const starts = await windEvents.evaluateAll((els) =>
      els.map((el) =>
        Number(el instanceof HTMLElement ? el.dataset.startMs : 0),
      ),
    )
    const target = windEvents.nth(starts.indexOf(Math.max(...starts)))
    await target.scrollIntoViewIfNeeded()
    const box = await target.boundingBox()
    if (!box) throw new Error('missing draggable event box')
    const rowHeight = await page
      .locator('.fc-timegrid-slots tr')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height)

    const startX = box.x + box.width / 2
    const startY = box.y + Math.min(20, box.height / 2)
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.waitForTimeout(450)
    await page.mouse.move(startX, startY + rowHeight * 2 + rowHeight / 6, {
      steps: 8,
    })
    await page.mouse.up()

    await expect(
      page.locator('.stack-anchor-row input[type="time"]'),
    ).toHaveValue('22:30')
    await expect(page.locator('.task-event')).toHaveCount(4)
  })

  test('shows Google events inside plan-opened overflow only', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')

    await expect(page.getByText('Next-day calendar event')).toHaveCount(1)
    await expect(page.getByText('Outside overflow calendar event')).toHaveCount(
      0,
    )

    const [activeStart, activeEnd] = (
      await page.getByTestId('active-range').innerText()
    )
      .split('|')
      .map((iso) => Date.parse(iso))
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    expect(wallClockMinutesFromDay(activeStart, dayStart)).toBe(-120)
    expect(wallClockMinutesFromDay(activeEnd, dayStart)).toBe(25 * 60)
  })

  test('the now line continues into next-day overflow', async ({ page }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=toggle-day')

    await page.getByRole('button', { name: 'Previous' }).click()
    await expect(page.locator('.fc-timegrid-now-indicator-line')).toHaveCount(1)

    const errorPx = await page.evaluate(() => {
      const slots = document.querySelector('.fc-timegrid-slots')
      const line = document.querySelector('.fc-timegrid-now-indicator-line')
      if (!slots || !line) throw new Error('missing time grid or now line')
      const activeRange = document.querySelector(
        '[data-testid="active-range"]',
      )?.textContent
      const activeStartMs = Date.parse(activeRange?.split('|')[0] ?? '')
      if (!Number.isFinite(activeStartMs)) throw new Error('missing active range')
      const rows = Array.from(slots.querySelectorAll('tr'))
      const slotsTop = slots.getBoundingClientRect().top
      const wallMinutes = (date: Date, baseDay: Date) => {
        const base = new Date(baseDay)
        base.setHours(0, 0, 0, 0)
        const dayOffset =
          (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
            Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())) /
          86_400_000
        return (
          dayOffset * 24 * 60 +
          date.getHours() * 60 +
          date.getMinutes() +
          date.getSeconds() / 60 +
          date.getMilliseconds() / 60_000
        )
      }
      const activeStart = new Date(activeStartMs)
      const elapsedMinutes =
        wallMinutes(new Date(), activeStart) -
        wallMinutes(activeStart, activeStart)
      const slotIndex = Math.floor(elapsedMinutes / 15)
      const row = rows[slotIndex]
      if (!row) throw new Error(`missing slot row ${slotIndex}`)
      const rowRect = row.getBoundingClientRect()
      const expectedY =
        rowRect.top -
        slotsTop +
        rowRect.height * (elapsedMinutes / 15 - slotIndex)
      return Math.abs(line.getBoundingClientRect().top - slotsTop - expectedY)
    })
    expect(errorPx).toBeLessThan(1)
  })

  test('active event-fetch range follows overflow as plans enable and disable', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')
    const readActiveHours = async () => {
      const [start, end] = (
        await page.getByTestId('active-range').innerText()
      )
        .split('|')
        .map((iso) => Date.parse(iso))
      return wallClockDurationMinutes(start, end) / 60
    }

    await expect(page.locator('.task-event')).toHaveCount(4)
    expect(await readActiveHours()).toBe(27)

    await page
      .getByRole('button', { name: 'Toggle overnight plan enabled' })
      .click()
    await expect(page.locator('.task-event')).toHaveCount(0)
    await expect
      .poll(() => readActiveHours())
      .toBe(24)

    await page
      .getByRole('button', { name: 'Toggle overnight plan enabled' })
      .click()
    await expect(page.locator('.task-event')).toHaveCount(4)
    await expect
      .poll(() => readActiveHours())
      .toBe(27)
  })

  test('an unpinned end anchor infers tomorrow after today\'s occurrence', async ({
    page,
  }) => {
    const now = new Date()
    now.setHours(23, 0, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=toggle-day')

    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)

    await page.getByRole('button', { name: /tap to anchor from end/ }).click()
    await page.locator('.stack-anchor-row input[type="time"]').fill('08:00')
    await page.getByRole('button', { name: 'Previous' }).click()

    await expect(page.locator('.anchor-day-chip-inferred')).toBeVisible()
    await expect(page.locator('.anchor-day-chip-main')).toHaveText(
      shortWeekday(tomorrow),
    )
  })

  test('a pinned future occurrence does not float on the viewed day', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event').first()).toBeVisible()

    await page.locator('.anchor-day-chip-main').click()
    await expect(page.locator('.anchor-day-picker')).toBeVisible()
    await page
      .locator('.anchor-day-quick')
      .filter({ hasText: 'Tomorrow' })
      .click()
    await page.locator('.anchor-day-picker-actions .btn-primary').click()

    await expect(page.locator('.anchor-day-chip-pinned')).toBeVisible()
    await expect(page.locator('.task-event')).toHaveCount(0)

    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)

    // The concrete occurrence also reaches backward into the following day's
    // previous-evening overflow instead of disappearing after midnight.
    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)
    const startDays = await page.locator('.task-event').evaluateAll((els) =>
      els.map((el) =>
        new Date(
          Number(el instanceof HTMLElement ? el.dataset.startMs : 0),
        ).getDate(),
      ),
    )
    const tomorrowDate = new Date()
    tomorrowDate.setDate(tomorrowDate.getDate() + 1)
    expect(new Set(startDays)).toEqual(new Set([tomorrowDate.getDate()]))
  })
})
