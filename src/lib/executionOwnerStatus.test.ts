import { describe, expect, it } from 'vitest'
import {
  executionOwnerAlarmStatus,
  runAlarmOwnershipNoticeCopy,
} from './executionOwnerStatus'
import type { ExecutionOwner } from './userDataSync'

function owner(overrides: Partial<ExecutionOwner> = {}): ExecutionOwner {
  return {
    deviceId: 'device-1',
    platform: 'ios',
    label: 'Kitchen iPad',
    startedAt: '2026-10-01T09:00:00.000Z',
    ...overrides,
  }
}

describe('executionOwnerAlarmStatus', () => {
  it('reports armed state with the owner label and publication time', () => {
    const status = executionOwnerAlarmStatus(
      owner({
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
      }),
      { clockFormat: '24h' },
    )
    expect(status.tone).toBe('armed')
    expect(status.copy).toBe('Alarms are armed on Kitchen iPad · as of 09:05.')
  })

  it('uses the device label rather than a hard-coded iPhone', () => {
    const status = executionOwnerAlarmStatus(
      owner({ label: 'Bedroom iPhone', alarmDelivery: 'alarmkit' }),
    )
    expect(status.copy).toContain('Bedroom iPhone')
    expect(status.copy).not.toContain('this iPhone')
  })

  it('reports notification-fallback delivery as armed', () => {
    const status = executionOwnerAlarmStatus(
      owner({ alarmDelivery: 'notifications' }),
    )
    expect(status.tone).toBe('armed')
  })

  it('reports partial arming honestly', () => {
    const status = executionOwnerAlarmStatus(
      owner({ alarmDelivery: 'partial' }),
    )
    expect(status.tone).toBe('partial')
    expect(status.copy).toContain('partially armed')
  })

  it('reports unavailable delivery as not armed on the owner', () => {
    const status = executionOwnerAlarmStatus(
      owner({
        alarmDelivery: 'unavailable',
        deliveryUpdatedAt: '2026-10-01T14:30:00.000Z',
      }),
      { clockFormat: '24h' },
    )
    expect(status.tone).toBe('unavailable')
    expect(status.copy).toBe(
      'Alarms are unavailable on Kitchen iPad · as of 14:30.',
    )
  })

  it('reports unknown delivery as unconfirmed without implying reachability', () => {
    const status = executionOwnerAlarmStatus(
      owner({ alarmDelivery: 'unknown' }),
    )
    expect(status.tone).toBe('pending')
    expect(status.copy).toBe('Kitchen iPad has not confirmed its alarms yet.')
    expect(status.copy).not.toContain('online')
    expect(status.copy).not.toContain('reach')
  })

  it('treats a legacy ios owner without delivery as unconfirmed', () => {
    const status = executionOwnerAlarmStatus(owner())
    expect(status.tone).toBe('pending')
  })

  it('keeps web owners without delivery state unconfirmed and browser-honest', () => {
    const status = executionOwnerAlarmStatus(
      owner({ platform: 'web', label: 'Web browser' }),
    )
    expect(status.tone).toBe('unarmed')
    expect(status.copy).toBe(
      'Alarms are not confirmed — this run started on the web. Web alarms ring only while that browser stays open; hidden-tab notifications are best-effort.',
    )
  })

  it('qualifies armed web delivery with the open-browser constraint and declarative time', () => {
    const status = executionOwnerAlarmStatus(
      owner({
        platform: 'web',
        label: 'Web browser',
        alarmDelivery: 'notifications',
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
      }),
      { clockFormat: '24h' },
    )
    expect(status.tone).toBe('armed')
    expect(status.copy).toBe(
      'Alarms are armed on Web browser while that browser stays open · as of 09:05. Hidden-tab notifications are best-effort.',
    )
    expect(status.copy).not.toContain('reachable')
  })

  it('does not call an empty web schedule armed when notification capability exists', () => {
    const status = executionOwnerAlarmStatus(
      owner({
        platform: 'web',
        label: 'Web browser',
        alarmDelivery: 'unavailable',
        deliveryUpdatedAt: '2026-10-01T11:00:00.000Z',
      }),
      { clockFormat: '24h' },
    )
    expect(status.tone).toBe('unavailable')
    expect(status.copy).toBe(
      'No alarms are currently armed on Web browser · as of 11:00. Web alarms ring only while that browser stays open; hidden-tab notifications are best-effort.',
    )
  })

  it('qualifies partial and unconfirmed web states without promising reachability', () => {
    const partial = executionOwnerAlarmStatus(
      owner({ platform: 'web', label: 'Web browser', alarmDelivery: 'partial' }),
    )
    expect(partial.copy).toContain('while that browser stays open')
    expect(partial.copy).toContain('best-effort')

    const unknown = executionOwnerAlarmStatus(
      owner({ platform: 'web', label: 'Web browser', alarmDelivery: 'unknown' }),
    )
    expect(unknown.copy).toContain('has not confirmed')
    expect(unknown.copy).toContain('while that browser stays open')
    expect(unknown.copy).not.toContain('reachable')
  })
})

describe('runAlarmOwnershipNoticeCopy', () => {
  const iosOwner = owner({ alarmDelivery: 'alarmkit' })

  it('is silent for owners and inactive runs', () => {
    expect(runAlarmOwnershipNoticeCopy('owner', iosOwner)).toBeNull()
    expect(runAlarmOwnershipNoticeCopy('inactive', null)).toBeNull()
  })

  it('describes another ios device through the status matrix', () => {
    expect(
      runAlarmOwnershipNoticeCopy('other-ios-device', iosOwner),
    ).toContain('Alarms are armed on Kitchen iPad')
  })

  it('uses the device-family phrase in unverifiable copy', () => {
    expect(
      runAlarmOwnershipNoticeCopy('this-device-unowned', iosOwner, {
        thisDevice: 'this iPad',
      }),
    ).toContain('This iPad could not verify run ownership')
    expect(
      runAlarmOwnershipNoticeCopy('this-device-unowned', iosOwner),
    ).toContain('This device could not verify run ownership')
  })

  it('overrides foreign-owner copy with honest moving copy while a transfer is pending', () => {
    expect(
      runAlarmOwnershipNoticeCopy('other-ios-device', iosOwner, {
        thisDevice: 'this iPad',
        transferPending: true,
      }),
    ).toBe('Moving alarms to this iPad — not armed here yet.')
    // Never overrides the owner state itself — a device that already owns
    // the run has nothing pending to say.
    expect(
      runAlarmOwnershipNoticeCopy('owner', iosOwner, {
        thisDevice: 'this iPad',
        transferPending: true,
      }),
    ).toBeNull()
  })

  it('keeps restart guidance for missing ownership', () => {
    expect(runAlarmOwnershipNoticeCopy('missing-owner', null)).toContain(
      'ownership is missing',
    )
  })
  it('describes partial web delivery as armed but less reliable than this device', () => {
    expect(
      runAlarmOwnershipNoticeCopy(
        'web',
        owner({
          platform: 'web',
          label: 'Web browser',
          alarmDelivery: 'partial',
        }),
        { thisDevice: 'this iPhone' },
      ),
    ).toBe(
      'Alarms are armed on the web browser, but this iPhone will be more reliable.',
    )
    expect(
      runAlarmOwnershipNoticeCopy(
        'web',
        owner({
          platform: 'web',
          label: 'Web browser',
          alarmDelivery: 'partial',
        }),
        { thisDevice: 'this iPad' },
      ),
    ).toBe(
      'Alarms are armed on the web browser, but this iPad will be more reliable.',
    )
  })

})
