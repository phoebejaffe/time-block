import { expect, test } from '@playwright/test'

async function pointer(
  page: import('@playwright/test').Page,
  type: 'down' | 'move' | 'up',
  point: { x: number; y: number },
) {
  await page.evaluate(({ type, x, y }) => {
    const event = new PointerEvent(`pointer${type}`, {
      bubbles: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      buttons: type === 'up' ? 0 : 1,
    })
    if (type === 'down') {
      document.elementFromPoint(x, y)?.dispatchEvent(event)
    } else {
      document.dispatchEvent(event)
    }
  }, { type, ...point })
}

async function dragTaskBeforeThird(page: import('@playwright/test').Page) {
  const panel = page.locator('.e2e-harness-panel')
  const first = page.locator('[data-task-id]').first().locator('.task-card-main')
  const third = page.locator('[data-task-id]').nth(2)
  // Starting a run smooth-scrolls the current block to the center of the
  // task list (run follow), which pushes the first tasks out of view. The
  // centering is a one-shot per run start, so wait until the first task's
  // position has been stable across a window longer than the scroll can
  // take to start animating — then scroll it back into view instantly and
  // measure. Measuring before the animation settles uses stale positions,
  // and the synthetic pointerdown lands on nothing.
  await expect
    .poll(
      async () => {
        const samples: Array<number | undefined> = []
        for (let i = 0; i < 3; i++) {
          samples.push((await first.boundingBox())?.y)
          await page.waitForTimeout(120)
        }
        return (
          samples[0] != null &&
          samples[0] === samples[1] &&
          samples[1] === samples[2]
        )
      },
      { timeout: 10_000 },
    )
    .toBe(true)
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await first.scrollIntoViewIfNeeded()
  const firstBox = await first.boundingBox()
  const thirdBox = await third.boundingBox()
  expect(firstBox).not.toBeNull()
  expect(thirdBox).not.toBeNull()
  const start = { x: firstBox!.x + 12, y: firstBox!.y + 12 }
  const target = { x: thirdBox!.x + 12, y: thirdBox!.y + 2 }
  // The hold must clear REORDER_TOUCH_HOLD_MS (150ms) before the first
  // move arrives — a single jump move that lands early aborts the gesture
  // for good. Leave a wide margin for slow CI timers.
  await pointer(page, 'down', start)
  await page.waitForTimeout(300)
  await pointer(page, 'move', target)
  await pointer(page, 'up', target)
  await expect(page.locator('[data-task-id]').nth(1).locator('.task-title-text')).toHaveText('Task 1')
}

test.describe('mobile task dragging and scrolling', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('reorders a task by touch drag in planning mode', async ({ page }) => {
    await dragTaskBeforeThird(page)
  })

  test('reorders a task by touch drag while running', async ({ page }) => {
    await page.getByRole('button', { name: 'Start run' }).click()
    await dragTaskBeforeThird(page)
  })

  test('scrolls when swiping from a task title before the hold delay', async ({ page }) => {
    const scrollContainer = page.locator('.block-group .task-list')
    const title = page.locator('[data-task-id]').nth(8).locator('.task-card-main')
    await scrollContainer.evaluate((element) => {
      element.scrollTop = 200
    })
    const before = await scrollContainer.evaluate((element) => element.scrollTop)
    expect(before).toBeGreaterThan(0)
    const box = await title.boundingBox()
    expect(box).not.toBeNull()
    const point = { x: box!.x + 12, y: box!.y + 12 }
    await pointer(page, 'down', point)
    await page.waitForTimeout(40)
    await pointer(page, 'move', { x: point.x, y: point.y + 80 })
    await pointer(page, 'up', { x: point.x, y: point.y + 80 })
    const after = await scrollContainer.evaluate((element) => element.scrollTop)
    expect(after).toBeLessThan(before)
    await expect(page.locator('[data-task-id]').first().locator('.task-title-text')).toHaveText('Task 1')
  })

  test('keeps the empty part of a task row scrollable', async ({ page }) => {
    const row = page.locator('[data-task-id]').first()
    await expect(row).toHaveCSS('touch-action', 'pan-y')
    await expect(row.locator('.task-card-main')).toHaveCSS('touch-action', 'none')
  })

  test('reorders a library block by touch drag', async ({ page }) => {
    await page.getByRole('button', { name: 'Open block library' }).click()
    const first = page.locator('[data-block-id]').first().locator('.task-card-main')
    const third = page.locator('[data-block-id]').nth(2)
    const firstBox = await first.boundingBox()
    const thirdBox = await third.boundingBox()
    expect(firstBox).not.toBeNull()
    expect(thirdBox).not.toBeNull()
    const start = { x: firstBox!.x + 12, y: firstBox!.y + 12 }
    const target = { x: thirdBox!.x + 12, y: thirdBox!.y + 2 }
    await pointer(page, 'down', start)
    await page.waitForTimeout(170)
    await pointer(page, 'move', target)
    await pointer(page, 'up', target)
    await expect(page.locator('[data-block-id]').nth(1).locator('.task-title-text')).toHaveText('Library 1')
  })
})
