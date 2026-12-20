import { expect, test } from '@playwright/test'

test('desktop typing replaces the anchor time as a complete value', async ({
  page,
}) => {
  const afternoon = new Date()
  afternoon.setHours(15, 0, 0, 0)
  await page.clock.install({ time: afternoon })
  await page.goto('/?e2e=toggle-day')

  const input = page.locator('.stack-anchor-row .stack-anchor-time input').first()
  const display = page
    .locator('.stack-anchor-row .stack-anchor-time-display')
    .first()

  await expect(input).toHaveAttribute('type', 'text')
  await input.click()
  await expect
    .poll(() =>
      input.evaluate((el) => [
        (el as HTMLInputElement).selectionStart,
        (el as HTMLInputElement).selectionEnd,
      ]),
    )
    .toEqual([0, '10:00 PM'.length])
  const selectionStyle = await input.evaluate((el) => {
    const style = getComputedStyle(el, '::selection')
    return {
      background: style.backgroundColor,
      color: style.color,
      inputColor: getComputedStyle(el).color,
    }
  })
  expect(selectionStyle.background).not.toBe('rgba(0, 0, 0, 0)')
  expect(selectionStyle.color).not.toBe(selectionStyle.inputColor)

  await page.keyboard.type('12:15')
  await expect(display).toHaveText('12:15 PM')
  await expect(input).toHaveValue('12:15')

  // Starting another numeric entry while the completed time is still focused
  // replaces it instead of appending digits to it.
  await page.keyboard.type('12:10')
  await input.blur()
  await expect(display).toHaveText('12:10 PM')
  await expect(input).toHaveValue('12:10 PM')
})
