import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWebAlarmLeadership } from './runAlarmLeadership'

function clearLeaderKeys(): void {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index)
    if (key?.startsWith('time-block:run-alarm-leader:')) {
      localStorage.removeItem(key)
    }
  }
}

describe('web alarm leadership heartbeat fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))
    clearLeaderKeys()
    sessionStorage.clear()
  })

  afterEach(() => {
    clearLeaderKeys()
    vi.useRealTimers()
  })

  function fallback(tabId: string) {
    return createWebAlarmLeadership('device-1', {
      tabId,
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
    })
  }

  it('elects one tab and moves leadership when that tab closes', async () => {
    const first = fallback('tab-a')
    const second = fallback('tab-b')
    expect(first.isLeader()).toBe(false)
    expect(second.isLeader()).toBe(false)

    await vi.advanceTimersByTimeAsync(200)
    expect(first.isLeader()).toBe(true)
    expect(second.isLeader()).toBe(false)

    first.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(second.isLeader()).toBe(false)
    await vi.advanceTimersByTimeAsync(250)
    expect(second.isLeader()).toBe(true)
    second.stop()
  })

  it('deterministically replaces a leader when an older lower-id tab appears', async () => {
    const later = fallback('tab-z')
    await vi.advanceTimersByTimeAsync(200)
    expect(later.isLeader()).toBe(true)

    const earlier = fallback('tab-a')
    await vi.advanceTimersByTimeAsync(100)
    expect(later.isLeader()).toBe(false)
    expect(earlier.isLeader()).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(earlier.isLeader()).toBe(true)
    expect(later.isLeader()).toBe(false)
    earlier.stop()
    later.stop()
  })

  it('expires a crashed leader heartbeat so another tab can take over', async () => {
    // A crash leaves the last heartbeat behind with no interval still refreshing it.
    const crashedKey = 'time-block:run-alarm-leader:v1:device-1:tab-a'
    localStorage.setItem(crashedKey, JSON.stringify({ updatedAt: Date.now() - 1_000 }))
    const survivor = fallback('tab-b')

    await vi.advanceTimersByTimeAsync(250)
    expect(survivor.isLeader()).toBe(true)
    survivor.stop()
  })


  it('reuses session tab identity across a reload-like recreation', async () => {
    const first = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'navigate',
    })
    await vi.advanceTimersByTimeAsync(100)
    const firstKey = localStorage.key(0)!
    expect(firstKey).toContain('time-block:run-alarm-leader:v1:device-1:')
    first.stop()
    expect(localStorage.length).toBe(0)

    const reloaded = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'reload',
    })
    await vi.advanceTimersByTimeAsync(100)
    const reloadedKey = localStorage.key(0)!
    // The session tab id is reused across reload while the per-instance
    // suffix changes, so a dead instance can never overwrite the live one.
    expect(reloadedKey.split(':').slice(0, -1).join(':')).toBe(
      firstKey.split(':').slice(0, -1).join(':'),
    )
    expect(reloadedKey).not.toBe(firstKey)
    reloaded.stop()
  })


  it('keeps copied session identities as distinct heartbeat contenders', async () => {
    sessionStorage.setItem('time-block:run-alarm-tab-id:v1', 'copied-tab')
    const first = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'reload',
    })
    const second = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'reload',
    })

    await vi.advanceTimersByTimeAsync(300)
    expect(localStorage.length).toBe(2)
    expect(
      [first.isLeader(), second.isLeader()].filter(Boolean).length,
    ).toBe(1)
    first.stop()
    second.stop()
  })

  it('assigns distinct identities when session storage is copied by a duplicated tab', async () => {
    const first = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'navigate',
    })
    const second = createWebAlarmLeadership('device-1', {
      heartbeatMs: 100,
      staleAfterMs: 450,
      confirmMs: 150,
      navigationType: 'navigate',
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(
      [first.isLeader(), second.isLeader()].filter(Boolean).length,
    ).toBe(1)
    first.stop()
    second.stop()
  })

})

describe('web alarm leadership Web Locks path', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: undefined,
    })
    vi.useRealTimers()
  })

  it('uses an exclusive Web Lock and hands it to the next tab on release', async () => {
    let active = false
    const queued: Array<() => Promise<void>> = []
    const acquire = (callback: () => Promise<void>) => {
      active = true
      void callback().then(() => {
        active = false
        const next = queued.shift()
        if (next) acquire(next)
      })
    }
    const locks = {
      request: vi.fn((_name: string, callback: () => Promise<void>) => {
        if (active) queued.push(callback)
        else acquire(callback)
        return Promise.resolve()
      }),
    }
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: locks,
    })

    const first = createWebAlarmLeadership('device-1')
    const second = createWebAlarmLeadership('device-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(locks.request).toHaveBeenCalledTimes(2)
    expect(first.isLeader()).toBe(true)
    expect(second.isLeader()).toBe(false)

    first.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.isLeader()).toBe(true)
    second.stop()
  })
})
