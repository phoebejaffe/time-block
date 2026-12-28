import { expect, test } from '@playwright/test'

test.use({
  viewport: { width: 1100, height: 700 },
  hasTouch: false,
  isMobile: false,
})

type NowProbe = {
  visible: boolean
  zoom: number
  scrollTop: number
}

async function readNowProbe(
  page: import('@playwright/test').Page,
): Promise<NowProbe> {
  return page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.tb-now-line')
    const body = document.querySelector<HTMLElement>('.calendar-body')
    const row = document.querySelector<HTMLElement>('.tb-slat-lane')
    if (!line || !body || !row) throw new Error('missing calendar now probe')
    let scroller = row.parentElement
    while (scroller && scroller !== body) {
      const overflowY = getComputedStyle(scroller).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') break
      scroller = scroller.parentElement
    }
    if (!scroller || scroller === body) throw new Error('missing scroller')
    const lineRect = line.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    const lineCenter =
      lineRect.top + lineRect.height / 2 - scrollerRect.top
    return {
      visible: lineCenter >= 0 && lineCenter <= scrollerRect.height,
      zoom: Number(getComputedStyle(body).getPropertyValue('--cal-zoom')),
      scrollTop: scroller.scrollTop,
    }
  })
}

async function dispatchCtrlWheel(
  page: import('@playwright/test').Page,
  deltaY: number,
) {
  await page.evaluate((delta) => {
    const body = document.querySelector<HTMLElement>('.calendar-body')
    const row = document.querySelector<HTMLElement>('.tb-slat-lane')
    if (!body || !row) throw new Error('missing calendar rows')
    let scroller = row.parentElement
    while (scroller) {
      const overflowY = getComputedStyle(scroller).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') break
      scroller = scroller.parentElement
    }
    if (!scroller) throw new Error('missing scroller')
    const rect = scroller.getBoundingClientRect()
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
}

async function scrollAwayFromNow(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.tb-now-line')
    const row = document.querySelector<HTMLElement>('.tb-slat-lane')
    if (!line || !row) throw new Error('missing calendar rows')
    let scroller = row.parentElement
    while (scroller) {
      const overflowY = getComputedStyle(scroller).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') break
      scroller = scroller.parentElement
    }
    if (!scroller) throw new Error('missing scroller')
    const lineRect = line.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    const nowContentY =
      scroller.scrollTop +
      lineRect.top +
      lineRect.height / 2 -
      scrollerRect.top
    scroller.scrollTop =
      nowContentY < scroller.scrollHeight / 2
        ? scroller.scrollHeight - scroller.clientHeight
        : 0
  })
}

test.describe('app-open now scrolling', () => {
  test('recenters the current time on a web focus return without changing zoom', async ({
    page,
  }) => {
    await page.goto('/?e2e=app-open-now')
    await page.locator('.tb-now-line').waitFor()
    await page.waitForTimeout(700)

    const initial = await readNowProbe(page)
    expect(initial.visible).toBe(true)

    await dispatchCtrlWheel(page, -20)
    await page.waitForTimeout(150)
    const zoomed = await readNowProbe(page)
    expect(zoomed.zoom).not.toBeCloseTo(initial.zoom, 5)
    const revisionBefore = await page
      .locator('[data-testid="app-open-revision"]')
      .textContent()

    await scrollAwayFromNow(page)
    const scrolledAway = await readNowProbe(page)
    expect(scrolledAway.visible).toBe(false)

    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await expect
      .poll(async () =>
        page.locator('[data-testid="app-open-revision"]').textContent(),
      )
      .not.toBe(revisionBefore)

    await expect
      .poll(async () => (await readNowProbe(page)).visible, {
        timeout: 1_000,
      })
      .toBe(true)
    const after = await readNowProbe(page)
    expect(after.zoom).toBeCloseTo(zoomed.zoom, 5)
  })
})
