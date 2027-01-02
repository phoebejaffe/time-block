import { useLayoutEffect, useMemo, useRef, useState, useCallback, useEffect, useSyncExternalStore } from 'react'
import { AuthButton } from './components/AuthButton'
import { AuthSessionDiagnostics } from './components/AuthSessionDiagnostics'
import { CalendarView } from './components/CalendarView'
import { ChangelogModal } from './components/ChangelogModal'
import { HowItWorksModal } from './components/HowItWorksModal'
import { RunSheetContent, RunSheetRunTabs } from './components/RunSheet'
import { RunTray } from './components/RunTray'
import { RunAlarmsPeek } from './components/RunAlarmsPeek'
import { ForegroundAlarmAlert } from './components/ForegroundAlarmAlert'
import { LandingPage } from './components/LandingPage'
import { MobileCalendarOpenButton } from './components/MobileCalendarOpenButton'
import { MobileRunBar } from './components/MobileRunBar'
import { MobileSplitHandle } from './components/MobileSplitHandle'
import { NoticeToast } from './components/NoticeToast'
import { SidebarResizeHandle } from './components/SidebarResizeHandle'
import { SettingsMenu } from './components/SettingsMenu'
import { TaskSidebar } from './components/TaskSidebar'
import { useAppOpenRevision } from './hooks/useAppOpenRevision'
import { useCalendarEvents } from './hooks/useCalendarEvents'
import { useCalendarAutoSync } from './hooks/useCalendarAutoSync'
import { useGoogleSession } from './hooks/useGoogleSession'
import { useMobileCalendarEntryAnimation } from './hooks/useMobileCalendarEntryAnimation'
import { useMobileSplit } from './hooks/useMobileSplit'
import { useNativeBridge } from './hooks/useNativeBridge'
import { useNotice } from './hooks/useNotice'
import { usePlan } from './hooks/usePlan'
import { useSidebarWidth } from './hooks/useSidebarWidth'
import { useUserData } from './hooks/useUserData'
import { useRunAlarms } from './hooks/useRunAlarms'
import { useForegroundRunAlarm } from './hooks/useForegroundRunAlarm'
import { useRunDockMetrics } from './hooks/useRunDockMetrics'
import { calendarNamesForPushedGroupDay, type SyncProgress } from './lib/calendarApi'
import { stopForegroundSystemAlarm } from './lib/foregroundAlarmStop'
import {
  getDeviceIdentity,
  getLocalDeviceIdentity,
  thisDevicePhrase,
  thisDeviceReference,
  type DeviceIdentity,
} from './lib/deviceIdentity'
import {
  DELAY5_GRACE_MS,
  selectDelay5TargetId,
} from './lib/iosAlarms'
import { logDiagnostic } from './lib/appDiagnostics'
import { resolveBlockAlarms } from './lib/blockAlarms'
import {
  isPendingActionStale,
  TimeBlockBridge,
} from './lib/nativeBridge'
import { preflightRunAlarmDelivery } from './lib/runAlarmDelivery'
import { runAlarmOwnershipNoticeCopy } from './lib/executionOwnerStatus'
import {
  clearFirestorePersistenceForAccountDeletion,
  getFirebaseAuth,
  isFirebaseConfigured,
} from './lib/firebase'
import { formatError } from './lib/errors'
import { undoNoticeOptions, UNDO_MS_LONG } from './lib/notice'
import {
  closeChangelog,
  isChangelogOpen,
  isChangelogUnread,
  openChangelog,
  subscribeChangelog,
} from './lib/changelog'
import { closeHelp, isHelpOpen, subscribeHelp } from './lib/helpModal'
import {
  ensureWriteScope,
  reauthenticateForAccountDeletion,
  revokeGoogleGrant,
} from './lib/google'
import { isIOS } from './lib/platform'
import {
  AccountDeletionError,
  accountDeletionErrorMessage,
  clearPendingAccountDeletion,
  deleteAccountOnServer,
  preflightAccountDeletion,
  readPendingAccountDeletionRecord,
  savePendingAccountDeletion,
  clearAccountLocalStorage,
  type PendingAccountDeletion,
} from './lib/accountDeletion'
import { setCustomSoundRegistry } from './lib/customSounds'
import {
  completedNonOverlappingEndTargets,
  executionAutoEndDeadlineAt,
} from './lib/executionAutoEndRules'
import {
  executionRefForRun,
  type ExecutionRunRef,
} from './lib/executionSync'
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
  applyTaskEditPreview,
  endRunAlarmNotice,
  isGroupEnabled,
  isTaskDelay,
  localDateKey,
  pickViewDate,
  prepareGroupForExecution,
  projectGroupsForCurrentOccurrence,
  shiftAnchor,
  startOfLocalDay,
  type CalendarGuest,
  type StackAnchor,
  type Task,
  type TaskEditPreview,
} from './lib/tasks'

const LAST_SEEN_BUILD_TIME_KEY = 'time-block:last-seen-build-time'

type AccountDeletionPhase =
  | 'idle'
  | 'checking'
  | 'checkingPending'
  | 'ready'
  | 'reauthenticating'
  | 'deleting'
  | 'pending'
  | 'localCleanup'
  | 'cleaningLocal'
  | 'complete'

type AccountDeletionState = {
  phase: AccountDeletionPhase
  uid?: string
  error?: string
}

function initialAccountDeletionState(): AccountDeletionState {
  try {
    const pending: PendingAccountDeletion | null =
      readPendingAccountDeletionRecord()
    if (!pending) return { phase: 'idle' }
    return {
      phase: pending.stage === 'local-cleanup' ? 'localCleanup' : 'pending',
      uid: pending.uid,
      error:
        pending.stage === 'local-cleanup'
          ? 'Synced data is deleted. Finish clearing this device.'
          : 'Account deletion needs to be retried.',
    }
  } catch {
    return { phase: 'idle' }
  }
}

function currentFirebaseUser() {
  try {
    return getFirebaseAuth().currentUser
  } catch {
    return null
  }
}

function shortLogId(value: string | null | undefined): string | null {
  return value ? value.slice(0, 8) : null
}

function useOccurrenceNowMs(): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const refresh = () => setNowMs(Date.now())
    const id = window.setInterval(refresh, 30_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return nowMs
}

