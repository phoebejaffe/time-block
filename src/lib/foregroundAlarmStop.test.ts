import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stopForegroundSystemAlarm } from './foregroundAlarmStop'

const state = vi.hoisted(() => ({ ios: false }))
const bridge = vi.hoisted(() => ({
  stopAlarm: vi.fn(async () => {}),
}))

vi.mock('./platform', () => ({
  isIOS: () => state.ios,
}))

vi.mock('./nativeBridge', () => ({
  TimeBlockBridge: bridge,
}))

describe('stopForegroundSystemAlarm', () => {
  beforeEach(() => {
    state.ios = false
    vi.clearAllMocks()
  })

  it('does not call the absent native alarm bridge on web', () => {
    stopForegroundSystemAlarm('group:task:alarm')
    expect(bridge.stopAlarm).not.toHaveBeenCalled()
  })

  it('stops the matching native alarm on iOS', () => {
    state.ios = true
    stopForegroundSystemAlarm('group:task:alarm')
    expect(bridge.stopAlarm).toHaveBeenCalledWith({
      key: 'group:task:alarm',
    })
  })
})
