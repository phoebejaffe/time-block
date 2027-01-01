import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./platform', () => ({ isIOS: () => false }))
vi.mock('./nativeBridge', () => ({ TimeBlockBridge: {} }))

import {
  deviceModelKind,
  getDeviceIdentity,
  getLocalDeviceIdentity,
  thisDevicePhrase,
  thisDeviceReference,
} from './deviceIdentity'

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
  window,
  'localStorage',
)

afterEach(() => {
  vi.restoreAllMocks()
  if (originalStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', originalStorageDescriptor)
  } else {
    Reflect.deleteProperty(window, 'localStorage')
  }
})

describe('device identity fallback', () => {
  it('reuses an in-memory id when localStorage is unavailable', async () => {
    const getItem = vi.fn(() => {
        throw new Error('storage blocked')
      })
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: { getItem, setItem: vi.fn() },
    })

    const first = getLocalDeviceIdentity()
    const next = await getDeviceIdentity()

    expect(next.deviceId).toBe(first.deviceId)
    expect(getItem).toHaveBeenCalledTimes(1)
  })
})

describe('device family copy helpers', () => {
  it('distinguishes iPhone and iPad from the native model string', () => {
    expect(deviceModelKind('iPad')).toBe('iPad')
    expect(deviceModelKind('iPad10,1')).toBe('iPad')
    expect(deviceModelKind('iPhone')).toBe('iPhone')
    expect(deviceModelKind('iPhone16,2')).toBe('iPhone')
    expect(deviceModelKind('iPod touch')).toBe('iPhone')
    expect(deviceModelKind('arm64')).toBeNull()
    expect(deviceModelKind(undefined)).toBeNull()
    expect(deviceModelKind('')).toBeNull()
  })

  it('phrases the device for action copy with a neutral fallback', () => {
    expect(thisDevicePhrase('iPad')).toBe('this iPad')
    expect(thisDevicePhrase('iPhone')).toBe('this iPhone')
    expect(thisDevicePhrase(undefined)).toBe('this device')
  })

  it('uses a real device name in notice copy when one is available', () => {
    expect(
      thisDeviceReference({ label: 'Kitchen Phone', model: 'iPhone' }),
    ).toBe('Kitchen Phone')
    expect(thisDeviceReference({ label: 'iPhone', model: 'iPhone' })).toBe(
      'this iPhone',
    )
    expect(thisDeviceReference({ label: 'iPad', model: 'iPad' })).toBe(
      'this iPad',
    )
    expect(thisDeviceReference(null)).toBe('this device')
  })
})
