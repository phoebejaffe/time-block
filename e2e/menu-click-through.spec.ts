import { expect, test } from '@playwright/test'

// Menu items activate on pointerdown and the menu unmounts immediately.
// WebKit still dispatches the gesture's trailing click, which then lands on
// whatever row sits behind the menu's former position (desktop Chromium
// suppresses it, so Playwright can't reproduce it with real input — the
// trailing click is simulated here the way WebKit dispatches it). That click
// must be swallowed rather than open the row's editor.
test('move down does not click through to a block behind the menu', async ({ page }) => {
  await page.goto('/?e2e=menu-click-through')
  await page.getByRole('button', { name: 'Plan options' }).click()

  const moveDown = page.getByRole('menuitem', { name: 'Move down' })
  await expect(moveDown).toBeVisible()
  const box = await moveDown.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width / 2
  const y = box!.y + 4
  await page.mouse.click(x, y)

  await expect(page.getByTestId('move-down-count')).toHaveText('1')
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toHaveCount(0)

  await page.evaluate(([cx, cy]) => {
    const el = document.elementFromPoint(cx, cy)
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }, [x, y])

  await expect(page.locator('.task-form')).toHaveCount(0)
})
