import { useState } from 'react'
import { resolveAlarmSound } from '../lib/alarmSounds'
import { formatAlarmTime, formatAlarmTimeList } from '../lib/blockAlarms'
import type { ClockFormat } from '../lib/clockFormat'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { isIOS } from '../lib/platform'
import type { ExecutionOwner } from '../lib/userDataSync'
import { useKeyboardOpen } from '../hooks/useKeyboardOpen'
import type { RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { BellIcon, DisableBlockIcon } from './icons'
import './RunAlarmsPeek.css'

function alarmSoundLabel(soundId: string): string {
  if (!soundId) return 'Default sound'
  return resolveAlarmSound(soundId)?.label ?? soundId
}

/**
 * Small bar peeking over the top edge of the run tray — the collapsed
 * face of this run's alarm list. Tapping it expands a list upward with
 * per-alarm run disables and an all-alarms mute (owner device only).
 */
export function RunAlarmsPeek({
  runAlarms,
  executionOwner,
  clockFormat,
}: {
  runAlarms: RunAlarmsController
  executionOwner: ExecutionOwner | null
  clockFormat?: ClockFormat
}) {
  const owner = runAlarms.isOwner
  const webOwned = !owner && executionOwner?.platform === 'web'
  const alarmsShown = !webOwned ? runAlarms.upcomingAlarms : []
  const enabledShown = alarmsShown.filter(
    (alarm) => !runAlarms.disabledAlarmKeys.includes(alarm.key),
  )
  const enabledCount = enabledShown.length
  const allMuted = alarmsShown.length > 0 && enabledCount === 0
  const [open, setOpen] = useState(false)
  const keyboardOpen = useKeyboardOpen()

  if (alarmsShown.length === 0 || keyboardOpen) return null

  const peekLabel = allMuted
    ? 'All alarms muted for this run'
    : `${enabledCount} alarm${enabledCount === 1 ? '' : 's'} set: ${formatAlarmTimeList(
        enabledShown.map((alarm) => alarm.fireAt),
        clockFormat,
      )}`

  return (
    <div className={['run-alarms', open ? 'is-open' : ''].filter(Boolean).join(' ')}>
      {open ? (
        <div
          className="run-alarms-body"
          onClick={() => setOpen(false)}
        >
          {owner && runAlarms.schedulingWarning && (
            <p className="run-alarms-warning">{runAlarms.schedulingWarning}</p>
          )}
          {owner &&
            isIOS() &&
            (runAlarms.schedulingWarning != null ||
              runAlarms.delivery === 'unavailable' ||
              runAlarms.delivery === 'partial') && (
              <p className="run-alarms-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={(e) => {
                    e.stopPropagation()
                    void TimeBlockBridge.openSettings().catch(() => {})
                  }}
                >
                  Open Settings
                </button>
              </p>
            )}
          {owner && (
            <div className="run-alarm-row run-alarms-mute-all">
              <button
                type="button"
                className={[
                  'icon-btn',
                  'run-alarm-disable',
                  allMuted ? 'is-active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-pressed={allMuted}
                aria-label={
                  allMuted
                    ? 'Unmute all alarms for this run'
                    : 'Mute all alarms for this run'
                }
                title={
                  allMuted
                    ? 'Unmute all alarms for this run'
                    : 'Mute all alarms for this run'
                }
                onClick={(e) => {
                  e.stopPropagation()
                  runAlarms.setMutedForRun(!allMuted)
                }}
              >
                <DisableBlockIcon crossedOut={allMuted} />
              </button>
              <span className="run-alarm-text">
                <span className={allMuted ? 'run-alarm-title is-disabled' : 'run-alarm-title'}>
                  All alarms
                </span>
                <span className="run-alarm-meta-inline">
                  {enabledCount} of {alarmsShown.length} armed
                </span>
              </span>
            </div>
          )}
          <ul className="run-alarms-list">
            {alarmsShown.map((alarm: RunAlarmView) => {
              const disabled = runAlarms.disabledAlarmKeys.includes(alarm.key)
              const content = (
                <span className="run-alarm-text">
                  <span className="run-alarm-time">
                    {formatAlarmTime(alarm.fireAt, clockFormat)}
                  </span>
                  <span className={disabled ? 'run-alarm-title is-disabled' : 'run-alarm-title'}>
                    {alarm.name || alarm.taskTitle || 'Untitled block'}
                  </span>
                  <span className="run-alarm-meta-inline">
                    {alarm.timingLabel.replace(/^(\d+) min/, '$1m')}
                    {alarm.name ? ` · ${alarm.taskTitle || 'Untitled block'}` : ''} ·{' '}
                    ♪ {alarmSoundLabel(alarm.effectiveSoundId)}
                  </span>
                </span>
              )
              return (
                <li key={alarm.key}>
                  {owner ? (
                    <div className="run-alarm-row">
                      <button
                        type="button"
                        className={[
                          'icon-btn',
                          'run-alarm-disable',
                          disabled ? 'is-active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        aria-pressed={disabled}
                        aria-label={disabled ? 'Enable alarm for this run' : 'Disable alarm for this run'}
                        title={disabled ? 'Enable alarm for this run' : 'Disable alarm for this run'}
                        onClick={(e) => {
                          e.stopPropagation()
                          runAlarms.setDisabledForRun(alarm.key, !disabled)
                        }}
                      >
                        <DisableBlockIcon crossedOut={disabled} />
                      </button>
                      {content}
                    </div>
                  ) : (
                    <div className="run-alarm-row">
                      {content}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <button
          type="button"
          className="run-alarms-peek"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          <BellIcon />
          <span className="run-alarms-peek-label">{peekLabel}</span>
        </button>
      )}
    </div>
  )
}
