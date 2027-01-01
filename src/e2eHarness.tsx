import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArchivedPlansModal } from './components/ArchivedPlansModal'
import { BlockLibraryModal } from './components/BlockLibraryModal'
import { AddToLibraryModal } from './components/AddToLibraryModal'
import { CalendarView } from './components/CalendarView'
import { ForegroundAlarmAlert } from './components/ForegroundAlarmAlert'
import { HowItWorksModal } from './components/HowItWorksModal'
import { MobileCalendarOpenButton } from './components/MobileCalendarOpenButton'
import { MobileRunBar } from './components/MobileRunBar'
import { MobileSplitHandle } from './components/MobileSplitHandle'
import { RunSheetContent } from './components/RunSheet'
import { RunTray } from './components/RunTray'
import { BlockGroupPanel, TaskSidebar, type BlockGroupPanelProps } from './components/TaskSidebar'
import {
  SettingsModal,
  type AccountDeletionUiState,
} from './components/SettingsModal'
import {
  addArchivedPlan,
  defaultPlanArchive,
  type PlanArchiveUpdate,
} from './lib/planArchive'
import {
  setAlarmSoundOrder,
  setCustomSoundRegistry,
} from './lib/customSounds'
import {
  defaultUserSettings,
  type UserSettings,
} from './lib/userSettings'
import type { CalendarEvent, GoogleCalendar } from './lib/calendarApi'
import type { PushedEvent } from './lib/pushedEvents'
import { getLocalDeviceIdentity } from './lib/deviceIdentity'
import { stopForegroundSystemAlarm } from './lib/foregroundAlarmStop'
import { selectDelay5TargetId } from './lib/iosAlarms'
import type { ExecutionOwner } from './lib/userDataSync'
import { useAppOpenRevision } from './hooks/useAppOpenRevision'
import { useMobileCalendarEntryAnimation } from './hooks/useMobileCalendarEntryAnimation'
import { useMobileSplit } from './hooks/useMobileSplit'
import { usePlan } from './hooks/usePlan'
import { useRunDockMetrics } from './hooks/useRunDockMetrics'
import { useForegroundRunAlarm } from './hooks/useForegroundRunAlarm'
import { useRunAlarms } from './hooks/useRunAlarms'
import {
  applyGotDelayed,
  createBlockGroup,
  createSavedBlock,
  createTask,
  localDateKey,
  pickViewDate,
  prepareGroupForExecution,
  projectGroupsForCurrentOccurrence,
  resolveCurrentOccurrenceAnchor,
  stackDayKey,
  startOfLocalDay,
  type BlockLibrary,
  type BlockGroup,
  type Task,
} from './lib/tasks'

const noop = () => {}

function makeTasks(): Task[] {
  return Array.from({ length: 18 }, (_, index) =>
    createTask({ title: `Task ${index + 1}`, durationMinutes: 15 }),
  )
}

function makeLibrary(): BlockLibrary {
  return {
    updatedAt: new Date().toISOString(),
    categories: [
      {
        id: 'morning',
        name: 'Morning',
        blocks: Array.from({ length: 18 }, (_, index) =>
          createSavedBlock({ title: `Library ${index + 1}`, durationMinutes: 15 }),
        ),
      },
    ],
  }
}

const OVERNIGHT_CALENDAR: GoogleCalendar = {
  id: 'e2e-overnight-calendar',
  summary: 'E2E Calendar',
  backgroundColor: '#4285f4',
  foregroundColor: '#ffffff',
  primary: true,
  accessRole: 'owner',
}

function timedGoogleEvent(
  id: string,
  title: string,
  start: Date,
  end: Date,
): CalendarEvent {
  return {
    id,
    calendarId: OVERNIGHT_CALENDAR.id,
    title,
    start: start.toISOString(),
    end: end.toISOString(),
    allDay: false,
    backgroundColor: OVERNIGHT_CALENDAR.backgroundColor ?? '#4285f4',
    borderColor: OVERNIGHT_CALENDAR.backgroundColor ?? '#4285f4',
    editable: false,
    extendedProps: {
      source: 'google',
      calendarId: OVERNIGHT_CALENDAR.id,
    },
  }
}

/**
 * Repro scenario for overnight runs: a Starts-anchored plan that began
 * yesterday at 22:00 and ends ~00:30, already pushed under yesterday's day
 * key. "Start overnight run" enters execution through the real
 * `usePlan.beginExecution` path.
 */
function OvernightRunHarness() {
  const plan = usePlan()
  const { beginExecution, replacePlan } = plan
  const [runOpen, setRunOpen] = useState(false)
  const [pushedEvents, setPushedEvents] = useState<PushedEvent[]>([])

  useEffect(() => {
    const start = new Date()
    start.setDate(start.getDate() - 1)
    start.setHours(22, 0, 0, 0)
    const group = createBlockGroup({
      id: 'e2e-overnight',
      name: 'Overnight plan',
      anchor: { kind: 'start', at: start.toISOString() },
      tasks: [
        createTask({ title: 'Wind down', durationMinutes: 90 }),
        createTask({ title: 'Sleep prep', durationMinutes: 60 }),
      ],
    })
    const dayKey = stackDayKey(group.tasks, group.anchor)
    setPushedEvents(
      group.tasks.map((task) => ({
        calendarId: OVERNIGHT_CALENDAR.id,
        eventId: `e2e-ev-${task.id}`,
        taskId: task.id,
        groupId: group.id,
        dayKey,
        pushedAt: new Date().toISOString(),
      })),
    )
    replacePlan({ groups: [group] })
  }, [replacePlan])

  const group = plan.plan.groups.find((g) => g.id === 'e2e-overnight')

  return (
    <div className="e2e-harness">
      <div className="e2e-harness-toolbar">
        <button
          type="button"
          disabled={!group}
          onClick={() => {
            beginExecution('e2e-overnight')
            setRunOpen(true)
          }}
        >
          Start overnight run
        </button>
      </div>
      {runOpen && group && (
        <div className="e2e-harness-panel">
          <BlockGroupPanel
            group={group}
            collapsedLabel="Overnight plan"
            canDeleteGroup={false}
            canMoveGroupUp={false}
            canMoveGroupDown={false}
            isExecutingPlan
            onEndExecution={() => {
              plan.clearIntendedEndAt(group.id)
              setRunOpen(false)
            }}
            pushedEvents={pushedEvents}
            pushSnapshots={[]}
            editingId={null}
            onEditingIdChange={noop}
            onInsertTask={(task, index) =>
              plan.insertTaskAt(group.id, task, index)
            }
            onUpdate={(task) => plan.updateTask(group.id, task)}
            onRemove={(id) => plan.removeTask(group.id, id)}
            onReorder={(from, to) => plan.reorderTasks(group.id, from, to)}
            onAnchorChange={(anchor) => plan.setAnchor(group.id, anchor)}
            onDeleteGroup={noop}
            onDuplicateGroup={noop}
            onArchiveGroup={noop}
            onMoveGroupUp={noop}
            onMoveGroupDown={noop}
            onSaveCheckpoint={noop}
            onRevertToCheckpoint={noop}
            onIntendedEndChange={(end) =>
              plan.setIntendedEndAt(group.id, end)
            }
            onSetGroupEnabled={(enabled) =>
              plan.setGroupEnabled(group.id, enabled)
            }
            onOpenCommit={noop}
            onDeleteFromCalendar={noop}
            onTaskEditPreview={noop}
            onRenameGroup={noop}
            onSetGroupColor={noop}
            blockLibrary={{ updatedAt: '', categories: [] }}
            onAddFromLibrary={noop}
            onAddToLibrary={noop}
            timeStepMinutes={5}
            defaultBlockMinutes={30}
          />
        </div>
      )}
    </div>
  )
}

