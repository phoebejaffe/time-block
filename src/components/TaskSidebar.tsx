import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { GoogleCalendar, SyncProgress } from '../lib/calendarApi'
import { alarmIssues, taskAlarmIssueKinds } from '../lib/blockAlarms'
import type {
  AnchorChangeOptions,
  BlockGroup,
  BlockLibrary,
  CalendarGuest,
  Plan,
  StackAnchor,
  Task,
} from '../lib/tasks'
import type { SavedCalendarUser } from '../lib/savedCalendarUsers'
import type { UserSettings } from '../lib/userSettings'
import { defaultUserSettings } from '../lib/userSettings'
import {
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'
import {
  blockLibraryKey,
  DEFAULT_GROUP_COLOR,
  createSavedBlock,
  formatDurationMinutes,
  getStackEndStatus,
  calendarEventColors,
  groupEventColors,
  groupSidebarAccentColor,
  isAnchorPinCurrent,
  isBackDatedPinDay,
  isGroupEnabled,
  isGroupExecutableNow,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  isTaskInBlockLibrary,
  groupMatchesCheckpoint,
  localDayOffset,
  occurrenceAnchorForNow,
  optionalColor,
  optionalLocation,
  optionalNote,
  pinAnchorOnDay,
  resolveSavedBlocksFromKeys,
  resolveStack,
  snapshotTaskFields,
  stackBoundaryDayOffsets,
  stackDayKey,
  stackDurationMinutes,
  toggleAnchorPreservingStack,
  touchBlockLibrary,
  unpinAnchor,
} from '../lib/tasks'
import {
  calendarCommitLabel,
  hasPushedGroupOnDay,
  hasPushedTaskOnDay,
  isPushUnchanged,
  isTaskPushUnchanged,
  pushedCalendarIdsForGroupDay,
  stackPushFingerprint,
  type PushedEvent,
  type PushSnapshot,
} from '../lib/pushedEvents'
import {
  calendarAutoSyncKey,
  hasCalendarAutoSync,
  type CalendarAutoSync,
  type CalendarAutoSyncStateMap,
} from '../lib/calendarAutoSync'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { usePlanSwipeAction } from '../hooks/usePlanSwipeAction'
import { PLAN_COLOR_PRESETS } from '../lib/colors'
import { isAnyMenuOpen, swallowNextClick } from '../lib/menuDismiss'
import { FixedMenuPortal } from './FixedMenuPortal'
import { AnchorDayPicker } from './AnchorDayPicker'
import { PlanTimeInput } from './PlanTimeInput'
import { HelpNudge } from './HelpNudge'
import { BlockColorDot, ColorSwatchGrid } from './ColorSwatchGrid'
import {
  SettingsMenu,
  type AccountDeletionUiState,
} from './SettingsMenu'
import { CommitCalendarInvite } from './CommitCalendarInvite'
import { BlockLibraryModal } from './BlockLibraryModal'
import { TaskFieldsForm } from './TaskFieldsForm'
import { TaskTitle } from './TaskTitle'
import {
  AlarmCountBadge,
  AutoSyncIcon,
  BlockIcon,
  DelayedIcon,
  DisableBlockIcon,
  EditIcon,
  FinishedCheckIcon,
  LibraryIcon,
  LocationIcon,
  NoteIcon,
  PendingIcon,
  WarningIcon,
} from './icons'
import type { NoticeOptions } from '../lib/notice'
import type { SessionDiagnostics } from '../lib/google'
import type {
  ArchivedPlan,
  PlanArchive,
  PlanArchiveChangeOptions,
  PlanArchiveUpdate,
} from '../lib/planArchive'
import {
  attachReorderDragListeners,
  consumeReorderClickSuppression,
} from '../lib/reorderDrag'
import {
  autoScrollForElements,
} from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element'
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import {
  attachClosestEdge,
  extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge'
import { ArchivedPlansModal } from './ArchivedPlansModal'

const TASK_FOCUS_SCROLL_MARGIN = 40
const RUN_BLOCK_FOLLOW_SUPPRESS_MS = 10_000
const SCROLL_INPUT_WINDOW_MS = 1_500
const SCROLL_MOMENTUM_WINDOW_MS = 1_000

type RunBlockFollowControls = {
  isSuppressed: () => boolean
}
const ADD_ROW_FIT_CLASSES = [
  'task-new-row-fit-library-label',
  'task-new-row-fit-hide-icons',
  'task-new-row-fit-icon-triggers',
  'task-new-row-fit-icon-commit',
]
const TASK_NEW_TRIGGER_MIN_GAP_RATIO = 0.2 / 0.85

function balanceAddRowTriggerGap(row: HTMLElement, measuredMaxGap?: number) {
  const currentGap = parseFloat(row.style.getPropertyValue('--task-new-trigger-gap'))
  const triggers = row.querySelector<HTMLElement>('.task-new-triggers')
  const buttons = row.querySelectorAll<HTMLElement>('.task-new-trigger')
  const library = buttons[0]
  const custom = buttons[1]
  const commit = row.querySelector<HTMLElement>('.task-new-commit')
  if (!triggers || !library || !custom || !commit) return

  const maxGap =
    measuredMaxGap != null && Number.isFinite(measuredMaxGap)
      ? measuredMaxGap
      : parseFloat(getComputedStyle(triggers).gap)
  if (!Number.isFinite(maxGap) || maxGap <= 0) return
  const minGap = maxGap * TASK_NEW_TRIGGER_MIN_GAP_RATIO
  const contentWidth =
    library.getBoundingClientRect().width +
    custom.getBoundingClientRect().width +
    commit.getBoundingClientRect().width
  const gapBudget = row.getBoundingClientRect().width - contentWidth
  const balancedGap = Math.min(maxGap, Math.max(minGap, gapBudget / 2))

  if (balancedGap >= maxGap - 0.25) {
    if (Number.isFinite(currentGap)) {
      row.style.removeProperty('--task-new-trigger-gap')
    }
    return
  }
  if (!Number.isFinite(currentGap) || Math.abs(currentGap - balancedGap) > 0.25) {
    row.style.setProperty('--task-new-trigger-gap', `${balancedGap.toFixed(2)}px`)
  }
}

function scrollTaskIntoViewWithMargin(card: HTMLElement) {
  let scroller = card.parentElement
  while (scroller) {
    const style = window.getComputedStyle(scroller)
    if (
      scroller.scrollHeight > scroller.clientHeight &&
      /(auto|scroll)/.test(style.overflowY)
    ) {
      const cardRect = card.getBoundingClientRect()
      const scrollRect = scroller.getBoundingClientRect()
      const top = scrollRect.top + TASK_FOCUS_SCROLL_MARGIN
      const bottom = scrollRect.bottom - TASK_FOCUS_SCROLL_MARGIN
      const delta =
        cardRect.top < top
          ? cardRect.top - top
          : cardRect.bottom > bottom
            ? cardRect.bottom - bottom
            : 0
      if (delta !== 0) {
        scroller.scrollTo({
          top: scroller.scrollTop + delta,
          behavior: 'smooth',
        })
      }
      return
    }
    scroller = scroller.parentElement
  }
}

function centerTaskInList(list: HTMLUListElement, taskId: string) {
  const card = list.querySelector<HTMLElement>(
    `[data-task-id="${CSS.escape(taskId)}"]`,
  )
  if (!card) return false
  const listRect = list.getBoundingClientRect()
  const cardRect = card.getBoundingClientRect()
  const delta =
    cardRect.top +
    cardRect.height / 2 -
    (listRect.top + listRect.height / 2)
  const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight)
  const top = Math.max(0, Math.min(maxScrollTop, list.scrollTop + delta))
  list.scrollTo({ top, behavior: 'smooth' })
  return true
}

type ModalKind = 'commit'

type TaskSidebarProps = {
  groups: BlockGroup[]
  canDeleteGroup: boolean
  writableCalendars: GoogleCalendar[]
  /** Insert a fully-formed task (incl. id) at a list position — Custom add. */
  onInsertTask: (groupId: string, task: Task, index: number) => void
  onAddBlocks: (
    groupId: string,
    tasks: Omit<Task, 'id'>[],
    index?: number,
  ) => void
  onUpdate: (groupId: string, task: Task) => void
  onRemove: (groupId: string, id: string) => void
  onReorder: (groupId: string, fromIndex: number, toIndex: number) => void
  onAnchorChange: (
    groupId: string,
    anchor: StackAnchor,
    options?: AnchorChangeOptions,
  ) => void
  onDeleteGroup: (groupId: string) => void
  onDuplicateGroup: (groupId: string) => void
  onArchiveGroup: (groupId: string) => void
  onMoveGroup: (groupId: string, direction: 'up' | 'down') => void
  onSaveCheckpoint: (groupId: string) => void
  onRevertToCheckpoint: (groupId: string) => void
  onGotDelayed?: (groupId: string) => void
  onExecutePlan?: (
    groupId: string,
  ) => void | boolean | Promise<void | boolean>
  /** Center a plan in the sidebar scrollport after Start plan succeeds. */
  centerPlanOnExecute?: boolean
  /** When provided, the running group's button reads "End plan" and calls this. */
  onEndExecution?: () => void
  onIntendedEndChange?: (groupId: string, intendedEndAt: string) => void
  /** When set, another group is already running (hides Start on others). */
  executingGroupId?: string | null
  revealExecutingPlanRevision?: number
  /** Last local mutation to any block; recent edits pause auto-centering. */
  lastBlockEditAt?: number | null
  /** Start of the current app-open session; older interaction does not pause following. */
  interactionResetAt?: number
  onAddGroup: () => string | void
  onSetGroupEnabled: (groupId: string, enabled: boolean) => void
  onSetGroupName: (groupId: string, name: string) => void
  onSetGroupColor: (groupId: string, color: string | undefined) => void
  onCommit: (
    groupId: string,
    calendarIds: string[],
    guestsByCalendar: Record<string, CalendarGuest[]>,
    autoSyncEnabled: boolean,
  ) => Promise<boolean>
  onDeleteFromCalendar: (groupId: string) => Promise<void>
  onTaskEditPreview: (preview: {
    groupId: string
    taskId: string
    durationMinutes: number
    title: string
    empty?: boolean
    color?: string
  } | null) => void
  editingId: string | null
  onEditingIdChange: (id: string | null) => void
  focusedTaskId?: string | null
  busy?: boolean
  commitProgress?: SyncProgress | null
  signedIn?: boolean
  onSignIn?: () => void
  onSignOut?: () => void
  authDiagnostics?: SessionDiagnostics
  authSignedIn?: boolean
  authTestRefreshBusy?: boolean
  onAuthTestRefresh?: () => void
  /** Cross-device data — owned and synced by the caller (see useUserData). */
  targetCalendarId: string
  onTargetCalendarChange: (id: string) => void
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  /** Synced plan-day auto-sync settings plus this device's transient writer state. */
  calendarAutoSyncs?: CalendarAutoSync[]
  calendarAutoSyncStates?: CalendarAutoSyncStateMap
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
  /** Required in planning mode (Settings). */
  settings?: UserSettings
  onReplaceSettings?: (settings: UserSettings) => void
  allCalendars?: GoogleCalendar[]
  plan?: Plan
  onReplacePlan?: (plan: Plan) => void
  /** Pasted multi-line text in a group's Custom title field. */
  onCustomAddPasteMultiline?: (
    text: string,
    groupId: string,
    insertIndex: number | null,
  ) => void
  /** Unread-dot state for the menu's What's new item. */
  changelogUnread?: boolean
  accountDeletion: AccountDeletionUiState
  accountDeletionLocked: boolean
  onPreflightAccountDeletion: () => void
  onConfirmAccountDeletion: () => void
  onRetryAccountDeletion: () => void
}

export function TaskSidebar({
  groups,
  canDeleteGroup,
  writableCalendars,
  onInsertTask,
  onAddBlocks,
  onUpdate,
  onRemove,
  onReorder,
  onAnchorChange,
  onDeleteGroup,
  onDuplicateGroup,
  onArchiveGroup,
  onMoveGroup,
  onSaveCheckpoint,
  onRevertToCheckpoint,
  onGotDelayed,
  onExecutePlan,
  centerPlanOnExecute = false,
  onEndExecution,
  onIntendedEndChange,
  executingGroupId = null,
  revealExecutingPlanRevision = 0,
  lastBlockEditAt = null,
  interactionResetAt = 0,
  onAddGroup,
  onSetGroupEnabled,
  onSetGroupName,
  onSetGroupColor,
  onCommit,
  onDeleteFromCalendar,
  onTaskEditPreview,
  editingId,
  onEditingIdChange,
  focusedTaskId = null,
  busy,
  commitProgress = null,
  signedIn,
  onSignIn,
  onSignOut,
  authDiagnostics,
  authSignedIn,
  authTestRefreshBusy,
  onAuthTestRefresh,
  targetCalendarId,
  onTargetCalendarChange,
  pushedEvents,
  pushSnapshots,
  calendarAutoSyncs = [],
  calendarAutoSyncStates = {},
  blockLibrary,
  onReplaceBlockLibrary,
  planArchive,
  planArchiveLoading = false,
  onEnsurePlanArchiveLoaded,
  onReplacePlanArchive,
  onAddArchivedToHome,
  onShowNotice,
  onClearNotice,
  savedCalendarUsers,
  onReplaceSavedCalendarUsers,
  settings = defaultUserSettings(),
  onReplaceSettings,
  allCalendars = [],
  plan = { groups: [] },
  onReplacePlan,
  onCustomAddPasteMultiline,
  changelogUnread = false,
  accountDeletion,
  accountDeletionLocked,
  onPreflightAccountDeletion,
  onConfirmAccountDeletion,
  onRetryAccountDeletion,
}: TaskSidebarProps) {
  const [modal, setModal] = useState<ModalKind | null>(null)
  const [modalGroupId, setModalGroupId] = useState<string | null>(null)
  const [archivedPlansOpen, setArchivedPlansOpen] = useState(false)

  function openArchivedPlans() {
    setArchivedPlansOpen(true)
    const load = onEnsurePlanArchiveLoaded?.()
    if (!load) return
    void load.catch(() => {
      setArchivedPlansOpen(false)
      onShowNotice?.('Could not load archived plans.')
    })
  }
  const [blockLibraryOpen, setBlockLibraryOpen] = useState(false)
  const [libraryFocusBlockId, setLibraryFocusBlockId] = useState<string | null>(
    null,
  )
  const [addToLibraryTask, setAddToLibraryTask] = useState<Task | null>(null)
  const [addToLibraryCategoryId, setAddToLibraryCategoryId] = useState('')
  const [addToLibraryCategoryName, setAddToLibraryCategoryName] = useState('')
  const [scrollToGroup, setScrollToGroup] = useState<{
    id: string
    block: 'nearest' | 'center'
  } | null>(null)
  const [newPlanNameEditingGroupId, setNewPlanNameEditingGroupId] = useState<
    string | null
  >(null)
  const blockGroupsRef = useRef<HTMLDivElement>(null)
  const lastBlockEditAtRef = useRef(lastBlockEditAt)
  lastBlockEditAtRef.current = lastBlockEditAt
  const scrollInputAtRef = useRef<number | null>(null)
  const userScrollAtRef = useRef<number | null>(null)
  const interactionResetAtRef = useRef(interactionResetAt)
  interactionResetAtRef.current = interactionResetAt
  const runBlockFollow = useMemo<RunBlockFollowControls>(() => {
    return {
      isSuppressed: () => {
        const now = Date.now()
        const editAt = lastBlockEditAtRef.current
        const scrollAt = userScrollAtRef.current
        const resetAt = interactionResetAtRef.current
        return (
          (editAt != null &&
            editAt > resetAt &&
            now - editAt < RUN_BLOCK_FOLLOW_SUPPRESS_MS) ||
          (scrollAt != null &&
            scrollAt > resetAt &&
            now - scrollAt < RUN_BLOCK_FOLLOW_SUPPRESS_MS)
        )
      },
    }
  }, [])

  function noteScrollInput() {
    scrollInputAtRef.current = Date.now()
  }

  function noteSidebarScroll() {
    const now = Date.now()
    const inputAt = scrollInputAtRef.current
    const userAt = userScrollAtRef.current
    if (
      (inputAt != null && now - inputAt <= SCROLL_INPUT_WINDOW_MS) ||
      (userAt != null && now - userAt <= SCROLL_MOMENTUM_WINDOW_MS)
    ) {
      userScrollAtRef.current = now
    }
  }

  function notePointerScrollInput(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (
      target.classList.contains('block-groups') ||
      target.classList.contains('task-list')
    ) {
      noteScrollInput()
    }
  }

  function noteKeyScrollInput(event: React.KeyboardEvent<HTMLDivElement>) {
    if (
      event.key === ' ' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'PageDown' ||
      event.key === 'PageUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      noteScrollInput()
    }
  }
  const [selectedCommitIds, setSelectedCommitIds] = useState<string[]>([])
  /** Snapshot of calendar order when the commit modal opens (selected first). */
  const [commitCalendarOrder, setCommitCalendarOrder] = useState<string[]>([])
  const [commitGuestsByCalendar, setCommitGuestsByCalendar] = useState<
    Record<string, CalendarGuest[]>
  >({})
  const [commitLastGuestsByCalendar, setCommitLastGuestsByCalendar] = useState<
    Record<string, CalendarGuest[]>
  >({})
  const [commitAutoSyncEnabled, setCommitAutoSyncEnabled] = useState(false)

  const defaultCommitCalendarId = useMemo(() => {
    if (
      targetCalendarId &&
      writableCalendars.some((c) => c.id === targetCalendarId)
    ) {
      return targetCalendarId
    }
    return (
      writableCalendars.find((c) => c.primary)?.id ||
      writableCalendars[0]?.id ||
      ''
    )
  }, [targetCalendarId, writableCalendars])

  const modalGroup = groups.find((g) => g.id === modalGroupId) ?? null
  const unnamedGroupLabels = useMemo(() => {
    const labels = new Map<string, string>()
    let n = 0
    for (const g of groups) {
      if (!g.name?.trim()) {
        n += 1
        labels.set(g.id, `Unnamed ${n}`)
      }
    }
    return labels
  }, [groups])

  useEffect(() => {
    if (!editingId) return
    const group = groups.find((g) => g.tasks.some((t) => t.id === editingId))
    if (!group || !isGroupEnabled(group)) {
      onEditingIdChange(null)
    }
  }, [editingId, groups, onEditingIdChange])

  useLayoutEffect(() => {
    if (!scrollToGroup) return
    const el = blockGroupsRef.current?.querySelector(
      `[data-group-id="${scrollToGroup.id}"]`,
    )
    if (!el) return
    const frame = window.requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'smooth', block: scrollToGroup.block })
      setScrollToGroup(null)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [scrollToGroup, groups])

  const lastRevealRevisionRef = useRef(0)
  useEffect(() => {
    if (!executingGroupId) return
    if (revealExecutingPlanRevision === lastRevealRevisionRef.current) return
    lastRevealRevisionRef.current = revealExecutingPlanRevision
    setScrollToGroup({ id: executingGroupId, block: 'center' })
  }, [revealExecutingPlanRevision, executingGroupId])

  useEffect(() => {
    if (!newPlanNameEditingGroupId) return
    if (!groups.some((group) => group.id === newPlanNameEditingGroupId)) return
    setNewPlanNameEditingGroupId(null)
  }, [groups, newPlanNameEditingGroupId])

  function handleNewPlan() {
    const id = onAddGroup()
    if (typeof id === 'string' && id) setNewPlanNameEditingGroupId(id)
  }

  function handleAddFromArchive(archived: ArchivedPlan) {
    const id = onAddArchivedToHome(archived)
    setScrollToGroup({ id, block: 'nearest' })
  }

  function handleExecutePlan(groupId: string) {
    if (!onExecutePlan) return
    const centerAfterStart = (started: void | boolean) => {
      if (centerPlanOnExecute && started !== false) {
        setScrollToGroup({ id: groupId, block: 'center' })
      }
    }
    const result = onExecutePlan(groupId)
    void Promise.resolve(result).then(centerAfterStart, () => {})
  }

  function openModal(kind: ModalKind, groupId: string) {
    setModalGroupId(groupId)
    if (kind === 'commit') {
      const group = groups.find((g) => g.id === groupId)
      const dayKey = group ? stackDayKey(group.tasks, group.anchor) : ''
      const pushedCalIds = pushedCalendarIdsForGroupDay(
        pushedEvents,
        groupId,
        dayKey,
      ).filter((id) => writableCalendars.some((c) => c.id === id))
      const initialSelected =
        pushedCalIds.length > 0
          ? pushedCalIds
          : defaultCommitCalendarId
            ? [defaultCommitCalendarId]
            : []
      setSelectedCommitIds(initialSelected)
      const selected = new Set(initialSelected)
      setCommitCalendarOrder(
        [...writableCalendars]
          .sort((a, b) => {
            const aSelected = selected.has(a.id)
            const bSelected = selected.has(b.id)
            if (aSelected !== bSelected) return aSelected ? -1 : 1
            if (a.primary && !b.primary) return -1
            if (!a.primary && b.primary) return 1
            return a.summary.localeCompare(b.summary)
          })
          .map((calendar) => calendar.id),
      )
      setCommitGuestsByCalendar({ ...(group?.calendarGuests ?? {}) })
      setCommitLastGuestsByCalendar({ ...(group?.calendarGuests ?? {}) })
      const alreadyPushed = hasPushedGroupOnDay(pushedEvents, groupId, dayKey)
      setCommitAutoSyncEnabled(
        group
          ? hasCalendarAutoSync(calendarAutoSyncs, groupId, dayKey) ||
              (!alreadyPushed && settings.calendarAutoSyncDefaultEnabled)
          : false,
      )
    }
    setModal(kind)
  }

  function closeModal() {
    setModal(null)
    setModalGroupId(null)
    setCommitCalendarOrder([])
    setCommitGuestsByCalendar({})
    setCommitLastGuestsByCalendar({})
    setCommitAutoSyncEnabled(false)
  }

  const modalDayKey = modalGroup ? stackDayKey(modalGroup.tasks, modalGroup.anchor) : ''
  const modalIsUpdate =
    Boolean(modalGroupId) &&
    hasPushedGroupOnDay(pushedEvents, modalGroupId || '', modalDayKey)

  async function handleCommit() {
    if (selectedCommitIds.length === 0 && !modalIsUpdate) return
    if (!modalGroupId) return
    const ok = await onCommit(
      modalGroupId,
      selectedCommitIds,
      commitGuestsByCalendar,
      commitAutoSyncEnabled,
    )
    if (ok) {
      closeModal()
    }
  }

  const modalPushedCalendarCount = modalGroupId
    ? pushedCalendarIdsForGroupDay(pushedEvents, modalGroupId, modalDayKey)
        .length
    : 0
  const commitCalendars = useMemo(() => {
    const byId = new Map(writableCalendars.map((c) => [c.id, c]))
    const ordered = commitCalendarOrder
      .map((id) => byId.get(id))
      .filter((calendar): calendar is (typeof writableCalendars)[number] =>
        Boolean(calendar),
      )
    const seen = new Set(commitCalendarOrder)
    for (const calendar of writableCalendars) {
      if (!seen.has(calendar.id)) ordered.push(calendar)
    }
    return ordered
  }, [writableCalendars, commitCalendarOrder])

  return (
    <aside
      className="task-sidebar"
    >
      {(
        <div className="task-list-header">
          <div className="task-list-brand">
            <SettingsMenu
              busy={busy}
              signedIn={signedIn}
              onSignIn={onSignIn}
              onSignOut={onSignOut}
              authDiagnostics={authDiagnostics}
              authSignedIn={authSignedIn}
              authTestRefreshBusy={authTestRefreshBusy}
              onAuthTestRefresh={onAuthTestRefresh}
              blockLibrary={blockLibrary}
              onReplaceBlockLibrary={onReplaceBlockLibrary}
              onOpenArchivedPlans={openArchivedPlans}
              plan={plan}
              onReplacePlan={onReplacePlan ?? (() => {})}
              planArchive={planArchive}
              onReplacePlanArchive={onReplacePlanArchive}
              onShowNotice={onShowNotice}
              onClearNotice={onClearNotice}
              savedCalendarUsers={savedCalendarUsers}
              onReplaceSavedCalendarUsers={onReplaceSavedCalendarUsers}
              settings={settings}
              onReplaceSettings={onReplaceSettings ?? (() => {})}
              targetCalendarId={targetCalendarId}
              onTargetCalendarChange={onTargetCalendarChange}
              calendars={allCalendars}
              writableCalendars={writableCalendars}
              changelogUnread={changelogUnread}
              accountDeletion={accountDeletion}
              accountDeletionLocked={accountDeletionLocked}
              onPreflightAccountDeletion={onPreflightAccountDeletion}
              onConfirmAccountDeletion={onConfirmAccountDeletion}
              onRetryAccountDeletion={onRetryAccountDeletion}
            />
            <h3>Time Block</h3>
          </div>
        </div>
      )}

      <HelpNudge />

      <div
        className="block-groups"
        ref={blockGroupsRef}
        onScrollCapture={noteSidebarScroll}
        onWheelCapture={noteScrollInput}
        onTouchMoveCapture={noteScrollInput}
        onPointerDownCapture={notePointerScrollInput}
        onKeyDownCapture={noteKeyScrollInput}
      >
        {groups.map((group, index) => (
          <BlockGroupPanel
            key={group.id}
            group={group}
            collapsedLabel={group.name?.trim() || unnamedGroupLabels.get(group.id) || 'Unnamed'}
            canDeleteGroup={canDeleteGroup}
            canMoveGroupUp={index > 0}
            canMoveGroupDown={index < groups.length - 1}
            busy={busy}
            pushedEvents={pushedEvents}
            pushSnapshots={pushSnapshots}
            calendarAutoSyncs={calendarAutoSyncs}
            calendarAutoSyncStates={calendarAutoSyncStates}
            editingId={editingId}
            focusedTaskId={focusedTaskId}
            onEditingIdChange={onEditingIdChange}
            onInsertTask={(task, index) => onInsertTask(group.id, task, index)}
            onUpdate={(task) => onUpdate(group.id, task)}
            onRemove={(id) => onRemove(group.id, id)}
            onReorder={(from, to) => onReorder(group.id, from, to)}
            onAnchorChange={(anchor, options) =>
              onAnchorChange(group.id, anchor, options)
            }
            onDeleteGroup={() => onDeleteGroup(group.id)}
            onDuplicateGroup={() => onDuplicateGroup(group.id)}
            onArchiveGroup={() => onArchiveGroup(group.id)}
            onMoveGroupUp={() => onMoveGroup(group.id, 'up')}
            onMoveGroupDown={() => onMoveGroup(group.id, 'down')}
            onSaveCheckpoint={() => onSaveCheckpoint(group.id)}
            onRevertToCheckpoint={() => onRevertToCheckpoint(group.id)}
            onGotDelayed={
              onGotDelayed ? () => onGotDelayed(group.id) : undefined
            }
            onExecutePlan={
              onExecutePlan ? () => handleExecutePlan(group.id) : undefined
            }
            onEndExecution={
              executingGroupId === group.id ? onEndExecution : undefined
            }
            canExecutePlan={
              executingGroupId === group.id ||
              isGroupExecutableNow(
                plan?.groups.find((candidate) => candidate.id === group.id) ??
                  group,
              )
            }
            isExecutingPlan={executingGroupId === group.id}
            runBlockFollow={runBlockFollow}
            runBlockFollowRevision={revealExecutingPlanRevision}
            onIntendedEndChange={
              onIntendedEndChange
                ? (iso) => onIntendedEndChange(group.id, iso)
                : undefined
            }
            onSetGroupEnabled={(enabled) => onSetGroupEnabled(group.id, enabled)}
            onOpenCommit={() => openModal('commit', group.id)}
            onDeleteFromCalendar={() => onDeleteFromCalendar(group.id)}
            onTaskEditPreview={onTaskEditPreview}
            initialPlanNameEditing={newPlanNameEditingGroupId === group.id}
            onRenameGroup={(name) => onSetGroupName(group.id, name)}
            onSetGroupColor={(color) => onSetGroupColor(group.id, color)}
            blockLibrary={blockLibrary}
            onAddFromLibrary={(inputs, index) =>
              onAddBlocks(group.id, inputs, index)
            }
            onAddToLibrary={(task) => {
              setAddToLibraryTask(task)
              setAddToLibraryCategoryId(blockLibrary.categories[0]?.id ?? '')
              setAddToLibraryCategoryName('')
            }}
            onOpenBlockLibrary={() => setBlockLibraryOpen(true)}
            timeStepMinutes={settings.timeStepMinutes}
            defaultBlockMinutes={settings.defaultBlockMinutes}
            defaultAlarmSoundId={settings.defaultAlarmSoundId}
            clockFormat={settings.clockFormat}
            onCustomAddPasteMultiline={
              onCustomAddPasteMultiline
                ? (text, insertIndex) =>
                    onCustomAddPasteMultiline(text, group.id, insertIndex)
                : undefined
            }
          />
        ))}
        {(
          <div className="sidebar-group-actions">
            <button
              type="button"
              className="task-new-group"
              onClick={handleNewPlan}
              disabled={busy}
            >
              New plan +
            </button>
            <button
              type="button"
              className="task-new-group"
              onClick={openArchivedPlans}
              disabled={busy}
            >
              Archived plans
            </button>
          </div>
        )}
      </div>

      {modal === 'commit' && modalGroup && (
        <Modal
          title={calendarCommitLabel(modalIsUpdate, modalPushedCalendarCount)}
          onClose={busy ? () => {} : closeModal}
          dialogClassName="modal-dialog-commit"
        >
          <div className="modal-form modal-form-commit">
            <div
              className="calendar-multi-select"
              role="group"
              aria-label="Calendars"
            >
              {commitCalendars.length === 0 ? (
                <p className="muted calendar-multi-select-empty">
                  Sign in to choose calendars
                </p>
              ) : (
                commitCalendars.map((calendar) => {
                  const checked = selectedCommitIds.includes(calendar.id)
                  return (
                    <CommitCalendarInvite
                      key={calendar.id}
                      calendarId={calendar.id}
                      summary={calendar.summary}
                      checked={checked}
                      busy={busy}
                      savedUsers={savedCalendarUsers}
                      guests={commitGuestsByCalendar[calendar.id] ?? []}
                      lastGuests={
                        commitLastGuestsByCalendar[calendar.id] ?? []
                      }
                      onToggle={(nextChecked) => {
                        setSelectedCommitIds((current) =>
                          nextChecked
                            ? [...current, calendar.id]
                            : current.filter((id) => id !== calendar.id),
                        )
                      }}
                      onGuestsChange={(guests) => {
                        setCommitGuestsByCalendar((current) => ({
                          ...current,
                          [calendar.id]: guests,
                        }))
                      }}
                    />
                  )
                })
              )}
            </div>
            <label
              className={`auto-sync-choice${commitAutoSyncEnabled ? ' is-enabled' : ''}`}
            >
              <input
                type="checkbox"
                checked={commitAutoSyncEnabled}
                disabled={busy}
                onChange={(event) =>
                  setCommitAutoSyncEnabled(event.target.checked)
                }
              />
              <span className="auto-sync-choice-label">
                <AutoSyncIcon />
                Keep calendar up to date with this plan
              </span>
            </label>
            {busy && commitProgress && (
              <div
                className="commit-progress"
                role="status"
                aria-live="polite"
                aria-busy="true"
              >
                <p className="commit-progress-label">{commitProgress.label}</p>
                <div
                  className="commit-progress-track"
                  aria-valuemin={0}
                  aria-valuemax={commitProgress.total}
                  aria-valuenow={commitProgress.current}
                  role="progressbar"
                >
                  <div
                    className="commit-progress-fill"
                    style={{
                      width: `${Math.min(
                        100,
                        (commitProgress.current / Math.max(commitProgress.total, 1)) *
                          100,
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={closeModal}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm task-new-commit"
                onClick={() => void handleCommit()}
                disabled={
                  busy ||
                  (!modalIsUpdate && modalGroup.tasks.length === 0) ||
                  (!modalIsUpdate && selectedCommitIds.length === 0)
                }
              >
                {busy
                  ? modalIsUpdate
                    ? selectedCommitIds.length > 1
                      ? 'Updating calendars'
                      : 'Updating calendar'
                    : selectedCommitIds.length > 1
                      ? 'Adding to calendars'
                      : 'Adding to calendar'
                  : calendarCommitLabel(
                      modalIsUpdate,
                      selectedCommitIds.length > 1
                        ? selectedCommitIds.length
                        : modalPushedCalendarCount,
                    )}
                {!busy && <CalendarIcon />}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {archivedPlansOpen && (
        <ArchivedPlansModal
          archive={planArchive}
          loading={planArchiveLoading}
          onChange={onReplacePlanArchive}
          onAddToHome={handleAddFromArchive}
          onClose={() => setArchivedPlansOpen(false)}
          onShowNotice={onShowNotice}
          onClearNotice={onClearNotice}
          majorUndoSeconds={settings.majorUndoSeconds}
        />
      )}

      {blockLibraryOpen && (
        <BlockLibraryModal
          library={blockLibrary}
          onChange={onReplaceBlockLibrary}
          onClose={() => {
            setBlockLibraryOpen(false)
            setLibraryFocusBlockId(null)
          }}
          onShowNotice={onShowNotice}
          onClearNotice={onClearNotice}
          focusBlockId={libraryFocusBlockId ?? undefined}
          quickUndoSeconds={settings.quickUndoSeconds}
          majorUndoSeconds={settings.majorUndoSeconds}
          defaultAlarmSoundId={settings.defaultAlarmSoundId}
        />
      )}

      {addToLibraryTask && (
        <Modal
          title="Add to block library"
          onClose={() => setAddToLibraryTask(null)}
        >
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (blockLibrary.categories.length > 0) return
              const category = {
                id: crypto.randomUUID(),
                name: addToLibraryCategoryName.trim() || 'Untitled',
                blocks: [],
              }
              onReplaceBlockLibrary(
                touchBlockLibrary([...blockLibrary.categories, category]),
              )
              setAddToLibraryCategoryId(category.id)
              setAddToLibraryCategoryName('')
            }}
          >
            {blockLibrary.categories.length === 0 ? (
              <label>
                <span>Category name</span>
                <input
                  value={addToLibraryCategoryName}
                  onChange={(e) => setAddToLibraryCategoryName(e.target.value)}
                  placeholder="Morning"
                  autoFocus
                />
              </label>
            ) : (
              <label>
                <span>Category</span>
                <select
                  value={addToLibraryCategoryId}
                  onChange={(e) => setAddToLibraryCategoryId(e.target.value)}
                  autoFocus
                >
                  {blockLibrary.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name.trim() || 'Untitled'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setAddToLibraryTask(null)}
              >
                Cancel
              </button>
              {blockLibrary.categories.length === 0 ? (
                <button type="submit" className="btn btn-primary btn-sm">
                  Create category
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={!addToLibraryCategoryId}
                    onClick={() => {
                      saveTaskToLibrary(addToLibraryTask, addToLibraryCategoryId, false)
                    }}
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!addToLibraryCategoryId}
                    onClick={() => {
                      saveTaskToLibrary(addToLibraryTask, addToLibraryCategoryId, true)
                    }}
                  >
                    Add and open library
                  </button>
                </>
              )}
            </div>
          </form>
        </Modal>
      )}

    </aside>
  )

  function saveTaskToLibrary(
    task: Task,
    categoryId: string,
    openLibrary: boolean,
  ) {
    const block = createSavedBlock({
      title: task.title,
      durationMinutes: task.durationMinutes,
      empty: isTaskEmpty(task) || undefined,
      note: optionalNote(task.note),
      alarms: task.alarms,
      location: optionalLocation(task.location),
      color: task.color,
    })
    onReplaceBlockLibrary(
      touchBlockLibrary(
        blockLibrary.categories.map((category) =>
          category.id === categoryId
            ? { ...category, blocks: [...category.blocks, block] }
            : category,
        ),
      ),
    )
    setAddToLibraryTask(null)
    onShowNotice?.('Added to block library.')
    if (openLibrary) {
      setLibraryFocusBlockId(block.id)
      setBlockLibraryOpen(true)
    }
  }
}

export type BlockGroupPanelProps = {
  group: BlockGroup
  collapsedLabel: string
  canDeleteGroup: boolean
  canMoveGroupUp: boolean
  canMoveGroupDown: boolean
  busy?: boolean
  pushedEvents: PushedEvent[]
  pushSnapshots: PushSnapshot[]
  calendarAutoSyncs?: CalendarAutoSync[]
  calendarAutoSyncStates?: CalendarAutoSyncStateMap
  editingId: string | null
  focusedTaskId?: string | null
  onEditingIdChange: (id: string | null) => void
  onInsertTask: (task: Task, index: number) => void
  onUpdate: (task: Task) => void
  onRemove: (id: string) => void
  onReorder: (fromIndex: number, toIndex: number) => void
  onAnchorChange: (anchor: StackAnchor, options?: AnchorChangeOptions) => void
  onDeleteGroup: () => void
  onDuplicateGroup: () => void
  onArchiveGroup: () => void
  onMoveGroupUp: () => void
  onMoveGroupDown: () => void
  onSaveCheckpoint: () => void
  onRevertToCheckpoint: () => void
  onGotDelayed?: () => void
  onExecutePlan?: () => void
  /** When provided while executing, the start button becomes "End plan". */
  onEndExecution?: () => void
  canExecutePlan?: boolean
  isExecutingPlan?: boolean
  runBlockFollow?: RunBlockFollowControls
  runBlockFollowRevision?: number
  onIntendedEndChange?: (intendedEndAt: string) => void
  onSetGroupEnabled: (enabled: boolean) => void
  onOpenCommit: () => void
  onDeleteFromCalendar: () => void
  onTaskEditPreview: (preview: {
    groupId: string
    taskId: string
    title: string
    durationMinutes: number
    empty?: boolean
    color?: string
  } | null) => void
  initialPlanNameEditing?: boolean
  onRenameGroup: (name: string) => void
  onSetGroupColor: (color: string | undefined) => void
  blockLibrary: BlockLibrary
  onAddFromLibrary: (inputs: Omit<Task, 'id'>[], index?: number) => void
  onAddToLibrary: (task: Task) => void
  onOpenBlockLibrary?: () => void
  /** Raise portalled menus above a modal when this panel is embedded in one. */
  menuOverModal?: boolean
  timeStepMinutes?: number
  defaultBlockMinutes?: number
  defaultAlarmSoundId?: string
  clockFormat?: ClockFormat
  /** Pasted multi-line text in the Custom title field (bulk-entry seam). */
  onCustomAddPasteMultiline?: (
    text: string,
    insertIndex: number | null,
  ) => void
}

function GroupColorMenuItem({
  value,
  disabled,
  onChange,
  onPicked,
}: {
  value?: string
  disabled?: boolean
  onChange: (color: string | undefined) => void
  onPicked: () => void
}) {
  return (
    <div className="calendar-menu-color" role="group" aria-label="Plan color">
      <span className="calendar-menu-color-label">Plan color</span>
      <ColorSwatchGrid
        presets={PLAN_COLOR_PRESETS}
        value={value}
        resetColor={DEFAULT_GROUP_COLOR}
        resetLabel="Default color"
        customValue={
          value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : DEFAULT_GROUP_COLOR
        }
        disabled={disabled}
        onPick={(color) => {
          onChange(color)
          onPicked()
        }}
        onPreview={onChange}
      />
    </div>
  )
}

/** Run on pointer down so a scroll-repositioned menu still activates. */
function planMenuItemProps(run: () => void) {
  return {
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      swallowNextClick()
      run()
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      run()
    },
  }
}

/** Scroll-edge hints: flag hidden rows below the fold / scrolled off top. */
function markListScrollEdges(list: HTMLUListElement) {
  list.classList.toggle(
    'list-has-below',
    list.scrollTop + list.clientHeight < list.scrollHeight - 1,
  )
  list.classList.toggle('list-has-above', list.scrollTop > 1)
}

export function BlockGroupPanel({
  group,
  collapsedLabel,
  canDeleteGroup,
  canMoveGroupUp,
  canMoveGroupDown,
  busy,
  pushedEvents,
  pushSnapshots,
  calendarAutoSyncs = [],
  calendarAutoSyncStates = {},
  editingId,
  focusedTaskId = null,
  onEditingIdChange,
  onInsertTask,
  onUpdate,
  onRemove,
  onReorder,
  onAnchorChange,
  onDeleteGroup,
  onDuplicateGroup,
  onArchiveGroup,
  onMoveGroupUp,
  onMoveGroupDown,
  onSaveCheckpoint,
  onRevertToCheckpoint,
  onGotDelayed,
  onExecutePlan,
  onEndExecution,
  canExecutePlan = false,
  isExecutingPlan = false,
  runBlockFollow,
  runBlockFollowRevision = 0,
  onIntendedEndChange,
  onSetGroupEnabled,
  onOpenCommit,
  onDeleteFromCalendar,
  onTaskEditPreview,
  initialPlanNameEditing = false,
  onRenameGroup,
  onSetGroupColor,
  blockLibrary,
  onAddFromLibrary,
  onAddToLibrary,
  onOpenBlockLibrary,
  menuOverModal = false,
  timeStepMinutes = 5,
  defaultBlockMinutes = 30,
  defaultAlarmSoundId,
  clockFormat,
  onCustomAddPasteMultiline,
}: BlockGroupPanelProps) {
  const clockFmt = resolveClockFormat(clockFormat)
  const { tasks, anchor } = group
  const enabled = isGroupEnabled(group)
  const occurrenceNow = new Date()
  const anchorPinned = isAnchorPinCurrent(group, occurrenceNow)
  const occurrenceDisplayAnchor = anchorPinned
    ? anchor
    : occurrenceAnchorForNow(
        tasks,
        anchor,
        occurrenceNow,
        group.intendedEndAt,
      )
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [touchDragPreview, setTouchDragPreview] = useState<{
    task: Task
    x: number
    y: number
  } | null>(null)
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const handleTaskDropRef = useRef<(insertAt: number, from: number) => void>(
    () => {},
  )
  const [insertDragSource, setInsertDragSource] = useState<
    'library' | 'custom' | null
  >(null)
  const [dropLineIndex, setDropLineIndex] = useState<number | null>(null)
  const [pendingInsertIndex, setPendingInsertIndex] = useState<number | null>(
    null,
  )
  const [listMenuOpen, setListMenuOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [librarySelection, setLibrarySelection] = useState<string[]>([])
  const [libraryFilter, setLibraryFilter] = useState('')
  const [libraryHighlight, setLibraryHighlight] = useState<number | null>(null)
  const libraryFilterRef = useRef<HTMLInputElement>(null)
  const [focusNoteOnEdit, setFocusNoteOnEdit] = useState(false)
  const [focusLocationOnEdit, setFocusLocationOnEdit] = useState(false)
  const [customCreationId, setCustomCreationId] = useState<string | null>(null)
  const [planNameEditing, setPlanNameEditing] = useState(initialPlanNameEditing)
  const [planNameInput, setPlanNameInput] = useState(() =>
    initialPlanNameEditing ? (group.name ?? '') : '',
  )
  const planNameInputRef = useRef<HTMLInputElement>(null)

  const listRef = useRef<HTMLUListElement>(null)
  const listMenuRef = useRef<HTMLDivElement>(null)
  const addRowElementRef = useRef<HTMLDivElement | null>(null)
  const addRowObserverRef = useRef<ResizeObserver | null>(null)

  const fitAddRow = useCallback(() => {
    const row = addRowElementRef.current
    if (!row) return
    row.classList.remove(...ADD_ROW_FIT_CLASSES)
    row.style.removeProperty('--task-new-trigger-gap')
    if (!row.clientWidth) return
    const triggers = row.querySelector<HTMLElement>('.task-new-triggers')
    const maxGap = triggers
      ? parseFloat(getComputedStyle(triggers).gap)
      : undefined
    balanceAddRowTriggerGap(row, maxGap)
    for (const fitClass of ADD_ROW_FIT_CLASSES) {
      if (row.scrollWidth <= row.clientWidth + 1) break
      row.classList.add(fitClass)
    }
    balanceAddRowTriggerGap(row, maxGap)
  }, [])

  const addRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      addRowObserverRef.current?.disconnect()
      addRowObserverRef.current = null
      addRowElementRef.current = el
      if (!el) return
      fitAddRow()
      if (typeof ResizeObserver !== 'undefined') {
        let lastWidth = el.getBoundingClientRect().width
        const observer = new ResizeObserver(() => {
          const width = el.getBoundingClientRect().width
          if (Math.abs(width - lastWidth) < 0.5) return
          lastWidth = width
          fitAddRow()
        })
        observer.observe(el)
        addRowObserverRef.current = observer
      }
    },
    [fitAddRow],
  )

  useLayoutEffect(() => {
    if (listRef.current) markListScrollEdges(listRef.current)
    fitAddRow()
  })

  useEffect(() => {
    if (customCreationId != null && editingId !== customCreationId) {
      setCustomCreationId(null)
    }
  }, [customCreationId, editingId])

  useEffect(() => {
    const list = listRef.current
    if (!list || window.matchMedia('(pointer: coarse)').matches) return
    return autoScrollForElements({
      element: list,
      canScroll: ({ source }) =>
        source.data.type === 'task' &&
        source.data.groupId === group.id,
    })
  }, [group.id])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    return dropTargetForElements({
      element: list,
      canDrop: ({ source }) =>
        source.data.type === 'task' &&
        source.data.groupId === group.id,
      getData: () => ({ type: 'task-list', groupId: group.id }),
    })
  }, [group.id])

  useEffect(() => {
    const list = listRef.current
    if (!list || window.matchMedia('(pointer: coarse)').matches) return
    const cleanups: Array<() => void> = []
    list.querySelectorAll<HTMLElement>('[data-task-id]').forEach((card) => {
      if (card.dataset.taskDraggable !== 'true') return
      const taskId = card.dataset.taskId
      const index = Number(card.dataset.taskIndex)
      if (!taskId || !Number.isInteger(index)) return
      cleanups.push(
        draggable({
          element: card,
          getInitialData: () => ({
            type: 'task',
            groupId: group.id,
            taskId,
          }),
        }),
      )
      cleanups.push(
        dropTargetForElements({
          element: card,
          canDrop: ({ source }) =>
            source.data.type === 'task' &&
            source.data.groupId === group.id,
          getData: ({ input, element }) =>
            attachClosestEdge(
              { type: 'task', groupId: group.id, taskId, index },
              { input, element, allowedEdges: ['top', 'bottom'] },
            ),
        }),
      )
    })
    return () => cleanups.forEach((cleanup) => cleanup())
  }, [group.id, tasks, editingId])

  useEffect(() => {
    return monitorForElements({
      canMonitor: ({ source }) =>
        source.data.type === 'task' &&
        source.data.groupId === group.id,
      onDragStart({ source }) {
        const data = source.data as {
          type?: string
          groupId?: string
          taskId?: string
        }
        if (
          data.type !== 'task' ||
          data.groupId !== group.id ||
          !data.taskId
        ) {
          return
        }
        const index = tasksRef.current.findIndex((task) => task.id === data.taskId)
        setDragIndex(index >= 0 ? index : null)
        setDropLineIndex(index >= 0 ? index : null)
      },
      onDrag({ source, location }) {
        const sourceData = source.data as {
          type?: string
          groupId?: string
        }
        if (
          sourceData.type !== 'task' ||
          sourceData.groupId !== group.id
        ) {
          return
        }
        const target = location.current.dropTargets[0]
        const data = target?.data as
          | {
              type?: string
              groupId?: string
              index?: number
              taskId?: string
              closestEdge?: 'top' | 'bottom'
            }
          | undefined
        if (!data || data.groupId !== group.id) {
          setDropLineIndex(null)
          return
        }
        if (data.type === 'task-list') {
          setDropLineIndex(tasksRef.current.length)
        } else if (data.type === 'task' && data.index != null) {
          setDropLineIndex(
            data.index + (extractClosestEdge(data) === 'bottom' ? 1 : 0),
          )
        }
      },
      onDrop({ source, location }) {
        const sourceData = source.data as {
          type?: string
          groupId?: string
          taskId?: string
        }
        if (
          sourceData.type === 'task' &&
          sourceData.groupId === group.id &&
          sourceData.taskId
        ) {
          const target = location.current.dropTargets[0]
          const data = target?.data as
            | {
                type?: string
                groupId?: string
                index?: number
                closestEdge?: 'top' | 'bottom'
              }
            | undefined
          if (data?.groupId === group.id) {
            const insertAt =
              data.type === 'task-list'
                ? tasksRef.current.length
                : data.index != null
                  ? data.index + (extractClosestEdge(data) === 'bottom' ? 1 : 0)
                  : null
            const from = tasksRef.current.findIndex((task) => task.id === sourceData.taskId)
            if (insertAt != null && from >= 0) {
              handleTaskDropRef.current(insertAt, from)
            }
          }
        }
        setDragIndex(null)
        setDropLineIndex(null)
        dropLineIndexRef.current = null
      },
    })
  }, [group.id])
  const listMenu = useFixedMenu({
    open: listMenuOpen,
    align: 'end',
    constrainHeight: true,
    onClose: () => setListMenuOpen(false),
  })
  const libraryMenuRef = useRef<HTMLDivElement>(null)
  const libraryMenu = useFixedMenu({
    open: libraryOpen,
    align: 'start',
    constrainHeight: true,
    matchTriggerWidth: true,
    minWidth: 224,
    maxWidth: 288,
    onClose: () => {
      setLibraryOpen(false)
      setPendingInsertIndex(null)
    },
  })
  const dropLineIndexRef = useRef<number | null>(null)
  const insertDragSourceRef = useRef<'library' | 'custom' | null>(null)
  const insertDragXRef = useRef(0)
  const insertDragYRef = useRef(0)
  const suppressClickRef = useRef(false)
  const tasksLengthRef = useRef(tasks.length)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [wasExecutingPlan, setWasExecutingPlan] = useState(isExecutingPlan)
  if (wasExecutingPlan !== isExecutingPlan) {
    setWasExecutingPlan(isExecutingPlan)
    if (isExecutingPlan) setNowMs(Date.now())
  }
  const dropLineActive = dragIndex !== null || insertDragSource !== null

  useEffect(() => {
    if (!isExecutingPlan) return
    // 1s so the current row's elapsed-fraction fill creeps smoothly.
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000)
    return () => window.clearInterval(id)
  }, [isExecutingPlan])

  useEffect(() => {
    dropLineIndexRef.current = dropLineIndex
  }, [dropLineIndex])

  useEffect(() => {
    if (!libraryOpen) {
      setLibraryFilter('')
      setLibraryHighlight(null)
      return
    }
    // Desktop gets a ready-to-type filter; on touch, autofocus would pop the
    // keyboard over the picker.
    if (window.matchMedia('(pointer: coarse)').matches) return
    libraryFilterRef.current?.focus()
  }, [libraryOpen])

  useEffect(() => {
    tasksLengthRef.current = tasks.length
  }, [tasks.length])

  useEffect(() => {
    if (!focusedTaskId || !tasks.some((t) => t.id === focusedTaskId)) return
    const card = listRef.current?.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(focusedTaskId)}"]`,
    )
    if (card) scrollTaskIntoViewWithMargin(card)
  }, [focusedTaskId, tasks])

  useEffect(() => {
    if (!editingId) return
    if (!tasks.some((t) => t.id === editingId)) return
    const card = listRef.current?.querySelector(
      `[data-task-id="${CSS.escape(editingId)}"]`,
    )
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [editingId, tasks])

  useEffect(() => {
    if (!planNameEditing) return
    planNameInputRef.current?.focus()
    planNameInputRef.current?.select()
  }, [planNameEditing])

  function handleColorChange(next: string | undefined) {
    onSetGroupColor(
      next == null || next === DEFAULT_GROUP_COLOR ? undefined : next,
    )
  }

  function toggleLibraryBlock(categoryId: string, blockId: string) {
    const key = blockLibraryKey(categoryId, blockId)
    setLibrarySelection((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key)
      return [...prev, key]
    })
  }

  const libraryQuery = libraryFilter.trim().toLowerCase()
  const visibleLibraryCategories = libraryQuery
    ? blockLibrary.categories
        .map((category) => ({
          ...category,
          blocks: category.blocks.filter((block) =>
            block.title.toLowerCase().includes(libraryQuery),
          ),
        }))
        .filter((category) => category.blocks.length > 0)
    : blockLibrary.categories

  const visibleLibraryBlocks = visibleLibraryCategories.flatMap((category) =>
    category.blocks.map((block) => ({
      key: blockLibraryKey(category.id, block.id),
      categoryId: category.id,
      blockId: block.id,
    })),
  )
  const libraryHighlightKey =
    libraryHighlight == null
      ? null
      : (visibleLibraryBlocks[libraryHighlight]?.key ?? null)

  function moveLibraryHighlight(delta: 1 | -1) {
    const len = visibleLibraryBlocks.length
    if (len === 0) return
    const next =
      libraryHighlight == null
        ? delta > 0
          ? 0
          : len - 1
        : (libraryHighlight + delta + len) % len
    setLibraryHighlight(next)
    const el = libraryMenu.dropdownRef.current?.querySelector<HTMLElement>(
      `[data-picker-key="${CSS.escape(visibleLibraryBlocks[next].key)}"]`,
    )
    el?.scrollIntoView({ block: 'nearest' })
  }

  function handleLibraryFilterKeyDown(
    e: React.KeyboardEvent<HTMLInputElement>,
  ) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      moveLibraryHighlight(e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (e.key === 'Enter') {
      if (libraryHighlight == null) return
      e.preventDefault()
      const target = visibleLibraryBlocks[libraryHighlight]
      if (target) toggleLibraryBlock(target.categoryId, target.blockId)
    }
  }

  function handleAddFromLibrary() {
    const blocks = resolveSavedBlocksFromKeys(blockLibrary, librarySelection)
    if (blocks.length === 0) return
    onAddFromLibrary(
      blocks.map(snapshotTaskFields),
      pendingInsertIndex ?? tasks.length,
    )
    setLibrarySelection([])
    setPendingInsertIndex(null)
    setLibraryOpen(false)
  }

  function startPlanNameEditing() {
    setPlanNameInput(group.name ?? '')
    setPlanNameEditing(true)
  }

  function savePlanNameEditing() {
    if (!planNameEditing) return
    const nextName = planNameInput.trim()
    if (nextName !== (group.name?.trim() ?? '')) {
      onRenameGroup(planNameInput)
    }
    setPlanNameEditing(false)
  }

  function handlePlanNameSubmit(e: React.FormEvent) {
    e.preventDefault()
    savePlanNameEditing()
  }

  function handlePlanNameBlur(e: React.FocusEvent<HTMLInputElement>) {
    if (
      e.relatedTarget instanceof HTMLElement &&
      e.currentTarget.form?.contains(e.relatedTarget)
    ) {
      return
    }
    savePlanNameEditing()
  }

  function renderPlanNameEditor() {
    return (
      <form className="plan-name-editor" onSubmit={handlePlanNameSubmit}>
        <input
          ref={planNameInputRef}
          className="plan-name-input"
          value={planNameInput}
          onChange={(e) => setPlanNameInput(e.target.value)}
          onBlur={handlePlanNameBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              savePlanNameEditing()
              return
            }
            if (e.key !== 'Escape') return
            e.preventDefault()
            setPlanNameEditing(false)
          }}
          placeholder='ex. "Workday Morning"'
          aria-label="Plan name"
          disabled={busy}
        />
        <button
          type="submit"
          className="btn btn-primary btn-icon plan-name-save"
          aria-label="Save plan name"
          title="Save plan name"
          disabled={busy}
          onMouseDown={(e) => e.preventDefault()}
        >
          <FinishedCheckIcon />
        </button>
      </form>
    )
  }

  function renderPlanNameEditTrigger() {
    return (
      <button
        type="button"
        className="btn btn-text btn-icon plan-name-edit-trigger"
        aria-label="Rename plan"
        title="Rename plan"
        disabled={busy}
        onClick={startPlanNameEditing}
      >
        <EditIcon />
      </button>
    )
  }

  function handlePowerChange(nextEnabled: boolean) {
    onSetGroupEnabled(nextEnabled)
  }

  const resolved = useMemo(
    () => resolveStack(tasks, anchor),
    [tasks, anchor],
  )
  const intendedEndDayOffset = group.intendedEndAt
    ? localDayOffset(
        new Date(occurrenceDisplayAnchor.at),
        new Date(group.intendedEndAt),
      )
    : 0
  const alarmIssueTasks = useMemo(() => taskAlarmIssueKinds(group), [group])
  const activeResolved = useMemo(
    () => resolved.filter((task) => !isTaskDisabled(task)),
    [resolved],
  )
  const currentTaskId =
    isExecutingPlan
      ? (activeResolved.find(
          (task) =>
            task.start.getTime() <= nowMs && nowMs < task.end.getTime(),
        )?.id ?? null)
      : null
  const followTaskId =
    isExecutingPlan
      ? (currentTaskId ??
        activeResolved.find((task) => task.start.getTime() > nowMs)?.id ??
        null)
      : null
  const followTaskKey = followTaskId
    ? `${followTaskId}:${currentTaskId === followTaskId ? 'live' : 'upcoming'}`
    : null
  const runBlockFollowStateRef = useRef({
    executing: false,
    previousTaskKey: null as string | null,
    revision: runBlockFollowRevision,
    pending: false,
    frame: null as number | null,
  })

  useLayoutEffect(() => {
    const state = runBlockFollowStateRef.current
    if (!isExecutingPlan) {
      state.executing = false
      state.previousTaskKey = null
      state.pending = false
      return
    }

    const becameExecuting = !state.executing
    state.executing = true
    const revisionChanged = state.revision !== runBlockFollowRevision
    if (revisionChanged) state.revision = runBlockFollowRevision
    const taskChanged = state.previousTaskKey !== followTaskKey
    state.previousTaskKey = followTaskKey
    if (becameExecuting || revisionChanged || taskChanged) {
      state.pending = true
    }
    if (!state.pending || !enabled) return
    if (!followTaskId || runBlockFollow?.isSuppressed()) {
      state.pending = false
      return
    }

    if (state.frame != null) window.cancelAnimationFrame(state.frame)
    state.frame = window.requestAnimationFrame(() => {
      state.frame = null
      state.pending = false
      const list = listRef.current
      if (list) centerTaskInList(list, followTaskId)
    })
  }, [
    enabled,
    isExecutingPlan,
    followTaskId,
    followTaskKey,
    runBlockFollow,
    runBlockFollowRevision,
  ])

  useEffect(() => {
    const state = runBlockFollowStateRef.current
    return () => {
      if (state.frame != null) window.cancelAnimationFrame(state.frame)
    }
  }, [])
  const stackBoundaryOffsets = stackBoundaryDayOffsets(
    { tasks, anchor: occurrenceDisplayAnchor },
    occurrenceNow,
  )
  const dayOffsetTitle = (offset: number) =>
    offset === 1
      ? 'tomorrow'
      : offset === -1
        ? 'yesterday'
        : offset > 1
          ? `${offset} days after today`
          : `${-offset} days before today`
  const stackSummary =
    activeResolved.length === 0 || !stackBoundaryOffsets ? null : (
      <>
        <span>
          {formatClockTime(activeResolved[0]!.start, clockFmt)}
          {stackBoundaryOffsets.start !== 0 && (
            <sup
              className="task-range-day-offset"
              title={`This start time is ${dayOffsetTitle(stackBoundaryOffsets.start)}`}
            >
              {stackBoundaryOffsets.start > 0
                ? `+${stackBoundaryOffsets.start}`
                : stackBoundaryOffsets.start}
            </sup>
          )}
        </span>{' '}
        –{' '}
        <span>
          {formatClockTime(activeResolved[activeResolved.length - 1]!.end, clockFmt)}
          {stackBoundaryOffsets.end !== 0 && (
            <span
              className="task-range-day-offset"
              title={`This end time is ${dayOffsetTitle(stackBoundaryOffsets.end)}`}
            >
              {stackBoundaryOffsets.end > 0
                ? `+${stackBoundaryOffsets.end}`
                : stackBoundaryOffsets.end}
            </span>
          )}
        </span>
      </>
    )
  const dayKey = stackDayKey(tasks, anchor)
  const autoSyncKey = calendarAutoSyncKey(group.id, dayKey)
  const autoSyncEnabled = hasCalendarAutoSync(
    calendarAutoSyncs,
    group.id,
    dayKey,
  )
  const autoSyncState = autoSyncEnabled
    ? calendarAutoSyncStates[autoSyncKey]
    : undefined
  const autoSyncing = autoSyncState?.status === 'syncing'
  const autoSyncPending = autoSyncState?.status === 'pending'
  const autoSyncFailed = autoSyncState?.status === 'error'
  const autoSyncError = autoSyncFailed ? autoSyncState?.message : undefined
  const onCalendar = hasPushedGroupOnDay(pushedEvents, group.id, dayKey)
  const isUpdate = onCalendar
  const pushedCalendarIds = pushedCalendarIdsForGroupDay(
    pushedEvents,
    group.id,
    dayKey,
  )
  const commitLabel = calendarCommitLabel(isUpdate, pushedCalendarIds.length)
  const pushFingerprint = useMemo(
    () => stackPushFingerprint(resolved),
    [resolved],
  )
  const pushUnchanged =
    isUpdate &&
    pushedCalendarIds.every((calendarId) =>
      isPushUnchanged(
        pushSnapshots,
        calendarId,
        group.id,
        dayKey,
        pushFingerprint,
      ),
    )
  const commitButtonPrimary = !autoSyncEnabled && isUpdate && !pushUnchanged
  const commitButtonClass = [
    'btn btn-sm task-new-commit',
    commitButtonPrimary ? 'btn-primary' : 'btn-ghost',
    !autoSyncEnabled && pushUnchanged ? 'is-appearance-disabled' : '',
    autoSyncEnabled ? 'task-new-commit-autosync' : '',
    autoSyncPending ? 'has-auto-sync-pending' : '',
    autoSyncFailed ? 'has-auto-sync-error' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const commitButtonTitle = autoSyncFailed
    ? `Automatic sync failed${autoSyncError ? `: ${autoSyncError}` : ''} — open to retry.`
    : autoSyncing
      ? 'Keeping Google Calendar up to date…'
      : autoSyncPending
        ? 'Google Calendar is behind — sync is scheduled or paused until editing finishes'
        : autoSyncEnabled
          ? 'Automatic calendar sync is on — open to change calendars or turn it off'
          : pushUnchanged
            ? 'Already up to date — open to change calendars'
            : isUpdate
              ? 'Push these changes to Google Calendar'
              : undefined
  const endStatus = isExecutingPlan ? getStackEndStatus(group) : null
  const stackEndMs = isExecutingPlan
    ? (activeResolved.at(-1) ?? resolved.at(-1))?.end.getTime() ?? null
    : null
  const hasEnded = stackEndMs != null && nowMs >= stackEndMs
  const endingVerb = hasEnded ? 'Ended' : 'Ending'
  const groupStyle = {
    ['--group-accent' as string]: groupSidebarAccentColor(group.color),
  }

  useEffect(() => {
    if (!isExecutingPlan || stackEndMs == null || hasEnded) return
    const delay = Math.max(0, stackEndMs - Date.now()) + 25
    const id = window.setTimeout(() => setNowMs(Date.now()), delay)
    return () => window.clearTimeout(id)
  }, [isExecutingPlan, stackEndMs, hasEnded])
  const totalDurationMinutes = stackDurationMinutes(tasks)
  const hasCheckpointDrift = Boolean(
    group.checkpoint &&
      !groupMatchesCheckpoint(
        { tasks, anchor },
        group.checkpoint,
      ),
  )
  const showSaveCheckpoint = !group.checkpoint || hasCheckpointDrift

  function renderListMenuDropdown() {
    return (
      <FixedMenuPortal
        open={listMenuOpen}
        dropdownRef={listMenu.dropdownRef}
        style={listMenu.style}
        className={`task-new-menu-dropdown${menuOverModal ? ' is-over-modal' : ''}`}
      >
        {enabled && showSaveCheckpoint && (
          <>
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              disabled={busy || tasks.length === 0}
              {...planMenuItemProps(() => {
                setListMenuOpen(false)
                onSaveCheckpoint()
              })}
            >
              {group.checkpoint ? 'Update default' : 'Save as default'}
            </button>
            <div className="calendar-menu-sep" role="separator" />
          </>
        )}
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          disabled={busy}
          {...planMenuItemProps(() => {
            setListMenuOpen(false)
            startPlanNameEditing()
          })}
        >
          Rename
        </button>
        <GroupColorMenuItem
          value={group.color?.trim() || undefined}
          disabled={busy}
          onChange={handleColorChange}
          onPicked={() => setListMenuOpen(false)}
        />
        {(canMoveGroupUp || canMoveGroupDown) && (
          <>
            <div className="calendar-menu-sep" role="separator" />
            {canMoveGroupUp && (
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                disabled={busy}
                {...planMenuItemProps(() => {
                  setListMenuOpen(false)
                  onMoveGroupUp()
                })}
              >
                Move up
              </button>
            )}
            {canMoveGroupDown && (
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                disabled={busy}
                {...planMenuItemProps(() => {
                  setListMenuOpen(false)
                  onMoveGroupDown()
                })}
              >
                Move down
              </button>
            )}
          </>
        )}
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          disabled={busy}
          {...planMenuItemProps(() => {
            setListMenuOpen(false)
            onDuplicateGroup()
          })}
        >
          Duplicate
        </button>
        {(
          <>
            <div className="calendar-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              disabled={busy || !canDeleteGroup || isExecutingPlan}
              title={
                isExecutingPlan
                  ? 'End run first.'
                  : !canDeleteGroup
                    ? 'Keep at least one plan.'
                    : undefined
              }
              {...planMenuItemProps(() => {
                setListMenuOpen(false)
                onArchiveGroup()
              })}
            >
              Archive
            </button>
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              disabled={busy || !canDeleteGroup}
              {...planMenuItemProps(() => {
                setListMenuOpen(false)
                onDeleteGroup()
              })}
            >
              Delete
            </button>
          </>
        )}
        {enabled && (
          <>
            <div className="calendar-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              className="calendar-menu-item"
              disabled={busy || !onCalendar}
              {...planMenuItemProps(() => {
                setListMenuOpen(false)
                void onDeleteFromCalendar()
              })}
            >
              Delete from calendar
            </button>
          </>
        )}
      </FixedMenuPortal>
    )
  }

  function renderListMenu() {
    return (
      <div className="task-new-menu" ref={listMenuRef}>
        <button
          type="button"
          ref={listMenu.triggerRef}
          className="btn btn-text btn-icon task-new-menu-btn"
          aria-label="Plan options"
          aria-expanded={listMenuOpen}
          aria-haspopup="true"
          disabled={busy}
          onClick={() => setListMenuOpen((open) => !open)}
        >
          ···
        </button>
        {renderListMenuDropdown()}
      </div>
    )
  }

  function handleDropAt(insertAt: number, from: number) {
    setDragIndex(null)
    setDropLineIndex(null)
    const len = tasksLengthRef.current
    if (!Number.isInteger(from) || from < 0 || from >= len) return
    if (insertAt === from || insertAt === from + 1) return
    const to = from < insertAt ? insertAt - 1 : insertAt
    onReorder(from, to)
  }
  handleTaskDropRef.current = handleDropAt

  function lineIndexFromY(clientY: number): number {
    const list = listRef.current
    if (!list) return 0
    const cards = list.querySelectorAll<HTMLElement>('[data-task-index]')
    for (let i = 0; i < cards.length; i++) {
      const rect = cards[i]!.getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) return i
    }
    return cards.length
  }

  function insertionIndexAtPoint(clientX: number, clientY: number): number | null {
    const list = listRef.current
    if (!list) return null
    const rect = list.getBoundingClientRect()
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return null
    }
    return lineIndexFromY(clientY)
  }

  function showDropLineAt(index: number): boolean {
    if (dropLineIndex !== index || !dropLineActive) return false
    return dragIndex === null || (index !== dragIndex && index !== dragIndex + 1)
  }

  function beginTaskTouchDrag(
    e: React.PointerEvent<HTMLElement>,
    index: number,
  ) {
    if (e.pointerType !== 'touch') return
    suppressClickRef.current = false
    const rect = e.currentTarget.getBoundingClientRect()
    const grabOffsetX = e.clientX - rect.left
    const grabOffsetY = e.clientY - rect.top
    insertDragXRef.current = e.clientX
    insertDragYRef.current = e.clientY
    attachReorderDragListeners({
      handle: e.currentTarget,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      shouldActivateMove: (dx, dy) => Math.abs(dy) >= Math.abs(dx),
      onActivate: () => {
        const task = tasksRef.current[index]
        if (!task) return
        dropLineIndexRef.current = index
        setDragIndex(index)
        setDropLineIndex(index)
        setTouchDragPreview({
          task,
          x: e.clientX - grabOffsetX,
          y: e.clientY - grabOffsetY,
        })
        document.body.classList.add('is-task-reordering')
      },
      onMove: (ev) => {
        setTouchDragPreview((preview) =>
          preview
            ? {
                ...preview,
                x: ev.clientX - grabOffsetX,
                y: ev.clientY - grabOffsetY,
              }
            : preview,
        )
        insertDragXRef.current = ev.clientX
        insertDragYRef.current = ev.clientY
        const nextLine = insertionIndexAtPoint(ev.clientX, ev.clientY)
        if (dropLineIndexRef.current !== nextLine) {
          dropLineIndexRef.current = nextLine
          setDropLineIndex(nextLine)
        }
      },
      onEnd: (ev, didActivate) => {
        const insertAt = didActivate
          ? insertionIndexAtPoint(ev.clientX, ev.clientY)
          : null
        if (insertAt != null) handleDropAt(insertAt, index)
        document.body.classList.remove('is-task-reordering')
        setTouchDragPreview(null)
        setDragIndex(null)
        setDropLineIndex(null)
        dropLineIndexRef.current = null
      },
      onSuppressClick: () => {
        suppressClickRef.current = true
      },
      autoScroll: true,
      onAutoScroll: (clientY) => {
        setTouchDragPreview((preview) =>
          preview
            ? {
                ...preview,
                x: insertDragXRef.current - grabOffsetX,
                y: clientY - grabOffsetY,
              }
            : preview,
        )
        const nextLine = insertionIndexAtPoint(insertDragXRef.current, clientY)
        if (dropLineIndexRef.current !== nextLine) {
          dropLineIndexRef.current = nextLine
          setDropLineIndex(nextLine)
        }
      },
    })
  }

  function beginInsertDrag(
    e: React.PointerEvent<HTMLButtonElement>,
    source: 'library' | 'custom',
  ) {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    suppressClickRef.current = false
    insertDragSourceRef.current = null
    insertDragXRef.current = e.clientX
    insertDragYRef.current = e.clientY

    attachReorderDragListeners({
      handle: e.currentTarget,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      onActivate: () => {
        const index = insertionIndexAtPoint(e.clientX, e.clientY)
        insertDragSourceRef.current = source
        setInsertDragSource(source)
        dropLineIndexRef.current = index
        setDropLineIndex(index)
        document.body.classList.add('is-task-reordering')
      },
      onMove: (ev) => {
        insertDragXRef.current = ev.clientX
        insertDragYRef.current = ev.clientY
        const index = insertionIndexAtPoint(ev.clientX, ev.clientY)
        if (dropLineIndexRef.current !== index) {
          dropLineIndexRef.current = index
          setDropLineIndex(index)
        }
      },
      onEnd: (ev, didActivate) => {
        const index = didActivate
          ? insertionIndexAtPoint(ev.clientX, ev.clientY)
          : null
        const droppedSource = insertDragSourceRef.current
        insertDragSourceRef.current = null
        document.body.classList.remove('is-task-reordering')
        setInsertDragSource(null)
        setDropLineIndex(null)
        dropLineIndexRef.current = null
        if (index == null || !droppedSource) return
        if (droppedSource === 'library') {
          setPendingInsertIndex(index)
          setLibrarySelection([])
          setLibraryOpen(true)
          setListMenuOpen(false)
        } else {
          startCustomAdd(index)
        }
      },
      onSuppressClick: () => {
        suppressClickRef.current = true
      },
      autoScroll: true,
      onAutoScroll: () => {
        const index = insertionIndexAtPoint(
          insertDragXRef.current,
          insertDragYRef.current,
        )
        if (dropLineIndexRef.current !== index) {
          dropLineIndexRef.current = index
          setDropLineIndex(index)
        }
      },
    })
  }

  /**
   * "Custom" add: insert a blank block immediately and open its editor —
   * edits apply live; the caller discards the block on close if its title
   * stays blank.
   */
  function startCustomAdd(index: number) {
    const task: Task = {
      id: crypto.randomUUID(),
      title: '',
      durationMinutes: defaultBlockMinutes,
    }
    setCustomCreationId(task.id)
    onInsertTask(task, index)
    onEditingIdChange(task.id)
  }

  const swipeArchiveEnabled =
    !enabled && canDeleteGroup && !isExecutingPlan && !busy
  const swipeArchive = usePlanSwipeAction({
    enabled: swipeArchiveEnabled,
    onCommit: onArchiveGroup,
  })
  const swipeContentStyle = { ...groupStyle, ...swipeArchive.contentStyle }
  const swipeAction = (
    <div
      className="plan-swipe-action"
      style={swipeArchive.actionStyle}
      {...swipeArchive.actionProps}
    >
      <button
        type="button"
        className="plan-swipe-action-button"
        aria-label="Archive plan"
        {...swipeArchive.actionButtonProps}
      >
        Archive
      </button>
    </div>
  )

  if (!enabled) {
    return (
      <section
        className={[
          'block-group',
          'block-group-collapsed',
          'block-group-disabled',
          isExecutingPlan ? 'block-group-running' : '',
          swipeArchive.contentClassName,
        ]
          .filter(Boolean)
          .join(' ')}
        data-group-id={group.id}
        style={swipeContentStyle}
        {...swipeArchive.contentProps}
      >
        {swipeArchiveEnabled && swipeAction}
        <div className="block-group-collapsed-row">
          {planNameEditing ? (
            renderPlanNameEditor()
          ) : (
            <>
              <button
                type="button"
                className="block-group-header"
                onClick={() => onSetGroupEnabled(true)}
                disabled={busy}
                aria-expanded={false}
                aria-label={
                  isExecutingPlan
                    ? 'Expand running plan'
                    : 'Expand plan'
                }
                title={
                  isExecutingPlan
                    ? 'Expand running plan'
                    : 'Expand plan'
                }
              >
                <span className="block-group-collapsed-title">
                  {collapsedLabel}
                  {totalDurationMinutes > 0 && (
                    <span className="block-group-collapsed-count">
                      {' '}
                      ({formatDurationMinutes(totalDurationMinutes)})
                    </span>
                  )}
                  {autoSyncEnabled && (
                    <span
                      className={`collapsed-auto-sync${autoSyncFailed ? ' is-error' : ''}${autoSyncPending ? ' is-pending' : ''}`}
                      title={commitButtonTitle}
                    >
                      {autoSyncFailed ? (
                        <WarningIcon />
                      ) : autoSyncing ? (
                        <span className="spinner" aria-hidden />
                      ) : autoSyncPending ? (
                        <PendingIcon />
                      ) : (
                        <AutoSyncIcon />
                      )}
                    </span>
                  )}
                </span>
              </button>
              {renderPlanNameEditTrigger()}
            </>
          )}
          {((canExecutePlan && onExecutePlan) ||
            (isExecutingPlan && onEndExecution)) && (
            <button
              type="button"
              className="btn btn-primary btn-sm execution-start-btn"
              disabled={busy}
              onClick={
                isExecutingPlan && onEndExecution
                  ? onEndExecution
                  : onExecutePlan
              }
            >
              {isExecutingPlan
                ? onEndExecution
                  ? 'End plan'
                  : 'Running'
                : 'Start plan'}
            </button>
          )}
          {renderListMenu()}
        </div>
      </section>
    )
  }

  return (
    <section
      className={[
        'block-group',
        isExecutingPlan ? 'block-group-running' : '',
        swipeArchive.contentClassName,
      ]
        .filter(Boolean)
        .join(' ')}
      data-group-id={group.id}
      style={swipeContentStyle}
      {...swipeArchive.contentProps}
    >
      {swipeArchiveEnabled && swipeAction}
      {touchDragPreview && (
        <div
          className="task-card task-touch-drag-preview"
          aria-hidden="true"
          style={{
            left: `${touchDragPreview.x + 12}px`,
            top: `${touchDragPreview.y + 12}px`,
          }}
        >
          <div className="task-card-main">
            <span className="task-title">
              <span className="task-title-text">
                <TaskTitle title={touchDragPreview.task.title} />
              </span>
              <span className="muted task-duration">
                · {formatDurationMinutes(touchDragPreview.task.durationMinutes)}
              </span>
            </span>
          </div>
        </div>
      )}
      <div className="stack-anchor">
        {(
          <div className="stack-anchor-name-row">
            {planNameEditing ? (
              renderPlanNameEditor()
            ) : (
              <>
                <button
                  type="button"
                  className="block-group-header"
                  onClick={() => handlePowerChange(false)}
                  disabled={busy}
                  aria-expanded={true}
                  aria-label="Collapse plan"
                  title="Collapse plan"
                >
                  <span className="stack-anchor-name">{collapsedLabel}</span>
                </button>
                {renderPlanNameEditTrigger()}
              </>
            )}
            {((canExecutePlan && onExecutePlan) ||
              (isExecutingPlan && onEndExecution)) && (
              <button
                type="button"
                className="btn btn-primary btn-sm execution-start-btn"
                disabled={busy}
                onClick={
                  isExecutingPlan && onEndExecution
                    ? onEndExecution
                    : onExecutePlan
                }
              >
                {isExecutingPlan
                  ? onEndExecution
                    ? 'End plan'
                    : 'Running'
                  : 'Start plan'}
              </button>
            )}
            {renderListMenu()}
          </div>
        )}
        <div
          className={[
            'stack-anchor-row',
            'stack-anchor-control-row',
            isExecutingPlan ? 'execution-time-row' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {(
            <>
              <div className="segmented segmented-sm segmented-single stack-anchor-toggle">
                <button
                  type="button"
                  className="active"
                  disabled={busy || isExecutingPlan}
                  aria-pressed={anchor.kind === 'end'}
                  aria-label={
                    isExecutingPlan
                      ? 'Starts at selected time; anchoring is locked while the plan is running'
                      : anchor.kind === 'end'
                        ? 'Ends at selected time; tap to anchor from start'
                        : 'Starts at selected time; tap to anchor from end'
                  }
                  title={
                    isExecutingPlan
                      ? 'Starts anchoring is locked while the plan is running'
                      : undefined
                  }
                  onClick={() =>
                    onAnchorChange(
                      toggleAnchorPreservingStack(anchor, totalDurationMinutes),
                      { followAnchorDay: true, editPace: 'none' },
                    )
                  }
                >
                  {anchor.kind === 'start' ? 'Starts' : 'Ends'}
                </button>
              </div>
              <span className="muted stack-anchor-at" aria-hidden="true">
                at
              </span>
              <PlanTimeInput
                iso={anchor.at}
                clockFormat={clockFmt}
                stepMinutes={timeStepMinutes}
                className="plan-anchor-time"
                label={anchor.kind === 'start' ? 'List starts at' : 'List ends at'}
                onIsoChange={(nextIso, source) =>
                  onAnchorChange(
                    { ...anchor, at: nextIso },
                    { editPace: source === 'scrub' ? 'instant' : 'number' },
                  )
                }
              />
              {isExecutingPlan ? (
                <AnchorDayPicker
                  anchor={occurrenceDisplayAnchor}
                  pinned={anchorPinned}
                  disabled={busy}
                  isBackDatedDay={(day) =>
                    isBackDatedPinDay(
                      tasks,
                      occurrenceDisplayAnchor,
                      day,
                      occurrenceNow,
                    )
                  }
                  compactWeekday
                  underlined
                  onPinDay={(day) =>
                    onAnchorChange(pinAnchorOnDay(occurrenceDisplayAnchor, day))
                  }
                  onUnpin={() => onAnchorChange(unpinAnchor(anchor))}
                />
              ) : (
                <>
                  <span className="muted stack-anchor-on" aria-hidden="true">
                    on
                  </span>
                  <AnchorDayPicker
                    anchor={occurrenceDisplayAnchor}
                    pinned={anchorPinned}
                    disabled={busy}
                    isBackDatedDay={(day) =>
                      isBackDatedPinDay(
                        tasks,
                        occurrenceDisplayAnchor,
                        day,
                        occurrenceNow,
                      )
                    }
                    underlined
                    onPinDay={(day) =>
                      onAnchorChange(
                        pinAnchorOnDay(occurrenceDisplayAnchor, day),
                      )
                    }
                    onUnpin={() => onAnchorChange(unpinAnchor(anchor))}
                  />
                </>
              )}
              {stackSummary && !isExecutingPlan && (
                <span className="task-range muted">{stackSummary}</span>
              )}
              {isExecutingPlan &&
                group.intendedEndAt &&
                onIntendedEndChange && (
                  <div className="execution-intended-end">
                    <span className="execution-intended-label">Goal:</span>
                    <PlanTimeInput
                      iso={group.intendedEndAt}
                      clockFormat={clockFmt}
                      stepMinutes={timeStepMinutes}
                      label="Intended end time"
                      disabled={busy}
                      className="execution-delay-intended"
                      onIsoChange={onIntendedEndChange}
                    />
                    {intendedEndDayOffset !== 0 && (
                      <span
                        className="anchor-day-derived"
                        title={`${Math.abs(intendedEndDayOffset)} day${
                          Math.abs(intendedEndDayOffset) === 1 ? '' : 's'
                        } ${
                          intendedEndDayOffset > 0 ? 'after' : 'before'
                        } the start day`}
                      >
                        {intendedEndDayOffset > 0
                          ? `+${intendedEndDayOffset}`
                          : intendedEndDayOffset}
                      </span>
                    )}
                  </div>
                )}
            </>
          )}
        </div>
        {isExecutingPlan && resolved.length > 0 && (
          <div
            className={[
              'stack-anchor-row',
              'execution-end-row',
              endStatus?.kind === 'late'
                ? 'execution-end-row-late'
                : endStatus
                  ? 'execution-end-row-ok'
                  : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {endStatus?.kind === 'late' ? (
              <span className="execution-ending-copy" role="status">
                {endingVerb} late at{' '}
                <strong>{formatClockTime(endStatus.actualEnd, clockFmt)}</strong>{' '}
                ({formatDurationMinutes(endStatus.delayedMinutes)} late)
              </span>
            ) : endStatus?.kind === 'early' ? (
              <span className="execution-ending-copy" role="status">
                <span className="execution-early-stars" aria-hidden="true">
                  ✨
                </span>{' '}
                {endingVerb} early at{' '}
                <strong>{formatClockTime(endStatus.actualEnd, clockFmt)}</strong>{' '}
                ({formatDurationMinutes(endStatus.earlyMinutes)} early)
              </span>
            ) : endStatus?.kind === 'on-time' ? (
              <span className="execution-ending-copy" role="status">
                <span className="execution-on-time-check" aria-hidden="true">
                  ✅
                </span>{' '}
                {endingVerb} on time
              </span>
            ) : (
              <span className="execution-ending-copy" role="status">
                {endingVerb} at{' '}
                <strong>
                  {formatClockTime(
                    (activeResolved[activeResolved.length - 1] ??
                      resolved[resolved.length - 1])!.end,
                    clockFmt,
                  )}
                </strong>
              </span>
            )}
            {onGotDelayed && (
              <button
                type="button"
                className="btn btn-ghost btn-sm execution-delayed-btn"
                disabled={busy}
                title="Insert an empty delay so later blocks shift later"
                onClick={onGotDelayed}
              >
                I’m delayed
                <DelayedIcon />
              </button>
            )}
          </div>
        )}
      </div>

      <ul
        className="task-list"
        ref={listRef}
        onScroll={(e) => markListScrollEdges(e.currentTarget)}
      >
        {tasks.map((task, index) => {
          const editing = editingId === task.id
          const resolvedTask = resolved.find((r) => r.id === task.id)
          const pushed =
            !isTaskEmpty(task) &&
            !isTaskDisabled(task) &&
            hasPushedTaskOnDay(pushedEvents, task.id, dayKey)
          const synced =
            pushed &&
            resolvedTask != null &&
            isTaskPushUnchanged(
              pushedEvents,
              pushSnapshots,
              group.id,
              dayKey,
              resolvedTask,
            )
          const showLineBefore = showDropLineAt(index)
          const note = optionalNote(task.note)
          const location = optionalLocation(task.location)
          const isCurrent = currentTaskId === task.id
          const currentProgress =
            isCurrent && resolvedTask != null
              ? Math.min(
                  1,
                  Math.max(
                    0,
                    (nowMs - resolvedTask.start.getTime()) /
                      (resolvedTask.end.getTime() -
                        resolvedTask.start.getTime()),
                  ),
                )
              : null
          const taskAccent = isCurrent
            ? calendarEventColors(
                optionalColor(task.color) ?? optionalColor(group.color),
              ).backgroundColor
            : null
          const alarmIssueTitle = (alarmIssueTasks.get(task.id) ?? [])
            .map((kind) =>
              kind === 'collision'
                ? 'An alarm on this block shares its time with another alarm — only one will ring'
                : 'An alarm on this block fires after the plan has ended',
            )
            .join('\n')

          function toggleTaskDone() {
            if (consumeReorderClickSuppression(suppressClickRef)) return
            if (isTaskDelay(task)) return
            if (task.done) {
              const { done: _d, ...rest } = task
              onUpdate(rest)
            } else {
              onUpdate({ ...task, done: true })
            }
          }

          return (
            <Fragment key={task.id}>
              <li
                data-task-index={index}
                data-task-id={task.id}
                data-task-draggable={!editing}
                className={[
                'task-card',
                dragIndex === index ? 'is-dragging' : '',
                focusedTaskId === task.id ? 'is-calendar-focused' : '',
                showLineBefore ? 'drop-line-before' : '',
                editing ? 'is-editing' : '',
                isTaskEmpty(task) && !editing ? 'task-card-empty' : '',
                isTaskDisabled(task) && !editing ? 'task-card-disabled' : '',
                isCurrent ? 'task-card-current' : '',
                task.done ? 'task-card-done' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={
                taskAccent != null
                  ? { ['--task-accent' as string]: taskAccent }
                  : undefined
              }
            >
              {editing ? (
                <TaskFieldsForm
                  initialTitle={task.title}
                  initialDuration={task.durationMinutes}
                  initialEmpty={task.empty === true}
                  initialNote={task.note ?? ''}
                  initialAlarms={task.alarms}
                  allowAlarms={!isTaskDelay(task)}
                  blockStartMs={resolvedTask?.start.getTime()}
                  initialLocation={task.location ?? ''}
                  autoFocusNote={focusNoteOnEdit}
                  autoFocusLocation={focusLocationOnEdit}
                  autoFocusDuration={
                    !focusNoteOnEdit &&
                    !focusLocationOnEdit &&
                    task.title.trim() !== ''
                  }
                  stepMinutes={timeStepMinutes}
                  defaultSoundId={defaultAlarmSoundId}
                  clockFormat={clockFmt}
                  initialColor={task.color}
                  colorResetColor={groupEventColors(group.color).backgroundColor}
                  busy={busy}
                  previewGroupId={group.id}
                  previewTaskId={task.id}
                  onTaskEditPreview={onTaskEditPreview}
                  onTitlePasteMultiline={
                    onCustomAddPasteMultiline && task.title.trim() === ''
                      ? (text) => onCustomAddPasteMultiline(text, index)
                      : undefined
                  }
                  alarmIssues={(draft) =>
                    alarmIssues(group, task.id, draft)
                  }
                  onClose={() => {
                    setFocusNoteOnEdit(false)
                    setFocusLocationOnEdit(false)
                    onEditingIdChange(null)
                  }}
                  onSaveAndAddAnother={
                    customCreationId === task.id && !busy
                      ? () => startCustomAdd(index + 1)
                      : undefined
                  }
                  onDelete={() => onRemove(task.id)}
                  onApply={(next) => {
                    const updated: Task = {
                      ...task,
                      title: next.title,
                      durationMinutes: next.durationMinutes,
                    }
                    if (next.empty) updated.empty = true
                    else delete updated.empty
                    if (next.color) updated.color = next.color
                    else delete updated.color
                    if (next.note) updated.note = next.note
                    else delete updated.note
                    if (next.alarms) {
                      updated.alarms = next.alarms
                    } else delete updated.alarms
                    if (next.location) updated.location = next.location
                    else delete updated.location
                    onUpdate(updated)
                  }}
                />
              ) : (
                <>
                  {isCurrent && resolvedTask != null && (
                    <span className="task-card-progress" aria-hidden>
                      <span
                        key={`${resolvedTask.start.getTime()}-${resolvedTask.end.getTime()}`}
                        className="task-card-progress-fill"
                        style={{
                          transform: `scaleX(${currentProgress ?? 0})`,
                        }}
                      />
                    </span>
                  )}
                  {isExecutingPlan &&
                    (isTaskDelay(task) ? (
                      <span className="task-done-btn-spacer" aria-hidden />
                    ) : (
                    <button
                      type="button"
                      className={[
                        'task-done-btn',
                        task.done ? 'is-done' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-label={
                        task.done
                          ? `Mark ${task.title} not finished`
                          : `Mark ${task.title} finished`
                      }
                      aria-pressed={task.done === true}
                      title={task.done ? 'Finished' : 'Pending'}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={toggleTaskDone}
                    >
                      {task.done ? <FinishedCheckIcon /> : <PendingIcon />}
                    </button>
                    ))}
                  <div
                    className="task-card-main"
                    onPointerDown={(event) => beginTaskTouchDrag(event, index)}
                    onClick={() => {
                      if (consumeReorderClickSuppression(suppressClickRef)) return
                      setFocusNoteOnEdit(false)
                      setFocusLocationOnEdit(false)
                      onEditingIdChange(task.id)
                    }}
                  >
                    <span className="task-title">
                      <span className="task-title-text">
                        <TaskTitle title={task.title} />
                      </span>
                      <span className="muted task-duration">
                        · {formatDurationMinutes(task.durationMinutes)}
                      </span>
                      {note && (
                        <span
                          className="task-note-icon"
                          title={note}
                          aria-hidden
                        >
                          <NoteIcon />
                        </span>
                      )}
                      <AlarmCountBadge count={task.alarms?.length ?? 0} />
                      {alarmIssueTitle !== '' && (
                        <span
                          className="task-alarm-collision-icon"
                          title={alarmIssueTitle}
                          aria-label={alarmIssueTitle}
                          role="img"
                        >
                          <WarningIcon />
                        </span>
                      )}
                      {location && (
                        <span
                          className="task-note-icon"
                          title={location}
                          aria-hidden
                        >
                          <LocationIcon />
                        </span>
                      )}
                      {pushed &&
                        (synced ? (
                          <TaskSyncedCheckIcon title="Matches Google Calendar" />
                        ) : (
                          <CalendarSyncedIcon title="On Google Calendar — tap Update to sync changes" />
                        ))}
                    </span>
                  </div>
                  {resolvedTask && !isTaskDisabled(task) && (
                    <span className="muted task-time">
                      {formatClockTime(resolvedTask.start, clockFmt)}
                    </span>
                  )}
                  <div
                    className="task-card-icons"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <BlockColorDot
                      title={task.title}
                      color={task.color}
                      groupColor={group.color}
                      disabled={busy}
                      overModal={menuOverModal}
                      onPick={(color) => {
                        if (color == null) {
                          const { color: _c, ...rest } = task
                          onUpdate(rest)
                        } else {
                          onUpdate({ ...task, color })
                        }
                      }}
                      suppressClickRef={suppressClickRef}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={
                        isTaskDelay(task)
                          ? 'Delays can’t be disabled'
                          : isTaskDisabled(task)
                            ? `Enable ${task.title}`
                            : `Disable ${task.title}`
                      }
                      aria-pressed={isTaskDisabled(task)}
                      title={
                        isTaskDelay(task)
                          ? 'Delays can’t be disabled'
                          : isTaskDisabled(task)
                            ? 'Enable'
                            : 'Disable'
                      }
                      disabled={isTaskDelay(task)}
                      onClick={() => {
                        if (consumeReorderClickSuppression(suppressClickRef)) return
                        if (isTaskDelay(task)) return
                        if (isTaskDisabled(task)) {
                          const { disabled: _d, ...rest } = task
                          onUpdate(rest)
                        } else {
                          onUpdate({ ...task, disabled: true })
                        }
                      }}
                    >
                      <DisableBlockIcon crossedOut={isTaskDisabled(task)} />
                    </button>
                    <TaskBlockMenu
                      task={task}
                      showAddToLibrary={
                        !isTaskDelay(task) &&
                        !isTaskInBlockLibrary(blockLibrary, task)
                      }
                      onEdit={() => {
                        setFocusNoteOnEdit(false)
                        setFocusLocationOnEdit(false)
                        onEditingIdChange(task.id)
                      }}
                      onAddNote={() => {
                        setFocusNoteOnEdit(true)
                        setFocusLocationOnEdit(false)
                        onEditingIdChange(task.id)
                      }}
                      onAddLocation={() => {
                        setFocusNoteOnEdit(false)
                        setFocusLocationOnEdit(true)
                        onEditingIdChange(task.id)
                      }}
                      onAddToLibrary={() => onAddToLibrary(task)}
                      onRemove={() => onRemove(task.id)}
                      onOpen={() => {
                        setListMenuOpen(false)
                        setLibraryOpen(false)
                      }}
                      menuOverModal={menuOverModal}
                      suppressClickRef={suppressClickRef}
                    />
                  </div>
                </>
              )}
              </li>
            </Fragment>
          )
        })}

        <li
          className={[
            'task-card',
            'task-card-new',
            showDropLineAt(tasks.length) ? 'drop-line-before' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <div className="task-new-row" ref={addRowRef}>
              <div className="task-new-triggers">
                <div className="task-new-menu task-new-library" ref={libraryMenuRef}>
                  <button
                    ref={libraryMenu.triggerRef}
                    type="button"
                    className={`task-new-trigger${insertDragSource === 'library' ? ' is-dragging' : ''}`}
                    disabled={busy}
                    onPointerDown={(e) => beginInsertDrag(e, 'library')}
                    aria-expanded={libraryOpen}
                    aria-haspopup="listbox"
                    aria-label="Library block"
                    title="Library block"
                    onClick={() => {
                      if (consumeReorderClickSuppression(suppressClickRef)) return
                      setPendingInsertIndex(null)
                      setLibraryOpen((open) => !open)
                      setListMenuOpen(false)
                    }}
                  >
                    <LibraryIcon />
                    <span className="task-new-trigger-label">
                      Library
                      <span className="task-new-trigger-label-optional">{' block'}</span>
                    </span>
                  </button>
                  <FixedMenuPortal
                    open={libraryOpen}
                    dropdownRef={libraryMenu.dropdownRef}
                    style={libraryMenu.style}
                    className={`task-new-menu-dropdown block-library-picker${menuOverModal ? ' is-over-modal' : ''}`}
                    role="listbox"
                    aria-multiselectable
                  >
                        {blockLibrary.categories.length > 0 && (
                          <div className="block-library-picker-filter">
                            <input
                              ref={libraryFilterRef}
                              type="search"
                              value={libraryFilter}
                              onChange={(e) => {
                                setLibraryFilter(e.target.value)
                                setLibraryHighlight(null)
                              }}
                              onKeyDown={handleLibraryFilterKeyDown}
                              placeholder="Filter blocks"
                              aria-label="Filter blocks"
                            />
                          </div>
                        )}
                        <div className="block-library-picker-list" tabIndex={-1}>
                          {blockLibrary.categories.length === 0 ? (
                            <p className="muted block-library-picker-empty">
                              No saved blocks yet. Add some from the menu →
                              Block library.
                            </p>
                          ) : visibleLibraryCategories.length === 0 ? (
                            <p className="muted block-library-picker-empty">
                              No matching blocks.
                            </p>
                          ) : (
                            visibleLibraryCategories.map((category) => (
                              <div
                                key={category.id}
                                className="block-library-picker-category"
                              >
                                <div className="block-library-picker-category-name">
                                  {category.name}
                                </div>
                                {category.blocks.map((block) => {
                                  const key = blockLibraryKey(
                                    category.id,
                                    block.id,
                                  )
                                  const order = librarySelection.indexOf(key)
                                  const selected = order >= 0
                                  const note = optionalNote(block.note)
                                  const location = optionalLocation(
                                    block.location,
                                  )
                                  return (
                                    <button
                                      key={block.id}
                                      type="button"
                                      role="option"
                                      aria-selected={selected}
                                      tabIndex={-1}
                                      data-picker-key={key}
                                      className={[
                                        'block-library-picker-item',
                                        selected ? 'is-selected' : '',
                                        isTaskEmpty(block) ? 'is-empty' : '',
                                        libraryHighlightKey === key
                                          ? 'is-highlighted'
                                          : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' ')}
                                      onClick={() =>
                                        toggleLibraryBlock(
                                          category.id,
                                          block.id,
                                        )
                                      }
                                    >
                                      {selected && (
                                        <span className="block-library-picker-order">
                                          {order + 1}
                                        </span>
                                      )}
                                      <span className="block-library-picker-title">
                                        <TaskTitle title={block.title} />
                                      </span>
                                      <span className="block-library-picker-meta">
                                        {note && (
                                          <span
                                            className="task-note-icon"
                                            title={note}
                                            aria-hidden
                                          >
                                            <NoteIcon />
                                          </span>
                                        )}
                                        <AlarmCountBadge
                                          count={block.alarms?.length ?? 0}
                                        />
                                        {location && (
                                          <span
                                            className="task-note-icon"
                                            title={location}
                                            aria-hidden
                                          >
                                            <LocationIcon />
                                          </span>
                                        )}
                                        <span className="muted block-library-picker-duration">
                                          {formatDurationMinutes(
                                            block.durationMinutes,
                                          )}
                                        </span>
                                      </span>
                                    </button>
                                  )
                                })}
                              </div>
                            ))
                          )}
                        </div>
                        <div className="block-library-picker-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy || librarySelection.length === 0}
                            onClick={handleAddFromLibrary}
                          >
                            {librarySelection.length === 1
                              ? 'Add 1 block'
                              : librarySelection.length > 1
                                ? `Add ${librarySelection.length} blocks`
                                : 'Add blocks'}
                          </button>
                        </div>
                        {blockLibrary.categories.length > 0 &&
                          onOpenBlockLibrary && (
                            <button
                              type="button"
                              className="block-library-picker-edit"
                              onClick={() => {
                                setLibraryOpen(false)
                                setPendingInsertIndex(null)
                                onOpenBlockLibrary()
                              }}
                            >
                              Edit
                            </button>
                          )}
                      </FixedMenuPortal>
                </div>
                <button
                  type="button"
                  className={`task-new-trigger task-new-trigger-secondary${insertDragSource === 'custom' ? ' is-dragging' : ''}`}
                  onPointerDown={(e) => beginInsertDrag(e, 'custom')}
                  aria-label="Custom"
                  title="Custom"
                  onClick={() => {
                    if (consumeReorderClickSuppression(suppressClickRef)) return
                    setPendingInsertIndex(null)
                    startCustomAdd(tasks.length)
                  }}
                  disabled={busy}
                >
                  <BlockIcon />
                  <span className="task-new-trigger-label">Custom</span>
                </button>
              </div>
              <button
                type="button"
                className={commitButtonClass}
                onClick={onOpenCommit}
                disabled={busy || (!isUpdate && !autoSyncEnabled && tasks.length === 0)}
                aria-label={autoSyncEnabled ? 'Auto-sync' : commitLabel}
                title={commitButtonTitle}
              >
                {autoSyncing ? (
                  <span className="spinner" aria-hidden />
                ) : autoSyncPending ? (
                  <span className="auto-sync-pending-icon" aria-hidden>
                    <PendingIcon />
                  </span>
                ) : autoSyncEnabled && !autoSyncFailed ? (
                  <span className="auto-sync-complete-icon" aria-hidden>
                    <FinishedCheckIcon />
                  </span>
                ) : null}
                <span className="task-new-commit-label">
                  {autoSyncEnabled ? 'Auto-sync' : commitLabel}
                </span>
                <CalendarIcon />
                {autoSyncFailed && (
                  <span className="auto-sync-error-badge" aria-hidden>
                    <WarningIcon />
                  </span>
                )}
              </button>
            </div>
            {autoSyncFailed && (
              <div className="auto-sync-error-note" role="alert">
                <WarningIcon />
                <span>
                  Automatic sync failed — open Auto-sync to retry.
                  {autoSyncError ? ` ${autoSyncError}` : ''}
                </span>
              </div>
            )}
          </li>
      </ul>
      {hasCheckpointDrift && (
        <div className="block-group-footer">
          <div className="task-new-list-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm task-new-revert"
              disabled={busy}
              title="Restore this plan's default blocks"
              onClick={() => onRevertToCheckpoint()}
            >
              <RevertIcon />
              Revert
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function Modal({
  title,
  onClose,
  children,
  dialogClassName,
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  dialogClassName?: string
}) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={['modal-dialog', dialogClassName].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}

function TaskBlockMenu({
  task,
  showAddToLibrary,
  onEdit,
  onAddNote,
  onAddLocation,
  onAddToLibrary,
  onRemove,
  onOpen,
  menuOverModal = false,
  suppressClickRef,
}: {
  task: Task
  showAddToLibrary: boolean
  onEdit: () => void
  onAddNote: () => void
  onAddLocation: () => void
  onAddToLibrary: () => void
  onRemove: () => void
  onOpen?: () => void
  menuOverModal?: boolean
  suppressClickRef: { current: boolean }
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })
  const label = task.title.trim() || 'Untitled'

  return (
    <div className="task-new-menu" ref={menuRef}>
      <button
        ref={menu.triggerRef}
        type="button"
        className="btn btn-text btn-icon task-new-menu-btn"
        aria-label={`${label} options`}
        aria-expanded={menuOpen}
        aria-haspopup="true"
        title="Block options"
        onClick={() => {
          if (consumeReorderClickSuppression(suppressClickRef)) return
          setMenuOpen((open) => {
            const next = !open
            if (next) onOpen?.()
            return next
          })
        }}
      >
        ···
      </button>
      <FixedMenuPortal
        open={menuOpen}
        dropdownRef={menu.dropdownRef}
        style={menu.style}
        className={`task-new-menu-dropdown${menuOverModal ? ' is-over-modal' : ''}`}
      >
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setMenuOpen(false)
            onEdit()
          }}
        >
          Edit
        </button>
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setMenuOpen(false)
            onAddNote()
          }}
        >
          {optionalNote(task.note) ? 'Edit note' : 'Add note'}
        </button>
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setMenuOpen(false)
            onAddLocation()
          }}
        >
          {optionalLocation(task.location)
            ? 'Edit location'
            : 'Add location'}
        </button>
        {showAddToLibrary && (
          <button
            type="button"
            role="menuitem"
            className="calendar-menu-item"
            onClick={() => {
              setMenuOpen(false)
              onAddToLibrary()
            }}
          >
            Add to library
          </button>
        )}
        <div className="calendar-menu-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setMenuOpen(false)
            onRemove()
          }}
        >
          Delete
        </button>
      </FixedMenuPortal>
    </div>
  )
}

function CalendarSyncedIcon({ title }: { title: string }) {
  return (
    <span className="task-synced-icon task-synced-icon-warn" title={title} aria-label={title}>
      <CalendarIcon />
    </span>
  )
}

function TaskSyncedCheckIcon({ title }: { title: string }) {
  return (
    <span
      className="task-synced-icon task-synced-icon-match"
      title={title}
      aria-label={title}
    >
      <CheckIcon />
    </span>
  )
}

function CheckIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

function CalendarIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <path
        d="M3 9H21M17 13.0014L7 13M10.3333 17.0005L7 17M7 3V5M17 3V5M6.2 21H17.8C18.9201 21 19.4802 21 19.908 20.782C20.2843 20.5903 20.5903 20.2843 20.782 19.908C21 19.4802 21 18.9201 21 17.8V8.2C21 7.07989 21 6.51984 20.782 6.09202C20.5903 5.71569 20.2843 5.40973 19.908 5.21799C19.4802 5 18.9201 5 17.8 5H6.2C5.0799 5 4.51984 5 4.09202 5.21799C3.71569 5.40973 3.40973 5.71569 3.21799 6.09202C3 6.51984 3 7.07989 3 8.2V17.8C3 18.9201 3 19.4802 3.21799 19.908C3.40973 20.2843 3.71569 20.5903 4.09202 20.782C4.51984 21 5.07989 21 6.2 21Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function RevertIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M1 4v6h6" />
      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </svg>
  )
}
