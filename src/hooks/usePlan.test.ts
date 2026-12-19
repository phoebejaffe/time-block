import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { usePlan } from './usePlan'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('usePlan', () => {
  it('gives the replacement group a fresh id when removing the last group', () => {
    let plan!: ReturnType<typeof usePlan>
    function Harness() {
      plan = usePlan()
      return null
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => root.render(createElement(Harness)))

    const removedId = plan.plan.groups[0]!.id
    act(() => plan.removeGroup(removedId))

    expect(plan.plan.groups).toHaveLength(1)
    expect(plan.plan.groups[0]!.id).not.toBe(removedId)

    act(() => root.unmount())
    container.remove()
  })
})