/**
 * Repro scenario for the Starts/Ends toggle on a midnight-crossing plan:
 * today 22:00 → tomorrow 00:30, already pushed under today's stack day key.
 * Mirrors App's viewDate/focusDay plumbing so the toggle must move the
 * calendar to the new anchor's day without moving the stack.
 */
function ToggleDayHarness({ useFullSidebar = false }: { useFullSidebar?: boolean } = {}) {
  const [{ group: seededGroup, pushed: seededPushed }] = useState(() => {
    const start = new Date()
    start.setHours(22, 0, 0, 0)
    const group = createBlockGroup({
      id: 'e2e-overnight',
      name: 'Overnight plan',
      anchor: { kind: 'start', at: start.toISOString() },
      tasks: [
        createTask({ title: 'Wind down', durationMinutes: 90 }),
        createTask({ title: 'Sleep prep', durationMinutes: 60 }),
      ],
    })
    const occurrenceAnchor = resolveCurrentOccurrenceAnchor(group, new Date())
    const dayKey = stackDayKey(group.tasks, occurrenceAnchor)
    const pushed = group.tasks.map((task) => ({
      calendarId: OVERNIGHT_CALENDAR.id,
      eventId: `e2e-ev-${task.id}`,
      taskId: task.id,
      groupId: group.id,
      dayKey,
      pushedAt: new Date().toISOString(),
    }))
    return { group, pushed }
  })
  const [group, setGroup] = useState<BlockGroup>(seededGroup)
  const [pushedEvents] = useState<PushedEvent[]>(seededPushed)
  const [viewDate, setViewDate] = useState(() => startOfLocalDay())
  const [focusDay, setFocusDay] = useState<{ day: Date } | null>(null)
  const [activeRange, setActiveRange] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const googleEvents = useMemo(() => {
    const nextDay = startOfLocalDay()
    nextDay.setDate(nextDay.getDate() + 1)
    const visibleStart = new Date(nextDay)
    visibleStart.setHours(0, 15, 0, 0)
    const visibleEnd = new Date(nextDay)
    visibleEnd.setHours(0, 45, 0, 0)
    const outsideStart = new Date(nextDay)
    outsideStart.setHours(2, 0, 0, 0)
    const outsideEnd = new Date(nextDay)
    outsideEnd.setHours(2, 30, 0, 0)
    return [
      timedGoogleEvent(
        'e2e-google-next-day-visible',
        'Next-day calendar event',
        visibleStart,
        visibleEnd,
      ),
      timedGoogleEvent(
        'e2e-google-next-day-outside',
        'Outside overflow calendar event',
        outsideStart,
        outsideEnd,
      ),
    ]
  }, [])

  const [occurrenceGroup] = projectGroupsForCurrentOccurrence(
    [group],
    new Date(),
  )

  function handleDatesSet(
    start: Date,
    end: Date,
    activeStart?: Date,
    activeEnd?: Date,
  ) {
    if (activeStart && activeEnd) {
      setActiveRange(`${activeStart.toISOString()}|${activeEnd.toISOString()}`)
    }
    const preferred = focusDay?.day ?? null
    const next = pickViewDate(start, end, new Date(), preferred)
    setViewDate((prev) =>
      prev.getTime() === next.getTime() ? prev : next,
    )
    if (preferred && !(preferred >= start && preferred < end)) {
      setFocusDay(null)
    }
  }

  const panelProps: BlockGroupPanelProps = {
    group: occurrenceGroup,
    collapsedLabel: 'Overnight plan',
    canDeleteGroup: false,
    canMoveGroupUp: false,
    canMoveGroupDown: false,
    pushedEvents,
    pushSnapshots: [],
    editingId,
    onEditingIdChange: setEditingId,
    onInsertTask: (task, index) =>
      setGroup((current) => {
        const at = Math.max(0, Math.min(index, current.tasks.length))
        const tasks = [...current.tasks]
        tasks.splice(at, 0, task)
        return { ...current, tasks }
      }),
    onUpdate: (task) =>
      setGroup((current) => ({
        ...current,
        tasks: current.tasks.map((item) => (item.id === task.id ? task : item)),
      })),
    onRemove: (id) =>
      setGroup((current) => ({
        ...current,
        tasks: current.tasks.filter((task) => task.id !== id),
      })),
    onReorder: (from, to) =>
      setGroup((current) => {
        const tasks = [...current.tasks]
        const [task] = tasks.splice(from, 1)
        if (!task) return current
        tasks.splice(to, 0, task)
        return { ...current, tasks }
      }),
    onAnchorChange: (anchor, options) => {
      setGroup((current) => ({ ...current, anchor }))
      if (!options?.followAnchorDay) return
      const day = startOfLocalDay(new Date(anchor.at))
      if (
        Number.isNaN(day.getTime()) ||
        localDateKey(day) === localDateKey(viewDate)
      ) {
        return
      }
      setFocusDay({ day })
      setViewDate(day)
    },
    onDeleteGroup: noop,
    onDuplicateGroup: noop,
    onArchiveGroup: noop,
    onMoveGroupUp: noop,
    onMoveGroupDown: noop,
    onSaveCheckpoint: noop,
    onRevertToCheckpoint: noop,
    onSetGroupEnabled: noop,
    onOpenCommit: noop,
    onDeleteFromCalendar: noop,
    onTaskEditPreview: noop,
    onRenameGroup: noop,
    onSetGroupColor: noop,
    blockLibrary: { updatedAt: '', categories: [] },
    onAddFromLibrary: noop,
    onAddToLibrary: noop,
    timeStepMinutes: 5,
    defaultBlockMinutes: 30,
  }

  return (
    <div className="e2e-harness e2e-harness-split">
      <output data-testid="active-range" style={{ display: 'none' }}>
        {activeRange}
      </output>
      <div className="e2e-harness-panel">
        <button
          type="button"
          onClick={() =>
            setGroup((current) => ({
              ...current,
              enabled: current.enabled === false,
            }))
          }
        >
          Toggle overnight plan enabled
        </button>
        {useFullSidebar ? (
          <TaskSidebar
            groups={[occurrenceGroup]}
            canDeleteGroup={false}
            writableCalendars={[OVERNIGHT_CALENDAR]}
            onInsertTask={(_groupId, task, index) =>
              panelProps.onInsertTask(task, index)
            }
            onAddBlocks={(_groupId, inputs, index) =>
              setGroup((current) => {
                const inserted = inputs.map((input) => createTask(input))
                const at = index ?? current.tasks.length
                return {
                  ...current,
                  tasks: [
                    ...current.tasks.slice(0, at),
                    ...inserted,
                    ...current.tasks.slice(at),
                  ],
                }
              })
            }
            onUpdate={(_groupId, task) => panelProps.onUpdate(task)}
            onRemove={(_groupId, id) => panelProps.onRemove(id)}
            onReorder={(_groupId, from, to) => panelProps.onReorder(from, to)}
            onAnchorChange={(_groupId, anchor, options) =>
              panelProps.onAnchorChange(anchor, options)
            }
            onDeleteGroup={noop}
            onDuplicateGroup={noop}
            onArchiveGroup={noop}
            onMoveGroup={noop}
            onSaveCheckpoint={noop}
            onRevertToCheckpoint={noop}
            onAddGroup={noop}
            onSetGroupEnabled={(_groupId, enabled) =>
              setGroup((current) => ({ ...current, enabled }))
            }
            onSetGroupName={(_groupId, name) =>
              setGroup((current) => ({ ...current, name }))
            }
            onSetGroupColor={(_groupId, color) =>
              setGroup((current) => ({ ...current, color }))
            }
            onCommit={async () => true}
            onDeleteFromCalendar={async () => {}}
            onTaskEditPreview={noop}
            editingId={editingId}
            onEditingIdChange={setEditingId}
            targetCalendarId={OVERNIGHT_CALENDAR.id}
            onTargetCalendarChange={noop}
            pushedEvents={pushedEvents}
            pushSnapshots={[]}
            blockLibrary={{ updatedAt: '', categories: [] }}
            onReplaceBlockLibrary={noop}
            planArchive={defaultPlanArchive()}
            onReplacePlanArchive={noop}
            onAddArchivedToHome={() => 'e2e-archived-plan'}
            savedCalendarUsers={[]}
            onReplaceSavedCalendarUsers={noop}
            settings={defaultUserSettings()}
            onReplaceSettings={noop}
            allCalendars={[OVERNIGHT_CALENDAR]}
            plan={{ groups: [group] }}
            onReplacePlan={noop}
            accountDeletion={{ phase: 'idle' }}
            accountDeletionLocked={false}
            onPreflightAccountDeletion={noop}
            onConfirmAccountDeletion={noop}
            onRetryAccountDeletion={noop}
          />
        ) : (
          <BlockGroupPanel {...panelProps} />
        )}
      </div>
      <main className="main-panel">
        <CalendarView
          googleEvents={googleEvents}
          calendars={[OVERNIGHT_CALENDAR]}
          visibleCalendarIds={new Set([OVERNIGHT_CALENDAR.id])}
          onToggleCalendar={noop}
          groups={[occurrenceGroup]}
          viewDate={viewDate}
          onDatesSet={handleDatesSet}
          onAnchorCommit={(groupId, anchor) =>
            setGroup((current) =>
              current.id === groupId ? { ...current, anchor } : current,
            )
          }
          onTaskClick={noop}
          focusDay={focusDay}
        />
      </main>
    </div>
  )
}


