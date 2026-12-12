import { useEffect } from 'react'
import type { GoogleCalendar, SyncProgress } from '../lib/calendarApi'
import type {
  BlockGroup,
  BlockLibrary,
  CalendarGuest,
  StackAnchor,
  Task,
} from '../lib/tasks'
import type {
  ArchivedPlan,
  PlanArchive,
  PlanArchiveChangeOptions,
  PlanArchiveUpdate,
} from '../lib/planArchive'
import type { NoticeOptions } from '../lib/notice'
import type { PushedEvent, PushSnapshot } from '../lib/pushedEvents'
import type { SavedCalendarUser } from '../lib/savedCalendarUsers'
import { resolveClockFormat } from '../lib/clockFormat'
import { defaultUserSettings, type UserSettings } from '../lib/userSettings'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import type { ExecutionOwner } from '../lib/userDataSync'
import {
  groupHasAlarmRules,
  type RunAlarmsController,
} from '../hooks/useRunAlarms'
import { ExecutionAlarmsPanel } from './ExecutionModal'
import { TaskSidebar } from './TaskSidebar'
import './RunSheet.css'

export type RunSheetProps = {
  group: BlockGroup
  groupsForSidebar: BlockGroup[]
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
  /** True while a Live-Activity change is in flight to the push backend. */
  laSyncing?: boolean
}

/**
 * Bottom-sheet execution surface for a single running plan — the replacement
 * for the full-screen ExecutionModal. The calendar glance stays ambient
 * behind the scrim; editing the running stack is a tap on the run tray away
 * instead of a modal takeover.
 *
 * Hosts the same execution-mode TaskSidebar wiring as ExecutionModal, with
 * the run-alarms panel docked to the sheet's bottom edge.
 */
export function RunSheet({
  group,
  groupsForSidebar,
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
  laSyncing = false,
}: RunSheetProps) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const label = group.name?.trim() || 'Untitled plan'
  const titleText = `Running “${label}”`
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
    <div
      className="run-sheet-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="run-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
      >
        <header className="run-sheet-header">
          <span className="run-sheet-grab" aria-hidden="true" />
          <div className="run-sheet-header-row">
            <h2 className="run-sheet-title">{titleText}</h2>
            <div className="run-sheet-actions">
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
              <button
                type="button"
                className="icon-btn run-sheet-close"
                aria-label="Close"
                onClick={onClose}
              >
                ×
              </button>
            </div>
          </div>
        </header>
        <div className="run-sheet-body">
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
        </div>
        {executionAlarms}
      </section>
    </div>
  )
}
