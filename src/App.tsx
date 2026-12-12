import { useLayoutEffect, useMemo, useRef, useState, useCallback, useEffect, useSyncExternalStore } from 'react'
import { AuthButton } from './components/AuthButton'
import { AuthSessionDiagnostics } from './components/AuthSessionDiagnostics'
import { CalendarView } from './components/CalendarView'
import { ChangelogModal } from './components/ChangelogModal'
import { ExecutionModal } from './components/ExecutionModal'
import { ForegroundAlarmAlert } from './components/ForegroundAlarmAlert'
import { LandingPage } from './components/LandingPage'
import { MobileSplitHandle } from './components/MobileSplitHandle'
import { NoticeToast } from './components/NoticeToast'
import { SidebarResizeHandle } from './components/SidebarResizeHandle'
import { SettingsMenu } from './components/SettingsMenu'
import { TaskSidebar } from './components/TaskSidebar'
import { useCalendarEvents } from './hooks/useCalendarEvents'
import { useGoogleSession } from './hooks/useGoogleSession'
import { useMobileSplit } from './hooks/useMobileSplit'
import { useNativeBridge } from './hooks/useNativeBridge'
import { useNotice } from './hooks/useNotice'
import { usePlan } from './hooks/usePlan'
import { useSidebarWidth } from './hooks/useSidebarWidth'
import { useUserData } from './hooks/useUserData'
import { useRunAlarms } from './hooks/useRunAlarms'
import { calendarNamesForPushedGroupDay, deleteGroupFromCalendar, syncGroupToCalendars, type SyncProgress } from './lib/calendarApi'
import {
  getDeviceIdentity,
  getLocalDeviceIdentity,
  type DeviceIdentity,
} from './lib/deviceIdentity'
import {
  DELAY5_GRACE_MS,
  RECENTLY_DUE_ALARM_GRACE_MS,
  selectDelay5TargetId,
} from './lib/iosAlarms'
import { logDiagnostic } from './lib/appDiagnostics'
import {
  foregroundAlarmOccurrenceKey,
  formatAlarmTimeList,
  resolveBlockAlarms,
} from './lib/blockAlarms'
import {
  isPendingActionStale,
  TimeBlockBridge,
} from './lib/nativeBridge'
import { isFirebaseConfigured } from './lib/firebase'
import { formatError } from './lib/errors'
import { undoNoticeOptions, UNDO_MS_LONG } from './lib/notice'
import {
  closeChangelog,
  isChangelogOpen,
  isChangelogUnread,
  openChangelog,
  subscribeChangelog,
} from './lib/changelog'
import { ensureWriteScope } from './lib/google'
import { isIOS } from './lib/platform'
import { hasPushedGroupOnDay } from './lib/pushedEvents'
import {
  applyFontScale,
  applyThemePreference,
  getThemePreference,
  subscribeTheme,
} from './lib/theme'
import {
  addArchivedPlan,
  archivedPlanFromGroup,
  removeArchivedPlan,
  type ArchivedPlan,
} from './lib/planArchive'
import {
  defaultAnchorFromSettings,
  defaultUserSettings,
  executionAutoEndAfterMs,
  hiddenCalendarIdSet,
  type UserSettings,
} from './lib/userSettings'
import {
  anchorOnDay,
  applyTaskEditPreview,
  endRunAlarmNotice,
  executionAutoEndAt,
  executionOwnerAllowsAutoEnd,
  isGroupEnabled,
  isTaskDelay,
  localDateKey,
  pickViewDate,
  prepareGroupForExecution,
  shiftAnchor,
  stackDayKey,
  shouldAutoEndExecution,
  startOfLocalDay,
  type CalendarGuest,
  type StackAnchor,
  type Task,
  type TaskEditPreview,
} from './lib/tasks'

const LAST_SEEN_BUILD_TIME_KEY = 'time-block:last-seen-build-time'

