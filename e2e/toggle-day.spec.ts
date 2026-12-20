import { expect, test, type Page } from '@playwright/test'
import { wallClockMinutesFromDay } from '../src/lib/calendarOccurrences'
import { formatCalendarDay, longWeekday, shortWeekday } from '../src/lib/tasks'

function wallClockDurationMinutes(startMs: number, endMs: number): number {
  const start = new Date(startMs)
  return (
    wallClockMinutesFromDay(endMs, start) -
    wallClockMinutesFromDay(start, start)
  )
}

async function installAfternoonClock(page: Page) {
  const afternoon = new Date()
  afternoon.setHours(15, 0, 0, 0)
  await page.clock.install({ time: afternoon })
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

  test('an unpinned overnight occurrence renders once and spills into both viewed days', async ({
    page,
  }) => {
    await installAfternoonClock(page)
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event')).toHaveCount(2)

    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)
    await expect(page.locator('.task-new-commit')).toHaveText(/Update calendar/)
    await page.getByRole('button', { name: 'Plan options' }).click()
    await expect(
      page.getByRole('menuitem', { name: 'Delete from calendar' }),
    ).toBeEnabled()
    await page.keyboard.press('Escape')

    const today = new Date().getDate()
    const instances = await page.locator('.task-event').evaluateAll((els) =>
      els.map((el) => ({
        taskId: el instanceof HTMLElement ? el.dataset.taskId : undefined,
        startMs: Number(
          el instanceof HTMLElement ? el.dataset.startMs : Number.NaN,
        ),
      })),
    )
    expect(instances).toHaveLength(2)
    expect(new Set(instances.map((instance) => instance.taskId)).size).toBe(2)
    expect(
      new Set(
        instances.map((instance) => new Date(instance.startMs).getDate()),
      ),
    ).toEqual(new Set([today]))
  })

  test('an unpinned plan does not repeat in multi-day views', async ({
    page,
  }) => {
    await installAfternoonClock(page)
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.task-event')).toHaveCount(2)

    await page.getByRole('button', { name: 'Calendar options' }).click()
    await page.getByRole('menuitemradio', { name: '3 Day' }).click()
    await expect(page.locator('.task-event').first()).toBeVisible()
    const eventIds = await page.locator('.task-event').evaluateAll((els) =>
      els.map((el) =>
        el instanceof HTMLElement ? el.dataset.eventId : undefined,
      ),
    )
    expect(new Set(eventIds).size).toBe(2)

    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.locator('.task-event')).toHaveCount(0)
  })

  test('the commit modal remains an update after navigating away', async ({
    page,
  }) => {
    const afternoon = new Date()
    afternoon.setHours(15, 0, 0, 0)
    await page.clock.install({ time: afternoon })
    await page.goto('/?e2e=toggle-day-sidebar')

    await page.getByRole('button', { name: 'Next', exact: true }).click()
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
    await installAfternoonClock(page)
    await page.goto('/?e2e=toggle-day')
    await expect(page.locator('.tb-slot-header')).toHaveCount(100)

    const classesAt = async (rowIndex: number) =>
      page
        .locator('.tb-slot-header')
        .nth(rowIndex)
        .evaluate((el) => [...el.classList].sort())
    const arrowImageAt = async (rowIndex: number) =>
      page
        .locator('.tb-slot-header')
        .nth(rowIndex)
        .evaluate((el) => getComputedStyle(el, '::after').backgroundImage)
    const colorsAt = async (rowIndex: number) =>
      page
        .locator('.tb-slot-header')
        .nth(rowIndex)
        .evaluate((el) => {
          const label = el.querySelector('.calendar-adjacent-slot-label')
          return {
            background: getComputedStyle(el).backgroundColor,
            text: label ? getComputedStyle(label).color : '',
          }
        })

    // On the starting day the single occurrence opens only next-day overflow
    // (through 1am). Rows are 15 minutes.
    expect(await classesAt(0)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await classesAt(95)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await classesAt(96)).toContain('calendar-next-day-slot-label-cell')
    expect(await arrowImageAt(98)).toBe('none')
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    await expect(page.locator('.calendar-adjacent-day-label')).toHaveText(
      longWeekday(tomorrow).toUpperCase(),
    )
    const dayLabelStyleAt = async () =>
      page.locator('.calendar-adjacent-day-label').evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const cellRect = el.closest('.tb-slot-header')!.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          color: style.color,
          horizontalCenterDelta: Math.abs(
            rect.left + rect.width / 2 - (cellRect.left + cellRect.width / 2),
          ),
          textShadow: style.textShadow,
        }
      })
    const nextDayLabelStyle = await dayLabelStyleAt()
    expect(nextDayLabelStyle.color).toBe('rgb(92, 107, 99)')
    expect(nextDayLabelStyle.horizontalCenterDelta).toBeLessThanOrEqual(1)
    expect(nextDayLabelStyle.textShadow).toContain('rgba(10, 132, 255')
    const nextColors = await colorsAt(96)

    // Viewed from the following day, the same occurrence opens previous-day
    // overflow instead of repeating as another evening occurrence.
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.locator('.tb-slot-header')).toHaveCount(104)
    expect(await classesAt(0)).toContain(
      'calendar-previous-day-slot-label-cell',
    )
    expect(await classesAt(8)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await classesAt(103)).not.toContain(
      'calendar-adjacent-slot-label-cell',
    )
    expect(await arrowImageAt(2)).toBe('none')
    const today = new Date()
    await expect(page.locator('.calendar-adjacent-day-label')).toHaveText(
      longWeekday(today).toUpperCase(),
    )
    const previousDayLabelStyle = await dayLabelStyleAt()
    expect(previousDayLabelStyle.color).toBe('rgb(92, 107, 99)')
    expect(previousDayLabelStyle.horizontalCenterDelta).toBeLessThanOrEqual(1)
    expect(previousDayLabelStyle.textShadow).toContain('rgba(218, 111, 26')
    const previousColors = await colorsAt(0)

    expect(previousColors.background).toBe('rgba(218, 111, 26, 0.23)')
    expect(nextColors.background).toBe('rgba(10, 132, 255, 0.2)')
    expect(previousColors.text).not.toBe(nextColors.text)
  })

  test('dragging one rendered occurrence commits the whole floating plan once', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 700 })
    await installAfternoonClock(page)
    await page.goto('/?e2e=toggle-day')
    await page.addStyleTag({
      content: '.e2e-harness { width: 1100px !important; }',
    })
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))

    const windEvents = page.locator('.task-event', { hasText: 'Wind down' })
    await expect(windEvents).toHaveCount(1)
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
      .locator('.tb-slat-lane')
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
    await expect(page.locator('.task-event')).toHaveCount(2)
  })

  test('shows Google events inside plan-opened overflow only', async ({
    page,
  }) => {
    await installAfternoonClock(page)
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
    expect(wallClockMinutesFromDay(activeStart, dayStart)).toBe(0)
    expect(wallClockMinutesFromDay(activeEnd, dayStart)).toBe(25 * 60)
  })

  test('the now line continues into next-day overflow', async ({ page }) => {
    const now = new Date()
    now.setHours(0, 15, 0, 0)
    await page.clock.install({ time: now })
    await page.goto('/?e2e=toggle-day')

    await page.getByRole('button', { name: 'Previous', exact: true }).click()
    await expect(page.locator('.tb-now-line')).toHaveCount(1)

    const errorPx = await page.evaluate(() => {
      const line = document.querySelector('.tb-now-line')
      if (!line) throw new Error('missing now line')
      const activeRange = document.querySelector(
        '[data-testid="active-range"]',
      )?.textContent
      const activeStartMs = Date.parse(activeRange?.split('|')[0] ?? '')
      if (!Number.isFinite(activeStartMs)) throw new Error('missing active range')
      const rows = Array.from(document.querySelectorAll('.tb-slat-lane'))
      if (!rows.length) throw new Error('missing slat lanes')
      const slotsTop = rows[0]!.getBoundingClientRect().top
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
    await installAfternoonClock(page)
    await page.goto('/?e2e=toggle-day')
    const readActiveHours = async () => {
      const [start, end] = (
        await page.getByTestId('active-range').innerText()
      )
        .split('|')
        .map((iso) => Date.parse(iso))
      return wallClockDurationMinutes(start, end) / 60
    }

    await expect(page.locator('.task-event')).toHaveCount(2)
    expect(await readActiveHours()).toBe(25)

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
    await expect(page.locator('.task-event')).toHaveCount(2)
    await expect
      .poll(() => readActiveHours())
      .toBe(25)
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
    await page.getByRole('button', { name: 'Previous', exact: true }).click()

    await expect(page.locator('.anchor-day-chip-inferred')).toBeVisible()
    await expect(page.locator('.anchor-day-chip-main')).toHaveText(
      shortWeekday(tomorrow),
    )
  })

  test('a pinned future occurrence stays off unrelated viewed days', async ({
    page,
  }) => {
    await installAfternoonClock(page)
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

    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.locator('.task-event')).toHaveCount(2)

    // The concrete occurrence also reaches backward into the following day's
    // previous-evening overflow instead of disappearing after midnight.
    await page.getByRole('button', { name: 'Next', exact: true }).click()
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
