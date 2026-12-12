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
import { DisableBlockIcon } from './icons'
function alarmSoundLabel(soundId: string): string {
  if (!soundId) return 'Default sound'
  return resolveAlarmSound(soundId)?.label ?? soundId
}

function nonOwnerAlarmCopy(owner: ExecutionOwner | null): string {
  if (!owner) {
    return 'Alarm ownership isn’t available for this run. If alarms were armed on an iPhone, manage them there.'
  }
  if (owner.platform === 'web') {
    return 'This run is owned by this browser. Runs started on the web do not schedule alarms.'
  }
  const delivery = owner.alarmDelivery ?? 'unknown'
  if (delivery === 'alarmkit') {
    return `System alarms are active on ${owner.label}. Manage them there.`
  }
  if (delivery === 'notifications') {
    return `Alarms are active as regular notifications on ${owner.label}. They may not break through Focus or Silent mode; manage them there.`
  }
  if (delivery === 'partial') {
    return `Some alarms could not be scheduled on ${owner.label}. Open Time Block there to review the warning.`
  }
  if (delivery === 'unavailable') {
    return `Alarms are unavailable on ${owner.label}. Open Time Block there to check permission and scheduling.`
  }
  return `Alarms for this run are managed on ${owner.label}. Open Time Block there to manage them.`
}

function ownerAlarmCopy(runAlarms: RunAlarmsController): string {
  if (runAlarms.enabledUpcomingAlarms.length === 0) return ''
  if (runAlarms.delivery === 'alarmkit') {
    return ''
  }
  if (runAlarms.delivery === 'notifications') {
    return 'Alarms use regular notifications on this device and may not break through Focus or Silent mode.'
  }
  if (runAlarms.delivery === 'partial') {
    return 'Some alarms could not be scheduled on this device; see the warning below.'
  }
  if (runAlarms.delivery === 'unavailable') {
    return 'Alarms are unavailable on this device. Check alarm or notification permission in Settings.'
  }
  return ''
}


export function ExecutionAlarmsPanel({
  runAlarms,
  executionOwner,
  clockFormat,
}: {
  runAlarms: RunAlarmsController
  executionOwner: ExecutionOwner | null
  clockFormat: ClockFormat
}) {
  const owner = runAlarms.isOwner
  const webOwned = !owner && executionOwner?.platform === 'web'
  const alarmsShown = !webOwned ? runAlarms.upcomingAlarms : []
  const enabledShown = alarmsShown.filter(
    (alarm) => !runAlarms.disabledAlarmKeys.includes(alarm.key),
  )
  const enabledCount = enabledShown.length
  const allMuted = alarmsShown.length > 0 && enabledCount === 0
  const collapsedSummary =
    enabledShown.length > 0
      ? `${enabledShown.length} will fire: ${formatAlarmTimeList(
          enabledShown.slice(0, 3).map((alarm) => alarm.fireAt),
          clockFormat,
        )}${
          enabledShown.length > 3 ? `, +${enabledShown.length - 3} more` : ''
        }`
      : alarmsShown.length > 0
        ? 'All muted for this run'
        : webOwned
          ? ''
          : 'No alarms remaining'
  const copy = owner
    ? ownerAlarmCopy(runAlarms)
    : nonOwnerAlarmCopy(executionOwner)
  const [open, setOpen] = useState(false)
  const keyboardOpen = useKeyboardOpen()

  return (
    <details
      className={[
        'execution-alarms',
        alarmsShown.length === 0 ? 'is-empty' : '',
        keyboardOpen ? 'is-keyboard-open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>Alarms</span>
        {alarmsShown.length > 0 && (
          <span className="execution-alarms-count">
            {enabledCount < alarmsShown.length
              ? `${enabledCount}/${alarmsShown.length}`
              : alarmsShown.length}
          </span>
        )}
        {collapsedSummary && (
          <span className="execution-alarms-summary">{collapsedSummary}</span>
        )}
      </summary>
      <div className="execution-alarms-body">
        {copy ? <p className="execution-alarms-copy">{copy}</p> : null}
        {owner && runAlarms.schedulingWarning && (
          <p className="execution-alarms-warning">{runAlarms.schedulingWarning}</p>
        )}
        {owner &&
          isIOS() &&
          (runAlarms.schedulingWarning != null ||
            runAlarms.delivery === 'unavailable' ||
            runAlarms.delivery === 'partial') && (
            <p className="execution-alarms-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void TimeBlockBridge.openSettings().catch(() => {})}
              >
                Open Settings
              </button>
            </p>
          )}
        {owner && alarmsShown.length > 0 && (
          <div className="execution-alarm-row execution-alarms-mute-all">
            <button
              type="button"
              className={[
                'icon-btn',
                'execution-alarm-disable',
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
              onClick={() => runAlarms.setMutedForRun(!allMuted)}
            >
              <DisableBlockIcon crossedOut={allMuted} />
            </button>
            <span className="execution-alarm-text">
              <span className={allMuted ? 'execution-alarm-title is-disabled' : 'execution-alarm-title'}>
                All alarms
              </span>
              <span className="execution-alarm-meta">
                {enabledCount} of {alarmsShown.length} armed
              </span>
            </span>
          </div>
        )}
        {alarmsShown.length > 0 ? (
          <ul className="execution-alarms-list">
            {alarmsShown.map((alarm: RunAlarmView) => {
              const disabled = runAlarms.disabledAlarmKeys.includes(alarm.key)
              const content = (
                <span className="execution-alarm-text">
                  <span className={disabled ? 'execution-alarm-title is-disabled' : 'execution-alarm-title'}>
                    {formatAlarmTime(alarm.fireAt, clockFormat)} · {alarm.name || alarm.taskTitle || 'Untitled block'}
                  </span>
                  <span className="execution-alarm-meta">
                    {alarm.timingLabel}
                    {alarm.name ? ` · ${alarm.taskTitle || 'Untitled block'}` : ''} ·{' '}
                    {alarmSoundLabel(alarm.effectiveSoundId)}
                  </span>
                </span>
              )
              return (
                <li key={alarm.key}>
                  {owner ? (
                    <div className="execution-alarm-row">
                      <button
                        type="button"
                        className={[
                          'icon-btn',
                          'execution-alarm-disable',
                          disabled ? 'is-active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        aria-pressed={disabled}
                        aria-label={disabled ? 'Enable alarm for this run' : 'Disable alarm for this run'}
                        title={disabled ? 'Enable alarm for this run' : 'Disable alarm for this run'}
                        onClick={() =>
                          runAlarms.setDisabledForRun(alarm.key, !disabled)
                        }
                      >
                        <DisableBlockIcon crossedOut={disabled} />
                      </button>
                      {content}
                    </div>
                  ) : (
                    <div className="execution-alarm-row execution-alarm-row-readonly">
                      {content}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ) : null}
        {owner && runAlarms.enabledUpcomingAlarms.length > 0 ? (
          <p className="execution-alarms-footnote">
            Ending the run on this device turns these alarms off.
          </p>
        ) : !owner && executionOwner?.platform === 'ios' ? (
          <p className="execution-alarms-footnote">
            {`Alarm controls are available on ${
              executionOwner.label?.trim() || 'the device that started this run'
            }.`}
            {alarmsShown.length > 0
              ? ' Alarms muted there for this run show muted here.'
              : ''}
          </p>
        ) : null}
      </div>
    </details>
  )
}
