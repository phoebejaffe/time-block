import { TimeBlockBridge } from './nativeBridge'
import { isIOS } from './platform'

export type DeviceIdentity = {
  deviceId: string
  label: string
  platform: 'ios' | 'web'
}

const DEVICE_ID_KEY = 'time-block:device-id:v1'
let cachedLocalDeviceId: string | null = null

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function readOrCreateLocalDeviceId(): string {
  if (cachedLocalDeviceId) return cachedLocalDeviceId
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY)
    if (existing) {
      cachedLocalDeviceId = existing
      return existing
    }
    const created = randomId()
    cachedLocalDeviceId = created
    window.localStorage.setItem(DEVICE_ID_KEY, created)
    return created
  } catch {
    // Keep an in-memory identity stable for this app session when storage
    // is blocked, so separate ownership checks still recognize this device.
    cachedLocalDeviceId ??= randomId()
    return cachedLocalDeviceId
  }
}

/** Synchronous installation-scoped fallback used when the native bridge is absent. */
export function getLocalDeviceIdentity(): DeviceIdentity {
  const ios = isIOS()
  return {
    deviceId: readOrCreateLocalDeviceId(),
    label: ios ? 'This iPhone' : 'Web browser',
    platform: ios ? 'ios' : 'web',
  }
}

function validNativeIdentity(raw: unknown): DeviceIdentity | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { deviceId?: unknown; label?: unknown; platform?: unknown }
  if (
    typeof value.deviceId !== 'string' ||
    !value.deviceId ||
    typeof value.label !== 'string' ||
    !value.label ||
    value.platform !== 'ios'
  ) {
    return null
  }
  return {
    deviceId: value.deviceId,
    label: value.label,
    platform: 'ios',
  }
}

/**
 * Installation-scoped identity for execution ownership. Native iOS owns the
 * preferred id/label; older native builds fall back to localStorage.
 */
export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  if (!isIOS()) return getLocalDeviceIdentity()
  try {
    const native = validNativeIdentity(await TimeBlockBridge.getDeviceIdentity())
    if (native) return native
  } catch {
    // Older native builds do not expose identity yet — use the local fallback.
  }
  return getLocalDeviceIdentity()
}
