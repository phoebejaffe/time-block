import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./platform', () => ({ isIOS: () => false }))
vi.mock('./nativeBridge', () => ({ TimeBlockBridge: {} }))

import { getDeviceIdentity, getLocalDeviceIdentity } from './deviceIdentity'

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
