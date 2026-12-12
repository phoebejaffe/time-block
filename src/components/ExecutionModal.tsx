import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { GoogleCalendar, CalendarEvent, SyncProgress } from '../lib/calendarApi'
import type {
  BlockGroup,
  BlockLibrary,
  CalendarGuest,
  StackAnchor,
  Task,
} from '../lib/tasks'
import { stackOccupiedLocalDays, startOfLocalDay } from '../lib/tasks'
import type {
  ArchivedPlan,
  PlanArchive,
  PlanArchiveChangeOptions,
  PlanArchiveUpdate,
} from '../lib/planArchive'
import type { NoticeOptions } from '../lib/notice'
import type { PushedEvent, PushSnapshot } from '../lib/pushedEvents'
import type { SavedCalendarUser } from '../lib/savedCalendarUsers'
import { resolveAlarmSound } from '../lib/alarmSounds'
import { formatAlarmTime, formatAlarmTimeList } from '../lib/blockAlarms'
import {
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'
import { defaultUserSettings, type UserSettings } from '../lib/userSettings'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { isIOS } from '../lib/platform'
import type { ExecutionOwner } from '../lib/userDataSync'
import { useKeyboardOpen } from '../hooks/useKeyboardOpen'
import { groupHasAlarmRules, type RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { CalendarView } from './CalendarView'
import { MobileSplitHandle } from './MobileSplitHandle'
import { TaskSidebar } from './TaskSidebar'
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

type ExecutionModalProps = {
  group: BlockGroup
  groupsForSidebar: BlockGroup[]
  calendarGroups: BlockGroup[]
  googleEvents: CalendarEvent[]
  calendars: GoogleCalendar[]
  visibleCalendarIds: Set<string>
  onToggleCalendar: (calendarId: string) => void
  writableCalendars: GoogleCalendar[]
  onInsertTask: (groupId: string, task: Task, index: number) => void
  onAddBlocks: (groupId: string, tasks: Omit<Task, 'id'>[]) => void
  onUpdate: (groupId: string, task: Task) => void
  onRemove: (groupId: string, id: string) => void
  onReorder: (groupId: string, fromIndex: number, toIndex: number) => void
  onAnchorChange: (groupId: string, anchor: StackAnchor) => void
  onGotDelayed: (groupId: string) => void
  onIntendedEndChange: (groupId: string, intendedEndAt: string) => void
  onSaveCheckpoint: (groupId: string) => void
  onRevertToCheckpoint: (groupId: string) => void
  onSetGroupName: (groupId: string, name: string) => void
  onSetGroupColor: (groupId: string, color: string | undefined) => void
  onSetGroupEnabled: (groupId: string, enabled: boolean) => void
  onCommit: (
    groupId: string,
    calendarIds: string[],
    guestsByCalendar: Record<string, CalendarGuest[]>,
  ) => Promise<boolean>
  onDeleteFromCalendar: (groupId: string) => Promise<void>
  onTaskEditPreview: (preview: {
    groupId: string
    taskId: string
    title: string
    durationMinutes: number
    empty?: boolean
  } | null) => void
  editingId: string | null
  onEditingIdChange: (id: string | null) => void
  focusedTaskId?: string | null
  onDatesSet: (start: Date, end: Date) => void
  onTaskClick: (taskId: string) => void
  busy?: boolean
  commitProgress?: SyncProgress | null
  targetCalendarId: string
  onTargetCalendarChange: (id: string) => void
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  blockLibrary: BlockLibrary
  onReplaceBlockLibrary: (library: BlockLibrary) => void
  planArchive: PlanArchive
  planArchiveLoading?: boolean
  onEnsurePlanArchiveLoaded?: () => Promise<void>
  onReplacePlanArchive: (
    update: PlanArchiveUpdate,
    options?: PlanArchiveChangeOptions,
  ) => void
  onAddArchivedToHome: (plan: ArchivedPlan) => string
  onShowNotice?: (text: string, options?: NoticeOptions) => void
  onClearNotice?: () => void
  savedCalendarUsers: SavedCalendarUser[]
  onReplaceSavedCalendarUsers: (users: SavedCalendarUser[]) => void
  onClose: () => void
  onEndExecution: () => void
  settings?: UserSettings
  executionOwner?: ExecutionOwner | null
  runAlarms?: RunAlarmsController | null
  /** Same mobile split CSS vars / setter as the main app body. */
  splitStyle?: CSSProperties
  onSplitChange?: (percent: number) => void
  /** True while a Live-Activity change is in flight to the push backend. */
  laSyncing?: boolean
}

/**
 * Full-screen execution UI for a single plan: editable stack (Starts
 * locked) + calendar without stack-drag.
 */
export function ExecutionModal({
  group,
  groupsForSidebar,
  calendarGroups,
  googleEvents,
  calendars,
  visibleCalendarIds,
  onToggleCalendar,
  writableCalendars,
  onInsertTask,
  onAddBlocks,
  onUpdate,
  onRemove,
  onReorder,
  onAnchorChange,
  onGotDelayed,
  onIntendedEndChange,
  onSaveCheckpoint,
  onRevertToCheckpoint,
  onSetGroupName,
  onSetGroupColor,
  onSetGroupEnabled,
  onCommit,
  onDeleteFromCalendar,
  onTaskEditPreview,
  editingId,
  onEditingIdChange,
  focusedTaskId = null,
  onDatesSet,
  onTaskClick,
  busy,
  commitProgress = null,
  targetCalendarId,
  onTargetCalendarChange,
  pushedEvents,
  pushSnapshots,
  blockLibrary,
  onReplaceBlockLibrary,
  planArchive,
  planArchiveLoading,
  onEnsurePlanArchiveLoaded,
  onReplacePlanArchive,
  onAddArchivedToHome,
  onShowNotice,
  onClearNotice,
  savedCalendarUsers,
  onReplaceSavedCalendarUsers,
  onClose,
  onEndExecution,
  settings = defaultUserSettings(),
  executionOwner = null,
  runAlarms = null,
  splitStyle,
  onSplitChange,
  laSyncing = false,
}: ExecutionModalProps) {
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const label = group.name?.trim() || 'Untitled plan'
  const titleText = `Running “${label}”`
  const navDayBounds = useMemo(
    () => stackOccupiedLocalDays(group),
    [group],
  )
  const clockFmt = resolveClockFormat(settings.clockFormat)
  const executionAlarms =
    runAlarms && groupHasAlarmRules(group) ? (
      <ExecutionAlarmsPanel
        runAlarms={runAlarms}
        executionOwner={executionOwner}
        clockFormat={clockFmt}
      />
    ) : null

  return (
    <div className="execution-modal" role="dialog" aria-modal="true" aria-label={titleText}>
      <div className="execution-modal-toolbar">
        <div className="execution-modal-toolbar-rail execution-modal-toolbar-rail-start">
          <button
            type="button"
            className="execution-chrome-action"
            onClick={onClose}
          >
            ← Plan mode
          </button>
        </div>
        <div className="execution-modal-toolbar-title">{titleText}</div>
        <div className="execution-modal-toolbar-rail execution-modal-toolbar-rail-end">
          {laSyncing && (
            <span
              className="execution-la-sync"
              aria-label="Syncing the Live Activity — keep the app open a moment"
              title="Syncing the Live Activity — keep the app open a moment"
            >
              <span className="spinner spinner-inline" aria-hidden />
            </span>
          )}
          <button
            type="button"
            className="execution-chrome-action"
            onClick={onEndExecution}
          >
            End run
          </button>
        </div>
      </div>
      <div className="execution-modal-body" ref={bodyRef} style={splitStyle}>
        <TaskSidebar
          mode="execution"
          groups={groupsForSidebar}
          canDeleteGroup={false}
          writableCalendars={writableCalendars}
          onInsertTask={onInsertTask}
          onAddBlocks={onAddBlocks}
          onUpdate={onUpdate}
          onRemove={onRemove}
          onReorder={onReorder}
          onAnchorChange={onAnchorChange}
          onDeleteGroup={() => {}}
          onDuplicateGroup={() => {}}
          onArchiveGroup={() => {}}
          onMoveGroup={() => {}}
          onSaveCheckpoint={onSaveCheckpoint}
          onRevertToCheckpoint={onRevertToCheckpoint}
          onGotDelayed={onGotDelayed}
          onIntendedEndChange={onIntendedEndChange}
          onAddGroup={() => {}}
          onSetGroupEnabled={onSetGroupEnabled}
          onSetGroupName={onSetGroupName}
          onSetGroupColor={onSetGroupColor}
          onCommit={onCommit}
          onDeleteFromCalendar={onDeleteFromCalendar}
          onTaskEditPreview={onTaskEditPreview}
          editingId={editingId}
          onEditingIdChange={onEditingIdChange}
          focusedTaskId={focusedTaskId}
          busy={busy}
          commitProgress={commitProgress}
          targetCalendarId={targetCalendarId}
          onTargetCalendarChange={onTargetCalendarChange}
          pushedEvents={pushedEvents}
          pushSnapshots={pushSnapshots}
          blockLibrary={blockLibrary}
          onReplaceBlockLibrary={onReplaceBlockLibrary}
          planArchive={planArchive}
          planArchiveLoading={planArchiveLoading}
          onEnsurePlanArchiveLoaded={onEnsurePlanArchiveLoaded}
          onReplacePlanArchive={onReplacePlanArchive}
          onAddArchivedToHome={onAddArchivedToHome}
          onShowNotice={onShowNotice}
          onClearNotice={onClearNotice}
          savedCalendarUsers={savedCalendarUsers}
          onReplaceSavedCalendarUsers={onReplaceSavedCalendarUsers}
          settings={settings}
        />
        {onSplitChange && (
          <MobileSplitHandle bodyRef={bodyRef} onSplitChange={onSplitChange} />
        )}
        <main className="main-panel">
          <CalendarView
            googleEvents={googleEvents}
            calendars={calendars}
            visibleCalendarIds={visibleCalendarIds}
            onToggleCalendar={onToggleCalendar}
            groups={calendarGroups}
            onDatesSet={onDatesSet}
            onAnchorCommit={() => {}}
            onTaskClick={onTaskClick}
            busy={busy}
            clockFormat={settings.clockFormat}
            stackDragEnabled={false}
            navDayBounds={navDayBounds}
            initialDate={startOfLocalDay(new Date(group.anchor.at))}
            scrollTasksIntoViewOnMount
            executionAlarmState={{
              groupId: group.id,
              disabledAlarmKeys: runAlarms?.disabledAlarmKeys,
            }}
          />
        </main>
      </div>
      {executionAlarms}
    </div>
  )
}
