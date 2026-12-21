import { expect, test } from '@playwright/test'

test.use({
  viewport: { width: 1100, height: 700 },
  hasTouch: false,
  isMobile: false,
})

type ZoomProbe = {
  mouseY: number
  slotPosition: number
  anchorErrorPx: number
  scrollTop: number
  zoom: number
}

async function readZoomProbe(
  page: import('@playwright/test').Page,
  anchorSlotPosition?: number,
): Promise<ZoomProbe> {
  return page.evaluate((anchor) => {
    const body = document.querySelector<HTMLElement>('.calendar-body')
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.tb-slat-lane'))
    if (!body || rows.length === 0) throw new Error('missing calendar rows')
    const scroller = (() => {
      let candidate = rows[0]?.parentElement
      while (candidate && candidate !== body) {
        const overflowY = getComputedStyle(candidate).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') return candidate
        candidate = candidate.parentElement
      }
      throw new Error('missing scroller')
    })()
    const rects = rows.map((row) => row.getBoundingClientRect())
    const slotPositionAt = (clientY: number) => {
      for (let index = 0; index < rects.length; index += 1) {
        const row = rects[index]!
        if (clientY >= row.top && clientY < row.bottom) {
          return index + (clientY - row.top) / row.height
        }
      }
      const first = rects[0]!
      const last = rects[rects.length - 1]!
      if (clientY < first.top) return (clientY - first.top) / first.height
      return rects.length - 1 + (clientY - last.top) / last.height
    }
    const yForSlotPosition = (position: number) => {
      const index = Math.max(0, Math.min(rects.length - 1, Math.floor(position)))
      const row = rects[index]!
      return row.top + row.height * (position - index)
    }

    const scrollerRect = scroller.getBoundingClientRect()
    const mouseY = scrollerRect.top + scrollerRect.height * 0.62
    const slotPosition = slotPositionAt(mouseY)
    return {
      mouseY,
      slotPosition,
      anchorErrorPx:
        anchor == null ? 0 : yForSlotPosition(anchor) - mouseY,
      scrollTop: scroller.scrollTop,
      zoom: Number(getComputedStyle(body).getPropertyValue('--cal-zoom')),
    }
  }, anchorSlotPosition)
}

async function dispatchCtrlWheel(
  page: import('@playwright/test').Page,
  deltaY: number,
) {
  await page.evaluate((delta) => {
    const body = document.querySelector<HTMLElement>('.calendar-body')
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.tb-slat-lane'))
    if (!body || rows.length === 0) throw new Error('missing calendar rows')
    const scroller = (() => {
      let candidate = rows[0]?.parentElement
      while (candidate && candidate !== body) {
        const overflowY = getComputedStyle(candidate).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') return candidate
        candidate = candidate.parentElement
      }
      throw new Error('missing scroller')
    })()
    const rect = scroller.getBoundingClientRect()
    body.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: delta,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height * 0.62,
      }),
    )
  }, deltaY)
}

async function waitFrames(
  page: import('@playwright/test').Page,
  count: number,
) {
  await page.evaluate(
    (frameCount) =>
      new Promise((resolve) => {
        const next = (remaining: number) => {
          if (remaining <= 0) {
            resolve(undefined)
            return
          }
          requestAnimationFrame(() => next(remaining - 1))
        }
        next(frameCount)
      }),
    count,
  )
}

async function prepareZoomHarness(page: import('@playwright/test').Page) {
  await page.goto('/?e2e=toggle-day')
  await page.locator('.tb-slat-lane').first().waitFor()
  await page.waitForTimeout(700)
  await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('.calendar-body')
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.tb-slat-lane'))
    if (!body || rows.length === 0) throw new Error('missing calendar rows')
    const scroller = (() => {
      let candidate = rows[0]?.parentElement
      while (candidate && candidate !== body) {
        const overflowY = getComputedStyle(candidate).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll') return candidate
        candidate = candidate.parentElement
      }
      throw new Error('missing scroller')
    })()
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2
  })
  await page.waitForTimeout(100)
}

test.describe('calendar zoom anchoring', () => {
  test('keeps the time under the mouse fixed across ctrl-wheel zoom steps', async ({
    page,
  }) => {
    await prepareZoomHarness(page)

    const initial = await readZoomProbe(page)
    const probes: ZoomProbe[] = []
    for (let step = 0; step < 4; step += 1) {
      await dispatchCtrlWheel(page, -20)
      await waitFrames(page, 2)
      probes.push(await readZoomProbe(page, initial.slotPosition))
    }

    expect(probes[probes.length - 1]!.zoom).toBeCloseTo(Math.exp(0.8), 3)
    expect(Math.max(...probes.map((probe) => Math.abs(probe.anchorErrorPx)))).toBeLessThan(2)
  })

  test('keeps the time under the mouse fixed after a rapid ctrl-wheel burst', async ({
    page,
  }) => {
    await prepareZoomHarness(page)

    const initial = await readZoomProbe(page)
    for (let step = 0; step < 8; step += 1) {
      await dispatchCtrlWheel(page, -5)
      await page.waitForTimeout(25)
    }
    await waitFrames(page, 4)
    const probe = await readZoomProbe(page, initial.slotPosition)

    expect(probe.zoom).toBeCloseTo(Math.exp(0.4), 3)
    expect(Math.abs(probe.anchorErrorPx)).toBeLessThan(2)
  })
})
