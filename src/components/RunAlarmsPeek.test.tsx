import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { RunAlarmsPeek } from './RunAlarmsPeek'

function alarm(key: string, fireAt: number): RunAlarmView {
  return {
    key,
    groupId: 'group',
    taskId: 'task',
    alarmId: key,
    fireAt,
    taskTitle: 'Block',
    name: '',
    alertTitle: 'Block',
    alertBody: '',
    effectiveSoundId: '',
    timingLabel: 'at start',
  }
}

function controller({
  allAlarms,
  upcomingAlarms,
  ...overrides
}: {
  allAlarms: RunAlarmView[]
  upcomingAlarms: RunAlarmView[]
} & Partial<RunAlarmsController>): RunAlarmsController {
  return {
    isOwner: true,
    isDeliveryLeader: true,
    ownershipState: 'owner',
    delivery: 'alarmkit',
    capabilities: null,
    schedulingWarning: null,
    upcomingAlarms,
    enabledUpcomingAlarms: upcomingAlarms,
    allAlarms,
    enabledAllAlarms: allAlarms,
    disabledAlarmKeys: [],
    autoEndSuppressedAlarmKeys: [],
    armRun: () => {},
    setDisabledForRun: () => {},
    setMutedForRun: () => {},
    cancelNow: () => {},
    requestDeliveryPermission: async () => false,
    ...overrides,
  }
}

