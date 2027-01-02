import {
  act,
  createElement,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlockGroup, createTask } from '../lib/tasks'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { endLiveActivityPush, publishLiveActivityPush } from '../lib/laPush'
import { useNativeBridge } from './useNativeBridge'
import { resetDiagnosticRepeatState } from '../lib/appDiagnostics'

const native = vi.hoisted(() => ({
  endLiveActivity: vi.fn(async () => {}),
  pushSnapshot: vi.fn(async () => {}),
  cancelAllBlockNotifications: vi.fn(async () => {}),
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => {}) })),
  },
}))

vi.mock('../lib/platform', () => ({ isIOS: () => true }))

vi.mock('../lib/nativeBridge', () => ({
  isPendingAction: (value: unknown) =>
    Boolean(
      value &&
        typeof value === 'object' &&
        typeof (value as { type?: unknown }).type === 'string',
    ),
  isLaPushRegistration: (value: unknown) =>
    Boolean(
      value &&
        typeof value === 'object' &&
        typeof (value as { activityId?: unknown }).activityId === 'string' &&
        typeof (value as { token?: unknown }).token === 'string',
    ),
  isLaPushToStartToken: (value: unknown) =>
    Boolean(
      value &&
        typeof value === 'object' &&
        ((value as { token?: unknown }).token === null ||
          typeof (value as { token?: unknown }).token === 'string'),
    ),
  TimeBlockBridge: {
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => {}) })),
    consumePendingActions: vi.fn(async () => ({ actions: [] })),
    configureLaPublish: vi.fn(async () => {}),
    endLiveActivity: native.endLiveActivity,
    getPushToStartToken: vi.fn(async () => ({ token: null })),
    pushSnapshot: native.pushSnapshot,
    setLiveActivityPublishBackgroundWork: vi.fn(async () => {}),
    startLiveActivity: vi.fn(async () => {}),
    syncLiveActivityTokens: vi.fn(async () => {}),
    updateLiveActivity: vi.fn(async () => ({ count: 0 })),
  },
  serializeActivity: vi.fn(() => '{}'),
  serializeSnapshot: vi.fn(() => '{}'),
}))

vi.mock('../lib/iosNotifications', () => ({
  cancelAllBlockNotifications: native.cancelAllBlockNotifications,
  listenBlockActions: vi.fn(async () => ({
    remove: vi.fn(async () => {}),
  })),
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
  LA_ENDPOINT: 'https://la.test',
  endLiveActivityPush: vi.fn(async () => {}),
  publishLiveActivityPush: vi.fn(
    async (): Promise<{ deadToken: boolean; endedRun?: true }> => ({
      deadToken: false,
    }),
  ),
}))

vi.mock('../lib/firebase', () => ({
  getFirebaseAuth: () => ({ currentUser: { uid: 'u1' } }),
  isFirebaseConfigured: () => true,
}))

