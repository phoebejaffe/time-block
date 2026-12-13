import { useEffect, useState } from 'react'
import {
  clearDiagnostics,
  readDiagnostics,
} from '../lib/appDiagnostics'
import {
  scheduleTestAlarm,
  scheduleLibrarySoundsTestAlarm,
  previewLibrarySoundsTestTone,
  TEST_ALARM_LEAD_SECONDS,
} from '../lib/iosAlarms'
import { isIOS } from '../lib/platform'

export function AlarmDiagnostics({
  defaultAlarmSoundId,
  onShowNotice,
}: {
  defaultAlarmSoundId: string
  onShowNotice?: (text: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [testingAlarm, setTestingAlarm] = useState(false)
  const [testingCustomSound, setTestingCustomSound] = useState(false)

  async function refresh() {
    setBusy(true)
    try {
      setText(await readDiagnostics())
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (expanded) void refresh()
  }, [expanded])

  async function copy() {
    const value = text || (await readDiagnostics())
    try {
      await navigator.clipboard.writeText(value)
      onShowNotice?.('Alarm diagnostics copied.')
    } catch {
      onShowNotice?.('Could not copy diagnostics.')
    }
  }

  async function clear() {
    if (!window.confirm('Clear the local alarm diagnostic log?')) return
    await clearDiagnostics()
    setText('')
    onShowNotice?.('Alarm diagnostics cleared.')
  }

  async function onTestAlarm() {
    if (testingAlarm) return
    setTestingAlarm(true)
    try {
      const result = await scheduleTestAlarm(defaultAlarmSoundId)
      onShowNotice?.(
        result.delivery === 'unavailable'
          ? 'Could not schedule the test alarm — check alarm and notification permissions in Settings.'
          : `Test alarm scheduled — it rings in about ${TEST_ALARM_LEAD_SECONDS} seconds.`,
      )
    } catch {
      onShowNotice?.(
        'Could not schedule the test alarm — the app may need an update.',
      )
    } finally {
      setTestingAlarm(false)
    }
  }

  async function onTestCustomSoundAlarm() {
    if (testingCustomSound) return
    setTestingCustomSound(true)
    try {
      const result = await scheduleLibrarySoundsTestAlarm()
      onShowNotice?.(
        result.delivery === 'unavailable'
          ? 'Could not schedule the test alarm — check alarm and notification permissions in Settings.'
          : `Test alarm scheduled — it rings in about ${TEST_ALARM_LEAD_SECONDS} seconds with the test sound.`,
      )
    } catch {
      onShowNotice?.(
        'Could not schedule the test alarm — the app may need an update.',
      )
    } finally {
      setTestingCustomSound(false)
    }
  }

  async function onPreviewTestSound() {
    try {
      await previewLibrarySoundsTestTone()
    } catch {
      onShowNotice?.('Could not play the test sound.')
    }
  }

  const lineCount = text ? text.trimEnd().split('\n').length : 0

  return (
    <div
      className={[
        'auth-diagnostics',
        'alarm-diagnostics',
        expanded ? 'is-expanded' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="auth-diagnostics-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="auth-diagnostics-title">Alarm diagnostics</span>
        <span className="auth-diagnostics-chevron" aria-hidden>
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded && (
        <div className="auth-diagnostics-body alarm-diagnostics-body">
          {isIOS() && (
            <div className="settings-field">
              <div className="settings-inline-input">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={testingAlarm}
                  onClick={onTestAlarm}
                >
                  {testingAlarm ? 'Scheduling…' : 'Test alarm'}
                </button>
                <span className="muted">
                  Rings a real alarm in about {TEST_ALARM_LEAD_SECONDS}{' '}
                  seconds with the default sound — leave the app or lock the
                  screen to see it arrive.
                </span>
              </div>
              <div className="settings-inline-input">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={testingCustomSound}
                  onClick={onTestCustomSoundAlarm}
                >
                  {testingCustomSound
                    ? 'Scheduling…'
                    : 'Test custom-sound alarm'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onPreviewTestSound}
                >
                  Play test sound
                </button>
                <span className="muted">
                  Saves a test sound where your custom sounds are stored,
                  then fires a real alarm with it — checks that custom
                  sounds can ring.
                </span>
              </div>
            </div>
          )}
          <p className="auth-diagnostics-hint muted">
            Local-only scheduling history. Alarms are delivered by iOS, so this
            records registration/reconciliation evidence rather than a proof
            that the system presented an alert.
          </p>
          <div className="alarm-diagnostics-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
              {busy ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!lineCount} onClick={() => void copy()}>
              Copy
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!lineCount} onClick={() => void clear()}>
              Clear
            </button>
          </div>
          {lineCount ? (
            <pre className="alarm-diagnostics-log">{text.trimEnd()}</pre>
          ) : (
            <p className="muted settings-section-empty">No diagnostics recorded yet.</p>
          )}
        </div>
      )}
    </div>
  )
}
