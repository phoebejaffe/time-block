import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { RunAlarmView } from '../lib/iosAlarms'
import { WEB_RUN_ALARM_NOTIFICATION_EVENT } from '../lib/webRunAlarmDelivery'
import { useForegroundRunAlarm } from './useForegroundRunAlarm'

function alarm(): RunAlarmView {
  return {
    key: 'group:task:alarm',
    groupId: 'group',
    taskId: 'task',
    alarmId: 'alarm',
    fireAt: Date.parse('2026-10-01T10:05:00.000Z'),
    taskTitle: 'Deep work',
    alertTitle: 'Deep work',
    alertBody: 'Ends in 5 mins',
    effectiveSoundId: 'chime',
    timingLabel: '5 min before end',
  }
}

function Probe() {
  const { foregroundAlarm, dismissForegroundAlarm } = useForegroundRunAlarm({
    runAlarms: {
      isOwner: true,
      isDeliveryLeader: true,
      allAlarms: [alarm()],
      disabledAlarmKeys: [],
      autoEndSuppressedAlarmKeys: [],
    },
    runStartedAt: '2026-10-01T10:00:00.000Z',
    resetKey: 'run',
  })
  return (
    <div>
      <span data-testid="occurrence">{foregroundAlarm?.occurrenceKey ?? 'none'}</span>
      {foregroundAlarm && (
        <button type="button" onClick={() => dismissForegroundAlarm(foregroundAlarm.occurrenceKey)}>
          dismiss
        </button>
      )}
    </div>
  )
}

describe('useForegroundRunAlarm web notification clicks', () => {
  let container: HTMLDivElement | null = null

  afterEach(() => {
    container?.remove()
    container = null
    document.body.innerHTML = ''
  })

  it('opens and reopens the matching in-page alarm occurrence', () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      root.render(<Probe />)
    })
    const occurrence = () =>
      container!.querySelector('[data-testid="occurrence"]')!.textContent
    expect(occurrence()).toBe('none')

    const detail = { key: alarm().key, fireAt: alarm().fireAt }
    act(() => {
      window.dispatchEvent(new CustomEvent(WEB_RUN_ALARM_NOTIFICATION_EVENT, { detail }))
    })
    expect(occurrence()).toBe(`${detail.key}:${detail.fireAt}`)

    act(() => {
      container!.querySelector<HTMLButtonElement>('button')!.click()
    })
    expect(occurrence()).toBe('none')

    act(() => {
      window.dispatchEvent(new CustomEvent(WEB_RUN_ALARM_NOTIFICATION_EVENT, { detail }))
    })
    expect(occurrence()).toBe(`${detail.key}:${detail.fireAt}`)
    act(() => {
      root.unmount()
    })
  })
})


function MultiProbe({
  inputs,
}: {
  inputs: Parameters<typeof useForegroundRunAlarm>[0]['runAlarms']
}) {
  const { foregroundAlarm } = useForegroundRunAlarm({
    runAlarms: inputs,
    resetKey: 'concurrent-runs',
  })
  return <span data-testid="occurrence">{foregroundAlarm?.occurrenceKey ?? 'none'}</span>
}

describe('useForegroundRunAlarm multi-run alert state', () => {
  let container: HTMLDivElement | null = null

  afterEach(() => {
    container?.remove()
    container = null
    document.body.innerHTML = ''
  })

  it('keeps a ringing alert when another run starts and prunes it when its own run ends', () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const inputA = {
      runId: 'run-a',
      isOwner: true,
      isDeliveryLeader: true,
      allAlarms: [alarm()],
      disabledAlarmKeys: [],
      autoEndSuppressedAlarmKeys: [],
    }
    const inputB = {
      ...inputA,
      runId: 'run-b',
      allAlarms: [{ ...alarm(), key: 'group-b:task:alarm', groupId: 'group-b' }],
    }
    const occurrence = () =>
      container!.querySelector('[data-testid="occurrence"]')!.textContent

    act(() => {
      root.render(<MultiProbe inputs={[inputA]} />)
    })
    act(() => {
      window.dispatchEvent(new CustomEvent(WEB_RUN_ALARM_NOTIFICATION_EVENT, {
        detail: { key: alarm().key, fireAt: alarm().fireAt },
      }))
    })
    const ringing = occurrence()
    expect(ringing).toContain('run-a')
    expect(ringing).not.toBe('none')

    act(() => {
      root.render(<MultiProbe inputs={[inputA, inputB]} />)
    })
    expect(occurrence()).toBe(ringing)

    act(() => {
      root.render(<MultiProbe inputs={[inputB]} />)
    })
    expect(occurrence()).toBe('none')
    act(() => {
      root.unmount()
    })
  })
})
