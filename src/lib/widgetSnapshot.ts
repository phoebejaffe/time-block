import {
  isGroupEnabled,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  OCCURRENCE_WINDOW_GRACE_MS,
  resolveCurrentOccurrenceAnchor,
  type ExecutingGroupSelection,
  resolveStack,
  DEFAULT_GROUP_COLOR,
  type BlockGroup,
  type ResolvedTask,
  type StackAnchor,
} from './tasks'

/**
 * The serialized contract shared with the iOS widget extension and Live
 * Activity — resolved absolute times so Swift never needs the app's stack
 * logic. Bump `version` on any breaking change; Swift ignores unknown
 * versions rather than crash.
 */
export type WidgetSnapshotAlarm = {
  /** Render identity in legacy payloads. */
  key?: string
  /** Id of the block whose rule produced the alarm. */
  taskId?: string
  /** Absolute alarm fire time. */
  fireAt: string
  /** Title of the block the alarm belongs to. */
  blockTitle?: string
}

export function compactWidgetSnapshotAlarm(
  alarm: WidgetSnapshotAlarm,
): WidgetSnapshotAlarm {
  return { fireAt: alarm.fireAt }
}

export type WidgetSnapshotBlock = {
  id: string
  title: string
  startAt: string
  endAt: string
  kind: 'normal' | 'empty' | 'delay'
  done: boolean
  /** Per-block color override (hex); Swift falls back to the group color. */
  color?: string
}

export type WidgetSnapshotOccurrence = {
  /** First instant at which inference has rolled to the next occurrence. */
  expiresAt: string
  blocks: WidgetSnapshotBlock[]
}

export type WidgetSnapshotGroup = {
  id: string
  name: string
  color: string
  executing: boolean
  /** The occurrence selected when the snapshot was generated. */
  blocks: WidgetSnapshotBlock[]
}

/** Passive-widget rollover series for one non-executing group. */
export type WidgetSnapshotOccurrenceSeries = {
  /** First instant at which `group.blocks` stops being current. */
  currentExpiresAt: string
  /** Ordered future occurrences, each selected when the prior one expires. */
  futureOccurrences: WidgetSnapshotOccurrence[]
}

export type WidgetSnapshotExecutionRun = {
  runId: string
  groupId: string
}

export type WidgetSnapshot = {
  version: 1
  generatedAt: string
  /**
   * The alarm-owning device's enabled run alarms — including already-fired
   * entries so the widget can dim their ticks. Same shape the Live Activity
   * carries; optional so older decoders stay tolerant and `version` stays 1.
   * Kept at the root — not on the group — so the Live Activity's serialized
   * state (which embeds a group) stays byte-compatible with the APNs seam
   * pushes, where `server/la.js` converts dates to its compact format.
   */
  upcomingAlarms?: WidgetSnapshotAlarm[]
  /**
   * Rollover series keyed by group id. Kept off the group so the executing
   * group embedded in a Live Activity remains byte-compatible with the
   * original v1 group shape.
   */
  occurrences?: Record<string, WidgetSnapshotOccurrenceSeries>
  /**
   * The active execution run's immutable id, when one is running. Root-level
   * and optional so older decoders stay tolerant and `version` stays 1. The
   * native zombie reaper compares it against the executionRunId embedded in
   * each Live Activity's content state: an activity whose run id differs —
   * or whose run id is absent while its group isn't executing — can only be
   * a leftover of a dead lineage and is ended locally.
   */
  executionRunId?: string
  /**
   * Every active run lineage, keyed implicitly by run id. Optional and
   * additive so v1 decoders remain tolerant; the legacy scalar above keeps
   * the earliest run visible to older native builds.
   */
  executionRuns?: WidgetSnapshotExecutionRun[]
  groups: WidgetSnapshotGroup[]
}

/** Current occurrence plus seven follow-on instances. */
const WIDGET_OCCURRENCE_INSTANCE_COUNT = 8

function blockKind(task: { empty?: boolean; delay?: boolean }): WidgetSnapshotBlock['kind'] {
  if (isTaskDelay(task)) return 'delay'
  if (isTaskEmpty(task)) return 'empty'
  return 'normal'
}

function snapshotBlocks(tasks: ResolvedTask[]): WidgetSnapshotBlock[] {
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    startAt: task.start.toISOString(),
    endAt: task.end.toISOString(),
    kind: blockKind(task),
    done: task.done === true,
    ...(task.color?.trim() ? { color: task.color.trim() } : {}),
  }))
}

function activeResolvedStack(group: BlockGroup, anchor: StackAnchor) {
  return resolveStack(group.tasks, anchor).filter((task) => !isTaskDisabled(task))
}

function sameOccurrenceInstance(a: StackAnchor, b: StackAnchor): boolean {
  return a.kind === b.kind && Date.parse(a.at) === Date.parse(b.at)
}