export default function App() {
  const { notice, show, clear } = useNotice()
  const session = useGoogleSession()
  const [accountDeletion, setAccountDeletion] = useState<AccountDeletionState>(
    initialAccountDeletionState,
  )
  const accountDeletionLocked = [
    'pending',
    'checkingPending',
    'deleting',
    'localCleanup',
    'cleaningLocal',
  ].includes(accountDeletion.phase)
  const accountDeletionBusy = [
    'checking',
    'checkingPending',
    'reauthenticating',
    'deleting',
    'cleaningLocal',
  ].includes(accountDeletion.phase)
  const accountDeletionNeedsGate = [
    'pending',
    'checkingPending',
    'deleting',
    'localCleanup',
    'cleaningLocal',
  ].includes(accountDeletion.phase)
  const currentDeletionSessionUid = currentFirebaseUser()?.uid ?? null
  const accountDeletionGateRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!accountDeletionNeedsGate) return
    const gate = accountDeletionGateRef.current
    const previousFocus =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null
    const focusFrame = window.requestAnimationFrame(() => {
      gate?.querySelector<HTMLElement>('#account-deletion-gate-title')?.focus()
    })
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key !== 'Tab' || !gate) return
      const focusable = [
        ...gate.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]',
        ),
      ]
      if (focusable.length === 0) {
        event.preventDefault()
        gate.querySelector<HTMLElement>('#account-deletion-gate-title')?.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!focusable.includes(document.activeElement as HTMLElement)) {
        event.preventDefault()
        const focusTarget = event.shiftKey ? last : first
        focusTarget.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', trapFocus, true)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      window.removeEventListener('keydown', trapFocus, true)
      window.requestAnimationFrame(() => {
        if (previousFocus?.isConnected) previousFocus.focus()
        else {
          document
            .querySelector<HTMLElement>('.app-gate button, .app-gate-menu button')
            ?.focus()
        }
      })
    }
  }, [accountDeletionNeedsGate])
  const syncSignedIn = session.signedIn && !accountDeletionLocked
  const settingsRef = useRef<UserSettings>(defaultUserSettings())
  const plan = usePlan({
    getDefaultAnchor: () => defaultAnchorFromSettings(settingsRef.current),
  })
  const userData = useUserData({
    signedIn: syncSignedIn,
    plan: plan.plan,
    onRemotePlan: plan.replacePlan,
  })
  settingsRef.current = userData.settings
  const { clearExecution, autoEndExecution } = userData

  const hiddenIds = useMemo(
    () => hiddenCalendarIdSet(userData.settings),
    [userData.settings],
  )
  const calendars = useCalendarEvents({
    // Offline sessions stay signed in for the cached plan but can't call gapi.
    signedIn:
      session.signedIn && !session.offline && !accountDeletionLocked,
    onError: (message) => session.setError(message),
    hiddenIds,
    storedVisibleIds: userData.settings.visibleCalendarIds,
    settingsReady:
      session.signedIn && !userData.loading && !accountDeletionLocked,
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
  const helpOpen = useSyncExternalStore(subscribeHelp, isHelpOpen)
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
  const [runSheetOpen, setRunSheetOpen] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  /** Live Activity tap waiting for synced execution state; '' accepts the
      current run when native couldn't capture its group id. */
  const [runOpenRequest, setRunOpenRequest] = useState<string | null>(null)
  // Calendar visibility: the plan is the primary surface; the calendar is a
  // summoned container, persisted per device.
  const [calOpen, setCalOpen] = useState(
    () => localStorage.getItem('time-block:calendar-open') !== '0',
  )
  const [focusCalendarOpenButton, setFocusCalendarOpenButton] = useState(false)
  /** Collapsing only applies on narrow layouts; wide screens always show
      the calendar pane. */
  const narrowViewport = useSyncExternalStore(
    (onChange) => {
      const m = window.matchMedia('(max-width: 719px)')
      m.addEventListener('change', onChange)
      return () => m.removeEventListener('change', onChange)
    },
    () => window.matchMedia('(max-width: 719px)').matches,
  )
  const calVisible = calOpen || !narrowViewport
  const [stackDragPreview, setStackDragPreview] = useState<{
    groupId: string
    deltaMs: number
  } | null>(null)
  const [taskEditPreview, setTaskEditPreview] = useState<TaskEditPreview | null>(
    null,
  )
  const appBodyRef = useRef<HTMLDivElement>(null)
  const requestCalendarEntryAnimation = useMobileCalendarEntryAnimation({
    bodyRef: appBodyRef,
    enabled: narrowViewport,
    visible: calVisible,
  })
  const runTrayDockRef = useRunDockMetrics()

  const { setSplitPercent, splitPercent, splitStyle } = useMobileSplit()
  const { setSidebarWidth, sidebarStyle } = useSidebarWidth()
  const bodyStyle = { ...splitStyle, ...sidebarStyle }

  const busy =
    session.busy || calendars.busy || commitBusy || accountDeletionBusy
  const executingGroupId = userData.executingGroupId
  const executingGroupIds = useMemo(
    () => userData.executionRuns.map((run) => run.groupId),
    [userData.executionRuns],
  )
  const activeRunViews = useMemo(
    () =>
      userData.executionRuns.map((run) => ({
        run,
        target: executionRefForRun(run),
        owner: run.owner,
        group: plan.plan.groups.find((group) => group.id === run.groupId),
      })),
    [userData.executionRuns, plan.plan.groups],
  )
  const calendarAutoSync = useCalendarAutoSync({
    plan: plan.plan,
    localEditRevision: plan.localEditRevision,
    localEditPace: plan.localEditPace,
    pushedEvents: userData.pushedEvents,
    pushSnapshots: userData.pushSnapshots,
    calendarAutoSyncs: userData.calendarAutoSyncs,
    executingGroupId: executingGroupIds,
    firebaseUid: userData.firebaseUser?.uid ?? null,
    signedIn: session.signedIn,
    offline: session.offline,
    userDataLoading: userData.loading,
    refreshEvents: calendars.refreshEvents,
    prepareManualWrite: ensureWriteScope,
    applyCalendarSync: userData.applyCalendarSync,
    applyCalendarDelete: userData.applyCalendarDelete,
    setCalendarAutoSyncEnabled: userData.setCalendarAutoSyncEnabled,
    setCalendarGuests: plan.setCalendarGuests,
    show,
  })
  const occurrenceNowMs = useOccurrenceNowMs()

  const occurrenceGroups = useMemo(
    () =>
      projectGroupsForCurrentOccurrence(
        plan.plan.groups,
        new Date(occurrenceNowMs),
        executingGroupIds,
      ),
    [plan.plan.groups, executingGroupIds, occurrenceNowMs],
  )

  /** Sidebar + task-edit preview (includes live stack drag). */
  const previewGroups = useMemo(() => {
    let groups = occurrenceGroups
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
  }, [occurrenceGroups, stackDragPreview, taskEditPreview])

  /** Calendar omits stack-drag anchor shift — siblings move via DOM transform. */
  const calendarGroups = useMemo(
    () => applyTaskEditPreview(occurrenceGroups, taskEditPreview),
    [occurrenceGroups, taskEditPreview],
  )

  // Ending every run unmounts the sheet; don't carry its open state into
  // the next run started minutes or days later. A selected run ending falls
  // back to the newest remaining run (the bottom tray in the stack).
  useEffect(() => {
    if (activeRunViews.length === 0) {
      setRunSheetOpen(false)
      setSelectedRunId(null)
      return
    }
    if (
      selectedRunId &&
      !activeRunViews.some((view) => view.run.runId === selectedRunId)
    ) {
      setSelectedRunId(null)
    }
  }, [activeRunViews, selectedRunId])

  const mobileRunBarVisible = Boolean(
    narrowViewport && activeRunViews.some((view) => view.group),
  )
  const setCalendarOpen = useCallback((next: boolean) => {
    setCalOpen(next)
    localStorage.setItem('time-block:calendar-open', next ? '1' : '0')
  }, [])
  const openCalendar = useCallback(() => {
    setFocusCalendarOpenButton(false)
    requestCalendarEntryAnimation()
    setCalendarOpen(true)
  }, [requestCalendarEntryAnimation, setCalendarOpen])
  const collapseCalendar = useCallback(() => {
    setFocusCalendarOpenButton(true)
    setCalendarOpen(false)
  }, [setCalendarOpen])

  const executionAlarmRuns = useMemo(
    () =>
      activeRunViews.map((view) => ({
        target: view.target,
        owner: view.owner,
        group: view.group,
      })),
    [activeRunViews],
  )
  const runAlarms = useRunAlarms({
    runs: executionAlarmRuns,
    signedIn: syncSignedIn,
    syncLoading: userData.loading,
    ownershipReady:
      session.ready && (!syncSignedIn || !userData.loading),
    defaultSoundId: userData.settings.defaultAlarmSoundId,
    autoEndAfterMs: executionAutoEndAfterMs(userData.settings),
    onDeliveryChange: (target, deviceId, delivery) =>
      userData.setExecutionAlarmDelivery(deviceId, delivery, target),
    onRunControlsChange: (target, deviceId, disabledAlarmKeys, muteAllForRun) =>
      userData.setExecutionRunControls(
        deviceId,
        disabledAlarmKeys,
        muteAllForRun,
        target,
      ),
  })
  const selectedRunView =
    activeRunViews.find((view) => view.run.runId === selectedRunId) ??
    activeRunViews.at(-1) ??
    null
  const selectedRunAlarms = selectedRunView
    ? runAlarms.byRunId[selectedRunView.run.runId]
    : undefined
  const foregroundRunAlarmInputs = useMemo(
    () =>
      activeRunViews.flatMap((view) => {
        const controller = runAlarms.byRunId[view.run.runId]
        if (!controller) return []
        return [{
          runId: view.run.runId,
          isOwner: controller.isOwner,
          isDeliveryLeader: controller.isDeliveryLeader,
          allAlarms: controller.allAlarms,
          disabledAlarmKeys: controller.disabledAlarmKeys,
          autoEndSuppressedAlarmKeys: controller.autoEndSuppressedAlarmKeys,
          runStartedAt: view.owner.startedAt,
        }]
      }),
    [activeRunViews, runAlarms.byRunId],
  )
  const openRunSheet = useCallback((runId: string) => {
    setSelectedRunId(runId)
    setRunSheetOpen(true)
  }, [])

  const executionLiveActivityEnabled =
    userData.settings.executionLiveActivityEnabled
  const nativeExecutionStateReady =
    session.ready && (!session.signedIn || !userData.loading)
  const nativeExecutionRuns = useMemo(
    () =>
      activeRunViews.map((view) => {
        const controller = runAlarms.byRunId[view.run.runId]
        return {
          runId: view.run.runId,
          groupId: view.run.groupId,
          ownerDeviceId: view.target.ownerDeviceId,
          startedAt: view.target.startedAt,
          upcomingAlarms: controller?.isOwner
            ? controller.enabledAllAlarms.map((alarm) => ({
                key: alarm.key,
                taskId: alarm.taskId,
                fireAt: new Date(alarm.fireAt).toISOString(),
                blockTitle: alarm.taskTitle,
              }))
            : [],
        }
      }),
    [activeRunViews, runAlarms.byRunId],
  )
  const calendarExecutionAlarmStates = useMemo(
    () =>
      activeRunViews.flatMap((view) => {
        const controller = runAlarms.byRunId[view.run.runId]
        if (!controller) return []
        return [{
          groupId: view.run.groupId,
          disabledAlarmKeys: [
            ...controller.disabledAlarmKeys,
            ...controller.autoEndSuppressedAlarmKeys,
          ],
        }]
      }),
    [activeRunViews, runAlarms.byRunId],
  )

  // AlarmKit does not present its system alert while the host app is
  // foreground; web alarms use the same in-page surface as primary delivery.
  const { foregroundAlarm, dismissForegroundAlarm } = useForegroundRunAlarm({
    runAlarms: foregroundRunAlarmInputs,
    // Run-scoped inputs prune ended runs themselves; resetting on every
    // composite run-list change would silence another run's ringing alert.
    resetKey: 'concurrent-runs',
  })

  // Native bridge: widget snapshot, block notifications, Live Activity, and
  // actions queued by native surfaces. No-op off iOS.
  const nativeBridge = useNativeBridge({
    groups: plan.plan.groups,
    runs: nativeExecutionRuns,
    signedIn: syncSignedIn,
    accountDeleting:
      accountDeletionLocked || accountDeletion.phase === 'complete',
    executionStateReady: nativeExecutionStateReady,
    executionLiveActivityEnabled,
    onRunEndSuppressed: (target) => {
      logDiagnostic('la', 'execution-end-repaired', {
        groupId: target.groupId,
        runId: target.runId,
      })
      clearExecution(target)
    },
    onAction: (action) => {
      if (accountDeletionLocked) return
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
      if (action.type === 'openRun') {
        setRunOpenRequest(action.groupId)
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
      } else if (task) {
        if (action.type === 'done' && !task.done) {
          plan.updateTask(group.id, { ...task, done: true })
        } else if (action.type === 'skip' && !task.disabled) {
          plan.updateTask(group.id, { ...task, disabled: true })
        }
      }
    },
  })

  // Drop stale executions whose groups were deleted remotely / locally.
  useEffect(() => {
    for (const view of activeRunViews) {
      if (!view.group) clearExecution(view.target)
    }
  }, [activeRunViews, clearExecution])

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

  function handleDatesSet(
    start: Date,
    end: Date,
    activeStart: Date,
    activeEnd: Date,
  ) {
    // FullCalendar's active range already includes whatever adjacent-day
    // spillover the time grid exposes through slotMin/slotMax.
    calendars.setDates(activeStart, activeEnd)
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
    if (accountDeletion.phase === 'complete') {
      setAccountDeletion({ phase: 'idle' })
    }
  }

  function handleSignOut() {
    if (!session.signOut()) return
    runAlarms.cancelAllNow()
    calendars.reset()
    plan.clear()
    userData.reset()
    clear()
  }

  async function finishLocalAccountDeletion(uid: string) {
    try {
      savePendingAccountDeletion(uid, 'local-cleanup')
    } catch {
      // Keep this screen locked even if browser storage is unavailable.
    }
    setAccountDeletion({ phase: 'cleaningLocal', uid })
    await userData.suspendSyncForAccountDeletion()
    userData.reset()
    runAlarms.cancelAllNow()
    calendars.reset()
    plan.clear()
    setCustomSoundRegistry({})

    const failures: string[] = []
    try {
      await session.finishAccountDeletion()
    } catch {
      failures.push('Google/Firebase sign-out')
    }
    if (isIOS()) {
      try {
        await TimeBlockBridge.clearAccountState({ uid })
      } catch {
        failures.push('iPhone alarms, Live Activities, or local files')
      }
    }
    try {
      clearAccountLocalStorage()
    } catch {
      failures.push('browser storage')
    }
    try {
      await clearFirestorePersistenceForAccountDeletion()
    } catch {
      failures.push('offline browser cache')
    }

    if (failures.length > 0) {
      let retryMarkerSaved = true
      try {
        savePendingAccountDeletion(uid, 'local-cleanup')
      } catch {
        retryMarkerSaved = false
      }
      const recovery = !retryMarkerSaved
        ? 'Keep this screen open and contact privacy@timeblock.day before closing the app.'
        : failures.includes('offline browser cache')
          ? 'Close other Time Block tabs, then retry cleanup on this device.'
          : 'Retry cleanup on this device.'
      const message = `Synced account data is deleted, but local cleanup remains: ${failures.join(', ')}. ${recovery}`
      setAccountDeletion({ phase: 'localCleanup', uid, error: message })
      return
    }

    setAccountDeletion({ phase: 'complete', uid })
    show(
      'success',
      'Your Time Block account and synced data were deleted. Google Calendar events remain in Google Calendar.',
    )
  }

  async function handleAccountDeletionPreflight(): Promise<
    'ready' | 'pending' | 'complete' | 'failed'
  > {
    const user = currentFirebaseUser()
    if (!user || (accountDeletion.uid && user.uid !== accountDeletion.uid)) {
      setAccountDeletion({
        phase: accountDeletionLocked ? 'pending' : 'idle',
        uid: accountDeletion.uid,
        error:
          'Sign in with the same account that started deletion. If that account is no longer available, contact privacy@timeblock.day.',
      })
      return 'failed'
    }
    setAccountDeletion({
      phase: accountDeletionLocked ? 'checkingPending' : 'checking',
      uid: user.uid,
    })
    try {
      const result = await preflightAccountDeletion(await user.getIdToken())
      if (result.completed) {
        await finishLocalAccountDeletion(user.uid)
        return 'complete'
      }
      if (result.pending) {
        savePendingAccountDeletion(user.uid, 'server-pending')
        setAccountDeletion({ phase: 'pending', uid: user.uid })
        await userData.suspendSyncForAccountDeletion()
        return 'pending'
      }
      if (accountDeletionLocked) clearPendingAccountDeletion()
      setAccountDeletion({ phase: 'ready', uid: user.uid })
      return 'ready'
    } catch (error) {
      if (
        error instanceof AccountDeletionError &&
        error.code === 'deletion_not_started' &&
        accountDeletionLocked
      ) {
        // The server verified no tombstone exists, so deletion definitively
        // never started — the pending marker is false and there is nothing
        // to retry. Unlocking re-arms sync (useUserData re-arms when
        // signedIn becomes truthy again) and returns the app to normal.
        clearPendingAccountDeletion()
        setAccountDeletion({
          phase: 'idle',
          uid: accountDeletion.uid,
          error: accountDeletionErrorMessage(error),
        })
        return 'failed'
      }
      setAccountDeletion({
        phase: accountDeletionLocked ? 'pending' : 'idle',
        uid: accountDeletion.uid,
        error: accountDeletionErrorMessage(error),
      })
      return 'failed'
    }
  }

  async function handleConfirmAccountDeletion() {
    const currentUid = currentFirebaseUser()?.uid
    if (!currentUid || (accountDeletion.uid && currentUid !== accountDeletion.uid)) {
      setAccountDeletion({
        phase: 'ready',
        uid: accountDeletion.uid,
        error: 'The signed-in account changed. Start again with the same account.',
      })
      return
    }
    const uid = currentUid
    setAccountDeletion({ phase: 'reauthenticating', uid })
    let serverStarted = false
    let grantRevoked = false
    try {
      const reauthenticated = await reauthenticateForAccountDeletion()
      if (reauthenticated.uid !== uid) {
        throw new Error('The signed-in account changed during verification.')
      }
      const user = currentFirebaseUser()
      if (!user || user.uid !== uid) {
        throw new Error('The signed-in account changed during verification.')
      }
      const idToken = await user.getIdToken(true)
      await revokeGoogleGrant(reauthenticated.googleAccessToken)
      grantRevoked = true

      savePendingAccountDeletion(uid, 'server-pending')
      serverStarted = true
      setAccountDeletion({ phase: 'deleting', uid })
      await userData.suspendSyncForAccountDeletion()
      runAlarms.cancelAllNow()
      await deleteAccountOnServer(idToken)
      await finishLocalAccountDeletion(uid)
    } catch (error) {
      const message = accountDeletionErrorMessage(error)
      // recent_auth_required and deletion_unavailable are only sent before
      // the tombstone is written, so they are definitive proof the server
      // never started — the just-written pending marker is false and must
      // not lock the app. Network failures, unreadable responses, and
      // mid-cleanup deletion_failed/incomplete stay conservatively pending.
      const neverStarted =
        error instanceof AccountDeletionError &&
        (error.code === 'recent_auth_required' ||
          error.code === 'deletion_unavailable')
      if (serverStarted && !neverStarted) {
        setAccountDeletion({ phase: 'pending', uid, error: message })
      } else {
        if (neverStarted) clearPendingAccountDeletion()
        // The Google grant is revoked before the server call — a deletion
        // that never started leaves the app without Calendar access, which
        // must not fail silently.
        const consequence = grantRevoked
          ? `${message} Google access was revoked in preparation for deletion — sign out and back in to restore Calendar access, or retry deletion.`
          : message
        setAccountDeletion({ phase: 'ready', uid, error: consequence })
      }
    }
  }

  // Escape hatch for a device whose deletion session is gone: when the
  // Firebase account no longer exists server-side, no sign-in can ever
  // retry the server pass — local cleanup is the only remaining step and
  // needs no auth. When the account does still exist (deletion never
  // started), signing back in afterward re-syncs whatever the server kept,
  // so clearing locally is never destructive beyond recovery.
  async function handleClearDeviceWithoutSession() {
    if (!accountDeletion.uid || accountDeletionBusy) return
    await finishLocalAccountDeletion(accountDeletion.uid)
  }

  async function handleRetryAccountDeletion() {
    if (accountDeletion.phase === 'localCleanup' && accountDeletion.uid) {
      await finishLocalAccountDeletion(accountDeletion.uid)
      return
    }
    const result = await handleAccountDeletionPreflight()
    const user = currentFirebaseUser()
    if (result === 'pending' && user) {
      const uid = user.uid
      try {
        const idToken = await user.getIdToken(true)
        await userData.suspendSyncForAccountDeletion()
        await deleteAccountOnServer(idToken)
        await finishLocalAccountDeletion(uid)
      } catch (error) {
        setAccountDeletion({
          phase: 'pending',
          uid,
          error: accountDeletionErrorMessage(error),
        })
      }
    }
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
    if (!group || !executingGroupIds.includes(groupId)) {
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
      executingGroupIds.includes(groupId),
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

  async function handleBeginExecution(groupId: string): Promise<boolean> {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (userData.executionRuns.some((run) => run.groupId === groupId)) {
      if (group && !isGroupEnabled(group)) {
        plan.setGroupEnabled(groupId, true)
      }
      clear()
      return false
    }

    // Everything fallible happens before the old run is torn down — if
    // prep fails we return early and the running plan stays alive.
    const now = new Date()
    const preparedRunGroup = group
      ? prepareGroupForExecution(group, now)
      : undefined
    const resolvedRunAlarms = preparedRunGroup
      ? resolveBlockAlarms(preparedRunGroup, {
          autoEndAfterMs: executionAutoEndAfterMs(userData.settings),
        })
      : []
    const upcomingRunAlarms = resolvedRunAlarms.filter(
      (alarm) => alarm.fireAt > now.getTime(),
    )
    if (group && preparedRunGroup) {
      logDiagnostic('plan', 'execution-anchor-prepared', {
        groupId,
        from: group.anchor,
        to: preparedRunGroup.anchor,
        now: now.toISOString(),
      })
      const anomalous = resolvedRunAlarms.filter(
        (alarm) => alarm.fireAt - now.getTime() > 30 * 24 * 60 * 60 * 1000,
      )
      if (anomalous.length > 0) {
        logDiagnostic('alarm', 'anomalous-fire-date', {
          groupId,
          context: 'run-start',
          alarms: anomalous.slice(0, 24).map((alarm) => ({
            key: alarm.key,
            fireAt: new Date(alarm.fireAt).toISOString(),
            title: alarm.taskTitle,
          })),
        })
      }
    }
    let identity: DeviceIdentity
    try {
      identity = await getDeviceIdentity()
    } catch {
      show('error', 'Could not identify this device — the run was not started.')
      return false
    }
    const owner = {
      deviceId: identity.deviceId,
      platform: identity.platform,
      label: identity.label,
      startedAt: now.toISOString(),
      alarmDelivery: 'unknown' as const,
    }

    if (group && !isGroupEnabled(group)) {
      plan.setGroupEnabled(groupId, true)
    }

    // TB-40: starts are additive. The only runs a start retires are already
    // completed runs whose blocks do not overlap this concrete occurrence.
    const endTargets = preparedRunGroup
      ? completedNonOverlappingEndTargets({
          activeRuns: userData.executionRuns,
          groups: plan.plan.groups,
          startingGroup: preparedRunGroup,
          nowMs: now.getTime(),
        })
      : []
    for (const target of endTargets) {
      plan.clearIntendedEndAt(target.groupId)
      nativeBridge.endLiveActivityForRun(target.runId)
    }

    plan.beginExecution(groupId, now)
    const startedRunId = userData.setExecution(groupId, owner, { endTargets })
    if (startedRunId) {
      runAlarms.armRun(
        {
          runId: startedRunId,
          groupId,
          ownerDeviceId: owner.deviceId,
          startedAt: owner.startedAt,
        },
        owner,
        preparedRunGroup,
      )
      setSelectedRunId(startedRunId)
    }
    userData.recordRun()
    clear()
    const alarmNotes: string[] = []
    if (upcomingRunAlarms.length > 0) {
      if (identity.platform === 'ios') {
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
          'Alarms ring in this browser while it stays open; hidden-tab notifications are best-effort.',
        )
      }
    }
    if (alarmNotes.length > 0) {
      show('info', alarmNotes.join(' '))
    }
    return true
  }

  function finishExecution(groupId?: string) {
    const view = groupId
      ? activeRunViews.find((candidate) => candidate.run.groupId === groupId)
      : (selectedRunView ?? activeRunViews[0])
    if (!view) return
    const controller = runAlarms.byRunId[view.run.runId]
    const enabledUpcomingCount = controller?.enabledUpcomingAlarms.length ?? 0
    const upcomingCount =
      controller?.upcomingAlarms.filter(
        (alarm) =>
          alarm.suppressedReason == null &&
          !controller.autoEndSuppressedAlarmKeys.includes(alarm.key),
      ).length ?? 0
    const alarmNotice = endRunAlarmNotice({
      isOwner: controller?.isOwner === true,
      ownerPlatform: view.owner.platform,
      ownerLabel: view.owner.label,
      enabledUpcomingCount,
      upcomingCount,
    })
    if (alarmNotice && !window.confirm(alarmNotice)) return
    logDiagnostic('alarm', 'run-ended', {
      groupId: view.run.groupId,
      runId: view.run.runId,
      via: 'button',
      isOwner: controller?.isOwner === true,
      owner: {
        deviceId: shortLogId(view.owner.deviceId),
        platform: view.owner.platform,
        label: view.owner.label,
        startedAt: view.owner.startedAt,
      },
      enabledUpcomingCount,
      upcomingCount,
    })
    plan.clearIntendedEndAt(view.run.groupId)
    nativeBridge.endLiveActivityForRun(view.run.runId)
    clearExecution(view.target)
    controller?.cancelNow()
    clear()
  }

  function handleEndExecution(groupId?: string) {
    finishExecution(groupId)
  }

  const [moveAlarmsBusyRunId, setMoveAlarmsBusyRunId] = useState<string | null>(null)
  const [localIdentity, setLocalIdentity] = useState<DeviceIdentity | null>(null)

  /**
   * Explicit same-run alarm transfer to this open iPhone/iPad. Permission
   * preflight runs before anything commits: a denial refuses the transfer
   * and leaves the existing owner unchanged. Once queued, the substrate
   * transition carries run-only controls, and this device's scheduler
   * adopts ownership from synced state, schedules, then publishes the
   * declarative delivery state.
   */
  async function handleMoveAlarmsHere(target: ExecutionRunRef) {
    if (moveAlarmsBusyRunId) return
    setMoveAlarmsBusyRunId(target.runId)
    try {
      const identity = await getDeviceIdentity().catch(() => null)
      if (!identity || identity.platform !== 'ios') {
        show('error', 'Could not identify this device — alarms were not moved.')
        return
      }
      const deviceReference = thisDeviceReference(identity)
      const preflight = await preflightRunAlarmDelivery()
      if (!preflight.granted) {
        const permissionNoun =
          preflight.channel === 'notifications'
            ? 'notification permission'
            : 'alarm permission'
        show(
          'error',
          `Alarms can’t move to ${deviceReference} — ${permissionNoun} is off. Allow Time Block in Settings, then try again.`,
          {
            actionLabel: 'Open Settings',
            onAction: () => {
              void TimeBlockBridge.openSettings().catch(() => {})
            },
          },
        )
        return
      }
      const outcome = userData.transferExecutionOwner(
        {
          deviceId: identity.deviceId,
          platform: identity.platform,
          label: identity.label,
        },
        target,
      )
      if (outcome === 'queued') {
        show('info', `Moving alarms to ${deviceReference}…`)
      } else if (outcome === 'already-owner') {
        show('info', `Alarms are already managed by ${deviceReference}.`)
      } else if (outcome === 'invalid-owner') {
        show('error', 'Could not identify this device — alarms were not moved.')
      } else {
        show('error', 'Alarms could not move — the run is no longer active.')
      }
    } finally {
      setMoveAlarmsBusyRunId(null)
    }
  }

  function moveAlarmsActionFor(view: (typeof activeRunViews)[number]) {
    const controller = runAlarms.byRunId[view.run.runId]
    const transferPending = userData.executionTransfersPending.some(
      (pending) => pending.runId === view.run.runId,
    )
    return isIOS() &&
      controller &&
      !controller.isOwner &&
      !transferPending &&
      (controller.ownershipState === 'web' ||
        controller.ownershipState === 'other-ios-device')
      ? {
          label: `Move alarms to ${thisDevicePhrase(localIdentity?.model)}`,
          busy: moveAlarmsBusyRunId === view.run.runId,
          run: () => {
            void handleMoveAlarmsHere(view.target)
          },
        }
      : null
  }

  const thisDeviceCopy = thisDeviceReference(localIdentity)

  // Resolve the native/local identity used by ownership-transfer copy.
  // Auto-end itself is device-agnostic: any client may queue a notice, and
  // the execution transaction decides whether that notice is still valid.
  useEffect(() => {
    const fallback = getLocalDeviceIdentity()
    let alive = true
    void getDeviceIdentity()
      .then((identity) => {
        if (!alive) return
        setLocalIdentity(identity)
      })
      .catch(() => {
        if (!alive) return
        setLocalIdentity(fallback)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (userData.executionRuns.length === 0) return

    const afterMs = executionAutoEndAfterMs(userData.settings)
    const deadlines: number[] = []
    const endDueRuns = () => {
      deadlines.length = 0
      for (const run of userData.executionRuns) {
        const group = plan.plan.groups.find(
          (candidate) => candidate.id === run.groupId,
        )
        if (!group) continue
        const otherGroups = userData.executionRuns.flatMap((otherRun) => {
          if (otherRun.runId === run.runId) return []
          const otherGroup = plan.plan.groups.find(
            (candidate) => candidate.id === otherRun.groupId,
          )
          return otherGroup ? [otherGroup] : []
        })
        const deadlineAt = executionAutoEndDeadlineAt({
          group,
          otherGroups,
          autoEndAfterMs: afterMs,
        })
        if (deadlineAt == null) continue
        deadlines.push(deadlineAt)
        if (Date.now() >= deadlineAt) {
          autoEndExecution(executionRefForRun(run))
        }
      }
    }

    let timer: number | null = null
    const checkAndSchedule = () => {
      timer = null
      endDueRuns()
      const now = Date.now()
      const futureDeadlines = deadlines.filter((deadline) => deadline > now)
      if (futureDeadlines.length === 0) return
      timer = window.setTimeout(
        checkAndSchedule,
        Math.min(...futureDeadlines) - now,
      )
    }
    checkAndSchedule()
    const onResume = () => endDueRuns()
    document.addEventListener('visibilitychange', onResume)
    window.addEventListener('focus', onResume)
    return () => {
      if (timer != null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onResume)
      window.removeEventListener('focus', onResume)
    }
  }, [
    userData.executionRuns,
    plan.plan.groups,
    userData.settings,
    autoEndExecution,
  ])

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
    const index = plan.plan.groups.findIndex((g) => g.id === groupId)
    const group = index >= 0 ? plan.plan.groups[index] : undefined
    if (!group || index < 0) return
    if (group.tasks.length > 0 && !window.confirm('Delete this plan?'))
      return

    for (const view of activeRunViews.filter(
      (candidate) => candidate.run.groupId === groupId,
    )) {
      nativeBridge.endLiveActivityForRun(view.run.runId)
      clearExecution(view.target)
      runAlarms.byRunId[view.run.runId]?.cancelNow()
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
    const id = plan.addGroup()
    clear()
    return id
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
    if (executingGroupIds.includes(groupId)) {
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
    if (!group) {
      logDiagnostic('sync', 'calendar-drag-commit-skip', {
        groupId: groupId.slice(0, 8),
        reason: 'group-missing',
      })
      return
    }

    const previousAnchor = { ...group.anchor }
    if (
      previousAnchor.kind === next.kind &&
      previousAnchor.at === next.at
    ) {
      logDiagnostic('sync', 'calendar-drag-commit-skip', {
        groupId: groupId.slice(0, 8),
        reason: 'anchor-unchanged',
      })
      return
    }

    logDiagnostic('sync', 'calendar-drag-commit', {
      groupId: groupId.slice(0, 8),
      kind: next.kind,
    })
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

    calendarAutoSync.disableAutomaticSyncForCurrentOccurrence(groupId)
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
    autoSyncEnabled = false,
  ): Promise<boolean> {
    try {
      const outcome = await calendarAutoSync.commitPlanDay({
        groupId,
        calendarIds,
        guestsByCalendar,
        autoSyncEnabled,
        onProgress: setCommitProgress,
        onAccepted: () => {
          setCommitBusy(true)
          setCommitProgress({ current: 0, total: 1, label: 'Starting…' })
          session.setError(null)
          clear()
        },
      })

      if (outcome.kind === 'rejected') {
        if (outcome.reason === 'offline') {
          show('info', "You're offline — reconnect to sync to Google Calendar.")
        } else if (outcome.reason === 'no-calendars') {
          show('info', 'Choose at least one calendar.')
        } else if (outcome.reason === 'no-blocks') {
          show('info', 'Add at least one block before adding to a calendar.')
        }
        return false
      }

      const { result, refreshError, failureMessage } = outcome
      const refreshNote = refreshError
        ? ` The in-app calendar could not refresh (${refreshError}); reload to see the latest events.`
        : ''
      if (failureMessage) {
        show('error', failureMessage)
        return false
      }

      const parts: string[] = []
      if (result.updated) parts.push(parts.length ? `updated ${result.updated}` : `Updated ${result.updated}`)
      if (result.created) parts.push(parts.length ? `added ${result.created}` : `Added ${result.created}`)
      if (result.removed) parts.push(parts.length ? `removed ${result.removed}` : `Removed ${result.removed}`)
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
      if (refreshError) show('info', syncMessage + refreshNote)
      else show('success', syncMessage)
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
    let calendarWord = 'calendar'
    try {
      const outcome = await calendarAutoSync.deletePlanDay({
        groupId,
        confirm: ({ dayKey, pushedEvents }) => {
          const calendarNames = calendarNamesForPushedGroupDay(
            pushedEvents,
            calendars.calendars,
            groupId,
            dayKey,
          )
          calendarWord = calendarNames.length > 1 ? 'calendars' : 'calendar'
          const calendarLabel =
            calendarNames.length === 1
              ? `“${calendarNames[0]}”`
              : calendarNames.map((name) => `“${name}”`).join(' and ')
          return window.confirm(
            `Remove this plan’s blocks from ${calendarLabel} for this day?`,
          )
        },
        onProgress: (progress) => {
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
        onAccepted: () => {
          setCommitBusy(true)
          session.setError(null)
          clear()
        },
      })
      if (outcome.kind === 'rejected') {
        if (outcome.reason === 'offline') {
          show('info', "You're offline — reconnect to manage calendar events.")
        }
        return
      }

      const { result, refreshError } = outcome
      const refreshNote = refreshError
        ? ` The in-app calendar could not refresh (${refreshError}); reload to see the latest events.`
        : ''

      if (result.failures.length > 0) {
        const detail = result.failures
          .map((failure) => `${failure.action}: ${failure.message}`)
          .join(' · ')
        const prefix =
          result.removed > 0
            ? `Removed ${result.removed}, but couldn't remove all events: `
            : "Couldn't remove from calendar: "
        show('error', `${prefix}${detail}${refreshNote}`)
        return
      }

      const deleteMessage =
        result.removed > 0
          ? `Removed ${result.removed} from Google Calendar.`
          : 'Nothing left on Google Calendar for this day.'
      if (refreshError) show('info', deleteMessage + refreshNote)
      else show('success', deleteMessage)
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
  const appOpenRevision = useAppOpenRevision(
    session.signedIn && !showLoadingGate,
  )
  const [runPlanRevealRevision, setRunPlanRevealRevision] = useState(0)
  const [runInteractionResetAt, setRunInteractionResetAt] = useState(0)
  const lastAppOpenRevisionRef = useRef(appOpenRevision)
  useEffect(() => {
    if (appOpenRevision === lastAppOpenRevisionRef.current) return
    lastAppOpenRevisionRef.current = appOpenRevision
    setRunInteractionResetAt(Date.now())
    setRunPlanRevealRevision((revision) => revision + 1)
  }, [appOpenRevision])

  const wasRunSheetOpenRef = useRef(runSheetOpen)
  useEffect(() => {
    const wasOpen = wasRunSheetOpenRef.current
    wasRunSheetOpenRef.current = runSheetOpen
    if (wasOpen && !runSheetOpen && activeRunViews.length > 0) {
      setRunPlanRevealRevision((revision) => revision + 1)
    }
  }, [runSheetOpen, activeRunViews.length])

  // A Live Activity tap can drain before Firestore's execution state lands.
  // Hold only the navigation request here; once state is ready, open the
  // sheet when the tapped run is still the run that's actually executing.
  useEffect(() => {
    if (runOpenRequest == null || showLoadingGate) return
    const requested = runOpenRequest
      ? activeRunViews.find((view) => view.run.groupId === runOpenRequest)
      : activeRunViews[0]
    if (requested) {
      openRunSheet(requested.run.runId)
    }
    setRunOpenRequest(null)
  }, [runOpenRequest, showLoadingGate, activeRunViews, openRunSheet])

  // Expand running groups in the sidebar when the app opens to active
  // runs — the run trays are the ambient surfaces from then on.
  useEffect(() => {
    if (showLoadingGate) return
    for (const view of activeRunViews) {
      if (view.group && !isGroupEnabled(view.group)) {
        plan.setGroupEnabled(view.group.id, true)
      }
    }
  }, [showLoadingGate, activeRunViews, plan])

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

  const renderedRunSheetContent =
    selectedRunView?.group && selectedRunAlarms && runSheetOpen ? (
      <RunSheetContent
        group={selectedRunView.group}
        clockFormat={userData.settings.clockFormat}
        alarms={selectedRunAlarms.upcomingAlarms}
        disabledAlarmKeys={selectedRunAlarms.disabledAlarmKeys}
        autoEndSuppressedAlarmKeys={selectedRunAlarms.autoEndSuppressedAlarmKeys}
        alarmNotice={
          selectedRunAlarms.isOwner
            ? null
            : runAlarmOwnershipNoticeCopy(
                selectedRunAlarms.ownershipState,
                selectedRunView.owner,
                {
                  thisDevice: thisDeviceCopy,
                  clockFormat: userData.settings.clockFormat,
                  transferPending: userData.executionTransfersPending.some(
                    (pending) => pending.runId === selectedRunView.run.runId,
                  ),
                },
              )
        }
        moveAlarms={moveAlarmsActionFor(selectedRunView)}
        runSwitcher={
          activeRunViews.filter((view) => view.group).length > 1 ? (
            <RunSheetRunTabs
              runs={activeRunViews.flatMap((view) =>
                view.group
                  ? [{
                      runId: view.run.runId,
                      label: view.group.name?.trim() || 'Untitled plan',
                      ...(view.group.color ? { color: view.group.color } : {}),
                    }]
                  : [],
              )}
              selectedRunId={selectedRunView.run.runId}
              onSelect={setSelectedRunId}
            />
          ) : null
        }
        alarmControls={
          selectedRunAlarms.isOwner && selectedRunAlarms.isDeliveryLeader
            ? {
                onSetAlarmDisabled: selectedRunAlarms.setDisabledForRun,
                onSetAllAlarmsMuted: selectedRunAlarms.setMutedForRun,
              }
            : undefined
        }
        onClose={() => setRunSheetOpen(false)}
        onEnd={() => handleEndExecution(selectedRunView.run.groupId)}
        onGotDelayed={() => handleGotDelayed(selectedRunView.run.groupId)}
        summary={narrowViewport}
      />
    ) : null

  function renderRunAlarmsPeek(view: (typeof activeRunViews)[number]) {
    const controller = runAlarms.byRunId[view.run.runId]
    if (!controller) return null
    return (
      <RunAlarmsPeek
        key={`alarms-${view.run.runId}`}
        runAlarms={controller}
        executionOwner={view.owner}
        clockFormat={userData.settings.clockFormat}
        thisDevice={thisDeviceCopy}
        moveAlarms={moveAlarmsActionFor(view)}
        transferPending={userData.executionTransfersPending.some(
          (pending) => pending.runId === view.run.runId,
        )}
      />
    )
  }

  return (
    <div
      className={['app', activeRunViews.length > 0 ? 'app-executing' : '']
        .filter(Boolean)
        .join(' ')}
    >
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
              accountDeletion={accountDeletion}
              accountDeletionLocked={accountDeletionLocked}
              onPreflightAccountDeletion={() =>
                void handleAccountDeletionPreflight()
              }
              onConfirmAccountDeletion={() =>
                void handleConfirmAccountDeletion()
              }
              onRetryAccountDeletion={() =>
                void handleRetryAccountDeletion()
              }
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
        <div
          className={[
            'app-body',
            calVisible ? '' : 'app-body-calclosed',
            mobileRunBarVisible ? 'app-body-with-runbar' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          ref={appBodyRef}
          style={bodyStyle}
        >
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
              plan.setAnchor(groupId, next, options)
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
            centerPlanOnExecute={narrowViewport}
            onEndExecution={handleEndExecution}
            onIntendedEndChange={plan.setIntendedEndAt}
            executingGroupId={executingGroupId}
            executingGroupIds={executingGroupIds}
            revealExecutingPlanRevision={runPlanRevealRevision}
            lastBlockEditAt={plan.lastBlockEditAt}
            interactionResetAt={runInteractionResetAt}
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
            calendarAutoSyncs={userData.calendarAutoSyncs}
            calendarAutoSyncStates={calendarAutoSync.calendarAutoSyncStates}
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
            accountDeletion={accountDeletion}
            accountDeletionLocked={accountDeletionLocked}
            onPreflightAccountDeletion={() =>
              void handleAccountDeletionPreflight()
            }
            onConfirmAccountDeletion={() =>
              void handleConfirmAccountDeletion()
            }
            onRetryAccountDeletion={() =>
              void handleRetryAccountDeletion()
            }
          />

          {mobileRunBarVisible && (
            <div className="mobile-run-top">
              {activeRunViews.flatMap((view) =>
                view.group
                  ? [
                      <MobileRunBar
                        key={`bar-${view.run.runId}`}
                        group={view.group}
                        onOpen={() => openRunSheet(view.run.runId)}
                      />,
                      !runSheetOpen ? renderRunAlarmsPeek(view) : null,
                    ]
                  : [],
              )}
            </div>
          )}

          {calVisible && (
            <SidebarResizeHandle
              bodyRef={appBodyRef}
              onWidthChange={setSidebarWidth}
            />
          )}

          {calVisible && (
            <MobileSplitHandle
              bodyRef={appBodyRef}
              splitPercent={splitPercent}
              onSplitChange={setSplitPercent}
              onCollapse={collapseCalendar}
            />
          )}

          <main className="main-panel">
            <CalendarView
              googleEvents={calendars.googleEvents}
              calendars={listedCalendars}
              visibleCalendarIds={calendars.visibleIds}
              onToggleCalendar={calendars.toggleCalendar}
              groups={calendarGroups}
              viewDate={viewDate}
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
              scrollToNowRevision={appOpenRevision}
              focusDay={focusDay}
              executionAlarmStates={calendarExecutionAlarmStates}
            />
          </main>
        </div>
      )}

      {session.signedIn && !showLoadingGate && !calVisible && (
        <MobileCalendarOpenButton
          onOpen={openCalendar}
          autoFocus={focusCalendarOpenButton}
        />
      )}

      {foregroundAlarm && (
        <ForegroundAlarmAlert
          occurrence={foregroundAlarm}
          onStop={() => {
            logDiagnostic('alarm', 'foreground-alert-stopped', {
              key: foregroundAlarm.alarm.key,
            })
            stopForegroundSystemAlarm(foregroundAlarm.alarm.key, foregroundAlarm.runId)
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
          }}
          onDelay5={() => {
            logDiagnostic('alarm', 'foreground-alert-delay5', {
              key: foregroundAlarm.alarm.key,
            })
            stopForegroundSystemAlarm(foregroundAlarm.alarm.key, foregroundAlarm.runId)
            dismissForegroundAlarm(foregroundAlarm.occurrenceKey)
            handleDelay5(
              foregroundAlarm.alarm.groupId,
              new Date(foregroundAlarm.alarm.fireAt),
            )
          }}
        />
      )}

      {selectedRunView?.group && runSheetOpen && (
        <div
          className="run-dock-scrim"
          role="presentation"
          onMouseDown={() => setRunSheetOpen(false)}
        />
      )}

      {activeRunViews.some((view) => view.group) && !narrowViewport && (
        <div className="run-tray-dock" ref={runTrayDockRef}>
          {runSheetOpen && selectedRunView?.group ? (
            <RunTray
              group={selectedRunView.group}
              expanded
              sheetContent={renderedRunSheetContent}
              onOpen={() => {}}
            />
          ) : (
            activeRunViews.flatMap((view) =>
              view.group
                ? [
                    renderRunAlarmsPeek(view),
                    <RunTray
                      key={`tray-${view.run.runId}`}
                      group={view.group}
                      expanded={false}
                      onOpen={() => openRunSheet(view.run.runId)}
                    />,
                  ]
                : [],
            )
          )}
        </div>
      )}

      {selectedRunView?.group && narrowViewport && runSheetOpen && (
        <div className="mobile-run-sheet-dock">
          <RunTray
            group={selectedRunView.group}
            expanded
            sheetContent={renderedRunSheetContent}
            onOpen={() => {}}
          />
        </div>
      )}

      {changelogOpen && <ChangelogModal onClose={closeChangelog} />}

      {helpOpen && <HowItWorksModal onClose={closeHelp} />}

      {notice && <NoticeToast notice={notice} onDismiss={clear} />}

      {accountDeletionNeedsGate && (
        <div
          ref={accountDeletionGateRef}
          className="account-deletion-shield"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="account-deletion-gate-title"
          aria-describedby="account-deletion-gate-description"
        >
          <section className="account-deletion-gate">
            <span className="account-deletion-kicker">Account removal</span>
            <h2 id="account-deletion-gate-title" tabIndex={-1}>
              {accountDeletion.phase === 'deleting'
                ? 'Deleting your account'
                : accountDeletion.phase === 'cleaningLocal'
                  ? 'Clearing this device'
                  : accountDeletion.phase === 'localCleanup'
                  ? 'Finish device cleanup'
                  : 'Deletion needs another step'}
            </h2>
            <p
              id="account-deletion-gate-description"
              role="status"
              aria-live="polite"
            >
              {accountDeletion.phase === 'deleting'
                ? 'Keep Time Block open while the server removes synced data and account records.'
                : accountDeletion.phase === 'cleaningLocal'
                  ? 'The server deletion is complete. Time Block is clearing this device.'
                  : accountDeletion.phase === 'localCleanup'
                  ? 'Your server-side account data is deleted. Retry to clear remaining local account state.'
                  : 'Sync is paused so deleted data cannot be recreated. Retry to check the server and finish cleanup.'}
            </p>
            {accountDeletion.error && (
              <p className="account-deletion-error" role="alert">
                {accountDeletion.error}
              </p>
            )}
            {accountDeletion.phase === 'localCleanup' ||
            accountDeletion.phase === 'cleaningLocal' ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={accountDeletion.phase === 'cleaningLocal'}
                onClick={() => void handleRetryAccountDeletion()}
              >
                {accountDeletion.phase === 'cleaningLocal'
                  ? 'Cleaning up…'
                  : 'Retry local cleanup'}
              </button>
            ) : currentDeletionSessionUid !== accountDeletion.uid ? (
              <button
                type="button"
                className="btn btn-danger"
                disabled={accountDeletionBusy}
                onClick={() => void handleClearDeviceWithoutSession()}
              >
                Clear this device
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  accountDeletion.phase === 'deleting' || accountDeletionBusy
                }
                onClick={() => void handleRetryAccountDeletion()}
              >
                {accountDeletion.phase === 'deleting'
                  ? 'Deleting…'
                  : accountDeletionBusy
                    ? 'Checking…'
                    : 'Retry deletion'}
              </button>
            )}
            {currentDeletionSessionUid !== accountDeletion.uid &&
              accountDeletion.phase !== 'localCleanup' &&
              accountDeletion.phase !== 'cleaningLocal' && (
                <p className="muted">
                  The original sign-in session is unavailable, so this device
                  cannot check the server. Clearing this device removes its
                  local Time Block data — server-side deletion continues
                  independently, and if the account was never deleted you can
                  sign back in to restore it. Otherwise contact{' '}
                  <a href="mailto:privacy@timeblock.day">
                    privacy@timeblock.day
                  </a>{' '}
                  and include that deletion is pending.
                </p>
              )}
          </section>
        </div>
      )}
    </div>
  )
}
