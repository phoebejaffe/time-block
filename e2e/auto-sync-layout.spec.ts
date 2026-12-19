import { expect, test, type Locator } from '@playwright/test'

async function addRowGeometry(row: Locator) {
  return row.evaluate((el) => {
    const rowRect = el.getBoundingClientRect()
    const boxes = [...el.querySelectorAll('.task-new-trigger, .task-new-commit')].map(
      (node) => {
        const rect = node.getBoundingClientRect()
        const labelRect = node
          .querySelector('.task-new-trigger-label, .task-new-commit-label')
          ?.getBoundingClientRect()
        return {
          text: node.textContent?.trim() ?? '',
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          centerY: rect.top + rect.height / 2,
          labelOutside: Boolean(
            labelRect &&
              (labelRect.left < rect.left - 1 || labelRect.right > rect.right + 1),
          ),
        }
      },
    )
    let overlapCount = 0
    for (let a = 0; a < boxes.length; a += 1) {
      for (let b = a + 1; b < boxes.length; b += 1) {
        const xOverlap = Math.min(boxes[a].right, boxes[b].right) - Math.max(boxes[a].left, boxes[b].left)
        const yOverlap = Math.min(boxes[a].bottom, boxes[b].bottom) - Math.max(boxes[a].top, boxes[b].top)
        if (xOverlap > 1 && yOverlap > 1) overlapCount += 1
      }
    }
    return {
      boxes,
      overlapCount,
      rowLeft: rowRect.left,
      rowRight: rowRect.right,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }
  })
}

test('wide auto-sync add row preserves the existing trigger spacing', async ({ page }) => {
  await page.goto('/?e2e=mobile-layout-autosync')

  const row = page.locator('[data-group-id="e2e-mobile-running"] .task-new-row')
  await expect(row.locator('.task-new-commit')).toContainText('Auto-sync')
  const geometry = await addRowGeometry(row)

  expect(geometry.boxes).toHaveLength(3)
  const [library, custom, commit] = geometry.boxes
  expect(custom.left - library.right).toBeGreaterThan(13)
  expect(custom.left - library.right).toBeLessThan(14.5)
  expect(commit.left).toBeGreaterThan(custom.right)
  expect(geometry.boxes.some((box) => box.labelOutside)).toBe(false)
  const centerYs = geometry.boxes.map((box) => box.centerY)
  expect(Math.max(...centerYs) - Math.min(...centerYs)).toBeLessThan(1)
})

test('narrow auto-sync add row stays on one row without overlapping', async ({ page }) => {
  await page.goto('/?e2e=mobile-layout-autosync')

  const row = page.locator('[data-group-id="e2e-mobile-running"] .task-new-row')
  const commit = row.locator('.task-new-commit')
  await expect(commit).toBeVisible()
  await expect(commit).toContainText('Auto-sync')

  for (const width of [240, 180]) {
    await page.setViewportSize({ width, height: 760 })
    const geometry = await addRowGeometry(row)

    expect(geometry.boxes).toHaveLength(3)
    expect(geometry.overlapCount).toBe(0)
    expect(geometry.boxes.some((box) => box.labelOutside)).toBe(false)
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1)
    const centerYs = geometry.boxes.map((box) => box.centerY)
    expect(Math.max(...centerYs) - Math.min(...centerYs)).toBeLessThan(1)
    for (const box of geometry.boxes) {
      expect(box.left).toBeGreaterThanOrEqual(geometry.rowLeft - 1)
      expect(box.right).toBeLessThanOrEqual(geometry.rowRight + 1)
    }
  }
})
