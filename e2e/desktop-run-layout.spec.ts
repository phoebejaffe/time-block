import { expect, test } from '@playwright/test'

test('desktop plan height and reveal center account for the run tray', async ({
  page,
}) => {
  await page.goto('/?e2e=desktop-run-layout')
  await expect(page.locator('.run-tray')).toBeVisible()
  await expect(
    page.locator('[data-group-id="e2e-desktop-running"]'),
  ).toBeVisible()

  // The reveal uses smooth scrolling; give it time to settle before measuring.
  await page.waitForTimeout(900)

  const metrics = await page.evaluate(() => {
    const sidebar = document.querySelector('.task-sidebar')
    const group = document.querySelector('[data-group-id="e2e-desktop-running"]')
    const trayDock = document.querySelector('.run-tray-dock')
    if (!sidebar || !group || !trayDock) return null
    const sidebarRect = sidebar.getBoundingClientRect()
    const groupRect = group.getBoundingClientRect()
    const trayRect = trayDock.getBoundingClientRect()
    return {
      sidebarTop: sidebarRect.top,
      sidebarBottom: sidebarRect.bottom,
      groupTop: groupRect.top,
      groupBottom: groupRect.bottom,
      groupCenter: groupRect.top + groupRect.height / 2,
      trayTop: trayRect.top,
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return

  const visibleBottom = metrics.trayTop - 8
  expect(metrics.groupBottom).toBeLessThanOrEqual(visibleBottom + 1)

  const visibleCenter = (metrics.sidebarTop + visibleBottom) / 2
  expect(Math.abs(metrics.groupCenter - visibleCenter)).toBeLessThanOrEqual(8)
})
