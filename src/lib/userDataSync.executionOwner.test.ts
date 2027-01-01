import { describe, expect, it } from 'vitest'
import { normalizeExecutionOwner } from './userDataSync'

const valid = {
  deviceId: 'device-1',
  platform: 'ios' as const,
  label: 'Phoebe’s iPhone',
  startedAt: '2026-10-01T09:00:00.000Z',
  alarmDelivery: 'alarmkit' as const,
}

describe('normalizeExecutionOwner', () => {
  it('accepts a complete owner', () => {
    expect(normalizeExecutionOwner(valid)).toEqual(valid)
  })

  it('accepts legacy owners without alarm delivery', () => {
    const { alarmDelivery: _drop, ...legacy } = valid
    expect(normalizeExecutionOwner(legacy)).toEqual(legacy)
  })

  it('preserves partial alarm delivery status', () => {
    expect(
      normalizeExecutionOwner({ ...valid, alarmDelivery: 'partial' }),
    ).toEqual({ ...valid, alarmDelivery: 'partial' })
  })

  it('preserves a valid delivery-updated timestamp and drops a malformed one', () => {
    expect(
      normalizeExecutionOwner({
        ...valid,
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
      }),
    ).toEqual({
      ...valid,
      deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
    })
    expect(
      normalizeExecutionOwner({ ...valid, deliveryUpdatedAt: 'not a date' }),
    ).toEqual(valid)
    const { alarmDelivery: _drop, ...withoutDelivery } = valid
    expect(
      normalizeExecutionOwner({
        ...withoutDelivery,
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
      }),
    ).toEqual(withoutDelivery)
  })

  it('preserves synced run-level alarm controls', () => {
    expect(
      normalizeExecutionOwner({
        ...valid,
        disabledAlarmKeys: ['g:t:a1', 'g:t:a2'],
        muteAllForRun: true,
      }),
    ).toEqual({
      ...valid,
      disabledAlarmKeys: ['g:t:a1', 'g:t:a2'],
      muteAllForRun: true,
    })
  })

  it('drops malformed run-level alarm controls', () => {
    expect(
      normalizeExecutionOwner({
        ...valid,
        disabledAlarmKeys: ['', 42, 'g:t:a1'],
        muteAllForRun: 'yes',
      }),
    ).toEqual({ ...valid, disabledAlarmKeys: ['g:t:a1'] })
    expect(
      normalizeExecutionOwner({ ...valid, disabledAlarmKeys: [] }),
    ).toEqual(valid)
    expect(
      normalizeExecutionOwner({ ...valid, disabledAlarmKeys: 'g:t:a1' }),
    ).toEqual(valid)
  })

  it('falls back to a platform label and drops malformed delivery values', () => {
    expect(
      normalizeExecutionOwner({
        ...valid,
        label: '',
        alarmDelivery: 'sometimes',
      }),
    ).toEqual({
      deviceId: valid.deviceId,
      platform: 'ios',
      label: 'This iPhone',
      startedAt: valid.startedAt,
    })
  })

  it.each([
    null,
    undefined,
    'ios',
    {},
    { ...valid, deviceId: '' },
    { ...valid, platform: 'android' },
    { ...valid, startedAt: 'not a date' },
  ])('rejects malformed owner %#', (raw) => {
    expect(normalizeExecutionOwner(raw)).toBeNull()
  })
})