function renderPeek(
  runAlarms: RunAlarmsController,
  props: Partial<Parameters<typeof RunAlarmsPeek>[0]> = {},
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <RunAlarmsPeek
        runAlarms={runAlarms}
        executionOwner={null}
        clockFormat="12h"
        {...props}
      />,
    )
  })
  return {
    container,
    cleanup() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe('RunAlarmsPeek visibility', () => {
  it('hides the collapsed bar when every alarm is already past', () => {
    const past = alarm('past', Date.now() - 60_000)
    const { container, cleanup } = renderPeek(
      controller({ allAlarms: [past], upcomingAlarms: [] }),
    )
    try {
      expect(container.textContent).not.toContain('0 alarms set')
      expect(container.querySelector('.run-alarms-peek')).toBeNull()
    } finally {
      cleanup()
    }
  })

  it('keeps a post-deadline alarm visible with its suppression reason', () => {
    const future = alarm('future', Date.now() + 60_000)
    const suppressed: RunAlarmView = {
      ...alarm('suppressed', Date.now() + 120_000),
      suppressedReason: 'after-auto-end',
    }
    const { container, cleanup } = renderPeek(
      controller({
        allAlarms: [future, suppressed],
        upcomingAlarms: [future, suppressed],
      }),
    )
    try {
      expect(container.textContent).toContain(
        "1 won’t ring — auto-end first",
      )

      const expand = container.querySelector<HTMLButtonElement>(
        'button[aria-expanded="false"]',
      )
      expect(expand).not.toBeNull()
      act(() => {
        expand?.click()
      })
      expect(container.textContent).toContain("Won’t ring — auto-end first")
      const unavailable = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Alarm unavailable because auto-end happens first"]',
      )
      expect(unavailable).not.toBeNull()
      expect(unavailable?.disabled).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('shows the collapsed bar while upcoming alarms remain', () => {
    const future = alarm('future', Date.now() + 60_000)
    const { container, cleanup } = renderPeek(
      controller({ allAlarms: [future], upcomingAlarms: [future] }),
    )
    try {
      expect(container.textContent).toContain('1 alarm set:')
      expect(container.querySelector('.run-alarms-peek')).not.toBeNull()
    } finally {
      cleanup()
    }
  })


  it('shows honest open-browser copy and a contextual notification action for the web owner', () => {
    const future = alarm('future', Date.now() + 60_000)
    const requestPermission = vi.fn(async () => true)
    const { container, cleanup } = renderPeek(
      controller({
        allAlarms: [future],
        upcomingAlarms: [future],
        delivery: 'partial',
        capabilities: {
          supported: true,
          authorization: 'default',
          delivery: 'notifications',
          osVersion: 'web',
        },
        requestDeliveryPermission: requestPermission,
      }),
      {
        executionOwner: {
          deviceId: 'web-device',
          platform: 'web',
          label: 'Web browser',
          startedAt: '2026-10-01T09:00:00.000Z',
        },
      },
    )
    try {
      const peek = container.querySelector<HTMLButtonElement>('.run-alarms-peek')!
      act(() => {
        peek.click()
      })
      expect(container.textContent).toContain(
        'Alarms ring in this browser while it stays open. Hidden-tab notifications are best-effort.',
      )
      const enable = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Enable hidden-tab notifications',
      )
      expect(enable).toBeDefined()
      expect(enable?.classList.contains('run-alarms-link-button')).toBe(true)
      expect(enable?.closest('.run-alarms-warning')?.textContent).toContain(
        'Alarms ring in this browser while it stays open.',
      )
      expect(container.textContent).not.toContain(
        'Enable browser notifications for a best-effort',
      )
      act(() => {
        enable!.click()
      })
      expect(requestPermission).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
    }
  })

  it('marks auto-end-suppressed alarms as not armed with a reason', () => {
    const future = alarm('future', Date.now() + 60_000)
    const { container, cleanup } = renderPeek(
      controller({
        allAlarms: [future],
        upcomingAlarms: [future],
        enabledUpcomingAlarms: [],
        enabledAllAlarms: [],
        autoEndSuppressedAlarmKeys: [future.key],
      }),
    )
    try {
      const peek = container.querySelector<HTMLButtonElement>('.run-alarms-peek')!
      expect(peek.textContent).toContain('1 alarm won’t ring — auto-end first')
      act(() => {
        peek.click()
      })
      expect(container.textContent).toContain('Won’t ring — auto-end first')
      const toggle = container.querySelector<HTMLButtonElement>('.run-alarms-list .run-alarm-disable')
      expect(toggle?.disabled).toBe(true)
    } finally {
      cleanup()
    }
  })
})

describe('RunAlarmsPeek ownership transfer', () => {
  const iosOwner = {
    deviceId: 'other-device',
    platform: 'ios' as const,
    label: 'Kitchen iPad',
    startedAt: '2026-10-01T09:00:00.000Z',
    alarmDelivery: 'alarmkit' as const,
    deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
  }

  function nonOwnerController(count = 1) {
    const futures = Array.from({ length: count }, (_, index) =>
      alarm(`future-${index}`, Date.now() + (index + 1) * 60_000),
    )
    return controller({
      allAlarms: futures,
      upcomingAlarms: futures,
      isOwner: false,
      ownershipState: 'other-ios-device',
    })
  }

  function expandedPeek(
    runAlarms: RunAlarmsController,
    props: Partial<Parameters<typeof RunAlarmsPeek>[0]>,
  ) {
    const rendered = renderPeek(runAlarms, props)
    const peek = rendered.container.querySelector('.run-alarms-peek')
    expect(peek).not.toBeNull()
    act(() => {
      ;(peek as HTMLButtonElement).click()
    })
    return rendered
  }

  it('warns in the collapsed bar when alarms are set but not armed here', () => {
    const { container, cleanup } = renderPeek(
      nonOwnerController(3),
      { executionOwner: iosOwner },
    )
    try {
      const label = container.querySelector('.run-alarms-peek-label')
      expect(label?.textContent).toContain(
        '3 alarms set, but are not armed on this device',
      )
      expect(label?.classList.contains('is-warning')).toBe(true)

      const peek = container.querySelector<HTMLButtonElement>('.run-alarms-peek')
      act(() => {
        peek?.click()
      })
      expect(container.textContent).toContain('Alarms are armed on Kitchen iPad')
      expect(container.textContent).toContain('as of')
    } finally {
      cleanup()
    }
  })

  it('offers the move action on the expanded sheet and runs it', () => {
    const run = vi.fn()
    const { container, cleanup } = expandedPeek(nonOwnerController(), {
      executionOwner: iosOwner,
      moveAlarms: { label: 'Move alarms to this iPad', busy: false, run },
    })
    try {
      const button = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Move alarms to this iPad'),
      )
      expect(button).toBeTruthy()
      act(() => {
        button!.click()
      })
      expect(run).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
    }
  })

  it('disables the move action while a transfer is in flight', () => {
    const { container, cleanup } = expandedPeek(nonOwnerController(), {
      executionOwner: iosOwner,
      moveAlarms: { label: 'Move alarms to this iPad', busy: true, run: () => {} },
    })
    try {
      const button = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Moving alarms'),
      ) as HTMLButtonElement | undefined
      expect(button).toBeTruthy()
      expect(button!.disabled).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('never shows the move action to the owner', () => {
    const future = alarm('future', Date.now() + 60_000)
    const { container, cleanup } = expandedPeek(
      controller({ allAlarms: [future], upcomingAlarms: [future] }),
      {
        executionOwner: iosOwner,
        moveAlarms: { label: 'Move alarms to this iPad', busy: false, run: () => {} },
      },
    )
    try {
      expect(container.textContent).not.toContain('Move alarms')
    } finally {
      cleanup()
    }
  })

  it('shows honest moving copy and hides the move action while a transfer is pending', () => {
    const { container, cleanup } = expandedPeek(nonOwnerController(), {
      executionOwner: iosOwner,
      thisDevice: 'this iPad',
      transferPending: true,
      moveAlarms: { label: 'Move alarms to this iPad', busy: false, run: () => {} },
    })
    try {
      // The move is queued but not committed: nothing is armed here yet,
      // the copy must say so, and offering the action again would be a lie.
      expect(container.textContent).toContain(
        'Moving alarms to this iPad — not armed here yet.',
      )
      expect(container.textContent).not.toContain('Move alarms to this iPad')
    } finally {
      cleanup()
    }
  })

  it('uses the device-family phrase in unverifiable ownership copy', () => {
    const future = alarm('future', Date.now() + 60_000)
    const { container, cleanup } = renderPeek(
      controller({
        allAlarms: [future],
        upcomingAlarms: [future],
        isOwner: false,
        ownershipState: 'this-device-unowned',
      }),
      { thisDevice: 'this iPad' },
    )
    try {
      expect(container.textContent).toContain('This iPad could not verify')
      expect(container.textContent).not.toContain('this iPhone')
    } finally {
      cleanup()
    }
  })
})
