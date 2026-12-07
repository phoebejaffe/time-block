import { describe, expect, it } from 'vitest'
import { normalizeExecutionOwner, normalizeExecutionState } from './userDataSync'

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

describe('normalizeExecutionState', () => {
  it('keeps a valid executing group and owner together', () => {
    expect(normalizeExecutionState('g1', valid, ['g1'])).toEqual({
      executingGroupId: 'g1',
      executionOwner: valid,
    })
  })

  it('clears owner when there is no executing group', () => {
    expect(normalizeExecutionState(null, valid, ['g1'])).toEqual({
      executingGroupId: null,
      executionOwner: null,
    })
  })

  it('clears both fields when the synced group no longer exists', () => {
    expect(normalizeExecutionState('deleted', valid, ['g1'])).toEqual({
      executingGroupId: null,
      executionOwner: null,
    })
  })

  it('keeps legacy execution state with unknown ownership neutral', () => {
    expect(normalizeExecutionState('g1', { bad: true }, ['g1'])).toEqual({
      executingGroupId: 'g1',
      executionOwner: null,
    })
  })
})