function renderBridge(groups: ReturnType<typeof createBlockGroup>[] = []) {
  let setReady!: (ready: boolean) => void
  function Harness() {
    const [executionStateReady, updateReady] = useState(false)
    setReady = updateReady
    useNativeBridge({
      groups,
      executingGroupId: null,
      executionRunId: null,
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

function renderRunBridge(
  options: {
    liveActivityEnabled?: boolean
    groups?: ReturnType<typeof createBlockGroup>[]
  } = {},
) {
  let setExecution!: (value: { groupId: string; runId: string } | null) => void
  let setGroups!: Dispatch<
    SetStateAction<ReturnType<typeof createBlockGroup>[]>
  >
  function Harness() {
    const [execution, updateExecution] = useState<{
      groupId: string
      runId: string
    } | null>({ groupId: 'group-1', runId: 'run-1' })
    const [groups, updateGroups] = useState(() =>
      options.groups ?? [
        createBlockGroup({
          id: 'group-1',
          tasks: [createTask({ id: 'task-1', title: 'Focus', durationMinutes: 60 })],
          anchor: {
            kind: 'start',
            at: new Date(Date.now() - 5 * 60_000).toISOString(),
          },
        }),
      ],
    )
    setExecution = updateExecution
    setGroups = updateGroups
    useNativeBridge({
      groups,
      executingGroupId: execution?.groupId ?? null,
      executionRunId: execution?.runId ?? null,
      signedIn: true,
      executionStateReady: true,
      executionLiveActivityEnabled: options.liveActivityEnabled ?? true,
      onAction: () => {},
    })
    return null
  }

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(createElement(Harness)))
  return {
    endRun() {
      act(() => setExecution(null))
    },
    renameFirstBlock(title: string) {
      act(() =>
        setGroups((current) =>
          current.map((group, index) =>
            index === 0
              ? {
                  ...group,
                  tasks: group.tasks.map((task, taskIndex) =>
                    taskIndex === 0 ? { ...task, title } : task,
                  ),
                }
              : group,
          ),
        ),
      )
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('useNativeBridge execution reconciliation', () => {
  it('removes a listener that registers after the effect unmounts', async () => {
    const pending = deferred<{ remove: () => Promise<void> }>()
    const remove = vi.fn(async () => {})
    vi.mocked(TimeBlockBridge.addListener).mockReturnValueOnce(
      pending.promise as never,
    )
    const bridge = renderBridge()

    bridge.unmount()
    await act(async () => {
      pending.resolve({ remove })
      await pending.promise
      await Promise.resolve()
    })

    expect(remove).toHaveBeenCalledOnce()
  })

  it('handles listener registration rejection', async () => {
    vi.mocked(TimeBlockBridge.addListener).mockRejectedValueOnce(
      new Error('bridge unavailable'),
    )
    const bridge = renderBridge()

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    bridge.unmount()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('VITE_LA_ENDPOINT', 'https://la.test')
    localStorage.clear()
    resetDiagnosticRepeatState()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    document.body.innerHTML = ''
  })

  it('configures native publishing with the resolved endpoint and logs its source', async () => {
    const bridge = renderBridge([])
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(TimeBlockBridge.configureLaPublish).toHaveBeenCalledWith({
      endpoint: 'https://la.test',
      uid: 'u1',
    })
    const diagnostics = localStorage.getItem('timeblock.appDiagnostics.v1') ?? ''
    expect(diagnostics).toContain('la:endpoint-config')
    expect(diagnostics).toContain('"source":"env-override"')
    expect(diagnostics).not.toContain('https://la.test')
    bridge.unmount()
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
    expect(native.endLiveActivity).toHaveBeenCalledWith({ activityOnly: true })
    expect(TimeBlockBridge.startLiveActivity).not.toHaveBeenCalled()
    bridge.unmount()
  })


  it('backs off repeated identical Live Activity start failures', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    try {
      vi.mocked(TimeBlockBridge.startLiveActivity).mockRejectedValue(
        new Error('Payload maximum size exceeded'),
      )
      const bridge = renderRunBridge()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(TimeBlockBridge.startLiveActivity).toHaveBeenCalledTimes(1)

      for (let step = 0; step < 6; step++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(4_000)
        })
      }
      expect(TimeBlockBridge.startLiveActivity).toHaveBeenCalledTimes(3)

      bridge.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries immediately when the rendered content changes after a start failure', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    try {
      vi.mocked(TimeBlockBridge.startLiveActivity).mockRejectedValue(
        new Error('Payload maximum size exceeded'),
      )
      const bridge = renderRunBridge()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(TimeBlockBridge.startLiveActivity).toHaveBeenCalledTimes(1)

      bridge.renameFirstBlock('Changed focus')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })
      expect(TimeBlockBridge.startLiveActivity).toHaveBeenCalledTimes(2)

      bridge.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists a run-scoped Live Activity end when the publish fails', async () => {
    vi.mocked(endLiveActivityPush).mockRejectedValueOnce(new Error('offline'))
    const bridge = renderRunBridge()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    bridge.endRun()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(endLiveActivityPush).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' }),
    )
    const raw = globalThis.localStorage.getItem('time-block:la-end-outbox:v1')
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw!)).toEqual([
      expect.objectContaining({ runId: 'run-1' }),
    ])
    bridge.unmount()
  })

  it('mirrors pending and in-flight Live Activity registration to native background work', async () => {
    const pendingPublish = deferred<{ deadToken: boolean }>()
    vi.mocked(publishLiveActivityPush).mockReturnValueOnce(pendingPublish.promise)
    const group = createBlockGroup({
      id: 'group-1',
      name: 'Focus',
      tasks: [createTask({ id: 'task-1', title: 'Focus', durationMinutes: 30 })],
    })
    const bridge = renderRunBridge({ groups: [group] })

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(
      vi.mocked(TimeBlockBridge.setLiveActivityPublishBackgroundWork),
    ).toHaveBeenLastCalledWith({ active: true })
    vi.mocked(TimeBlockBridge.setLiveActivityPublishBackgroundWork).mockClear()

    const addListenerCalls = vi.mocked(TimeBlockBridge.addListener).mock
      .calls as unknown as Array<
      [
        string,
        (event: { activityId: string; token: string; env: 'sandbox' }) => void,
      ]
    >
    const tokenListener = addListenerCalls.find(
      ([eventName]) => eventName === 'laPushToken',
    )?.[1]
    expect(tokenListener).toBeTruthy()
    act(() =>
      tokenListener?.({
        activityId: 'activity-1',
        token: 'token-1',
        env: 'sandbox',
      }),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(publishLiveActivityPush).toHaveBeenCalled()

    bridge.endRun()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(
      vi.mocked(TimeBlockBridge.setLiveActivityPublishBackgroundWork),
    ).not.toHaveBeenCalledWith({ active: false })

    await act(async () => {
      pendingPublish.resolve({ deadToken: false })
      await pendingPublish.promise
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(
      vi.mocked(TimeBlockBridge.setLiveActivityPublishBackgroundWork),
    ).toHaveBeenLastCalledWith({ active: false })
    bridge.unmount()
  })

  it('repairs execution when the backend suppresses a publish for an ended run', async () => {
    const onRunEndSuppressed = vi.fn()
    vi.mocked(publishLiveActivityPush).mockResolvedValueOnce({
      deadToken: false,
      endedRun: true,
    })
    const group = createBlockGroup({
      id: 'group-1',
      tasks: [createTask({ id: 'task-1', title: 'Focus', durationMinutes: 30 })],
    })

    function Harness() {
      useNativeBridge({
        groups: [group],
        runs: [{
          runId: 'run-1',
          groupId: 'group-1',
          ownerDeviceId: 'owner-1',
          startedAt: '2026-10-01T10:00:00.000Z',
        }],
        signedIn: true,
        executionStateReady: true,
        onAction: () => {},
        onRunEndSuppressed,
      })
      return null
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => root.render(createElement(Harness)))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    const addListenerCalls = vi.mocked(TimeBlockBridge.addListener).mock
      .calls as unknown as Array<
      [
        string,
        (event: { activityId: string; token: string; env: 'sandbox' }) => void,
      ]
    >
    const tokenListener = addListenerCalls.find(
      ([eventName]) => eventName === 'laPushToken',
    )?.[1]
    expect(tokenListener).toBeTruthy()
    act(() =>
      tokenListener?.({
        activityId: 'activity-1',
        token: 'token-1',
        env: 'sandbox',
      }),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(publishLiveActivityPush).toHaveBeenCalled()
    expect(onRunEndSuppressed).toHaveBeenCalledWith({
      runId: 'run-1',
      groupId: 'group-1',
      ownerDeviceId: 'owner-1',
      startedAt: '2026-10-01T10:00:00.000Z',
    })

    act(() => root.unmount())
    container.remove()
  })

  it('uses activity-scoped cleanup when the Live Activity setting is off', async () => {
    globalThis.localStorage.setItem(
      'time-block:la-active-run:v1',
      JSON.stringify({
        runId: 'run-1',
        activityId: 'activity-1',
        updatedAt: '2026-10-01T10:00:00.000Z',
      }),
    )
    const bridge = renderRunBridge({ liveActivityEnabled: false })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(native.endLiveActivity).toHaveBeenCalledWith({ activityOnly: true })
    expect(endLiveActivityPush).toHaveBeenCalledWith(
      expect.objectContaining({
        activityId: 'activity-1',
        activityOnly: true,
      }),
    )
    expect(endLiveActivityPush).not.toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' }),
    )
    bridge.unmount()
  })

  it('starts independent Live Activities for concurrent runs and ends only the finished run', async () => {
    const first = createBlockGroup({
      id: 'group-1',
      name: 'First',
      tasks: [createTask({ id: 'task-1', title: 'Focus', durationMinutes: 60 })],
      anchor: {
        kind: 'start',
        at: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    })
    const second = createBlockGroup({
      id: 'group-2',
      name: 'Second',
      tasks: [createTask({ id: 'task-2', title: 'Errand', durationMinutes: 60 })],
      anchor: {
        kind: 'start',
        at: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    })
    let setRuns!: Dispatch<SetStateAction<Array<{ runId: string; groupId: string }>>>
    function Harness() {
      const [activeRuns, updateRuns] = useState([
        { runId: 'run-1', groupId: 'group-1' },
        { runId: 'run-2', groupId: 'group-2' },
      ])
      setRuns = updateRuns
      useNativeBridge({
        groups: [first, second],
        runs: activeRuns,
        signedIn: true,
        executionStateReady: true,
        onAction: () => {},
      })
      return null
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => root.render(createElement(Harness)))

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(vi.mocked(TimeBlockBridge.startLiveActivity).mock.calls).toEqual(
      expect.arrayContaining([
        [expect.objectContaining({ runId: 'run-1' })],
        [expect.objectContaining({ runId: 'run-2' })],
      ]),
    )

    act(() => setRuns((current) => current.filter((run) => run.runId !== 'run-1')))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(native.endLiveActivity).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' }),
    )
    expect(native.endLiveActivity).not.toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-2' }),
    )
    expect(endLiveActivityPush).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' }),
    )
    expect(endLiveActivityPush).not.toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-2' }),
    )

    act(() => root.unmount())
    container.remove()
  })
})
