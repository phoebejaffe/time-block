import { useLayoutEffect, useMemo, useRef, useState, useCallback, useEffect, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { AuthButton } from './components/AuthButton'
import { AuthSessionDiagnostics } from './components/AuthSessionDiagnostics'
import { CalendarView } from './components/CalendarView'
import { ChangelogModal } from './components/ChangelogModal'
import { HowItWorksModal } from './components/HowItWorksModal'
import { RunSheetContent } from './components/RunSheet'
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
  resolveBlockAlarms,
} from './lib/blockAlarms'
import {
  isPendingActionStale,
  TimeBlockBridge,
} from './lib/nativeBridge'
import { getFirebaseAuth, isFirebaseConfigured } from './lib/firebase'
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
import { hasPushedGroupOnDay } from './lib/pushedEvents'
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
  executionAutoEndAt,
  executionOwnerAllowsAutoEnd,
  isGroupEnabled,
  isTaskDelay,
  localDateKey,
  pickViewDate,
  prepareGroupForExecution,
  projectGroupsForCurrentOccurrence,
  resolveCalendarActionTarget,
  shiftAnchor,
  shouldAutoEndExecution,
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
  const { clearExecution } = userData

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
  const runDockObs = useRef<ResizeObserver | null>(null)
  /** Publishes --run-dock-top on :root — px from the viewport bottom to
      the dock's top edge, including the alarms peek — so the plan-list
      scroll spacer and floating chrome clear the tray by an exact gap. */
  const runTrayDockRef = useCallback((el: HTMLDivElement | null) => {
    runDockObs.current?.disconnect()
    runDockObs.current = null
    if (!el) {
      document.documentElement.style.removeProperty('--run-dock-top')
      return
    }
    const publish = () => {
      const px = window.innerHeight - el.getBoundingClientRect().top
      document.documentElement.style.setProperty(
        '--run-dock-top',
        `${px.toFixed(1)}px`,
      )
    }
    publish()
    runDockObs.current = new ResizeObserver(publish)
    runDockObs.current.observe(el)
  }, [])
  const { setSplitPercent, splitPercent, splitStyle } = useMobileSplit()
  const { setSidebarWidth, sidebarStyle } = useSidebarWidth()
  const bodyStyle = { ...splitStyle, ...sidebarStyle }

  const busy =
    session.busy || calendars.busy || commitBusy || accountDeletionBusy
  const executingGroupId = userData.executingGroupId
  const calendarAutoSync = useCalendarAutoSync({
    plan: plan.plan,
    localEditRevision: plan.localEditRevision,
    localEditPace: plan.localEditPace,
    pushedEvents: userData.pushedEvents,
    pushSnapshots: userData.pushSnapshots,
    calendarAutoSyncs: userData.calendarAutoSyncs,
    executingGroupId,
    firebaseUid: userData.firebaseUser?.uid ?? null,
    signedIn: session.signedIn,
    offline: session.offline,
    userDataLoading: userData.loading,
    refreshEvents: calendars.refreshEvents,
    applyCalendarSync: userData.applyCalendarSync,
    show,
  })
  const calendarWrites = calendarAutoSync.calendarWrites
  const occurrenceNowMs = useOccurrenceNowMs()

  const occurrenceGroups = useMemo(
    () =>
      projectGroupsForCurrentOccurrence(
        plan.plan.groups,
        new Date(occurrenceNowMs),
        executingGroupId,
      ),
    [plan.plan.groups, executingGroupId, occurrenceNowMs],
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

  const executingGroup = useMemo(
    () =>
      executingGroupId
        ? plan.plan.groups.find((g) => g.id === executingGroupId)
        : undefined,
    [plan.plan.groups, executingGroupId],
  )

  // Ending a run unmounts the sheet; don't carry its open state into the
  // next run started minutes or days later.
  useEffect(() => {
    if (!executingGroupId) setRunSheetOpen(false)
  }, [executingGroupId])

  const mobileRunBarVisible = Boolean(narrowViewport && executingGroup)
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

  const runAlarms = useRunAlarms({
    group: executingGroup,
    executingGroupId,
    executionOwner: userData.executionOwner,
    signedIn: syncSignedIn,
    syncLoading: userData.loading,
    ownershipReady:
      session.ready && (!syncSignedIn || !userData.loading),
    defaultSoundId: userData.settings.defaultAlarmSoundId,
    onDeliveryChange: userData.setExecutionAlarmDelivery,
    onRunControlsChange: userData.setExecutionRunControls,
  })
  const executionLiveActivityEnabled =
    userData.settings.executionLiveActivityEnabled
  const nativeExecutionStateReady =
    session.ready && (!session.signedIn || !userData.loading)
  const liveActivityAlarms = useMemo(
    () =>
      runAlarms.isOwner
        ? runAlarms.enabledAllAlarms.map((alarm) => ({
            key: alarm.key,
            taskId: alarm.taskId,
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
  const nativeBridge = useNativeBridge({
    groups: plan.plan.groups,
    executingGroupId,
    executionRunId: userData.executionRunId,
    signedIn: syncSignedIn,
    accountDeleting:
      accountDeletionLocked || accountDeletion.phase === 'complete',
    executionStateReady: nativeExecutionStateReady,
    executionLiveActivityEnabled,
    upcomingAlarms: liveActivityAlarms,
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

  // Drop stale execution if the group was deleted remotely / locally.
  useEffect(() => {
    if (executingGroupId && !executingGroup) {
      clearExecution()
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
    runAlarms.cancelNow()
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
    runAlarms.cancelNow()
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

    if (failures.length > 0) {
      let retryMarkerSaved = true
      try {
        savePendingAccountDeletion(uid, 'local-cleanup')
      } catch {
        retryMarkerSaved = false
      }
      const recovery = retryMarkerSaved
        ? 'Retry cleanup on this device.'
        : 'Keep this screen open and contact privacy@timeblock.day before closing the app.'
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
      runAlarms.cancelNow()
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

  async function handleBeginExecution(groupId: string): Promise<boolean> {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (executingGroupId === groupId) {
      if (group && !isGroupEnabled(group)) {
        plan.setGroupEnabled(groupId, true)
      }
      clear()
      return false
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
        return false
      }
    }

    // Everything fallible happens before the old run is torn down — if
    // prep fails we return early and the running plan stays alive.
    const now = new Date()
    const preparedRunGroup = group
      ? prepareGroupForExecution(group, now)
      : undefined
    const resolvedRunAlarms = preparedRunGroup
      ? resolveBlockAlarms(preparedRunGroup)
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
      ...(identity.platform === 'ios'
        ? { alarmDelivery: 'unknown' as const }
        : {}),
    }

    if (executingGroupId) {
      plan.clearIntendedEndAt(executingGroupId)
    }

    if (group && !isGroupEnabled(group)) {
      plan.setGroupEnabled(groupId, true)
    }

    const replacedRunId = executingGroupId ? userData.executionRunId : null
    plan.beginExecution(groupId, now)
    if (replacedRunId) nativeBridge.endLiveActivityForRun(replacedRunId)
    userData.setExecution(groupId, owner)
    if (executingGroupId) runAlarms.cancelNow()
    runAlarms.armRun(groupId, owner, preparedRunGroup)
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
        alarmNotes.push('Alarms won’t run on this device.')
      }
    }
    if (alarmNotes.length > 0) {
      show('info', alarmNotes.join(' '))
    }
    return true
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
      isOwner: runAlarms.isOwner,
      owner: userData.executionOwner
        ? {
            deviceId: shortLogId(userData.executionOwner.deviceId),
            platform: userData.executionOwner.platform,
            label: userData.executionOwner.label,
            startedAt: userData.executionOwner.startedAt,
          }
        : null,
      enabledUpcomingCount: runAlarms.enabledUpcomingAlarms.length,
      upcomingCount: runAlarms.upcomingAlarms.length,
    })
    const endingRunId = userData.executionRunId
    if (executingGroupId) {
      plan.clearIntendedEndAt(executingGroupId)
    }
    if (endingRunId) nativeBridge.endLiveActivityForRun(endingRunId)
    clearExecution()
    runAlarms.cancelNow()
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
    const index = plan.plan.groups.findIndex((g) => g.id === groupId)
    const group = index >= 0 ? plan.plan.groups[index] : undefined
    if (!group || index < 0) return
    if (group.tasks.length > 0 && !window.confirm('Delete this plan?'))
      return

    if (executingGroupId === groupId) {
      if (userData.executionRunId) {
        nativeBridge.endLiveActivityForRun(userData.executionRunId)
      }
      clearExecution()
      runAlarms.cancelNow()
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

    const { dayKey } = resolveCalendarActionTarget(
      group,
      new Date(),
      executingGroupId,
    )
    calendarWrites.cancel(groupId, dayKey)
    userData.setCalendarAutoSyncEnabled(groupId, dayKey, false)
    calendarAutoSync.clearCalendarAutoSyncState(groupId, dayKey)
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

  async function refreshEventsAfterCalendarWrite(): Promise<string | null> {
    try {
      await calendars.refreshEvents()
      return null
    } catch (err) {
      return formatError(err)
    }
  }

  /** Returns true when the commit modal should close (full success). */
  async function handleCommit(
    groupId: string,
    calendarIds: string[],
    guestsByCalendar: Record<string, CalendarGuest[]> = {},
    autoSyncEnabled = false,
  ): Promise<boolean> {
    const initialGroup = plan.plan.groups.find((g) => g.id === groupId)
    if (!initialGroup) return false
    if (session.offline) {
      show('info', "You're offline — reconnect to sync to Google Calendar.")
      return false
    }
    const { anchor, dayKey } = resolveCalendarActionTarget(
      initialGroup,
      new Date(),
      executingGroupId,
    )
    const initialIsUpdate = hasPushedGroupOnDay(
      userData.pushedEvents,
      groupId,
      dayKey,
    )
    if (calendarIds.length === 0 && !initialIsUpdate) {
      show('info', 'Choose at least one calendar.')
      return false
    }
    if (initialGroup.tasks.length === 0 && !initialIsUpdate) {
      show('info', 'Add at least one block before adding to a calendar.')
      return false
    }

    const autoSyncWasEnabled = userData.calendarAutoSyncs.some(
      (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
    )
    calendarWrites.cancel(groupId, dayKey)
    setCommitBusy(true)
    setCommitProgress({ current: 0, total: 1, label: 'Starting…' })
    session.setError(null)
    clear()
    try {
      // Keep incremental consent inside the user's click gesture. The write
      // itself may wait briefly behind an in-flight auto-sync for this day.
      await ensureWriteScope()
      return await calendarWrites.enqueueWrite(groupId, dayKey, async () => {
        calendarWrites.consume(groupId, dayKey)
        const context = calendarAutoSync.getContext()
        const group = context.plan.groups.find((g) => g.id === groupId)
        if (!group) return false
        const currentTarget = resolveCalendarActionTarget(
          group,
          new Date(),
          context.executingGroupId,
        )
        const writeAnchor =
          currentTarget.dayKey === dayKey ? currentTarget.anchor : anchor
        const basePushedEvents = context.pushedEvents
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
          writeAnchor,
          basePushedEvents,
          context.firebaseUid,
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
        // The checkbox is modal-local until a fully successful commit. Batch
        // the setting with push tracking so the immediate Firestore flush
        // cannot persist one without the other. A successful update with no
        // remaining target calendars necessarily turns the setting off.
        if (failures.length === 0) {
          userData.setCalendarAutoSyncEnabled(
            groupId,
            dayKey,
            autoSyncEnabled && successfulCalendarIds.length > 0,
          )
        }
        // Flush before completing the serialized write; the next queued write
        // reads its Google-event reuse candidates from this rendered context.
        flushSync(() => {
          userData.applyCalendarSync(
            basePushedEvents,
            pushedEvents,
            pushSnapshots,
            removedCalendarIds.map((calendarId) => ({
              calendarId,
              groupId,
              dayKey,
            })),
          )
        })
        const refreshError = await refreshEventsAfterCalendarWrite()
        const refreshNote = refreshError
          ? ` The in-app calendar could not refresh (${refreshError}); reload to see the latest events.`
          : ''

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
          const message = `${prefix}${detail}${refreshNote}`
          if (context.calendarAutoSyncs.some(
            (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
          )) {
            calendarAutoSync.setCalendarAutoSyncError(groupId, dayKey, message)
          }
          show('error', message)
          return false
        }

        calendarAutoSync.clearCalendarAutoSyncState(groupId, dayKey)
        // Edits made during the first enabling write could not schedule a
        // trailing pass because the setting did not exist yet. Queue one
        // no-op-safe evaluation once it does; the fingerprint check in
        // performCalendarAutoSync avoids an unnecessary Google write.
        if (
          autoSyncEnabled &&
          !autoSyncWasEnabled &&
          successfulCalendarIds.length > 0
        ) {
          calendarAutoSync.queueCalendarAutoSync(groupId, dayKey)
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
        if (refreshError) show('info', syncMessage + refreshNote)
        else show('success', syncMessage)
        return true
      })
    } catch (err) {
      const message = formatError(err)
      if (calendarAutoSync.getContext().calendarAutoSyncs.some(
        (instance) => instance.groupId === groupId && instance.dayKey === dayKey,
      )) {
        calendarAutoSync.setCalendarAutoSyncError(groupId, dayKey, message)
      }
      show('error', `Couldn't sync calendar: ${message}`)
      return false
    } finally {
      setCommitBusy(false)
      setCommitProgress(null)
    }
  }

  async function handleDeleteFromCalendar(groupId: string) {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    const initialPushedEvents = userData.pushedEvents
    if (session.offline) {
      show('info', "You're offline — reconnect to manage calendar events.")
      return
    }
    const { dayKey } = resolveCalendarActionTarget(
      group,
      new Date(),
      executingGroupId,
    )
    if (!hasPushedGroupOnDay(initialPushedEvents, groupId, dayKey)) return
    const calendarNames = calendarNamesForPushedGroupDay(
      initialPushedEvents,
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

    calendarWrites.cancel(groupId, dayKey)
    setCommitBusy(true)
    session.setError(null)
    clear()
    const calendarWord =
      calendarNames.length > 1 ? 'calendars' : 'calendar'
    try {
      await ensureWriteScope()
      await calendarWrites.enqueueWrite(groupId, dayKey, async () => {
        calendarWrites.consume(groupId, dayKey)
        const context = calendarAutoSync.getContext()
        const basePushedEvents = context.pushedEvents
        const { removed, failures, pushedEvents } = await deleteGroupFromCalendar(
          groupId,
          dayKey,
          basePushedEvents,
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
        // Keep the serialized write chain ordered after rendered tracking too.
        flushSync(() => {
          userData.applyCalendarDelete(
            basePushedEvents,
            pushedEvents,
            groupId,
            dayKey,
          )
        })
        calendarAutoSync.clearCalendarAutoSyncState(groupId, dayKey)
        const refreshError = await refreshEventsAfterCalendarWrite()
        const refreshNote = refreshError
          ? ` The in-app calendar could not refresh (${refreshError}); reload to see the latest events.`
          : ''

        if (failures.length > 0) {
          const detail = failures
            .map((f) => `${f.action}: ${f.message}`)
            .join(' · ')
          const prefix =
            removed > 0
              ? `Removed ${removed}, but couldn't remove all events: `
              : "Couldn't remove from calendar: "
          show('error', `${prefix}${detail}${refreshNote}`)
          return
        }

        const deleteMessage =
          removed > 0
            ? `Removed ${removed} from Google Calendar.`
            : 'Nothing left on Google Calendar for this day.'
        if (refreshError) show('info', deleteMessage + refreshNote)
        else show('success', deleteMessage)
      })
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

  // A Live Activity tap can drain before Firestore's execution state lands.
  // Hold only the navigation request here; once state is ready, open the
  // sheet when the tapped run is still the run that's actually executing.
  useEffect(() => {
    if (runOpenRequest == null || showLoadingGate) return
    if (
      executingGroupId &&
      executingGroup &&
      (!runOpenRequest || runOpenRequest === executingGroupId)
    ) {
      setRunSheetOpen(true)
    }
    setRunOpenRequest(null)
  }, [runOpenRequest, showLoadingGate, executingGroupId, executingGroup])

  // Expand the running group once per run when the app opens to an active
  // run — the run tray is the ambient surface from then on.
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

  const renderedRunSheetContent =
    executingGroup && runSheetOpen ? (
      <RunSheetContent
        group={executingGroup}
        clockFormat={userData.settings.clockFormat}
        alarms={
          !runAlarms.isOwner && userData.executionOwner?.platform === 'web'
            ? []
            : runAlarms.upcomingAlarms
        }
        disabledAlarmKeys={runAlarms.disabledAlarmKeys}
        alarmControls={
          runAlarms.isOwner
            ? {
                onSetAlarmDisabled: runAlarms.setDisabledForRun,
                onSetAllAlarmsMuted: runAlarms.setMutedForRun,
              }
            : undefined
        }
        onClose={() => setRunSheetOpen(false)}
        onEnd={handleEndExecution}
        onGotDelayed={() => handleGotDelayed(executingGroup.id)}
        onUpdateTask={(task) => handleUpdateTask(executingGroup.id, task)}
        summary={narrowViewport}
        onEditTask={(taskId) => {
          handleEditingIdChange(taskId)
        }}
      />
    ) : null

  return (
    <div
      className={['app', executingGroup ? 'app-executing' : '']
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

          {mobileRunBarVisible && executingGroup && (
            <div className="mobile-run-top">
              <MobileRunBar
                group={executingGroup}
                onOpen={() => setRunSheetOpen(true)}
              />
              {!runSheetOpen && (
                <RunAlarmsPeek
                  runAlarms={runAlarms}
                  executionOwner={userData.executionOwner}
                  clockFormat={userData.settings.clockFormat}
                />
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
              focusDay={focusDay}
              executionAlarmState={calendarExecutionAlarmState}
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

      {executingGroup && runSheetOpen && (
        <div
          className="run-dock-scrim"
          role="presentation"
          onMouseDown={() => setRunSheetOpen(false)}
        />
      )}

      {executingGroup && !narrowViewport && (
        <div className="run-tray-dock" ref={runTrayDockRef}>
          {!runSheetOpen && (
            <RunAlarmsPeek
              runAlarms={runAlarms}
              executionOwner={userData.executionOwner}
              clockFormat={userData.settings.clockFormat}
            />
          )}
          <RunTray
            group={executingGroup}
            expanded={runSheetOpen}
            sheetContent={renderedRunSheetContent}
            onOpen={() => setRunSheetOpen(true)}
          />
        </div>
      )}

      {executingGroup && narrowViewport && runSheetOpen && (
        <div className="mobile-run-sheet-dock">
          <RunTray
            group={executingGroup}
            expanded
            sheetContent={renderedRunSheetContent}
            onOpen={() => {}}
          />
        </div>
      )}

      {changelogOpen && <ChangelogModal onClose={closeChangelog} />}

      {helpOpen && <HowItWorksModal onClose={closeHelp} />}

      {notice && <NoticeToast notice={notice} />}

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
