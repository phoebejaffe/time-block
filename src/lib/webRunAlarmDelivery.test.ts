import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunAlarmView } from './iosAlarms'
import {
  createWebRunAlarmDeliveryAdapter,
  WEB_RUN_ALARM_NOTIFICATION_EVENT,
} from './webRunAlarmDelivery'

class MockNotification {
  static permission: 'default' | 'granted' | 'denied' = 'default'
  static instances: MockNotification[] = []
  static requestPermission = vi.fn(async () => MockNotification.permission)

  readonly title: string
  readonly options: NotificationOptions
  onclick: (() => void) | null = null
  onclose: (() => void) | null = null
  close = vi.fn(() => {
    this.onclose?.()
  })

  constructor(title: string, options: NotificationOptions = {}) {
    this.title = title
    this.options = options
    MockNotification.instances.push(this)
  }
}

function installNotificationMock(): void {
  vi.stubGlobal('Notification', MockNotification)
}

function alarm(fireAt: number, key = 'group:task:alarm'): RunAlarmView {
  return {
    key,
    groupId: 'group',
    taskId: 'task',
    alarmId: 'alarm',
    fireAt,
    taskTitle: 'Deep work',
    alertTitle: 'Deep work',
    alertBody: 'Ends in 5 mins',
    effectiveSoundId: 'chime',
    timingLabel: '5 min before end',
  }
}

function setVisible(visible: boolean, focused: boolean): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: visible ? 'visible' : 'hidden',
  })
  Object.defineProperty(document, 'hasFocus', {
    configurable: true,
    value: () => focused,
  })
}

describe('web run alarm delivery adapter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))
    MockNotification.permission = 'default'
    MockNotification.instances = []
    MockNotification.requestPermission.mockClear()
    installNotificationMock()
    setVisible(true, true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('never requests notification permission during preparation or sync', async () => {
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    await adapter.sync([alarm(Date.now() + 1_000)], preparation)

    expect(MockNotification.requestPermission).not.toHaveBeenCalled()
    expect(MockNotification.instances).toHaveLength(0)
    await adapter.cancelAll()
  })

  it('presents a hidden-tab notification at fire time when permission is granted', async () => {
    MockNotification.permission = 'granted'
    setVisible(false, false)
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    const result = await adapter.sync([alarm(Date.now() + 1_000)], preparation)

    expect(result.delivery).toBe('notifications')
    expect(result.warning).toBeNull()
    await vi.advanceTimersByTimeAsync(999)
    expect(MockNotification.instances).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(MockNotification.instances).toHaveLength(1)
    expect(MockNotification.instances[0]).toMatchObject({
      title: 'Deep work',
      options: {
        body: 'Ends in 5 mins',
        tag: 'group:task:alarm',
        requireInteraction: true,
      },
    })
    await adapter.cancelAll()
  })

  it('does not duplicate the in-page alarm in a visible focused tab', async () => {
    MockNotification.permission = 'granted'
    setVisible(true, true)
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    await adapter.sync([alarm(Date.now() + 500)], preparation)

    await vi.advanceTimersByTimeAsync(600)
    expect(MockNotification.instances).toHaveLength(0)
    await adapter.cancelAll()
  })

  it('reports denied permission as partial while keeping in-page delivery available', async () => {
    MockNotification.permission = 'denied'
    setVisible(false, false)
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    const result = await adapter.sync([alarm(Date.now() + 500)], preparation)

    expect(result.delivery).toBe('partial')
    expect(result.warning).toContain('Browser notifications are off')
    await vi.advanceTimersByTimeAsync(600)
    expect(MockNotification.instances).toHaveLength(0)
    await adapter.cancelAll()
  })

  it('leaves the default permission state to the inline alarm-surface action', async () => {
    MockNotification.permission = 'default'
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})

    const result = await adapter.sync([alarm(Date.now() + 500)], preparation)

    expect(result.delivery).toBe('partial')
    expect(result.warning).toBeNull()
    await adapter.cancelAll()
  })

  it('requests permission only through the explicit adapter action', async () => {
    MockNotification.permission = 'default'
    MockNotification.requestPermission.mockImplementation(async () => {
      MockNotification.permission = 'granted'
      return 'granted'
    })
    const adapter = createWebRunAlarmDeliveryAdapter()

    expect(await adapter.requestPermission()).toBe(true)
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1)
  })

  it('focuses the app when a notification is clicked', async () => {
    MockNotification.permission = 'granted'
    setVisible(false, false)
    const focus = vi.fn()
    Object.defineProperty(window, 'focus', { configurable: true, value: focus })
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    const fireAt = Date.now() + 100
    await adapter.sync([alarm(fireAt)], preparation)
    await vi.advanceTimersByTimeAsync(100)

    const notification = MockNotification.instances[0]!
    const events: Array<{ key?: string; fireAt?: number }> = []
    window.addEventListener(WEB_RUN_ALARM_NOTIFICATION_EVENT, (event) => {
      events.push((event as CustomEvent).detail)
    })
    notification.onclick?.()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(events).toEqual([
      { key: 'group:task:alarm', fireAt },
    ])
    expect(notification.close).toHaveBeenCalled()
    await adapter.cancelAll()
  })


  it('reports an empty desired schedule as unavailable even when notification capability exists', async () => {
    MockNotification.permission = 'granted'
    const adapter = createWebRunAlarmDeliveryAdapter()

    const result = await adapter.emptyDeliveryResult?.()

    expect(result?.delivery).toBe('unavailable')
    expect(result?.warning).toBeNull()
    expect(result?.capabilities?.supported).toBe(true)
  })

  it('cancelAll clears pending timers and closes presented notifications', async () => {
    MockNotification.permission = 'granted'
    setVisible(false, false)
    const adapter = createWebRunAlarmDeliveryAdapter()
    const preparation = await adapter.prepareDelivery({} as never, () => {})
    await adapter.sync([alarm(Date.now() + 100, 'first'), alarm(Date.now() + 200, 'second')], preparation)
    await vi.advanceTimersByTimeAsync(100)
    expect(MockNotification.instances).toHaveLength(1)

    await adapter.cancelAll()
    expect(MockNotification.instances[0]!.close).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(MockNotification.instances).toHaveLength(1)
  })
})
