import { expect, test } from '@playwright/test'

async function swipeArchivedPlan(
  page: import('@playwright/test').Page,
  points: Array<[number, number]>,
) {
  await page.evaluate(async (swipePoints) => {
    const row = document.querySelector('.archived-plan-row')
    if (!row) throw new Error('missing archived plan row')
    const fire = (
      target: EventTarget,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      x: number,
      y: number,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
        }),
      )
    }
    const [first, ...rest] = swipePoints
    fire(row, 'pointerdown', first![0], first![1])
    for (const [x, y] of rest) {
      await new Promise((resolve) => window.setTimeout(resolve, 16))
      fire(document, 'pointermove', x, y)
    }
    const last = swipePoints[swipePoints.length - 1]!
    await new Promise((resolve) => window.setTimeout(resolve, 16))
    fire(document, 'pointerup', last[0], last[1])
  }, points)
}

async function rowSwipeGeometry(page: import('@playwright/test').Page) {
  const before = await page.locator('.archived-plan-row').first().boundingBox()
  expect(before).not.toBeNull()
  if (!before) throw new Error('missing archived plan row bounds')
  return {
    before,
    startX: before.x + before.width - 24,
    startY: before.y + Math.min(32, before.height / 2),
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?e2e=swipe-archive-delete')
  await expect(page.locator('.archived-plan-row').first()).toBeVisible()
})

test('a short left swipe reveals Delete in the archived plans modal', async ({
  page,
}) => {
  const { startX, startY } = await rowSwipeGeometry(page)

  await swipeArchivedPlan(page, [
    [startX, startY],
    [startX - 30, startY + 2],
    [startX - 68, startY + 3],
  ])

  const action = page.locator('.plan-swipe-action-button').first()
  await expect(action).toHaveText('Delete')
  await action.click()
  await expect(page.getByTestId('archived-count')).toHaveText('1')
  await expect(page.locator('.archived-plan-row')).toHaveCount(1)
})

test('a full left swipe deletes an archived plan without tapping Delete', async ({
  page,
}) => {
  const { before, startX, startY } = await rowSwipeGeometry(page)

  await swipeArchivedPlan(page, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])

  await expect(page.getByTestId('archived-count')).toHaveText('1')
  await expect(page.locator('.archived-plan-row')).toHaveCount(1)
})

test('the collapse consumes the archived row gap before removal', async ({
  page,
}) => {
  const rows = page.locator('.archived-plan-row')
  await expect(rows).toHaveCount(2)
  const followingBefore = await rows.nth(1).boundingBox()
  expect(followingBefore).not.toBeNull()
  if (!followingBefore) return
  const { startX, startY, before } = await rowSwipeGeometry(page)

  await swipeArchivedPlan(page, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])
  await page.waitForFunction(
    () => {
      const row = document.querySelector('.archived-plan-row')
      return row instanceof HTMLElement && row.style.height === '0px'
    },
    undefined,
    { polling: 100 },
  )

  const collapse = await rows.first().evaluate((row) => {
    row.style.transition = 'none'
    const style = window.getComputedStyle(row)
    const parentStyle = row.parentElement
      ? window.getComputedStyle(row.parentElement)
      : null
    return {
      marginBottom: Number.parseFloat(style.marginBottom),
      rowGap: Number.parseFloat(parentStyle?.rowGap ?? '0'),
    }
  })
  const followingNearEnd = await rows.nth(1).boundingBox()
  expect(followingNearEnd).not.toBeNull()
  if (!followingNearEnd) return
  expect(collapse.marginBottom).toBeCloseTo(-collapse.rowGap, 0)

  await expect(page.getByTestId('archived-count')).toHaveText('1')
  const remainingAfter = await page.locator('.archived-plan-row').first().boundingBox()
  expect(remainingAfter).not.toBeNull()
  if (!remainingAfter) return
  expect(Math.abs(remainingAfter.y - followingNearEnd.y)).toBeLessThan(1.5)
  expect(remainingAfter.y).toBeLessThan(followingBefore.y)
})

test('release visibly animates the row off before removal', async ({ page }) => {
  const { before, startX, startY } = await rowSwipeGeometry(page)
  const result = await page.evaluate(async (swipePoints) => {
    const row = document.querySelector('.archived-plan-row')
    if (!(row instanceof HTMLElement)) throw new Error('missing row')
    const fire = (
      target: EventTarget,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      x: number,
      y: number,
    ) => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
        }),
      )
    }
    const tx = () => {
      const value = window.getComputedStyle(row).transform
      const match = value.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*([^,]+),/)
      return match ? Number(match[1]) : 0
    }
    const [first, ...rest] = swipePoints
    fire(row, 'pointerdown', first![0], first![1])
    for (const [x, y] of rest) {
      await new Promise((resolve) => window.setTimeout(resolve, 16))
      fire(document, 'pointermove', x, y)
    }
    const last = swipePoints[swipePoints.length - 1]!
    await new Promise((resolve) => window.setTimeout(resolve, 16))
    fire(document, 'pointerup', last[0], last[1])

    const width = row.getBoundingClientRect().width
    const samples: Array<{ at: number; tx: number }> = []
    let probe = 'missing'
    const started = performance.now()
    const sample = () => {
      samples.push({ at: performance.now() - started, tx: tx() })
    }
    const probeAction = () => {
      const action = row.querySelector('.plan-swipe-action')
      if (!(action instanceof HTMLElement)) return
      const rect = action.getBoundingClientRect()
      const hit = document.elementFromPoint(
        rect.right - 8,
        rect.top + rect.height / 2,
      )
      probe = hit?.closest('.plan-swipe-action-button')
        ? 'action-button'
        : hit instanceof HTMLElement
          ? hit.className || hit.tagName
          : 'nothing'
    }
    sample()
    window.setTimeout(sample, 50)
    window.setTimeout(() => {
      sample()
      probeAction()
    }, 100)
    await new Promise((resolve) => window.setTimeout(resolve, 130))
    return { samples, width, probe }
  }, [
    [startX, startY],
    [startX - 80, startY + 2],
    [startX - before.width * 0.62, startY + 4],
  ])

  const initial = result.samples[0]!.tx
  const target = -(result.width + 32)
  const progress = (tx: number) => (tx - initial) / (target - initial)
  const at50 = result.samples[1]!
  const at100 = result.samples[2]!
  expect(at50.at).toBeLessThan(90)
  expect(progress(at50.tx)).toBeLessThan(0.6)
  expect(at100.at).toBeLessThan(140)
  expect(progress(at100.tx)).toBeGreaterThan(0.15)
  expect(progress(at100.tx)).toBeLessThan(0.8)
  expect(result.samples.length).toBe(3)
  expect(result.probe).toBe('action-button')
})
