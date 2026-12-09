import {
  anchorOnDay,
  isGroupEnabled,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  DEFAULT_GROUP_COLOR,
  type BlockGroup,
} from './tasks'

/**
 * The serialized contract shared with the iOS widget extension and Live
 * Activity — resolved absolute times so Swift never needs the app's stack
 * logic. Bump `version` on any breaking change; Swift ignores unknown
 * versions rather than crash.
 */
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
  groups: WidgetSnapshotGroup[]
}

function blockKind(task: { empty?: boolean; delay?: boolean }): WidgetSnapshotBlock['kind'] {
  if (isTaskDelay(task)) return 'delay'
  if (isTaskEmpty(task)) return 'empty'
  return 'normal'
}

/**
 * Snapshot of "right now": enabled groups resolved onto today's occurrence
 * (`anchorOnDay(anchor, now)`), except the executing group, which keeps its
 * stored anchor — a run past midnight must not re-anchor mid-run.
 */
export function buildWidgetSnapshot(
  groups: BlockGroup[],
  executingGroupId: string | null,
  now: Date,
): WidgetSnapshot {
  return {
    version: 1,
    generatedAt: now.toISOString(),
    groups: groups
      .filter(isGroupEnabled)
      .map((group) => {
        const executing = group.id === executingGroupId
        const anchor = executing ? group.anchor : anchorOnDay(group.anchor, now)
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
