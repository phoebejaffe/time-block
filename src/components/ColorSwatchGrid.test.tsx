import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { BLOCK_COLOR_PRESETS } from '../lib/colors'
import { ColorSwatchGrid } from './ColorSwatchGrid'

function renderGrid(
  onPick: (color: string | undefined) => void,
  onPreview: (color: string | undefined) => void,
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  function Harness() {
    const [value, setValue] = useState<string | undefined>()
    return (
      <ColorSwatchGrid
        presets={BLOCK_COLOR_PRESETS}
        value={value}
        resetColor="#0f6e56"
        resetLabel="Plan color"
        customValue={value ?? '#0f6e56'}
        onPick={(color) => {
          setValue(color)
          onPick(color)
        }}
        onPreview={(color) => {
          setValue(color)
          onPreview(color)
        }}
      />
    )
  }

  act(() => {
    root.render(<Harness />)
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
  it('previews native color-input changes before Done is pressed', () => {
    const picks: Array<string | undefined> = []
    const previews: Array<string | undefined> = []
    const { container, cleanup } = renderGrid(
      (color) => picks.push(color),
      (color) => previews.push(color),
    )
    try {
      const input = colorInput(container)
      expect(buttonWithText(container, 'Done')).toBeUndefined()

      act(() => {
        inputColor(input, '#123abc')
      })
      expect(buttonWithText(container, 'Done')).toBeDefined()
      expect(previews).toEqual(['#123abc'])
      expect(picks).toEqual([])

      act(() => {
        inputColor(input, '#2244cc')
      })
      expect(previews).toEqual(['#123abc', '#2244cc'])

      act(() => {
        buttonWithText(container, 'Done')!.click()
      })
      expect(picks).toEqual(['#2244cc'])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })

  it('restores the original color when Cancel is pressed', () => {
    const picks: Array<string | undefined> = []
    const previews: Array<string | undefined> = []
    const { container, cleanup } = renderGrid(
      (color) => picks.push(color),
      (color) => previews.push(color),
    )
    try {
      const input = colorInput(container)
      act(() => {
        inputColor(input, '#123abc')
      })
      act(() => {
        inputColor(input, '#2244cc')
      })

      act(() => {
        buttonWithText(container, 'Cancel')!.click()
      })
      expect(previews).toEqual(['#123abc', '#2244cc', undefined])
      expect(picks).toEqual([])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })

  it('restores the original color when the grid is dismissed mid-pick', () => {
    const picks: Array<string | undefined> = []
    const previews: Array<string | undefined> = []
    const { container, cleanup } = renderGrid(
      (color) => picks.push(color),
      (color) => previews.push(color),
    )
    const input = colorInput(container)
    act(() => {
      inputColor(input, '#123abc')
    })

    cleanup()
    expect(previews).toEqual(['#123abc', undefined])
    expect(picks).toEqual([])
  })

  it('keeps preset swatches immediate and clears a custom color preview', () => {
    const picks: Array<string | undefined> = []
    const previews: Array<string | undefined> = []
    const { container, cleanup } = renderGrid(
      (color) => picks.push(color),
      (color) => previews.push(color),
    )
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
      expect(previews).toEqual(['#123abc'])
      expect(picks).toEqual([BLOCK_COLOR_PRESETS[0]])
      expect(buttonWithText(container, 'Done')).toBeUndefined()
    } finally {
      cleanup()
    }
  })
})
