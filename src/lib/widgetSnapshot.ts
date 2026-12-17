import {
  isGroupEnabled,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  resolveCurrentOccurrenceAnchor,
  DEFAULT_GROUP_COLOR,
  type BlockGroup,
} from './tasks'

/**
 * The serialized contract shared with the iOS widget extension and Live
 * Activity — resolved absolute times so Swift never needs the app's stack
 * logic. Bump `version` on any breaking change; Swift ignores unknown
 * versions rather than crash.
 */
export type WidgetSnapshotAlarm = {
  key: string
  /** Id of the block whose rule produced the alarm. */
  taskId: string
  /** Absolute alarm fire time. */
  fireAt: string
  /** Title of the block the alarm belongs to. */
  blockTitle: string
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

export type WidgetSnapshotGroup = {
  id: string
  name: string
  color: string
  executing: boolean
  blocks: WidgetSnapshotBlock[]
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
  groups: WidgetSnapshotGroup[]
}

function blockKind(task: { empty?: boolean; delay?: boolean }): WidgetSnapshotBlock['kind'] {
  if (isTaskDelay(task)) return 'delay'
  if (isTaskEmpty(task)) return 'empty'
  return 'normal'
}

/**
 * Snapshot of "right now": enabled floating groups resolve onto the same
 * now-inferred occurrence execution uses, while current pinned or executing
 * groups keep their concrete stored occurrence — a run past midnight must not
 * re-anchor mid-run.
 */
export function buildWidgetSnapshot(
  groups: BlockGroup[],
  executingGroupId: string | null,
  now: Date,
  upcomingAlarms: WidgetSnapshotAlarm[] = [],
): WidgetSnapshot {
  return {
    version: 1,
    generatedAt: now.toISOString(),
    ...(executingGroupId && upcomingAlarms.length > 0 ? { upcomingAlarms } : {}),
    groups: groups
      .filter(isGroupEnabled)
      .map((group) => {
        const executing = group.id === executingGroupId
        const anchor = resolveCurrentOccurrenceAnchor(
          group,
          now,
          executingGroupId,
        )
        return {
          id: group.id,
          name: group.name?.trim() || 'Untitled plan',
          color: group.color || DEFAULT_GROUP_COLOR,
          executing,
          blocks: resolveStack(group.tasks, anchor)
            .filter((t) => !isTaskDisabled(t))
            .map((t) => ({
              id: t.id,
              title: t.title,
              startAt: t.start.toISOString(),
              endAt: t.end.toISOString(),
              kind: blockKind(t),
              done: t.done === true,
              ...(t.color?.trim() ? { color: t.color.trim() } : {}),
            })),
        }
      })
      .filter((g) => g.blocks.length > 0),
  }
}
