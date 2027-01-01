import { beforeEach, describe, expect, it, vi } from 'vitest'
import { preflightRunAlarmDelivery } from './runAlarmDelivery'

const bridge = vi.hoisted(() => ({
  getAlarmCapabilities: vi.fn(),
  requestAlarmAuthorization: vi.fn(),
}))

const notifications = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
}))

vi.mock('./nativeBridge', () => ({ TimeBlockBridge: bridge }))

vi.mock('./iosAlarms', () => ({
  cancelAllRunAlarms: vi.fn(async () => {}),
  checkFallbackAlarmPermission: vi.fn(async () => {
    const res = await notifications.checkPermissions()
    return res.display === 'granted'
      ? 'granted'
      : res.display === 'denied'
        ? 'denied'
        : 'prompt'
  }),
  requestFallbackAlarmPermission: vi.fn(async () => {
    const res = await notifications.requestPermissions()
    return res.display === 'granted'
  }),
  syncEmptyRunAlarmSurfaces: vi.fn(async () => {}),
  syncFallbackAlarmNotifications: vi.fn(async () => ({})),
  syncNativeRunAlarms: vi.fn(async () => ({})),
}))

function caps(overrides: Record<string, unknown> = {}) {
  return {
    supported: true,
    authorization: 'authorized',
    delivery: 'alarmkit',
    osVersion: '26.0.0',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  bridge.getAlarmCapabilities.mockResolvedValue(caps())
  bridge.requestAlarmAuthorization.mockResolvedValue(caps())
  notifications.checkPermissions.mockResolvedValue({ display: 'granted' })
  notifications.requestPermissions.mockResolvedValue({ display: 'granted' })
})

describe('transfer delivery preflight', () => {
  it('passes without prompting when AlarmKit is already authorized', async () => {
    const result = await preflightRunAlarmDelivery()
    expect(result).toMatchObject({
      delivery: 'alarmkit',
      granted: true,
      channel: 'alarmkit',
    })
    expect(bridge.requestAlarmAuthorization).not.toHaveBeenCalled()
  })

  it('requests AlarmKit authorization when undetermined and passes on grant', async () => {
    bridge.getAlarmCapabilities.mockResolvedValue(
      caps({ authorization: 'notdetermined' }),
    )
    const result = await preflightRunAlarmDelivery()
    expect(bridge.requestAlarmAuthorization).toHaveBeenCalledTimes(1)
    expect(result.granted).toBe(true)
    expect(result.delivery).toBe('alarmkit')
  })

  it('refuses when AlarmKit authorization is denied, without re-prompting', async () => {
    bridge.getAlarmCapabilities.mockResolvedValue(
      caps({ authorization: 'denied', delivery: 'unavailable' }),
    )
    const result = await preflightRunAlarmDelivery()
    expect(bridge.requestAlarmAuthorization).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      delivery: 'unavailable',
      granted: false,
      channel: 'alarmkit',
    })
  })

  it('refuses when the AlarmKit request comes back ungranted', async () => {
    bridge.getAlarmCapabilities.mockResolvedValue(
      caps({ authorization: 'notdetermined' }),
    )
    bridge.requestAlarmAuthorization.mockResolvedValue(
      caps({ authorization: 'denied' }),
    )
    const result = await preflightRunAlarmDelivery()
    expect(result.granted).toBe(false)
  })

  it('requests notification permission on the fallback path for older versions', async () => {
    bridge.getAlarmCapabilities.mockResolvedValue(
      caps({
        authorization: 'unsupported',
        delivery: 'notifications',
        osVersion: '18.4.0',
      }),
    )
    notifications.checkPermissions.mockResolvedValue({ display: 'prompt' })
    const result = await preflightRunAlarmDelivery()
    expect(notifications.requestPermissions).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      delivery: 'notifications',
      granted: true,
      channel: 'notifications',
    })
    expect(bridge.requestAlarmAuthorization).not.toHaveBeenCalled()
  })

  it('refuses when notification permission is denied on the fallback path', async () => {
    bridge.getAlarmCapabilities.mockResolvedValue(
      caps({
        authorization: 'unsupported',
        delivery: 'notifications',
        osVersion: '18.4.0',
      }),
    )
    notifications.checkPermissions.mockResolvedValue({ display: 'denied' })
    const result = await preflightRunAlarmDelivery()
    expect(notifications.requestPermissions).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      delivery: 'unavailable',
      granted: false,
      channel: 'notifications',
    })
  })

  it('falls back to the notification path when capabilities are unreadable', async () => {
    bridge.getAlarmCapabilities.mockRejectedValue(new Error('bridge down'))
    const result = await preflightRunAlarmDelivery()
    expect(result.channel).toBe('notifications')
    expect(result.granted).toBe(true)
  })
})
