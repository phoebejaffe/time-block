import type { Page } from '@playwright/test'

export async function pauseClockAtCurrentTime(page: Page) {
  await page.evaluate(async () => {
    type ClockController = {
      pauseAt: (time: number) => Promise<number>
    }
    const controller = (
      globalThis as typeof globalThis & {
        __pwClock?: { controller?: ClockController }
      }
    ).__pwClock?.controller
    if (!controller) {
      throw new Error('Playwright clock controller is not installed')
    }
    await controller.pauseAt(Date.now())
  })
}