/**
 * Find the first millisecond at which occurrence inference no longer selects
 * `anchor`. The upper bound is the end of that occurrence's grace window;
 * overlapping long stacks can roll earlier when the next occurrence becomes
 * imminent, so binary-search the inference result instead of assuming the
 * grace boundary is always the transition.
 */
function occurrenceTransitionMs(
  group: BlockGroup,
  anchor: StackAnchor,
  cursorMs: number,
  occurrenceEndMs: number,
): number {
  let low = cursorMs
  let high = occurrenceEndMs + OCCURRENCE_WINDOW_GRACE_MS + 1
  const selectsAnchor = (timeMs: number) =>
    sameOccurrenceInstance(
      resolveCurrentOccurrenceAnchor(group, new Date(timeMs)),
      anchor,
    )
  if (selectsAnchor(high)) return high
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2)
    if (selectsAnchor(mid)) low = mid
    else high = mid
  }
  return high
}

/**
 * Bake the current and upcoming occurrences selected by the app's inference.
 * Swift only has to compare `Date()` with each baked `expiresAt`; it does not
 * need to understand anchors, pins, or clock-time templates.
 */
function buildOccurrenceSeries(
  group: BlockGroup,
  now: Date,
): WidgetSnapshotOccurrence[] {
  const occurrences: WidgetSnapshotOccurrence[] = []
  let cursorMs = now.getTime()
  for (let index = 0; index < WIDGET_OCCURRENCE_INSTANCE_COUNT; index += 1) {
    const anchor = resolveCurrentOccurrenceAnchor(group, new Date(cursorMs))
    const resolved = activeResolvedStack(group, anchor)
    if (resolved.length === 0) break
    const occurrenceEndMs = resolved[resolved.length - 1]!.end.getTime()
    const expiresAtMs = occurrenceTransitionMs(
      group,
      anchor,
      cursorMs,
      occurrenceEndMs,
    )
    if (expiresAtMs <= cursorMs) break
    occurrences.push({
      expiresAt: new Date(expiresAtMs).toISOString(),
      blocks: snapshotBlocks(resolved),
    })
    cursorMs = expiresAtMs
  }
  return occurrences
}

/**
 * Snapshot of "right now": enabled non-executing groups bake their current
 * inferred occurrence plus enough future occurrences for the passive widget
 * to roll over while the app is closed. Executing groups keep only their
 * concrete stored occurrence — a run past midnight must not re-anchor mid-run.
 */
export function buildWidgetSnapshot(
  groups: BlockGroup[],
  executingGroupId: ExecutingGroupSelection,
  now: Date,
  upcomingAlarms: readonly WidgetSnapshotAlarm[] = [],
  executionRunId: string | null = null,
  executionRuns: readonly WidgetSnapshotExecutionRun[] = [],
): WidgetSnapshot {
  const occurrences: Record<string, WidgetSnapshotOccurrenceSeries> = {}
  const runList =
    executionRuns.length > 0
      ? [...executionRuns]
      : typeof executingGroupId === 'string' && executionRunId
        ? [{ runId: executionRunId, groupId: executingGroupId }]
        : []
  const executingIds = new Set(runList.map((run) => run.groupId))
  if (typeof executingGroupId === 'string') executingIds.add(executingGroupId)
  else if (Array.isArray(executingGroupId)) {
    for (const groupId of executingGroupId) executingIds.add(groupId)
  }
  const hasExecuting = executingIds.size > 0
  const snapshotGroups = groups
    .filter(isGroupEnabled)
    .map((group) => {
      const executing = executingIds.has(group.id)
      const series = executing ? [] : buildOccurrenceSeries(group, now)
      const blocks = executing
        ? snapshotBlocks(
            activeResolvedStack(
              group,
              resolveCurrentOccurrenceAnchor(group, now, executingGroupId),
            ),
          )
        : (series[0]?.blocks ?? [])
      const futureOccurrences = series.slice(1)
      if (series[0]) {
        occurrences[group.id] = {
          currentExpiresAt: series[0].expiresAt,
          futureOccurrences,
        }
      }
      return {
        id: group.id,
        name: group.name?.trim() || 'Untitled plan',
        color: group.color || DEFAULT_GROUP_COLOR,
        executing,
        blocks,
      }
    })
    .filter((group) => group.blocks.length > 0)
  const legacyRunId =
    executionRunId ?? (runList.length === 1 ? runList[0]!.runId : null)
  const primaryRunId =
    legacyRunId && runList.some((run) => run.runId === legacyRunId)
      ? legacyRunId
      : (runList[0]?.runId ?? null)
  return {
    version: 1,
    generatedAt: now.toISOString(),
    ...(hasExecuting && upcomingAlarms.length > 0
      ? { upcomingAlarms: upcomingAlarms.map(compactWidgetSnapshotAlarm) }
      : {}),
    ...(Object.keys(occurrences).length > 0 ? { occurrences } : {}),
    ...(primaryRunId ? { executionRunId: primaryRunId } : {}),
    ...(runList.length > 0 ? { executionRuns: runList } : {}),
    groups: snapshotGroups,
  }
}
