import { expect, test } from '@playwright/test'

test.use({
  viewport: { width: 1100, height: 700 },
  hasTouch: false,
  isMobile: false,
})

async function ctrlWheel(
  page: import('@playwright/test').Page,
  deltaY: number,
  count: number,
) {
  for (let i = 0; i < count; i += 1) {
    await page.evaluate((delta) => {
      const body = document.querySelector('.calendar-body')
      if (!body) return
      const rect = body.getBoundingClientRect()
      body.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: delta,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      )
    }, deltaY)
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(120)
}

test.describe('now-indicator zoom', () => {
  test('stays pinned to the current time row while zooming out', async ({
    page,
  }) => {
    await page.goto('/?e2e=toggle-day')
    await page.locator('.fc-timegrid-now-indicator-line').waitFor()

    // Six +10 wheel steps land near 0.55×, where browser table layout rounds
    // adjacent rows to slightly different pixel heights.
    await ctrlWheel(page, 10, 6)

    const errorPx = await page.evaluate(() => {
      const slots = document.querySelector('.fc-timegrid-slots')
      const line = document.querySelector('.fc-timegrid-now-indicator-line')
      if (!slots || !line) throw new Error('missing time grid or now line')
      const rows = Array.from(slots.querySelectorAll('tr'))
      const slotsTop = slots.getBoundingClientRect().top
      const now = new Date()
      const minutes =
        now.getHours() * 60 +
        now.getMinutes() +
        now.getSeconds() / 60 +
        now.getMilliseconds() / 60_000
      const activeRange = document.querySelector(
        '[data-testid="active-range"]',
      )?.textContent
      const activeStartMs = Date.parse(activeRange?.split('|')[0] ?? '')
      if (!Number.isFinite(activeStartMs)) throw new Error('missing active range')
      const dayStart = new Date(now)
      dayStart.setHours(0, 0, 0, 0)
      const wallMinutes = (date: Date, baseDay: Date) => {
        const dayOffset =
          (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
            Date.UTC(
              baseDay.getFullYear(),
              baseDay.getMonth(),
              baseDay.getDate(),
            )) /
          86_400_000
        return (
          dayOffset * 24 * 60 +
          date.getHours() * 60 +
          date.getMinutes() +
          date.getSeconds() / 60 +
          date.getMilliseconds() / 60_000
        )
      }
      const slotMinMinutes = wallMinutes(new Date(activeStartMs), dayStart)
      const slotIndex = Math.floor((minutes - slotMinMinutes) / 15)
      const row = rows[slotIndex]
      if (!row) throw new Error(`missing slot row ${slotIndex}`)
      const rowRect = row.getBoundingClientRect()
      const expectedY =
        rowRect.top -
        slotsTop +
        rowRect.height * ((minutes - slotMinMinutes) / 15 - slotIndex)
      const actualY = line.getBoundingClientRect().top - slotsTop
      return Math.abs(actualY - expectedY)
    })

    expect(errorPx).toBeLessThan(1)
  })
})