/**
 * Structural repro for the phone layout: real sidebar, split handle,
 * calendar pane, compact top run bar, and expanded top run sheet without
 * requiring Google/Firebase auth.
 */
const MOBILE_RUN_BLOCK_COLORS = ['#d97706', '#2563eb', '#be185d']

function MobileLayoutHarness({
  initiallyExecuting = true,
  autoSyncRunning = false,
  runningStartMinutesAgo = 25,
}: {
  initiallyExecuting?: boolean
  autoSyncRunning?: boolean
  runningStartMinutesAgo?: number
}) {
  const [groups, setGroups] = useState<BlockGroup[]>(() => {
    const running = prepareGroupForExecution(
      createBlockGroup({
        id: 'e2e-mobile-running',
        name: 'Morning launch',
        color: '#0f6e56',
        anchor: {
          kind: 'start',
          at: new Date(Date.now() - runningStartMinutesAgo * 60_000).toISOString(),
        },
        tasks: Array.from({ length: 14 }, (_, index) =>
          createTask({
            title: `Launch block ${index + 1}`,
            durationMinutes: 15,
            color: MOBILE_RUN_BLOCK_COLORS[index],
          }),
        ),
      }),
      new Date(),
    )
    const short = createBlockGroup({
      id: 'e2e-mobile-short',
      name: 'Short errand',
      color: '#7b5aa6',
      anchor: {
        kind: 'start',
        at: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
      },
      tasks: [
        createTask({ title: 'Pack bag', durationMinutes: 10 }),
        createTask({ title: 'Walk there', durationMinutes: 20 }),
        createTask({ title: 'Drop off', durationMinutes: 5 }),
      ],
    })
    const collapsed = createBlockGroup({
      id: 'e2e-mobile-collapsed',
      name: 'Collapsed evening',
      enabled: initiallyExecuting ? false : true,
      anchor: initiallyExecuting
        ? {
            kind: 'end',
            at: new Date(Date.now() + 8 * 60 * 60_000).toISOString(),
          }
        : {
            // In the centering scenario this bottom plan is immediately
            // startable, so its Start button can be exercised after scrolling.
            kind: 'start',
            at: new Date(Date.now() - 15 * 60_000).toISOString(),
          },
      tasks: [
        createTask({ title: 'Dinner', durationMinutes: 45 }),
        createTask({ title: 'Clean up', durationMinutes: 15 }),
      ],
    })
    return [running, short, collapsed]
  })
  const [viewDate, setViewDate] = useState(() => startOfLocalDay())
  const [focusDay, setFocusDay] = useState<{ day: Date } | null>(null)
  const [runSheetOpen, setRunSheetOpen] = useState(false)
  const [calendarOpen, setCalendarOpen] = useState(true)
  const [focusCalendarOpenButton, setFocusCalendarOpenButton] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const requestCalendarEntryAnimation = useMobileCalendarEntryAnimation({
    bodyRef,
    enabled: true,
    visible: calendarOpen,
  })
  const openCalendar = useCallback(() => {
    setFocusCalendarOpenButton(false)
    requestCalendarEntryAnimation()
    setCalendarOpen(true)
  }, [requestCalendarEntryAnimation])
  const collapseCalendar = useCallback(() => {
    setFocusCalendarOpenButton(true)
    setCalendarOpen(false)
  }, [])
  const { splitPercent, setSplitPercent, splitStyle } = useMobileSplit()
  const settings = useMemo(() => defaultUserSettings(), [])
  const [executingGroupId, setExecutingGroupId] = useState<string | null>(
    initiallyExecuting ? 'e2e-mobile-running' : null,
  )
  const executingGroup = executingGroupId
    ? groups.find((group) => group.id === executingGroupId)
    : undefined

  const occurrenceGroups = useMemo(
    () => projectGroupsForCurrentOccurrence(groups, new Date(), executingGroup?.id),
    [groups, executingGroup?.id],
  )
  const calendarAutoSyncs = useMemo(() => {
    if (!autoSyncRunning) return []
    const running = groups.find((group) => group.id === 'e2e-mobile-running')
    if (!running) return []
    return [
      {
        groupId: running.id,
        dayKey: stackDayKey(running.tasks, running.anchor),
        enabledAt: new Date().toISOString(),
      },
    ]
  }, [autoSyncRunning, groups])
  function updateGroup(groupId: string, update: (group: BlockGroup) => BlockGroup) {
    setGroups((current) =>
      current.map((group) => (group.id === groupId ? update(group) : group)),
    )
  }

  function handleDatesSet(
    start: Date,
    end: Date,
    activeStart?: Date,
    activeEnd?: Date,
  ) {
    void activeStart
    void activeEnd
    const preferred = focusDay?.day ?? null
    const next = pickViewDate(start, end, new Date(), preferred)
    setViewDate((prev) => (prev.getTime() === next.getTime() ? prev : next))
    if (preferred && !(preferred >= start && preferred < end)) {
      setFocusDay(null)
    }
  }

  const sidebarSettings = settings
  const emptyLibrary: BlockLibrary = { updatedAt: '', categories: [] }

  async function executePlan(groupId: string) {
    updateGroup(groupId, (group) => prepareGroupForExecution(group, new Date()))
    setExecutingGroupId(groupId)
  }

  return (
    <div className={['app', executingGroup ? 'app-executing' : ''].filter(Boolean).join(' ')}>
      <div
        className={[
          'app-body',
          executingGroup ? 'app-body-with-runbar' : '',
          calendarOpen ? '' : 'app-body-calclosed',
        ]
          .filter(Boolean)
          .join(' ')}
        ref={bodyRef}
        style={splitStyle}
      >
        <TaskSidebar
          groups={occurrenceGroups}
          canDeleteGroup={false}
          writableCalendars={[OVERNIGHT_CALENDAR]}
          onInsertTask={(groupId, task, index) =>
            updateGroup(groupId, (group) => {
              const at = Math.max(0, Math.min(index, group.tasks.length))
              const tasks = [...group.tasks]
              tasks.splice(at, 0, task)
              return { ...group, tasks }
            })
          }
          onAddBlocks={(groupId, inputs, index) =>
            updateGroup(groupId, (group) => {
              const inserted = inputs.map((input) => createTask(input))
              const at = index ?? group.tasks.length
              return {
                ...group,
                tasks: [
                  ...group.tasks.slice(0, at),
                  ...inserted,
                  ...group.tasks.slice(at),
                ],
              }
            })
          }
          onUpdate={(groupId, task) =>
            updateGroup(groupId, (group) => ({
              ...group,
              tasks: group.tasks.map((item) => (item.id === task.id ? task : item)),
            }))
          }
          onRemove={(groupId, id) =>
            updateGroup(groupId, (group) => ({
              ...group,
              tasks: group.tasks.filter((task) => task.id !== id),
            }))
          }
          onReorder={(groupId, from, to) =>
            updateGroup(groupId, (group) => {
              const tasks = [...group.tasks]
              const [task] = tasks.splice(from, 1)
              if (!task) return group
              tasks.splice(to, 0, task)
              return { ...group, tasks }
            })
          }
          onAnchorChange={(groupId, anchor) =>
            updateGroup(groupId, (group) => ({ ...group, anchor }))
          }
          onDeleteGroup={noop}
          onDuplicateGroup={noop}
          onArchiveGroup={noop}
          onMoveGroup={noop}
          onSaveCheckpoint={noop}
          onRevertToCheckpoint={noop}
          onGotDelayed={(groupId) =>
            updateGroup(groupId, (group) => applyGotDelayed(group, new Date(), group.id === executingGroup?.id))
          }
          onExecutePlan={executePlan}
          centerPlanOnExecute
          onEndExecution={() => setExecutingGroupId(null)}
          onIntendedEndChange={(groupId, intendedEndAt) =>
            updateGroup(groupId, (group) => ({ ...group, intendedEndAt }))
          }
          executingGroupId={executingGroup?.id ?? null}
          onAddGroup={noop}
          onSetGroupEnabled={(groupId, enabled) =>
            updateGroup(groupId, (group) => ({ ...group, enabled }))
          }
          onSetGroupName={(groupId, name) =>
            updateGroup(groupId, (group) => ({ ...group, name }))
          }
          onSetGroupColor={(groupId, color) =>
            updateGroup(groupId, (group) => ({ ...group, color }))
          }
          onCommit={async () => true}
          onDeleteFromCalendar={async () => {}}
          onTaskEditPreview={noop}
          editingId={null}
          onEditingIdChange={noop}
          targetCalendarId={OVERNIGHT_CALENDAR.id}
          onTargetCalendarChange={noop}
          pushedEvents={[]}
          pushSnapshots={[]}
          calendarAutoSyncs={calendarAutoSyncs}
          blockLibrary={emptyLibrary}
          onReplaceBlockLibrary={noop}
          planArchive={defaultPlanArchive()}
          onReplacePlanArchive={noop}
          onAddArchivedToHome={() => 'e2e-archived-plan'}
          savedCalendarUsers={[]}
          onReplaceSavedCalendarUsers={noop}
          settings={sidebarSettings}
          onReplaceSettings={noop}
          allCalendars={[OVERNIGHT_CALENDAR]}
          plan={{ groups }}
          onReplacePlan={(next) => setGroups(next.groups)}
          accountDeletion={{ phase: 'idle' }}
          accountDeletionLocked={false}
          onPreflightAccountDeletion={noop}
          onConfirmAccountDeletion={noop}
          onRetryAccountDeletion={noop}
        />

        {executingGroup && (
          <div className="mobile-run-top">
            <MobileRunBar
              group={executingGroup}
              onOpen={() => setRunSheetOpen(true)}
            />
          </div>
        )}

        {calendarOpen && (
          <MobileSplitHandle
            bodyRef={bodyRef}
            splitPercent={splitPercent}
            onSplitChange={setSplitPercent}
            onCollapse={collapseCalendar}
          />
        )}

        <main className="main-panel">
          <CalendarView
            googleEvents={[]}
            calendars={[OVERNIGHT_CALENDAR]}
            visibleCalendarIds={new Set([OVERNIGHT_CALENDAR.id])}
            onToggleCalendar={noop}
            groups={occurrenceGroups}
            viewDate={viewDate}
            onDatesSet={handleDatesSet}
            onAnchorCommit={(groupId, anchor) =>
              updateGroup(groupId, (group) => ({ ...group, anchor }))
            }
            onTaskClick={noop}
            focusDay={focusDay}
          />
        </main>
      </div>

      {!calendarOpen && (
        <MobileCalendarOpenButton
          onOpen={openCalendar}
          autoFocus={focusCalendarOpenButton}
        />
      )}

      {runSheetOpen && (
        <div
          className="run-dock-scrim"
          role="presentation"
          onMouseDown={() => setRunSheetOpen(false)}
        />
      )}
      {runSheetOpen && executingGroup && (
        <div className="mobile-run-sheet-dock">
          <RunTray
            group={executingGroup}
            expanded
            sheetContent={
              <RunSheetContent
                group={executingGroup}
                onClose={() => setRunSheetOpen(false)}
                onEnd={() => setRunSheetOpen(false)}
                onGotDelayed={() =>
                  updateGroup(executingGroup.id, (group) =>
                    applyGotDelayed(group, new Date(), true),
                  )
                }
                summary
              />
            }
            onOpen={noop}
          />
        </div>
      )}
    </div>
  )
}

