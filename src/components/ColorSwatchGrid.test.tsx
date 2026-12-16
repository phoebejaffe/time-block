import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { BLOCK_COLOR_PRESETS } from '../lib/colors'
import { ColorSwatchGrid } from './ColorSwatchGrid'

const actEnvironment = globalThis as {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

function renderGrid(onPick: (color: string | undefined) => void) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <ColorSwatchGrid
        presets={BLOCK_COLOR_PRESETS}
        value={undefined}
        resetColor="#0f6e56"
        resetLabel="Plan color"
        customValue="#0f6e56"
        onPick={onPick}
      />,
    )
  })
  return {
    container,
    cleanup() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

function colorInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[type="color"]')
  expect(input).not.toBeNull()
  return input!
}

function buttonWithText(
  container: HTMLElement,
  text: string,
): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === text,
  )
}

function inputColor(input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ColorSwatchGrid custom color', () => {
  it('stages native color-input changes until Done is pressed', () => {
    const picks: Array<string | undefined> = []
    const { container, cleanup } = renderGrid((color) => picks.push(color))
    try {
      const input = colorInput(container)
      expect(buttonWithText(container, 'Done')).toBeUndefined()

      act(() => {
        inputColor(input, '#123abc')
      })
      expect(buttonWithText(container, 'Done')).toBeDefined()
      expect(picks).toEqual([])

      act(() => {
        buttonWithText(container, 'Done')!.click()
      })
      expect(picks).toEqual(['#123abc'])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })

  it('discards a staged custom color when Cancel is pressed', () => {
    const picks: Array<string | undefined> = []
    const { container, cleanup } = renderGrid((color) => picks.push(color))
    try {
      const input = colorInput(container)
      act(() => {
        inputColor(input, '#123abc')
      })

      act(() => {
        buttonWithText(container, 'Cancel')!.click()
      })
      expect(picks).toEqual([])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })

  it('keeps preset swatches immediate and clears a staged custom color', () => {
    const picks: Array<string | undefined> = []
    const { container, cleanup } = renderGrid((color) => picks.push(color))
    try {
      const input = colorInput(container)
      act(() => {
        inputColor(input, '#123abc')
      })

      const red = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Red"]',
      )
      expect(red).not.toBeNull()
      act(() => {
        red!.click()
      })
      expect(picks).toEqual([BLOCK_COLOR_PRESETS[0]])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })
})
