import {
  executionAutoEndAt,
  executionGroupsOverlap,
  type BlockGroup,
} from './tasks'
import {
  executionRefForRun,
  type ExecutionActiveRun,
  type ExecutionRunRef,
} from './executionSync'

/** Fifteen-minute grace for a completed run overlapping another active run. */
export const OVERLAPPING_RUN_AUTO_END_AFTER_MS = 15 * 60_000

function groupById(
  groups: readonly BlockGroup[],
  groupId: string,
): BlockGroup | undefined {
  return groups.find((group) => group.id === groupId)
}

/**
 * Runs that the next start must retire under TB-40: already completed runs
 * whose block spans do not overlap the newly starting concrete occurrence.
 * Overlapping completed runs deliberately survive the start and are instead
 * bounded by the fifteen-minute auto-end deadline.
 */
export function completedNonOverlappingEndTargets(options: {
  activeRuns: readonly ExecutionActiveRun[]
  groups: readonly BlockGroup[]
  startingGroup: Pick<BlockGroup, 'tasks' | 'anchor'>
  nowMs?: number
}): ExecutionRunRef[] {
  const nowMs = options.nowMs ?? Date.now()
  const targets: ExecutionRunRef[] = []
  for (const run of options.activeRuns) {
    const group = groupById(options.groups, run.groupId)
    if (!group) continue
    const completedAt = executionAutoEndAt(group, 0)
    if (completedAt == null || nowMs < completedAt) continue
    if (executionGroupsOverlap(group, options.startingGroup)) continue
    targets.push(executionRefForRun(run))
  }
  return targets
}

/**
 * Earliest auto-end deadline for one active run. The configured lazy horizon
 * is the universal backstop; when the run overlaps any other active run, the
 * fifteen-minute-after-completion deadline is layered over it and whichever
 * comes first wins. Null means no deadline can be computed because the stack
 * has no active blocks.
 */
export function executionAutoEndDeadlineAt(options: {
  group: Pick<BlockGroup, 'tasks' | 'anchor'>
  otherGroups: Array<Pick<BlockGroup, 'tasks' | 'anchor'>>
  autoEndAfterMs: number
}): number | null {
  const lazyDeadlineAt = executionAutoEndAt(options.group, options.autoEndAfterMs)
  if (lazyDeadlineAt == null) return null
  const completedAt = executionAutoEndAt(options.group, 0)
  const overlaps = options.otherGroups.some((other) =>
    executionGroupsOverlap(options.group, other),
  )
  const overlapDeadlineAt =
    overlaps && completedAt != null
      ? completedAt + OVERLAPPING_RUN_AUTO_END_AFTER_MS
      : null
  if (overlapDeadlineAt == null) return lazyDeadlineAt
  return Math.min(lazyDeadlineAt, overlapDeadlineAt)
}
