import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlockGroup, createTask } from '../lib/tasks'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { useNativeBridge } from './useNativeBridge'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const native = vi.hoisted(() => ({
  endLiveActivity: vi.fn(async () => {}),
  pushSnapshot: vi.fn(async () => {}),
  cancelAllBlockNotifications: vi.fn(async () => {}),
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}))

vi.mock('../lib/platform', () => ({ isIOS: () => true }))

vi.mock('../lib/nativeBridge', () => ({
  TimeBlockBridge: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    consumePendingActions: vi.fn(async () => ({ actions: [] })),
    configureLaPublish: vi.fn(async () => {}),
    endLiveActivity: native.endLiveActivity,
    getPushToStartToken: vi.fn(async () => ({ token: null })),
    pushSnapshot: native.pushSnapshot,
    startLiveActivity: vi.fn(async () => {}),
    syncLiveActivityTokens: vi.fn(async () => {}),
    updateLiveActivity: vi.fn(async () => ({ count: 0 })),
  },
  serializeActivity: vi.fn(() => '{}'),
  serializeSnapshot: vi.fn(() => '{}'),
}))

vi.mock('../lib/iosNotifications', () => ({
  cancelAllBlockNotifications: native.cancelAllBlockNotifications,
  listenBlockActions: vi.fn(async () => ({ remove: vi.fn() })),
  registerBlockActionType: vi.fn(async () => {}),
}))

vi.mock('../lib/deviceIdentity', () => ({
  getDeviceIdentity: vi.fn(async () => ({
    deviceId: 'device-1',
    platform: 'ios',
    label: 'iPhone',
  })),
}))

vi.mock('../lib/laPush', () => ({
  LA_ENDPOINT: null,
  endLiveActivityPush: vi.fn(async () => {}),
  publishLiveActivityPush: vi.fn(async () => ({ deadToken: false })),
}))

function renderBridge(groups: ReturnType<typeof createBlockGroup>[] = []) {
  let setReady!: (ready: boolean) => void
  function Harness() {
    const [executionStateReady, updateReady] = useState(false)
    setReady = updateReady
    useNativeBridge({
      groups,
      executingGroupId: null,
      signedIn: true,
      executionStateReady,
      onAction: () => {},
    })
    return null
  }

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(createElement(Harness)))
  return {
    setReady(ready: boolean) {
      act(() => setReady(ready))
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

describe('useNativeBridge execution reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('waits for synced execution state, then retires persisted activities when idle', async () => {
    const group = createBlockGroup({
      id: 'planned-group',
      name: 'Planned but not started',
      tasks: [createTask({ id: 'task-1', title: 'Focus', durationMinutes: 30 })],
    })
    const bridge = renderBridge([group])

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(native.endLiveActivity).not.toHaveBeenCalled()

    bridge.setReady(true)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(native.endLiveActivity).toHaveBeenCalledTimes(1)
    expect(TimeBlockBridge.startLiveActivity).not.toHaveBeenCalled()
    bridge.unmount()
  })
})