export default function App() {
  const { notice, show, clear } = useNotice()
  const session = useGoogleSession()
  const settingsRef = useRef<UserSettings>(defaultUserSettings())
  const plan = usePlan({
    getDefaultAnchor: () => defaultAnchorFromSettings(settingsRef.current),
  })
  const userData = useUserData({
    signedIn: session.signedIn,
    plan: plan.plan,
    onRemotePlan: plan.replacePlan,
  })
  settingsRef.current = userData.settings
  const { clearExecution } = userData

  const hiddenIds = useMemo(
    () => hiddenCalendarIdSet(userData.settings),
    [userData.settings],
  )
  const calendars = useCalendarEvents({
    // Offline sessions stay signed in for the cached plan but can't call gapi.
    signedIn: session.signedIn && !session.offline,
    onError: (message) => session.setError(message),
    hiddenIds,
    storedVisibleIds: userData.settings.visibleCalendarIds,
    settingsReady: session.signedIn && !userData.loading,
    onStoredVisibleIdsChange: (ids) => {
      userData.patchSettings({ visibleCalendarIds: ids })
    },
  })

  const listedCalendars = useMemo(
    () => calendars.calendars.filter((c) => !hiddenIds.has(c.id)),
    [calendars.calendars, hiddenIds],
  )
  const listedWritableCalendars = useMemo(
    () => calendars.writableCalendars.filter((c) => !hiddenIds.has(c.id)),
    [calendars.writableCalendars, hiddenIds],
  )

  // Root font-size drives every rem in the app; 1 restores the UA default.
  // applyFontScale also caches the value per-device for the pre-paint seed.
  useEffect(() => {
    applyFontScale(userData.settings.fontScale)
  }, [userData.settings.fontScale])

  // Appearance is a per-device pref; `system` follows the OS and re-applies
  // when it flips.
  const theme = useSyncExternalStore(subscribeTheme, getThemePreference)
  const changelogOpen = useSyncExternalStore(subscribeChangelog, isChangelogOpen)
  const changelogUnread = isChangelogUnread(userData.changelogSeen)
  // Opening What's new — from the menu or the App-updated toast — stamps
  // the synced seen-fingerprint so the menu dot clears on every device.
  const { markChangelogSeen } = userData
  useEffect(() => {
    if (changelogOpen) markChangelogSeen()
  }, [changelogOpen, markChangelogSeen])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => applyThemePreference(theme)
    apply()
    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null)
  const focusTaskTimeoutRef = useRef<number | null>(null)
  const [commitBusy, setCommitBusy] = useState(false)
  const [commitProgress, setCommitProgress] = useState<SyncProgress | null>(null)
  const [viewDate, setViewDate] = useState(() => startOfLocalDay())
  /** Day the calendar was asked to show; biases viewDate while in range. */
  const [focusDay, setFocusDay] = useState<{ day: Date } | null>(null)
  const [executionModalOpen, setExecutionModalOpen] = useState(false)
  const [stackDragPreview, setStackDragPreview] = useState<{
    groupId: string
    deltaMs: number
  } | null>(null)
  const [taskEditPreview, setTaskEditPreview] = useState<TaskEditPreview | null>(
    null,
  )
  const appBodyRef = useRef<HTMLDivElement>(null)
  const { setSplitPercent, splitStyle } = useMobileSplit()
  const { setSidebarWidth, sidebarStyle } = useSidebarWidth()
  const bodyStyle = { ...splitStyle, ...sidebarStyle }

  const busy = session.busy || calendars.busy || commitBusy

  /** Anchors remapped onto the calendar's visible day (no drag preview). */
  const viewDayGroups = useMemo(
    () =>
      plan.plan.groups.map((group) => ({
        ...group,
        anchor: anchorOnDay(group.anchor, viewDate),
      })),
    [plan.plan.groups, viewDate],
  )

  /** Sidebar + task-edit preview (includes live stack drag). */
  const previewGroups = useMemo(() => {
    let groups = viewDayGroups
    if (stackDragPreview) {
      groups = groups.map((group) =>
        stackDragPreview.groupId === group.id
          ? {
              ...group,
              anchor: shiftAnchor(group.anchor, stackDragPreview.deltaMs),
            }
          : group,
      )
    }
    return applyTaskEditPreview(groups, taskEditPreview)
  }, [viewDayGroups, stackDragPreview, taskEditPreview])

  /** Calendar omits stack-drag anchor shift — siblings move via DOM transform. */
  const calendarGroups = useMemo(
    () => applyTaskEditPreview(viewDayGroups, taskEditPreview),
    [viewDayGroups, taskEditPreview],
  )

  const executingGroupId = userData.executingGroupId
  const executingGroup = useMemo(
    () =>
      executingGroupId
        ? plan.plan.groups.find((g) => g.id === executingGroupId)
        : undefined,
    [plan.plan.groups, executingGroupId],
  )
  const executingPreviewGroup = useMemo(() => {
    if (!executingGroup) return undefined
    return applyTaskEditPreview([executingGroup], taskEditPreview)[0]
  }, [executingGroup, taskEditPreview])
  const executingCalendarGroups = useMemo(
    () => (executingPreviewGroup ? [executingPreviewGroup] : []),
    [executingPreviewGroup],
  )

  const runAlarms = useRunAlarms({
    group: executingGroup,
    executingGroupId,
    executionOwner: userData.executionOwner,
    signedIn: session.signedIn,
    syncLoading: userData.loading,
    ownershipReady:
      session.ready &&
      (!session.signedIn ||
        (!userData.loading && userData.status === 'synced')),
    defaultSoundId: userData.settings.defaultAlarmSoundId,
    onDeliveryChange: userData.setExecutionAlarmDelivery,
    onOwnershipRestore: userData.setExecution,
    onRunControlsChange: userData.setExecutionRunControls,
  })
  const executionLiveActivityEnabled =
    userData.settings.executionLiveActivityEnabled
  const liveActivityAlarms = useMemo(
    () =>
      runAlarms.isOwner
        ? runAlarms.enabledAllAlarms.map((alarm) => ({
            key: alarm.key,
            fireAt: new Date(alarm.fireAt).toISOString(),
            blockTitle: alarm.taskTitle,
          }))
        : [],
    [runAlarms.isOwner, runAlarms.enabledAllAlarms],
  )
  const calendarExecutionAlarmState = useMemo(
    () =>
      executingGroupId
        ? {
            groupId: executingGroupId,
            disabledAlarmKeys: runAlarms.disabledAlarmKeys,
          }
        : undefined,
    [executingGroupId, runAlarms.disabledAlarmKeys],
  )

  // AlarmKit does not present its system alert while the host app is
  // foreground. Detect the fire-time crossing in the owner scheduler's clock
  // and cover that case with an app-owned alert; background/locked delivery
  // remains AlarmKit's job.
  const [activeForegroundAlarmKeys, setActiveForegroundAlarmKeys] = useState<string[]>([])
  const [dismissedForegroundAlarmKeys, setDismissedForegroundAlarmKeys] = useState<string[]>([])
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === 'visible' ? Date.now() : null,
  )

  useEffect(() => {
    function trackVisibility() {
      visibleSinceRef.current =
        document.visibilityState === 'visible' ? Date.now() : null
    }
    document.addEventListener('visibilitychange', trackVisibility)
    return () => document.removeEventListener('visibilitychange', trackVisibility)
  }, [])

  useEffect(() => {
    setActiveForegroundAlarmKeys([])
    setDismissedForegroundAlarmKeys([])
  }, [executingGroupId, userData.executionOwner?.startedAt])

  useEffect(() => {
    const visibleSince = visibleSinceRef.current
    if (!runAlarms.isOwner || visibleSince == null) return
    const now = Date.now()
    const disabled = new Set(runAlarms.disabledAlarmKeys)
    const runStartedAtMs = Date.parse(userData.executionOwner?.startedAt ?? '')
    const newlyDue = runAlarms.allAlarms.filter((alarm) => {
      const age = now - alarm.fireAt
      return (
        age >= 0 &&
        // Match the native/fallback recently-due grace so an alarm whose
        // fire timer ran late in a throttled-but-visible webview still
        // alerts in-app.
        age <= RECENTLY_DUE_ALARM_GRACE_MS &&
        // An alarm already in the past when the run began never alerts —
        // the start prompt reports it instead.
        (!Number.isFinite(runStartedAtMs) ||
          alarm.fireAt > runStartedAtMs) &&
        alarm.fireAt >= visibleSince - 1_000 &&
        !disabled.has(alarm.key) &&
        !dismissedForegroundAlarmKeys.includes(foregroundAlarmOccurrenceKey(alarm))
      )
    })
    if (newlyDue.length === 0) return
    for (const alarm of newlyDue) {
      logDiagnostic('alarm', 'foreground-alert-shown', {
        key: alarm.key,
        fireAt: new Date(alarm.fireAt).toISOString(),
        title: alarm.taskTitle,
      })
    }
    const occurrenceKeys = newlyDue.map(foregroundAlarmOccurrenceKey)
    setActiveForegroundAlarmKeys((current) => [
      ...current,
      ...occurrenceKeys.filter((key) => !current.includes(key)),
    ])
  }, [
    runAlarms.isOwner,
    runAlarms.allAlarms,
    runAlarms.disabledAlarmKeys,
    dismissedForegroundAlarmKeys,
    userData.executionOwner?.startedAt,
  ])

  const foregroundAlarm = useMemo(() => {
    const disabled = new Set(runAlarms.disabledAlarmKeys)
    const dismissed = new Set(dismissedForegroundAlarmKeys)
    for (const alarm of runAlarms.allAlarms) {
      const occurrenceKey = foregroundAlarmOccurrenceKey(alarm)
      if (
        activeForegroundAlarmKeys.includes(occurrenceKey) &&
        !disabled.has(alarm.key) &&
        !dismissed.has(occurrenceKey)
      ) {
        return { alarm, occurrenceKey }
      }
    }
    return null
  }, [
    runAlarms.allAlarms,
    runAlarms.disabledAlarmKeys,
    activeForegroundAlarmKeys,
    dismissedForegroundAlarmKeys,
  ])

  function dismissForegroundAlarm(occurrenceKey: string) {
    setDismissedForegroundAlarmKeys((current) =>
      current.includes(occurrenceKey) ? current : [...current, occurrenceKey],
    )
  }

  // Native bridge: widget snapshot, block notifications, Live Activity, and
  // actions queued by native surfaces. No-op off iOS.
  const { laSyncing } = useNativeBridge({
    groups: plan.plan.groups,
    executingGroupId,
    signedIn: session.signedIn,
    executionLiveActivityEnabled,
    upcomingAlarms: liveActivityAlarms,
    onAction: (action) => {
      // A tap only means something near when it happened — an action
      // queued while the app was dead must not mutate whatever run is live
      // when it finally drains.
      if (isPendingActionStale(action, Date.now(), DELAY5_GRACE_MS)) {
        const actionAtMs = Math.max(
          Date.parse(action.alarmFireAt ?? '') || 0,
          Date.parse(action.enqueuedAt ?? '') || 0,
        )
        logDiagnostic('alarm', 'pending-action-stale', {
          type: action.type,
          ageSeconds: Math.round((Date.now() - actionAtMs) / 1000),
        })
        return
      }
      const group = plan.plan.groups.find((g) => g.id === action.groupId)
      if (!group) return
      const task = action.taskId
        ? group.tasks.find((t) => t.id === action.taskId)
        : undefined
      if (action.type === 'delay5') {
        handleDelay5(
          group.id,
          action.alarmFireAt ? new Date(action.alarmFireAt) : undefined,
        )
      } else if (action.type === 'delay') {
        handleGotDelayed(group.id)
        // LA/notification delay taps should land in run mode.
        if (executingGroupId === group.id) {
          setExecutionModalOpen(true)
        }
      } else if (task) {
        if (action.type === 'done' && !task.done) {
          plan.updateTask(group.id, { ...task, done: true })
        } else if (action.type === 'skip' && !task.disabled) {
          plan.updateTask(group.id, { ...task, disabled: true })
        }
      }
    },
  })

  // Drop stale execution if the group was deleted remotely / locally.
  useEffect(() => {
    if (executingGroupId && !executingGroup) {
      clearExecution()
      setExecutionModalOpen(false)
    }
  }, [executingGroupId, executingGroup, clearExecution])

  const handleTaskEditPreview = useCallback((preview: TaskEditPreview | null) => {
    setTaskEditPreview((prev) => {
      if (
        prev === preview ||
        (prev &&
          preview &&
          prev.groupId === preview.groupId &&
          prev.taskId === preview.taskId &&
          prev.title === preview.title &&
          prev.durationMinutes === preview.durationMinutes &&
          prev.empty === preview.empty &&
          prev.color === preview.color)
      ) {
        return prev
      }
      return preview
    })
  }, [])

  /**
   * Snapshot of the open inline-edit session, captured when the editor
   * opens. `task`/`tasks` stay null while pending — resolved once the block
   * lands in `plan` (a fresh Custom insert can set editingId in the same
   * commit it arrives in). Evaluation runs in an effect so closes see the
   * plan *after* any same-commit applies (e.g. an un-blurred duration
   * flushed by Escape). On close: a still-blank block is discarded; a
   * changed block earns an undo toast restoring the pre-edit task list.
   */
  const taskEditSnapshotRef = useRef<{
    taskId: string
    groupId: string | null
    task: Task | null
    tasks: Task[] | null
  } | null>(null)
  const editingIdPrevRef = useRef<string | null>(null)

  useEffect(() => {
    const prev = editingIdPrevRef.current
    editingIdPrevRef.current = editingTaskId
    if (prev === editingTaskId) {
      const snap = taskEditSnapshotRef.current
      if (!snap || snap.task != null) return
      const group = plan.plan.groups.find((g) =>
        g.tasks.some((t) => t.id === snap.taskId),
      )
      const task = group?.tasks.find((t) => t.id === snap.taskId)
      if (group && task) {
        taskEditSnapshotRef.current = {
          ...snap,
          groupId: group.id,
          task,
          tasks: task.title.trim()
            ? group.tasks
            : group.tasks.filter((t) => t.id !== snap.taskId),
        }
      }
      return
    }
    const snap = taskEditSnapshotRef.current
    taskEditSnapshotRef.current = null
    if (snap && snap.taskId === prev) {
      const group = plan.plan.groups.find((g) =>
        snap.groupId == null
          ? g.tasks.some((t) => t.id === snap.taskId)
          : g.id === snap.groupId,
      )
      const task = group?.tasks.find((t) => t.id === snap.taskId)
      if (task && !task.title.trim()) {
        plan.removeTask(group!.id, task.id)
      } else if (
        task &&
        snap.task != null &&
        JSON.stringify(task) !== JSON.stringify(snap.task)
      ) {
        const previousTasks = snap.tasks!
        show(
          'info',
          snap.task.title.trim() ? 'Block updated.' : 'Block added.',
          {
            ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
              plan.replaceTasks(group!.id, previousTasks)
              clear()
            }),
          },
        )
      }
    }
    if (editingTaskId != null) {
      const group = plan.plan.groups.find((g) =>
        g.tasks.some((t) => t.id === editingTaskId),
      )
      const task = group?.tasks.find((t) => t.id === editingTaskId)
      // A blank-titled block is a fresh Custom placeholder: its undo-restore
      // list must exclude it so "Block added" → Undo removes it entirely.
      const isBlankPlaceholder = task != null && !task.title.trim()
      taskEditSnapshotRef.current = {
        taskId: editingTaskId,
        groupId: group?.id ?? null,
        task: task ?? null,
        tasks:
          group == null
            ? null
            : isBlankPlaceholder
              ? group.tasks.filter((t) => t.id !== editingTaskId)
              : group.tasks,
      }
    }
    // plan/show/clear/userData closures are fresh each render; the
    // transition guard early-returns when editingTaskId didn't change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTaskId, plan.plan])

  function handleEditingIdChange(id: string | null) {
    setEditingTaskId(id)
    if (id == null) setTaskEditPreview(null)
  }

  function handleCalendarTaskClick(taskId: string) {
    handleEditingIdChange(null)
    if (focusTaskTimeoutRef.current !== null) {
      window.clearTimeout(focusTaskTimeoutRef.current)
    }
    const focus = () => setFocusedTaskId(taskId)
    if (focusedTaskId === taskId) {
      setFocusedTaskId(null)
      window.requestAnimationFrame(focus)
    } else {
      focus()
    }
    focusTaskTimeoutRef.current = window.setTimeout(() => {
      focusTaskTimeoutRef.current = null
      setFocusedTaskId(null)
    }, 3_000)
  }

  useEffect(
    () => () => {
      if (focusTaskTimeoutRef.current !== null) {
        window.clearTimeout(focusTaskTimeoutRef.current)
      }
    },
    [],
  )

  function handleDatesSet(start: Date, end: Date) {
    // The time grid may expose one adjacent day through slotMin/slotMax;
    // fetch Google events for that spillover even though FullCalendar's view
    // range itself remains day/week bounded.
    const eventsStart = new Date(start)
    eventsStart.setDate(eventsStart.getDate() - 1)
    const eventsEnd = new Date(end)
    eventsEnd.setDate(eventsEnd.getDate() + 1)
    calendars.setDates(eventsStart, eventsEnd)
    const preferred = focusDay?.day ?? null
    const next = pickViewDate(start, end, new Date(), preferred)
    setViewDate((prev) =>
      prev.getTime() === next.getTime() ? prev : next,
    )
    if (preferred && !(preferred >= start && preferred < end)) {
      setFocusDay(null)
    }
    setStackDragPreview(null)
    setTaskEditPreview(null)
  }

  async function handleSignIn() {
    clear()
    await session.signIn()
  }

  function handleSignOut() {
    if (!session.signOut()) return
    runAlarms.cancelNow()
    calendars.reset()
    plan.clear()
    userData.reset()
    clear()
  }

  function handleInsertTask(groupId: string, task: Task, index: number) {
    plan.insertTaskAt(groupId, task, index)
    clear()
  }

  function handleAddBlocks(
    groupId: string,
    inputs: Omit<Task, 'id'>[],
    index?: number,
  ) {
    if (index == null) plan.addTasks(groupId, inputs)
    else plan.insertTasksAt(groupId, inputs, index)
    clear()
  }

  function handleDelay5(groupId: string, alarmFireAt?: Date) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group || executingGroupId !== groupId) {
      show('info', 'No running plan block can be delayed right now.')
      return
    }
    const targetId = selectDelay5TargetId(
      group,
      new Date(),
      undefined,
      alarmFireAt,
    )
    const task = targetId
      ? group.tasks.find((candidate) => candidate.id === targetId)
      : undefined
    if (!task) {
      show('info', 'No current or recently ended block can be delayed right now.')
      return
    }
    const previousDuration = task.durationMinutes
    plan.updateTask(groupId, {
      ...task,
      durationMinutes: previousDuration + 5,
    })
    setExecutionModalOpen(true)
    show('info', `Extended “${task.title}” by 5 minutes.`, {
      ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
        plan.updateTask(groupId, { ...task, durationMinutes: previousDuration })
        clear()
      }),
    })
  }

  function handleGotDelayed(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    const previousTasks = group.tasks
    const inserted = plan.insertGotDelayed(
      groupId,
      new Date(),
      executingGroupId === groupId,
    )
    if (!inserted) return
    show('info', 'Added a delay block.', {
      ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
        plan.replaceTasks(groupId, previousTasks)
        clear()
      }),
    })
  }

  function handleUpdateTask(groupId: string, task: Task) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    const previous = group?.tasks.find((t) => t.id === task.id)
    const previousTasks = group?.tasks
    const delayDurationChanged =
      Boolean(previous) &&
      isTaskDelay(previous!) &&
      previous!.durationMinutes !== task.durationMinutes

    plan.updateTask(groupId, task)

    if (
      delayDurationChanged &&
      previousTasks &&
      editingTaskId !== task.id
    ) {
      show('info', 'Delay updated.', {
        ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
          plan.replaceTasks(groupId, previousTasks)
          clear()
        }),
      })
    }
  }

  async function handleBeginExecution(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (executingGroupId === groupId) {
      if (group && !isGroupEnabled(group)) {
        plan.setGroupEnabled(groupId, true)
      }
      setExecutionModalOpen(true)
      clear()
      return
    }

    if (executingGroupId) {
      const runningGroup = plan.plan.groups.find(
        (g) => g.id === executingGroupId,
      )
      const runningLabel = runningGroup?.name?.trim() || 'Untitled plan'
      const alarmNote = endRunAlarmNotice({
        isOwner: runAlarms.isOwner,
        ownerPlatform: userData.executionOwner?.platform,
        ownerLabel: userData.executionOwner?.label,
        enabledUpcomingCount: runAlarms.enabledUpcomingAlarms.length,
        upcomingCount: runAlarms.upcomingAlarms.length,
      })
      const alarmSuffix = alarmNote
        ? ` ${alarmNote.replace(/^End this run\?\s*/, '')}`
        : ''
      if (
        !window.confirm(
          `The “${runningLabel}” run is currently running. End it and start this plan instead?${alarmSuffix}`,
        )
      ) {
        return
      }
    }

    // Everything fallible happens before the old run is torn down — if
    // prep fails we return early and the running plan stays alive.
    const now = new Date()
    const resolvedRunAlarms = group
      ? resolveBlockAlarms(prepareGroupForExecution(group, now))
      : []
    const upcomingRunAlarms = resolvedRunAlarms.filter(
      (alarm) => alarm.fireAt > now.getTime(),
    )
    const pastAlarmCount = resolvedRunAlarms.length - upcomingRunAlarms.length
    let identity: DeviceIdentity
    try {
      identity = await getDeviceIdentity()
    } catch {
      show('error', 'Could not identify this device — the run was not started.')
      return
    }
    const owner = {
      deviceId: identity.deviceId,
      platform: identity.platform,
      label: identity.label,
      startedAt: now.toISOString(),
      ...(identity.platform === 'ios'
        ? { alarmDelivery: 'unknown' as const }
        : {}),
    }

    if (executingGroupId) {
      runAlarms.cancelNow()
      plan.clearIntendedEndAt(executingGroupId)
      clearExecution()
    }

    if (group && !isGroupEnabled(group)) {
      plan.setGroupEnabled(groupId, true)
    }

    plan.beginExecution(groupId, now)
    userData.setExecution(groupId, owner)
    runAlarms.armRun(groupId, owner)
    userData.recordRun()
    setExecutionModalOpen(true)
    clear()
    const alarmNotes: string[] = []
    if (upcomingRunAlarms.length > 0) {
      if (identity.platform === 'ios') {
        const times = formatAlarmTimeList(
          upcomingRunAlarms.slice(0, 4).map((alarm) => alarm.fireAt),
          userData.settings.clockFormat,
        )
        const extra = Math.max(0, upcomingRunAlarms.length - 4)
        alarmNotes.push(
          `${upcomingRunAlarms.length} alarm${upcomingRunAlarms.length === 1 ? '' : 's'} will fire: ${times}${extra > 0 ? `, +${extra} more` : ''}.`,
        )
        const caps = await TimeBlockBridge.getAlarmCapabilities().catch(
          () => null,
        )
        if (
          caps &&
          (caps.delivery === 'unavailable' ||
            caps.authorization.toLowerCase() === 'denied')
        ) {
          alarmNotes.push(
            'Alarms may not deliver — check alarm or notification permission in Settings.',
          )
        }
      } else {
        alarmNotes.push(
          `${upcomingRunAlarms.length} alarm${upcomingRunAlarms.length === 1 ? '' : 's'} configured, but runs started on the web don't schedule alarms.`,
        )
      }
    }
    if (pastAlarmCount > 0) {
      alarmNotes.push(
        `${pastAlarmCount} alarm${pastAlarmCount === 1 ? ' is' : 's are'} already in the past and won't fire.`,
      )
    }
    if (alarmNotes.length > 0) {
      show('info', alarmNotes.join(' '))
    }
  }

  function finishExecution(options: { confirmAlarms?: boolean } = {}) {
    const alarmNotice =
      options.confirmAlarms === false
        ? null
        : endRunAlarmNotice({
            isOwner: runAlarms.isOwner,
            ownerPlatform: userData.executionOwner?.platform,
            ownerLabel: userData.executionOwner?.label,
            enabledUpcomingCount: runAlarms.enabledUpcomingAlarms.length,
            upcomingCount: runAlarms.upcomingAlarms.length,
          })
    if (alarmNotice && !window.confirm(alarmNotice)) return
    logDiagnostic('alarm', 'run-ended', {
      groupId: executingGroupId,
      via: options.confirmAlarms === false ? 'auto-end' : 'button',
    })
    runAlarms.cancelNow()
    if (executingGroupId) {
      plan.clearIntendedEndAt(executingGroupId)
    }
    clearExecution()
    setExecutionModalOpen(false)
    clear()
  }

  function handleEndExecution() {
    finishExecution()
  }

  const finishExecutionRef = useRef(finishExecution)
  finishExecutionRef.current = finishExecution

  // Local deviceIds via the same getDeviceIdentity() that wrote
  // executionOwner, so auto-end can be gated to the owning device. The
  // localStorage fallback id is included because an owner record armed
  // while the native bridge was unreachable carries it.
  const [localDeviceIds, setLocalDeviceIds] = useState<string[]>([])
  useEffect(() => {
    const fallbackId = getLocalDeviceIdentity().deviceId
    let alive = true
    void getDeviceIdentity()
      .then((identity) => {
        if (alive) setLocalDeviceIds([identity.deviceId, fallbackId])
      })
      .catch(() => {
        if (alive) setLocalDeviceIds([fallbackId])
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!executingGroup) return
    // Only the device that owns the run may auto-end it — a second device
    // or a stale tab must not kill someone else's run.
    if (
      !executionOwnerAllowsAutoEnd(
        userData.executionOwner?.deviceId,
        localDeviceIds,
      )
    ) {
      return
    }

    const afterMs = executionAutoEndAfterMs(userData.settings)
    const endIfStale = () => {
      if (shouldAutoEndExecution(executingGroup, new Date(), afterMs))
        finishExecutionRef.current({ confirmAlarms: false })
    }

    endIfStale()
    const autoEndAt = executionAutoEndAt(executingGroup, afterMs)
    if (autoEndAt == null) return
    const remaining = autoEndAt - Date.now()
    if (remaining <= 0) return

    const id = window.setTimeout(endIfStale, remaining)
    const onResume = () => endIfStale()
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('focus', onResume)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('focus', onResume)
    }
  }, [executingGroup, userData.settings, userData.executionOwner, localDeviceIds])

  function handleRemoveTask(groupId: string, taskId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    const index = group?.tasks.findIndex((t) => t.id === taskId) ?? -1
    const task = index >= 0 ? group!.tasks[index] : undefined
    if (!task) return

    plan.removeTask(groupId, taskId)
    if (editingTaskId === taskId) handleEditingIdChange(null)

    // A blank-titled block is a never-named Custom placeholder — deleting
    // it is the same discard as closing its editor, so it stays silent.
    if (!task.title.trim()) return
    show('info', `"${task.title}" deleted`, {
      ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
        plan.insertTaskAt(groupId, task, index)
        clear()
      }),
    })
  }

  function handleDeleteGroup(groupId: string) {
    if (plan.plan.groups.length <= 1) {
      show('info', 'Keep at least one plan.')
      return
    }
    if (!window.confirm('Delete this plan?')) return
    const index = plan.plan.groups.findIndex((g) => g.id === groupId)
    const group = index >= 0 ? plan.plan.groups[index] : undefined
    if (!group || index < 0) return

    if (executingGroupId === groupId) {
      runAlarms.cancelNow()
      clearExecution()
      setExecutionModalOpen(false)
    }
    plan.removeGroup(groupId)
    handleEditingIdChange(null)

    const label = group.name?.trim() || 'Untitled plan'
    show('info', `“${label}” deleted`, {
      ...undoNoticeOptions(userData.settings.majorUndoSeconds, () => {
        plan.insertGroupAt(group, index)
        clear()
      }),
    })
  }

  function handleAddGroup() {
    plan.addGroup()
    clear()
  }

  function handleDuplicateGroup(groupId: string) {
    plan.duplicateGroup(groupId)
    handleEditingIdChange(null)
    clear()
  }

  async function handleArchiveGroup(groupId: string) {
    if (plan.plan.groups.length <= 1) {
      show('info', 'Keep at least one plan.')
      return
    }
    if (executingGroupId === groupId) {
      show('info', 'End run first.')
      return
    }
    const index = plan.plan.groups.findIndex((g) => g.id === groupId)
    const group = index >= 0 ? plan.plan.groups[index] : undefined
    if (!group) return

    try {
      await userData.ensurePlanArchiveLoaded()
    } catch {
      show('info', 'Could not load archived plans.')
      return
    }

    const snapshot = archivedPlanFromGroup(group)
    userData.replacePlanArchive((current) =>
      addArchivedPlan(current, snapshot),
    )
    plan.removeGroup(groupId)
    handleEditingIdChange(null)

    const label = group.name?.trim() || 'Untitled plan'
    show('info', `"${label}" archived`, {
      ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
        plan.insertGroupAt(group, index)
        userData.replacePlanArchive(
          (current) => removeArchivedPlan(current, snapshot.id).archive,
          { allowDestructive: true },
        )
        clear()
      }),
    })
  }

  function handleAddArchivedToHome(archived: ArchivedPlan) {
    const id = plan.addGroupFromArchived(archived)
    handleEditingIdChange(null)
    clear()
    return id
  }

  function handleMoveGroup(groupId: string, direction: 'up' | 'down') {
    plan.moveGroup(groupId, direction)
    clear()
  }

  function handleCalendarAnchorCommit(groupId: string, next: StackAnchor) {
    setStackDragPreview(null)
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return

    const previousAnchor = { ...group.anchor }
    if (
      previousAnchor.kind === next.kind &&
      previousAnchor.at === next.at
    ) {
      return
    }

    plan.setAnchor(groupId, next)
    show('info', 'Blocks moved.', {
      ...undoNoticeOptions(userData.settings.quickUndoSeconds, () => {
        plan.setAnchor(groupId, previousAnchor)
        clear()
      }),
    })
  }

  function handleSaveCheckpoint(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    if (
      group.checkpoint &&
      !window.confirm(
        'Overwrite your saved default blocks with the current list?',
      )
    ) {
      return
    }
    const previousCheckpoint = group.checkpoint
    plan.saveCheckpoint(groupId)

    show('info', 'Saved as default blocks.', {
      ...undoNoticeOptions(userData.settings.majorUndoSeconds, () => {
        plan.setCheckpoint(groupId, previousCheckpoint)
        clear()
      }),
    })
  }

  function handleRevertToCheckpoint(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    const previousTasks = group?.tasks
    const previousAnchor = group?.anchor
    if (!previousTasks || !previousAnchor) return

    plan.revertToCheckpoint(groupId)
    handleEditingIdChange(null)

    show('info', 'Reverted to default blocks.', {
      ...undoNoticeOptions(userData.settings.majorUndoSeconds, () => {
        plan.replaceTasks(groupId, previousTasks)
        plan.setAnchor(groupId, previousAnchor)
        clear()
      }),
    })
  }

  /** Returns true when the commit modal should close (full success). */
  async function handleCommit(
    groupId: string,
    calendarIds: string[],
    guestsByCalendar: Record<string, CalendarGuest[]> = {},
  ): Promise<boolean> {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return false
    if (session.offline) {
      show('info', "You're offline — reconnect to sync to Google Calendar.")
      return false
    }
    const anchor =
      executingGroupId === groupId
        ? group.anchor
        : anchorOnDay(group.anchor, viewDate)
    const dayKey = stackDayKey(group.tasks, anchor)
    const isUpdate = hasPushedGroupOnDay(userData.pushedEvents, groupId, dayKey)
    if (calendarIds.length === 0 && !isUpdate) {
      show('info', 'Choose at least one calendar.')
      return false
    }
    if (group.tasks.length === 0 && !isUpdate) {
      show('info', 'Add at least one block before adding to a calendar.')
      return false
    }

    setCommitBusy(true)
    setCommitProgress({ current: 0, total: 1, label: 'Starting…' })
    session.setError(null)
    clear()
    try {
      await ensureWriteScope()
      // Persist the viewed day so the plan matches what we sync.
      if (group.anchor.at !== anchor.at) {
        plan.setAnchor(groupId, anchor)
      }
      const {
        updated,
        created,
        removed,
        failures,
        pushedEvents,
        pushSnapshots,
        removedCalendarIds,
        successfulCalendarIds,
      } = await syncGroupToCalendars(
        calendarIds,
        groupId,
        group.tasks,
        anchor,
        userData.pushedEvents,
        userData.firebaseUser?.uid ?? null,
        setCommitProgress,
        guestsByCalendar,
      )
      if (successfulCalendarIds.length > 0) {
        const persisted: Record<string, CalendarGuest[]> = {}
        for (const calendarId of successfulCalendarIds) {
          persisted[calendarId] = guestsByCalendar[calendarId] ?? []
        }
        plan.setCalendarGuests(groupId, persisted)
      }
      userData.applyCalendarSync(
        pushedEvents,
        pushSnapshots,
        removedCalendarIds.map((calendarId) => ({
          calendarId,
          groupId,
          dayKey,
        })),
      )
      await calendars.refreshEvents()

      if (failures.length > 0) {
        const detail = failures
          .map((f) => `“${f.title}” (${f.action}): ${f.message}`)
          .join(' · ')
        const okParts: string[] = []
        if (updated) okParts.push(`updated ${updated}`)
        if (created) okParts.push(`added ${created}`)
        if (removed) okParts.push(`removed ${removed}`)
        const prefix =
          okParts.length > 0
            ? `Partly synced (${okParts.join(', ')}). Failed: `
            : "Couldn't sync some events: "
        show('error', `${prefix}${detail}`)
        return false
      }

      const parts: string[] = []
      if (updated) parts.push(parts.length ? `updated ${updated}` : `Updated ${updated}`)
      if (created) parts.push(parts.length ? `added ${created}` : `Added ${created}`)
      if (removed) parts.push(parts.length ? `removed ${removed}` : `Removed ${removed}`)
      let syncMessage = 'Calendar already up to date.'
      if (parts.length > 0) {
        const joined =
          parts.length === 1
            ? parts[0]!
            : parts.length === 2
              ? `${parts[0]} and ${parts[1]}`
              : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`
        syncMessage = `${joined} events on Google Calendar`
        if (calendarIds.length > 1) {
          syncMessage += ` across ${calendarIds.length} Google Calendars`
        }
        syncMessage += '.'
      }
      show('success', syncMessage)
      return true
    } catch (err) {
      show('error', `Couldn't sync calendar: ${formatError(err)}`)
      return false
    } finally {
      setCommitBusy(false)
      setCommitProgress(null)
    }
  }

  async function handleDeleteFromCalendar(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    if (session.offline) {
      show('info', "You're offline — reconnect to manage calendar events.")
      return
    }
    const anchor =
      executingGroupId === groupId
        ? group.anchor
        : anchorOnDay(group.anchor, viewDate)
    const dayKey = stackDayKey(group.tasks, anchor)
    if (!hasPushedGroupOnDay(userData.pushedEvents, groupId, dayKey)) return
    const calendarNames = calendarNamesForPushedGroupDay(
      userData.pushedEvents,
      calendars.calendars,
      groupId,
      dayKey,
    )
    const calendarLabel =
      calendarNames.length === 1
        ? `“${calendarNames[0]}”`
        : calendarNames.map((name) => `“${name}”`).join(' and ')
    if (
      !window.confirm(
        `Remove this plan’s blocks from ${calendarLabel} for this day?`,
      )
    ) {
      return
    }

    setCommitBusy(true)
    session.setError(null)
    clear()
    const calendarWord =
      calendarNames.length > 1 ? 'calendars' : 'calendar'
    try {
      await ensureWriteScope()
      const { removed, failures, pushedEvents } = await deleteGroupFromCalendar(
        groupId,
        dayKey,
        userData.pushedEvents,
        (progress) => {
          const step =
            progress.current === 0
              ? 'Starting…'
              : `Removing ${progress.current} of ${progress.total}`
          show('info', `Removing events from ${calendarWord}: ${step}`, {
            persist: true,
            progress: {
              current: progress.current,
              total: Math.max(progress.total, 1),
            },
          })
        },
      )
      userData.applyCalendarDelete(pushedEvents, groupId, dayKey)
      await calendars.refreshEvents()

      if (failures.length > 0) {
        const detail = failures
          .map((f) => `${f.action}: ${f.message}`)
          .join(' · ')
        const prefix =
          removed > 0
            ? `Removed ${removed}, but couldn't remove all events: `
            : "Couldn't remove from calendar: "
        show('error', `${prefix}${detail}`)
        return
      }

      show(
        'success',
        removed > 0
          ? `Removed ${removed} from Google Calendar.`
          : 'Nothing left on Google Calendar for this day.',
      )
    } catch (err) {
      show('error', `Couldn't remove from calendar: ${formatError(err)}`)
    } finally {
      setCommitBusy(false)
    }
  }

  const missingClientId =
    import.meta.env.DEV &&
    (!import.meta.env.VITE_GOOGLE_CLIENT_ID ||
      String(import.meta.env.VITE_GOOGLE_CLIENT_ID).includes('your-client-id'))
  const missingFirebase = import.meta.env.DEV && !isFirebaseConfigured()
  const buildTimeLabel = useMemo(() => {
    const d = new Date(__BUILD_TIME__)
    if (Number.isNaN(d.getTime())) return `Build time: ${__BUILD_TIME__}`
    const date = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`
    const time = new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(d)
    return `Build time: ${date} at ${time}`
  }, [])

  useEffect(() => {
    try {
      const previousBuildTime = window.localStorage.getItem(
        LAST_SEEN_BUILD_TIME_KEY,
      )
      if (previousBuildTime && previousBuildTime !== __BUILD_TIME__) {
        const majorUndoMs = settingsRef.current.majorUndoSeconds * 1000
        show('success', 'App updated', {
          actionLabel: "What's new",
          progressMs:
            majorUndoMs > 0 ? Math.max(majorUndoMs, 5_000) : UNDO_MS_LONG,
          onAction: openChangelog,
        })
      }
      window.localStorage.setItem(LAST_SEEN_BUILD_TIME_KEY, __BUILD_TIME__)
    } catch {
      return
    }
  }, [show])

  const sessionRestoring =
    !session.ready && session.diagnostics.hasStoredSession
  const showLoadingGate =
    (session.signedIn && (!session.ready || userData.loading)) ||
    sessionRestoring

  // Land in run mode when the app opens to an active run — once per run, so
  // closing the modal doesn't reopen it and the banner can take over.
  const autoOpenedRunKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (showLoadingGate || !executingGroup || !executingGroupId) return
    const runKey = `${executingGroupId}:${userData.executionOwner?.startedAt ?? ''}`
    if (autoOpenedRunKeyRef.current === runKey) return
    autoOpenedRunKeyRef.current = runKey
    // A run already past its auto-end window is left for the auto-end effect.
    if (
      shouldAutoEndExecution(
        executingGroup,
        new Date(),
        executionAutoEndAfterMs(userData.settings),
      )
    ) {
      return
    }
    if (!isGroupEnabled(executingGroup)) {
      plan.setGroupEnabled(executingGroup.id, true)
    }
    setExecutionModalOpen(true)
  }, [
    showLoadingGate,
    executingGroup,
    executingGroupId,
    userData.executionOwner?.startedAt,
    userData.settings,
    plan,
  ])

  // After OAuth → app-body mounts; give flex layout a moment then the calendar
  // measures itself via ResizeObserver (pixel height, not percentage).
  useLayoutEffect(() => {
    if (showLoadingGate) return

    function nudgeLayout() {
      window.dispatchEvent(new Event('resize'))
    }

    nudgeLayout()
    requestAnimationFrame(nudgeLayout)
    const timers = [50, 150, 400].map((ms) => window.setTimeout(nudgeLayout, ms))

    return () => {
      for (const id of timers) window.clearTimeout(id)
    }
  }, [showLoadingGate])

  return (
    <div className="app">
      {(session.error ||
        userData.syncError ||
        missingClientId ||
        missingFirebase) && (
        <div className="banner banner-error" role="alert">
          {missingClientId
            ? 'Set VITE_GOOGLE_CLIENT_ID in a .env file (see README), then restart the dev server.'
            : missingFirebase
              ? 'Set VITE_FIREBASE_* vars in .env (see README), then restart the dev server.'
              : session.error || userData.syncError}
        </div>
      )}

      {session.offline && (
        <div className="banner banner-offline" role="status">
          Offline — showing your last synced plan. Calendar overlay and push
          resume on reconnect.
        </div>
      )}

      {executingGroup && !executionModalOpen && (
        <div className="banner banner-execution" role="status">
          <button
            type="button"
            className="execution-banner-open"
            onClick={() => handleBeginExecution(executingGroup.id)}
          >
            Running “{executingGroup.name?.trim() || 'Untitled plan'}”
          </button>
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
            onClick={handleEndExecution}
          >
            End run
          </button>
        </div>
      )}

      {showLoadingGate ? (
        <div className="app-gate">
          <div className="app-gate-menu">
            <SettingsMenu
              busy={busy}
              signedIn={session.signedIn}
              onSignIn={() => void handleSignIn()}
              onSignOut={handleSignOut}
              authDiagnostics={session.diagnostics}
              authSignedIn={session.signedIn}
              authTestRefreshBusy={session.testRefreshBusy}
              onAuthTestRefresh={() => void session.testRefresh()}
              blockLibrary={userData.blockLibrary}
              onReplaceBlockLibrary={userData.replaceBlockLibrary}
              plan={plan.plan}
              onReplacePlan={plan.replacePlan}
              planArchive={userData.planArchive}
              onReplacePlanArchive={userData.replacePlanArchive}
              onShowNotice={(text, options) => show('info', text, options)}
              onClearNotice={clear}
              savedCalendarUsers={userData.savedCalendarUsers}
              onReplaceSavedCalendarUsers={userData.replaceSavedCalendarUsers}
              settings={userData.settings}
              onReplaceSettings={userData.replaceSettings}
              targetCalendarId={userData.targetCalendarId}
              onTargetCalendarChange={userData.setTargetCalendarId}
              calendars={calendars.calendars}
              writableCalendars={calendars.writableCalendars}
              changelogUnread={changelogUnread}
            />
          </div>
          <div className="empty-state">
            <span className="spinner" aria-hidden />
            <p>Loading your plan…</p>
          </div>
        </div>
      ) : !session.signedIn ? (
        // Web visitors land on the public marketing page (OAuth verification
        // requires a homepage that isn't a login wall); iOS and the
        // recover-session path keep the compact sign-in gate.
        isIOS() || session.diagnostics.canRecoverWithoutOauth ? (
        <div className="app-gate">
          <div className="empty-state">
            <h2>Time blindness is real!</h2>
            <p>
              {session.diagnostics.canRecoverWithoutOauth
                ? 'Silent sign-in failed after reopen (often a cold auth backend). Try Recover session below — you usually do not need the full Google consent screen.'
                : 'Time Block lets you draft plans that end when you need to leave, and compensate for delays as you go so you stay on time. Your plan syncs to your Google account.'}
            </p>
            {session.diagnostics.canRecoverWithoutOauth ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  session.testRefreshBusy ||
                  busy ||
                  missingClientId ||
                  missingFirebase
                }
                onClick={() => void session.testRefresh()}
              >
                {session.testRefreshBusy
                  ? 'Recovering…'
                  : 'Recover session'}
              </button>
            ) : (
              <AuthButton
                signedIn={false}
                busy={busy || missingClientId || missingFirebase}
                onSignIn={() => void handleSignIn()}
                onSignOut={handleSignOut}
              />
            )}
            {session.diagnostics.canRecoverWithoutOauth && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy || session.testRefreshBusy}
                onClick={() => void handleSignIn()}
              >
                Try Google sign-in again
              </button>
            )}
          </div>
          <div className="app-gate-footer">
            <p className="app-gate-build">{buildTimeLabel}</p>
            <AuthSessionDiagnostics
              diagnostics={session.diagnostics}
              signedIn={session.signedIn}
              testBusy={session.testRefreshBusy}
              onTestRefresh={() => void session.testRefresh()}
              compact
            />
          </div>
        </div>
        ) : (
          <LandingPage
            onSignIn={() => void handleSignIn()}
            signInBusy={busy || missingClientId || missingFirebase}
          />
        )
      ) : (
        <div className="app-body" ref={appBodyRef} style={bodyStyle}>
          <TaskSidebar
            groups={previewGroups}
            canDeleteGroup={plan.plan.groups.length > 1}
            writableCalendars={listedWritableCalendars}
            onInsertTask={handleInsertTask}
            onAddBlocks={handleAddBlocks}
            onUpdate={handleUpdateTask}
            onRemove={handleRemoveTask}
            onReorder={plan.reorderTasks}
            onAnchorChange={(groupId, next, options) => {
              setStackDragPreview(null)
              plan.setAnchor(groupId, next)
              if (!options?.followAnchorDay) return
              const day = startOfLocalDay(new Date(next.at))
              if (
                Number.isNaN(day.getTime()) ||
                localDateKey(day) === localDateKey(viewDate)
              ) {
                return
              }
              setFocusDay({ day })
              setViewDate(day)
            }}
            onDeleteGroup={handleDeleteGroup}
            onDuplicateGroup={handleDuplicateGroup}
            onArchiveGroup={handleArchiveGroup}
            onMoveGroup={handleMoveGroup}
            onSaveCheckpoint={handleSaveCheckpoint}
            onRevertToCheckpoint={handleRevertToCheckpoint}
            onGotDelayed={handleGotDelayed}
            onExecutePlan={handleBeginExecution}
            executingGroupId={executingGroupId}
            onAddGroup={handleAddGroup}
            onSetGroupEnabled={plan.setGroupEnabled}
            onSetGroupName={plan.setGroupName}
            onSetGroupColor={plan.setGroupColor}
            onCommit={handleCommit}
            onDeleteFromCalendar={handleDeleteFromCalendar}
            onTaskEditPreview={handleTaskEditPreview}
            editingId={editingTaskId}
            onEditingIdChange={handleEditingIdChange}
            focusedTaskId={focusedTaskId}
            busy={busy}
            commitProgress={commitProgress}
            signedIn={session.signedIn}
            onSignIn={() => void handleSignIn()}
            onSignOut={handleSignOut}
            authDiagnostics={session.diagnostics}
            authSignedIn={session.signedIn}
            authTestRefreshBusy={session.testRefreshBusy}
            onAuthTestRefresh={() => void session.testRefresh()}
            targetCalendarId={userData.targetCalendarId}
            onTargetCalendarChange={userData.setTargetCalendarId}
            pushedEvents={userData.pushedEvents}
            pushSnapshots={userData.pushSnapshots}
            blockLibrary={userData.blockLibrary}
            onReplaceBlockLibrary={userData.replaceBlockLibrary}
            planArchive={userData.planArchive}
            planArchiveLoading={userData.planArchiveLoading}
            onEnsurePlanArchiveLoaded={userData.ensurePlanArchiveLoaded}
            onReplacePlanArchive={userData.replacePlanArchive}
            onAddArchivedToHome={handleAddArchivedToHome}
            onShowNotice={(text, options) => show('info', text, options)}
            onClearNotice={clear}
            savedCalendarUsers={userData.savedCalendarUsers}
            onReplaceSavedCalendarUsers={userData.replaceSavedCalendarUsers}
            settings={userData.settings}
            onReplaceSettings={userData.replaceSettings}
            allCalendars={calendars.calendars}
            plan={plan.plan}
            onReplacePlan={plan.replacePlan}
            changelogUnread={changelogUnread}
          />

          <SidebarResizeHandle
            bodyRef={appBodyRef}
            onWidthChange={setSidebarWidth}
          />

          <MobileSplitHandle
            bodyRef={appBodyRef}
            onSplitChange={setSplitPercent}
          />

          <main className="main-panel">
            <CalendarView
              googleEvents={calendars.googleEvents}
              calendars={listedCalendars}
              visibleCalendarIds={calendars.visibleIds}
              onToggleCalendar={calendars.toggleCalendar}
              groups={calendarGroups}
              onDatesSet={handleDatesSet}
              onAnchorCommit={handleCalendarAnchorCommit}
              onStackShiftPreview={(groupId, deltaMs) => {
                if (groupId == null || deltaMs == null) {
                  setStackDragPreview(null)
                  return
                }
                setStackDragPreview({ groupId, deltaMs })
              }}
              onTaskClick={handleCalendarTaskClick}
              busy={busy}
              calendarsLoading={calendars.busy}
              clockFormat={userData.settings.clockFormat}
              focusDay={focusDay}
              executionAlarmState={calendarExecutionAlarmState}
            />
          </main>
        </div>
      )}

      {foregroundAlarm && (
        <ForegroundAlarmAlert
          occurrence={foregroundAlarm}
          onStop={() => {
            logDiagnostic('alarm', 'foreground-alert-stopped', {
              key: foregroundAlarm.alarm.key,
            })
            void TimeBlockBridge.stopAlarm({
              key: foregroundAlarm.alarm.key,
            }).catch((err) => {
              logDiagnostic('alarm', 'foreground-stop-native-error', {
                key: foregroundAlarm.alarm.key,
                message: err instanceof Error ? err.message : String(err),
              })
            })
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
          }}
          onDelay5={() => {
            logDiagnostic('alarm', 'foreground-alert-delay5', {
              key: foregroundAlarm.alarm.key,
            })
            void TimeBlockBridge.stopAlarm({
              key: foregroundAlarm.alarm.key,
            }).catch((err) => {
              logDiagnostic('alarm', 'foreground-stop-native-error', {
                key: foregroundAlarm.alarm.key,
                message: err instanceof Error ? err.message : String(err),
              })
            })
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
            handleDelay5(
              foregroundAlarm.alarm.groupId,
              new Date(foregroundAlarm.alarm.fireAt),
            )
          }}
        />
      )}

      {executionModalOpen &&
        executingPreviewGroup &&
        executingGroup && (
          <ExecutionModal
            group={executingGroup}
            groupsForSidebar={[executingPreviewGroup]}
            calendarGroups={executingCalendarGroups}
            googleEvents={calendars.googleEvents}
            calendars={listedCalendars}
            visibleCalendarIds={calendars.visibleIds}
            onToggleCalendar={calendars.toggleCalendar}
            writableCalendars={listedWritableCalendars}
            onInsertTask={handleInsertTask}
            onAddBlocks={handleAddBlocks}
            onUpdate={handleUpdateTask}
            onRemove={handleRemoveTask}
            onReorder={plan.reorderTasks}
            onAnchorChange={(groupId, next) => {
              setStackDragPreview(null)
              plan.setAnchor(groupId, next)
            }}
            onGotDelayed={handleGotDelayed}
            onIntendedEndChange={(groupId, intendedEndAt) => {
              plan.setIntendedEndAt(groupId, intendedEndAt)
            }}
            onSaveCheckpoint={handleSaveCheckpoint}
            onRevertToCheckpoint={handleRevertToCheckpoint}
            onSetGroupName={plan.setGroupName}
            onSetGroupColor={plan.setGroupColor}
            onSetGroupEnabled={plan.setGroupEnabled}
            onCommit={handleCommit}
            onDeleteFromCalendar={handleDeleteFromCalendar}
            onTaskEditPreview={handleTaskEditPreview}
            editingId={editingTaskId}
            onEditingIdChange={handleEditingIdChange}
            focusedTaskId={focusedTaskId}
            onDatesSet={handleDatesSet}
            onTaskClick={handleCalendarTaskClick}
            busy={busy}
            commitProgress={commitProgress}
            targetCalendarId={userData.targetCalendarId}
            onTargetCalendarChange={userData.setTargetCalendarId}
            pushedEvents={userData.pushedEvents}
            pushSnapshots={userData.pushSnapshots}
            blockLibrary={userData.blockLibrary}
            onReplaceBlockLibrary={userData.replaceBlockLibrary}
            planArchive={userData.planArchive}
            planArchiveLoading={userData.planArchiveLoading}
            onEnsurePlanArchiveLoaded={userData.ensurePlanArchiveLoaded}
            onReplacePlanArchive={userData.replacePlanArchive}
            onAddArchivedToHome={handleAddArchivedToHome}
            onShowNotice={(text, options) => show('info', text, options)}
            onClearNotice={clear}
            savedCalendarUsers={userData.savedCalendarUsers}
            onReplaceSavedCalendarUsers={userData.replaceSavedCalendarUsers}
            onClose={() => setExecutionModalOpen(false)}
            onEndExecution={handleEndExecution}
            settings={userData.settings}
            executionOwner={userData.executionOwner}
            runAlarms={runAlarms}
            splitStyle={splitStyle}
            onSplitChange={setSplitPercent}
            laSyncing={laSyncing}
          />
        )}

      {changelogOpen && <ChangelogModal onClose={closeChangelog} />}

      {notice && <NoticeToast notice={notice} />}
    </div>
  )
}
