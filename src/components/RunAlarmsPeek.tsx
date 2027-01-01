import { useState } from 'react'
import { resolveAlarmSound } from '../lib/alarmSounds'
import { formatAlarmTime, formatAlarmTimeList } from '../lib/blockAlarms'
import type { ClockFormat } from '../lib/clockFormat'
import { runAlarmOwnershipNoticeCopy } from '../lib/executionOwnerStatus'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { isIOS } from '../lib/platform'
import type { ExecutionOwner } from '../lib/userDataSync'
import { useKeyboardOpen } from '../hooks/useKeyboardOpen'
import type { RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { BellIcon, DisableBlockIcon } from './icons'
import { TaskTitle } from './TaskTitle'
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
  thisDevice = 'this device',
  moveAlarms,
  transferPending = false,
}: {
  runAlarms: RunAlarmsController
  executionOwner: ExecutionOwner | null
  clockFormat?: ClockFormat
  /** "this iPhone" / "this iPad" / neutral fallback for notice copy. */
  thisDevice?: string
  /** A transfer to this device is queued but not yet committed. */
  transferPending?: boolean
  /**
   * Ownership-transfer action, present only when this open native device
   * is not the current owner and the run has an owner to transfer from.
   */
  moveAlarms?: {
    label: string
    busy: boolean
    run: () => void
  } | null
}) {
  const owner = runAlarms.isOwner
  const ownershipState = runAlarms.ownershipState
  const showAlarmTimes = owner || ownershipState === 'other-ios-device'
  const alarmsShown = showAlarmTimes ? runAlarms.upcomingAlarms : []
  const suppressedCount = alarmsShown.filter(
    (alarm) => alarm.suppressedReason === 'after-auto-end',
  ).length
  const armableShown = alarmsShown.filter((alarm) => alarm.suppressedReason == null)
  const enabledShown = armableShown.filter(
    (alarm) => !runAlarms.disabledAlarmKeys.includes(alarm.key),
  )
  const enabledCount = enabledShown.length
  const allMuted = armableShown.length > 0 && enabledCount === 0
  const [open, setOpen] = useState(false)
  const keyboardOpen = useKeyboardOpen()
  const ownershipNotice = runAlarmOwnershipNoticeCopy(
    ownershipState,
    executionOwner,
    { thisDevice, clockFormat, transferPending },
  )

  if (runAlarms.upcomingAlarms.length === 0 || keyboardOpen) return null

  const suppressedSuffix =
    suppressedCount > 0
      ? ` · ${suppressedCount} won’t ring — auto-end first`
      : ''
  const peekLabel = ownershipNotice && !showAlarmTimes
    ? ownershipNotice
    : allMuted
      ? `All alarms muted for this run${suppressedSuffix}`
      : enabledCount > 0
        ? `${enabledCount} alarm${enabledCount === 1 ? '' : 's'} set: ${formatAlarmTimeList(
            enabledShown.map((alarm) => alarm.fireAt),
            clockFormat,
          )}${suppressedSuffix}${ownershipNotice ? ` · ${ownershipNotice}` : ''}`
        : `${suppressedCount} alarm${suppressedCount === 1 ? '' : 's'} won’t ring — auto-end first${
            ownershipNotice ? ` · ${ownershipNotice}` : ''
          }`

  return (
    <div className={['run-alarms', open ? 'is-open' : ''].filter(Boolean).join(' ')}>
      {open ? (
        <div
          className="run-alarms-body"
          onClick={() => setOpen(false)}
        >
          {ownershipNotice && (
            <p className="run-alarms-warning">{ownershipNotice}</p>
          )}
          {!owner && !transferPending && moveAlarms && (
            <p className="run-alarms-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={moveAlarms.busy}
                onClick={(e) => {
                  e.stopPropagation()
                  moveAlarms.run()
                }}
              >
                {moveAlarms.busy ? 'Moving alarms…' : moveAlarms.label}
              </button>
            </p>
          )}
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
          {owner && armableShown.length > 0 && (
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
                  {enabledCount} of {armableShown.length} armed
                </span>
              </span>
            </div>
          )}
          <ul className="run-alarms-list">
            {alarmsShown.map((alarm: RunAlarmView) => {
              const disabled = runAlarms.disabledAlarmKeys.includes(alarm.key)
              const autoEndSuppressed = alarm.suppressedReason === 'after-auto-end'
              const content = (
                <span className="run-alarm-text">
                  <span className="run-alarm-time">
                    {formatAlarmTime(alarm.fireAt, clockFormat)}
                  </span>
                  <span className={disabled ? 'run-alarm-title is-disabled' : 'run-alarm-title'}>
                    {alarm.name ? alarm.name : <TaskTitle title={alarm.taskTitle} />}
                  </span>
                  <span className="run-alarm-meta-inline">
                    {alarm.timingLabel.replace(/^(\d+) min/, '$1m')}
                    {alarm.name ? (
                      <>
                        {' · '}
                        <TaskTitle title={alarm.taskTitle} />
                      </>
                    ) : null}
                    {' · '}
                    ♪ {alarmSoundLabel(alarm.effectiveSoundId)}
                    {autoEndSuppressed ? ' · Won’t ring — auto-end first' : null}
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
                        aria-label={
                          autoEndSuppressed
                            ? 'Alarm unavailable because auto-end happens first'
                            : disabled
                              ? 'Enable alarm for this run'
                              : 'Disable alarm for this run'
                        }
                        title={
                          autoEndSuppressed
                            ? 'Won’t ring — auto-end happens first'
                            : disabled
                              ? 'Enable alarm for this run'
                              : 'Disable alarm for this run'
                        }
                        disabled={autoEndSuppressed}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (!autoEndSuppressed) {
                            runAlarms.setDisabledForRun(alarm.key, !disabled)
                          }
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
