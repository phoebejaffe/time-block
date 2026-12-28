import { expect, test } from '@playwright/test'

test('desktop plan height and reveal center account for the run tray', async ({
  page,
}) => {
  await page.goto('/?e2e=desktop-run-layout')
  await expect(page.locator('.run-tray')).toBeVisible()
  await expect(
    page.locator('[data-group-id="e2e-desktop-running"]'),
  ).toBeVisible()

  // The reveal uses smooth scrolling; wait for the card to reach the
  // reduced lane's center instead of relying on a fixed animation duration.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const sidebar = document.querySelector('.task-sidebar')
          const group = document.querySelector(
            '[data-group-id="e2e-desktop-running"]',
          )
          const trayDock = document.querySelector('.run-tray-dock')
          if (!sidebar || !group || !trayDock) return Number.POSITIVE_INFINITY
          const groupRect = group.getBoundingClientRect()
          const visibleBottom = trayDock.getBoundingClientRect().top - 8
          const visibleCenter =
            (sidebar.getBoundingClientRect().top + visibleBottom) / 2
          return Math.abs(
            groupRect.top + groupRect.height / 2 - visibleCenter,
          )
        }),
      { timeout: 7_000 },
    )
    .toBeLessThanOrEqual(8)

  const metrics = await page.evaluate(() => {
    const sidebar = document.querySelector('.task-sidebar')
    const groups = document.querySelector('.block-groups')
    const group = document.querySelector('[data-group-id="e2e-desktop-running"]')
    const trayDock = document.querySelector('.run-tray-dock')
    if (!sidebar || !groups || !group || !trayDock) return null
    const sidebarRect = sidebar.getBoundingClientRect()
    const groupsRect = groups.getBoundingClientRect()
    const groupRect = group.getBoundingClientRect()
    const trayRect = trayDock.getBoundingClientRect()
    return {
      sidebarTop: sidebarRect.top,
      groupsHeight: groupsRect.height,
      groupHeight: groupRect.height,
      groupBottom: groupRect.bottom,
      groupCenter: groupRect.top + groupRect.height / 2,
      trayTop: trayRect.top,
      trayShadow: getComputedStyle(
        document.querySelector('.run-tray')!,
      ).boxShadow,
      compactTrayClearance: Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          '--run-dock-compact-top',
        ),
      ),
    }
  })
  expect(metrics).not.toBeNull()
  if (!metrics) return

  const visibleBottom = metrics.trayTop - 8
  expect(metrics.groupBottom).toBeLessThanOrEqual(visibleBottom + 1)

  const expectedHeight =
    metrics.groupsHeight - metrics.compactTrayClearance - 8 + 48
  expect(Math.abs(metrics.groupHeight - expectedHeight)).toBeLessThanOrEqual(1)

  const visibleCenter = (metrics.sidebarTop + visibleBottom) / 2
  expect(Math.abs(metrics.groupCenter - visibleCenter)).toBeLessThanOrEqual(8)
  expect(metrics.trayShadow).toContain('-2px 18px')
  expect(metrics.trayShadow).not.toContain('-3px 30px')
})