function AppOpenNowHarness() {
  const appOpenRevision = useAppOpenRevision(true)
  const [viewDate, setViewDate] = useState(() => startOfLocalDay())

  function handleDatesSet(start: Date, end: Date) {
    const next = pickViewDate(start, end, new Date(), null)
    setViewDate((current) =>
      current.getTime() === next.getTime() ? current : next,
    )
  }

  return (
    <div
      className="e2e-harness"
      style={{
        width: '100%',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <output data-testid="app-open-revision" style={{ display: 'none' }}>
        {appOpenRevision}
      </output>
      <main className="main-panel" style={{ flex: 1 }}>
        <CalendarView
          googleEvents={[]}
          calendars={[OVERNIGHT_CALENDAR]}
          visibleCalendarIds={new Set([OVERNIGHT_CALENDAR.id])}
          onToggleCalendar={noop}
          groups={[]}
          viewDate={viewDate}
          onDatesSet={handleDatesSet}
          onAnchorCommit={noop}
          onTaskClick={noop}
          scrollToNowRevision={appOpenRevision}
        />
      </main>
    </div>
  )
}

function DesktopRunLayoutHarness() {
  const [groups] = useState<BlockGroup[]>(() => {
    const before = Array.from({ length: 2 }, (_, index) =>
      createBlockGroup({
        id: `e2e-desktop-before-${index + 1}`,
        name: `Earlier plan ${index + 1}`,
        tasks: [
          createTask({ title: 'Setup', durationMinutes: 15 }),
          createTask({ title: 'Review', durationMinutes: 15 }),
        ],
      }),
    )
    const running = prepareGroupForExecution(
      createBlockGroup({
        id: 'e2e-desktop-running',
        name: 'Desktop running plan',
        color: '#0f6e56',
        anchor: {
          kind: 'start',
          at: new Date(Date.now() - 20 * 60_000).toISOString(),
        },
        tasks: Array.from({ length: 18 }, (_, index) =>
          createTask({
            title: `Desktop block ${index + 1}`,
            durationMinutes: 20,
          }),
        ),
      }),
      new Date(),
    )
    const after = createBlockGroup({
      id: 'e2e-desktop-after',
      name: 'Later plan',
      tasks: [createTask({ title: 'Wrap up', durationMinutes: 20 })],
    })
    return [...before, running, after]
  })
  const executingGroup = groups.find(
    (group) => group.id === 'e2e-desktop-running',
  )!
  const occurrenceGroups = useMemo(
    () => projectGroupsForCurrentOccurrence(groups, new Date(), executingGroup.id),
    [groups, executingGroup.id],
  )
  const runTrayDockRef = useRunDockMetrics()

  const settings = useMemo(() => defaultUserSettings(), [])
  const emptyLibrary: BlockLibrary = { updatedAt: '', categories: [] }

  return (
    <div className="app app-executing">
      <div className="app-body">
        <TaskSidebar
          groups={occurrenceGroups}
          canDeleteGroup={false}
          writableCalendars={[OVERNIGHT_CALENDAR]}
          onInsertTask={noop}
          onAddBlocks={noop}
          onUpdate={noop}
          onRemove={noop}
          onReorder={noop}
          onAnchorChange={noop}
          onDeleteGroup={noop}
          onDuplicateGroup={noop}
          onArchiveGroup={noop}
          onMoveGroup={noop}
          onSaveCheckpoint={noop}
          onRevertToCheckpoint={noop}
          executingGroupId={executingGroup.id}
          revealExecutingPlanRevision={1}
          onAddGroup={noop}
          onSetGroupEnabled={noop}
          onSetGroupName={noop}
          onSetGroupColor={noop}
          onCommit={async () => true}
          onDeleteFromCalendar={async () => {}}
          onTaskEditPreview={noop}
          editingId={null}
          onEditingIdChange={noop}
          targetCalendarId={OVERNIGHT_CALENDAR.id}
          onTargetCalendarChange={noop}
          pushedEvents={[]}
          pushSnapshots={[]}
          calendarAutoSyncs={[]}
          blockLibrary={emptyLibrary}
          onReplaceBlockLibrary={noop}
          planArchive={defaultPlanArchive()}
          onReplacePlanArchive={noop}
          onAddArchivedToHome={() => 'e2e-archived-plan'}
          savedCalendarUsers={[]}
          onReplaceSavedCalendarUsers={noop}
          settings={settings}
          allCalendars={[OVERNIGHT_CALENDAR]}
          plan={{ groups }}
          accountDeletion={{ phase: 'idle' }}
          accountDeletionLocked={false}
          onPreflightAccountDeletion={noop}
          onConfirmAccountDeletion={noop}
          onRetryAccountDeletion={noop}
        />
        <div className="sidebar-resize" aria-hidden="true">
          <div className="sidebar-resize-grip" />
        </div>
        <main className="main-panel" />
      </div>
      <div className="run-tray-dock" ref={runTrayDockRef}>
        <RunTray group={executingGroup} onOpen={noop} />
      </div>
    </div>
  )
}

const WEB_ALARM_E2E_STORAGE_KEY = 'time-block:e2e-web-alarm-run:v1'

type WebAlarmE2EStoredRun = {
  group: BlockGroup
  owner: ExecutionOwner
}

const WEB_ALARM_E2E_RUN_ID = 'e2e-web-alarm-run'

function makeWebAlarmE2EGroup(anchorAt: string): BlockGroup {
  return createBlockGroup({
    id: 'e2e-web-alarm-group',
    name: 'Web alarm plan',
    anchor: { kind: 'start', at: anchorAt },
    tasks: [
      createTask({
        id: 'e2e-web-alarm-task',
        title: 'Deep work',
        durationMinutes: 2,
        alarms: [
          {
            id: 'e2e-web-alarm',
            pin: 'middle',
            offsetMinutes: 0,
            soundId: 'chime',
          },
        ],
      }),
    ],
  })
}

function loadWebAlarmE2EStoredRun(): WebAlarmE2EStoredRun | null {
  try {
    const raw = localStorage.getItem(WEB_ALARM_E2E_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as WebAlarmE2EStoredRun
    if (!parsed.group?.id || !parsed.owner?.deviceId) return null
    return parsed
  } catch {
    return null
  }
}

/** Browser-path harness using the real web scheduler, ownership store,
 * leadership, foreground presentation hook, and ForegroundAlarmAlert. */
function WebRunAlarmsHarness() {
  const [stored, setStored] = useState<WebAlarmE2EStoredRun | null>(() =>
    loadWebAlarmE2EStoredRun(),
  )

  function saveStored(next: WebAlarmE2EStoredRun | null) {
    if (next) {
      localStorage.setItem(WEB_ALARM_E2E_STORAGE_KEY, JSON.stringify(next))
    } else {
      localStorage.removeItem(WEB_ALARM_E2E_STORAGE_KEY)
    }
    setStored(next)
  }

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== WEB_ALARM_E2E_STORAGE_KEY) return
      setStored(loadWebAlarmE2EStoredRun())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const storedRef = useRef(stored)
  storedRef.current = stored
  const patchOwner = useCallback(
    (patch: (owner: ExecutionOwner) => ExecutionOwner) => {
      const current = storedRef.current
      if (!current) return
      saveStored({ ...current, owner: patch(current.owner) })
    },
    [],
  )

  const handleDeliveryChange = useCallback(
    (
      deviceId: string,
      alarmDelivery: NonNullable<ExecutionOwner['alarmDelivery']>,
    ) =>
      patchOwner((owner) =>
        owner.deviceId === deviceId
          ? {
              ...owner,
              alarmDelivery,
              deliveryUpdatedAt: new Date().toISOString(),
            }
          : owner,
      ),
    [patchOwner],
  )
  const handleRunControlsChange = useCallback(
    (deviceId: string, disabledAlarmKeys: string[], muteAllForRun: boolean) =>
      patchOwner((owner) => {
        if (owner.deviceId !== deviceId) return owner
        const next: ExecutionOwner = { ...owner }
        if (disabledAlarmKeys.length) next.disabledAlarmKeys = [...disabledAlarmKeys]
        else delete next.disabledAlarmKeys
        if (muteAllForRun) next.muteAllForRun = true
        else delete next.muteAllForRun
        return next
      }),
    [patchOwner],
  )

  const runTarget = stored
    ? {
        runId: WEB_ALARM_E2E_RUN_ID,
        groupId: stored.group.id,
        ownerDeviceId: stored.owner.deviceId,
        startedAt: stored.owner.startedAt,
      }
    : null
  const runAlarms = useRunAlarms({
    runs:
      stored && runTarget
        ? [{ target: runTarget, owner: stored.owner, group: stored.group }]
        : [],
    signedIn: true,
    syncLoading: false,
    ownershipReady: true,
    defaultSoundId: 'chime',
    autoEndAfterMs: 2 * 60 * 60 * 1000,
    onDeliveryChange: (_target, deviceId, delivery) =>
      handleDeliveryChange(deviceId, delivery),
    onRunControlsChange: (_target, deviceId, disabledAlarmKeys, muteAllForRun) =>
      handleRunControlsChange(deviceId, disabledAlarmKeys, muteAllForRun),
  })
  const { foregroundAlarm, dismissForegroundAlarm } = useForegroundRunAlarm({
    runAlarms,
    runStartedAt: stored?.owner.startedAt,
    resetKey: `${stored?.group.id ?? 'inactive'}:${stored?.owner.startedAt ?? ''}`,
  })

  function startRun() {
    const now = new Date()
    // Midpoint of the two-minute block is initially ten minutes out, so the
    // test controls when it becomes due instead of waiting for it.
    const group = makeWebAlarmE2EGroup(
      new Date(now.getTime() + 9 * 60_000).toISOString(),
    )
    const identity = getLocalDeviceIdentity()
    const owner: ExecutionOwner = {
      deviceId: identity.deviceId,
      platform: identity.platform,
      label: identity.label,
      startedAt: now.toISOString(),
      alarmDelivery: 'unknown',
    }
    const next = { group, owner }
    saveStored(next)
    runAlarms.armRun(
      {
        runId: WEB_ALARM_E2E_RUN_ID,
        groupId: group.id,
        ownerDeviceId: owner.deviceId,
        startedAt: owner.startedAt,
      },
      owner,
      group,
    )
  }

  function makeAlarmDueSoon() {
    if (!stored) return
    const task = stored.group.tasks[0]!
    // The sole rule is pinned to the block midpoint; choose one shared
    // absolute anchor so every open tab resolves the identical occurrence.
    const midpointMs = task.durationMinutes * 30_000
    const dueAt = Date.now() + 700
    const nextGroup: BlockGroup = {
      ...stored.group,
      anchor: {
        ...stored.group.anchor,
        at: new Date(dueAt - midpointMs).toISOString(),
      },
    }
    saveStored({ ...stored, group: nextGroup })
  }

  function delayForegroundAlarm(fireAt: number) {
    if (!stored) return
    const targetId = selectDelay5TargetId(
      stored.group,
      new Date(),
      undefined,
      new Date(fireAt),
    )
    const task = stored.group.tasks.find((candidate) => candidate.id === targetId)
    if (!task) return
    const nextGroup: BlockGroup = {
      ...stored.group,
      tasks: stored.group.tasks.map((candidate) =>
        candidate.id === task.id
          ? { ...candidate, durationMinutes: candidate.durationMinutes + 5 }
          : candidate,
      ),
    }
    saveStored({ ...stored, group: nextGroup })
  }

  return (
    <div className="e2e-harness">
      <div className="e2e-harness-toolbar">
        <button type="button" onClick={startRun}>
          Start web alarm run
        </button>
        <button type="button" disabled={!stored} onClick={makeAlarmDueSoon}>
          Make alarm due soon
        </button>
        <button
          type="button"
          disabled={!stored}
          onClick={() => {
            runAlarms.cancelNow()
            saveStored(null)
          }}
        >
          End web alarm run
        </button>
      </div>
      <div data-testid="web-alarm-owner">{String(runAlarms.isOwner)}</div>
      <div data-testid="web-alarm-leader">{String(runAlarms.isDeliveryLeader)}</div>
      <div data-testid="web-alarm-upcoming-count">
        {runAlarms.enabledUpcomingAlarms.length}
      </div>
      <div data-testid="web-alarm-delivery">{runAlarms.delivery}</div>
      <div data-testid="web-alarm-started-at">{stored?.owner.startedAt ?? ''}</div>
      <div data-testid="web-alarm-block-duration">
        {stored?.group.tasks[0]?.durationMinutes ?? 0}
      </div>
      {foregroundAlarm && (
        <ForegroundAlarmAlert
          occurrence={foregroundAlarm}
          onStop={() => {
            stopForegroundSystemAlarm(foregroundAlarm.alarm.key)
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
          }}
          onDelay5={() => {
            stopForegroundSystemAlarm(foregroundAlarm.alarm.key)
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
            delayForegroundAlarm(foregroundAlarm.alarm.fireAt)
          }}
        />
      )}
    </div>
  )
}

export function E2eHarness() {
  const scenario = new URLSearchParams(window.location.search).get('e2e')
  if (scenario === 'web-run-alarms') {
    return <WebRunAlarmsHarness />
  }
  if (scenario === 'overnight-run') {
    return <OvernightRunHarness />
  }
  if (scenario === 'run-tray-progress') {
    return <RunTrayProgressHarness />
  }
  if (scenario === 'desktop-run-layout') {
    return <DesktopRunLayoutHarness />
  }
  if (scenario === 'mobile-layout') {
    return <MobileLayoutHarness />
  }
  if (scenario === 'mobile-layout-deep-run') {
    return <MobileLayoutHarness runningStartMinutesAgo={80} />
  }
  if (scenario === 'mobile-layout-autosync') {
    return <MobileLayoutHarness autoSyncRunning />
  }
  if (scenario === 'mobile-centering') {
    return <MobileLayoutHarness initiallyExecuting={false} />
  }
  if (scenario === 'app-open-now') {
    return <AppOpenNowHarness />
  }
  if (scenario === 'toggle-day') {
    return <ToggleDayHarness />
  }
  if (scenario === 'toggle-day-sidebar') {
    return <ToggleDayHarness useFullSidebar />
  }
  if (scenario === 'settings') {
    return <SettingsHarness />
  }
  if (scenario === 'help-tour') {
    return <HelpTourHarness />
  }
  return <PanelHarness />
}

function HelpTourHarness() {
  const [open, setOpen] = useState(true)
  return open ? <HowItWorksModal onClose={() => setOpen(false)} /> : null
}

function RunTrayProgressHarness() {
  const [group, setGroup] = useState(() => {
    const start = new Date(Date.now() - 10 * 60_000)
    return createBlockGroup({
      id: 'e2e-running-plan',
      name: 'Morning reset',
      anchor: { kind: 'start', at: start.toISOString() },
      tasks: [
        createTask({
          id: 'focus',
          title: 'Focus block',
          durationMinutes: 60,
        }),
        createTask({
          id: 'next',
          title: 'Next block',
          durationMinutes: 20,
        }),
        createTask({
          id: 'later',
          title: 'Later block',
          durationMinutes: 20,
        }),
      ],
    })
  })

  return (
    <div className="e2e-harness">
      <button
        type="button"
        onClick={() =>
          setGroup((current) => ({
            ...current,
            tasks: current.tasks.map((task) =>
              task.id === 'focus'
                ? { ...task, durationMinutes: task.durationMinutes + 30 }
                : task,
            ),
          }))
        }
      >
        Extend focus block
      </button>
      <RunTray
        group={group}
        onOpen={noop}
      />
    </div>
  )
}

/** Settings dialog seeded with custom sounds so the alarms list can be exercised. */
function SettingsHarness() {
  const [settings, setSettings] = useState<UserSettings>(() => ({
    ...defaultUserSettings(),
    defaultAlarmSoundId: 'custom-bark',
    alarmSoundOrder: ['custom-bark', 'chime', 'custom-chirp'],
  }))
  const [accountDeletion, setAccountDeletion] =
    useState<AccountDeletionUiState>({ phase: 'idle' })
  useEffect(() => {
    setCustomSoundRegistry({
      'custom-bark': {
        label: 'Dog bark',
        durationSeconds: 4.2,
        sizeBytes: 370_000,
        storagePath: 'users/e2e/sounds/custom-bark.wav',
        downloadUrl: 'sounds/timeblock-chime.mp3',
        createdAt: '2026-12-09T00:00:00.000Z',
      },
      'custom-chirp': {
        label: 'Morning chirp',
        durationSeconds: 12.5,
        sizeBytes: 1_100_000,
        storagePath: 'users/e2e/sounds/custom-chirp.wav',
        downloadUrl: 'sounds/timeblock-temple.mp3',
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    })
    setAlarmSoundOrder(settings.alarmSoundOrder)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <SettingsModal
      settings={settings}
      onChangeSettings={(next) => {
        setSettings(next)
        setAlarmSoundOrder(next.alarmSoundOrder)
      }}
      targetCalendarId=""
      onTargetCalendarChange={noop}
      calendars={[]}
      writableCalendars={[]}
      savedUsers={[]}
      onChangeSavedUsers={noop}
      blockLibrary={makeLibrary()}
      onReplaceBlockLibrary={noop}
      plan={{ groups: [] }}
      onReplacePlan={noop}
      planArchive={defaultPlanArchive()}
      onReplacePlanArchive={noop}
      accountDeletion={accountDeletion}
      accountDeletionLocked={false}
      onPreflightAccountDeletion={() => setAccountDeletion({ phase: 'ready' })}
      onConfirmAccountDeletion={noop}
      onRetryAccountDeletion={noop}
      onClose={noop}
    />
  )
}

function PanelHarness() {
  const scenario = new URLSearchParams(window.location.search).get('e2e')
  const menuClickThrough = scenario === 'menu-click-through'
  const swipeArchive = scenario === 'swipe-archive'
  const swipeArchiveDelete = scenario === 'swipe-archive-delete'
  const runningBlockListNextDay = scenario === 'running-block-list-next-day'
  const runningBlockList =
    scenario === 'running-block-list' || runningBlockListNextDay
  const runningBlockAnchorAt = new Date(Date.now() - 7 * 60_000)
  const [group, setGroup] = useState<BlockGroup>(() =>
    createBlockGroup({
      id: 'e2e-group',
      name: 'E2E plan',
      ...(swipeArchive ? { enabled: false } : {}),
      ...(runningBlockList
        ? {
            anchor: {
              kind: 'start' as const,
              at: runningBlockAnchorAt.toISOString(),
            },
          }
        : {}),
      tasks: makeTasks().map((task, index) =>
        menuClickThrough
          ? { ...task, title: `Task ${index + 1} with a much longer title` }
          : task,
      ),
    }),
  )
  const [library, setLibrary] = useState(makeLibrary)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [addToLibraryTask, setAddToLibraryTask] = useState<Task | null>(null)
  const [running, setRunning] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [moveDownCount, setMoveDownCount] = useState(0)
  const [archiveCount, setArchiveCount] = useState(0)
  const [planArchive, setPlanArchive] = useState(() =>
    addArchivedPlan(
      addArchivedPlan(defaultPlanArchive(), {
        id: 'e2e-archived-plan',
        name: 'Archived E2E plan',
        tasks: [
          { title: 'Archived task 1', durationMinutes: 30 },
          { title: 'Archived task 2', durationMinutes: 15 },
        ],
        anchor: { kind: 'start', at: new Date().toISOString() },
        archivedAt: new Date().toISOString(),
      }),
      {
        id: 'e2e-archived-plan-after',
        name: 'Archived following plan',
        tasks: [{ title: 'Following task', durationMinutes: 20 }],
        anchor: { kind: 'start', at: new Date().toISOString() },
        archivedAt: new Date().toISOString(),
      },
    ),
  )

  function changePlanArchive(update: PlanArchiveUpdate) {
    setPlanArchive((current) =>
      typeof update === 'function' ? update(current) : update,
    )
  }

  function toggleRunning() {
    const next = !running
    setRunning(next)
    setGroup((current) => {
      if (next) {
        const prepared = prepareGroupForExecution(current, new Date())
        if (!runningBlockListNextDay) return prepared
        const nextDayGoal = new Date(prepared.anchor.at)
        nextDayGoal.setDate(nextDayGoal.getDate() + 1)
        return { ...prepared, intendedEndAt: nextDayGoal.toISOString() }
      }
      const { intendedEndAt: _intendedEndAt, ...rest } = current
      return rest
    })
  }

  const panelProps: BlockGroupPanelProps = {
    group,
    collapsedLabel: 'E2E plan',
    canDeleteGroup: swipeArchive,
    canMoveGroupUp: false,
    canMoveGroupDown: menuClickThrough,
    isExecutingPlan: running,
    onEndExecution: () => setRunning(false),
    onGotDelayed: () =>
      setGroup((current) => applyGotDelayed(current, new Date(), true)),
    onIntendedEndChange: (intendedEndAt) =>
      setGroup((current) => ({ ...current, intendedEndAt })),
    pushedEvents: [],
    pushSnapshots: [],
    editingId,
    onEditingIdChange: setEditingId,
    onInsertTask: (task, index) =>
      setGroup((current) => {
        const at = Math.max(0, Math.min(index, current.tasks.length))
        const tasks = [...current.tasks]
        tasks.splice(at, 0, task)
        return { ...current, tasks }
      }),
    onUpdate: (task) =>
      setGroup((current) => ({
        ...current,
        tasks: current.tasks.map((item) => (item.id === task.id ? task : item)),
      })),
    onRemove: (id) =>
      setGroup((current) => ({ ...current, tasks: current.tasks.filter((task) => task.id !== id) })),
    onReorder: (from, to) =>
      setGroup((current) => {
        const tasks = [...current.tasks]
        const [task] = tasks.splice(from, 1)
        if (!task) return current
        tasks.splice(to, 0, task)
        return { ...current, tasks }
      }),
    onAnchorChange: noop,
    onDeleteGroup: noop,
    onDuplicateGroup: noop,
    onArchiveGroup: swipeArchive
      ? () => setArchiveCount((count) => count + 1)
      : noop,
    onMoveGroupUp: noop,
    onMoveGroupDown: () => setMoveDownCount((n) => n + 1),
    onSaveCheckpoint: noop,
    onRevertToCheckpoint: noop,
    onSetGroupEnabled: (enabled) =>
      setGroup((current) => ({ ...current, enabled })),
    onOpenCommit: noop,
    onDeleteFromCalendar: noop,
    onTaskEditPreview: noop,
    onRenameGroup: noop,
    onSetGroupColor: noop,
    blockLibrary: library,
    onAddFromLibrary: (inputs, index) => {
      setGroup((current) => {
        const inserted = inputs.map((input) => createTask(input))
        const at = index ?? current.tasks.length
        return { ...current, tasks: [...current.tasks.slice(0, at), ...inserted, ...current.tasks.slice(at)] }
      })
    },
    onAddToLibrary: (task) => setAddToLibraryTask(task),
    timeStepMinutes: 5,
    defaultBlockMinutes: 30,
  }

  return (
    <div className="e2e-harness">
      <div className="e2e-harness-toolbar">
        <button type="button" onClick={() => setLibraryOpen(true)}>
          Open block library
        </button>
        <button
          type="button"
          onClick={toggleRunning}
        >
          {running ? 'End run' : 'Start run'}
        </button>
        {runningBlockList && (
          <>
            <button
              type="button"
              onClick={() =>
                setGroup((current) => ({
                  ...current,
                  tasks: current.tasks.map((task, index) =>
                    index === 0
                      ? { ...task, durationMinutes: task.durationMinutes + 30 }
                      : task,
                  ),
                }))
              }
            >
              Extend first block
            </button>
            <button
              type="button"
              onClick={() =>
                setGroup((current) =>
                  current.intendedEndAt
                    ? {
                        ...current,
                        intendedEndAt: new Date(
                          new Date(current.intendedEndAt).getTime() + 5 * 60_000,
                        ).toISOString(),
                      }
                    : current,
                )
              }
            >
              Move Goal five minutes later
            </button>
          </>
        )}
      </div>
      <div className="e2e-harness-panel">
        {archiveCount === 0 && !swipeArchiveDelete && (
          <BlockGroupPanel {...panelProps} />
        )}
      </div>
      {swipeArchiveDelete && (
        <ArchivedPlansModal
          archive={planArchive}
          onChange={changePlanArchive}
          onAddToHome={noop}
          onClose={noop}
        />
      )}
      <div data-testid="move-down-count">{moveDownCount}</div>
      <div data-testid="archive-count">{archiveCount}</div>
      <div data-testid="archived-count">
        {planArchive.folders.flatMap((folder) => folder.plans).length}
      </div>
      {libraryOpen && (
        <BlockLibraryModal
          library={library}
          onChange={setLibrary}
          onClose={() => setLibraryOpen(false)}
          defaultAlarmSoundId="chime"
        />
      )}
      {addToLibraryTask && (
        <AddToLibraryModal
          task={addToLibraryTask}
          library={library}
          onChange={setLibrary}
          onClose={() => setAddToLibraryTask(null)}
        />
      )}
    </div>
  )
}
