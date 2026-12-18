import { useCallback, useRef, useState } from 'react'
import {
  anchorOnDay,
  applyGotDelayed,
  createBlockGroup,
  createCheckpoint,
  createTask,
  defaultAnchor,
  defaultPlan,
  insertTasksAt as insertTasksInList,
  isAnchorPinCurrent,
  isTaskDelay,
  moveGroupInList,
  prepareGroupForExecution,
  shiftAnchor,
  snapshotTaskFields,
  tasksFromCheckpoint,
  unpinAnchor,
  type BlockGroup,
  type BlockGroupCheckpoint,
  type Plan,
  type StackAnchor,
  type Task,
} from '../lib/tasks'
import {
  blockGroupFromArchivedPlan,
  type ArchivedPlan,
} from '../lib/planArchive'
import { mergeCalendarGuests, type CalendarGuest } from '../lib/savedCalendarUsers'

function mapGroup(
  groups: BlockGroup[],
  groupId: string,
  update: (group: BlockGroup) => BlockGroup,
): BlockGroup[] {
  return groups.map((g) => (g.id === groupId ? update(g) : g))
}

/**
 * Plan state lives only in memory here — it's cross-device data, so the
 * source of truth is Firestore (see `useUserData`), not this device's storage.
 * Starts empty; `replacePlan` fills it in once the initial Firestore load
 * (or a later sign-in) resolves.
 */
export function usePlan(options?: { getDefaultAnchor?: () => StackAnchor }) {
  const [plan, setPlan] = useState<Plan>(() => defaultPlan())
  const [localEditRevision, setLocalEditRevision] = useState(0)
  const getDefaultAnchorRef = useRef(options?.getDefaultAnchor ?? defaultAnchor)
  getDefaultAnchorRef.current = options?.getDefaultAnchor ?? defaultAnchor

  const updatePlan = useCallback(
    (
      updater: (prev: Plan) => Plan,
      options?: { countsAsContentEdit?: boolean },
    ) => {
      setPlan((prev) => updater(prev))
      if (options?.countsAsContentEdit !== false) {
        setLocalEditRevision((revision) => revision + 1)
      }
    },
    [],
  )

  const addGroup = useCallback(() => {
    let id = ''
    updatePlan((prev) => {
      const group = createBlockGroup({
        anchor: getDefaultAnchorRef.current(),
      })
      id = group.id
      return { groups: [...prev.groups, group] }
    })
    return id
  }, [updatePlan])

  const removeGroup = useCallback(
    (groupId: string) => {
      updatePlan((prev) => {
        if (prev.groups.length <= 1) {
          return {
            groups: [
              createBlockGroup({
                anchor: getDefaultAnchorRef.current(),
              }),
            ],
          }
        }
        return { groups: prev.groups.filter((g) => g.id !== groupId) }
      })
    },
    [updatePlan],
  )

  const duplicateGroup = useCallback(
    (groupId: string) => {
      updatePlan((prev) => {
        const source = prev.groups.find((g) => g.id === groupId)
        if (!source) return prev
        const duplicate = createBlockGroup({
          tasks: source.tasks.map((task) =>
            createTask(snapshotTaskFields(task)),
          ),
          anchor: unpinAnchor(source.anchor),
          ...(source.name ? { name: source.name } : {}),
          ...(source.color ? { color: source.color } : {}),
          ...(source.enabled === false ? { enabled: false } : {}),
          ...(source.calendarGuests
            ? { calendarGuests: source.calendarGuests }
            : {}),
          ...(source.checkpoint ? { checkpoint: source.checkpoint } : {}),
        })
        const index = prev.groups.findIndex((g) => g.id === groupId)
        const groups = [...prev.groups]
        groups.splice(index + 1, 0, duplicate)
        return { groups }
      })
    },
    [updatePlan],
  )

  const insertGroupAt = useCallback(
    (group: BlockGroup, index: number) => {
      updatePlan((prev) => {
        const groups = [...prev.groups]
        const at = Math.max(0, Math.min(index, groups.length))
        groups.splice(at, 0, group)
        return { groups }
      })
    },
    [updatePlan],
  )

  const addGroupFromArchived = useCallback(
    (archived: ArchivedPlan) => {
      let id = ''
      updatePlan((prev) => {
        const group = blockGroupFromArchivedPlan(archived)
        id = group.id
        return { groups: [...prev.groups, group] }
      })
      return id
    },
    [updatePlan],
  )

  const moveGroup = useCallback(
    (groupId: string, direction: 'up' | 'down') => {
      updatePlan((prev) => {
        const groups = moveGroupInList(prev.groups, groupId, direction)
        return groups === prev.groups ? prev : { groups }
      })
    },
    [updatePlan],
  )

  const insertTasksAt = useCallback(
    (groupId: string, inputs: Omit<Task, 'id'>[], index: number) => {
      if (inputs.length === 0) return
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          tasks: insertTasksInList(g.tasks, inputs, index),
        })),
      }))
    },
    [updatePlan],
  )

  const addTask = useCallback(
    (groupId: string, input: Omit<Task, 'id'>) => {
      insertTasksAt(groupId, [input], Number.MAX_SAFE_INTEGER)
    },
    [insertTasksAt],
  )

  const addTasks = useCallback(
    (groupId: string, inputs: Omit<Task, 'id'>[]) => {
      insertTasksAt(groupId, inputs, Number.MAX_SAFE_INTEGER)
    },
    [insertTasksAt],
  )

  const updateTask = useCallback(
    (groupId: string, task: Task) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          const previous = g.tasks.find((t) => t.id === task.id)
          let next = task
          if (previous && isTaskDelay(previous)) {
            // Clearing empty demotes a delay; otherwise keep the delay flag.
            next =
              task.empty === true
                ? { ...task, delay: true, empty: true }
                : (({ delay: _drop, ...rest }) => rest)(task)
          }
          return {
            ...g,
            tasks: g.tasks.map((t) => (t.id === task.id ? next : t)),
          }
        }),
      }))
    },
    [updatePlan],
  )

  const removeTask = useCallback(
    (groupId: string, taskId: string) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          tasks: g.tasks.filter((t) => t.id !== taskId),
        })),
      }))
    },
    [updatePlan],
  )

  const insertTaskAt = useCallback(
    (groupId: string, task: Task, index: number) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (g.tasks.some((t) => t.id === task.id)) return g
          const tasks = [...g.tasks]
          const at = Math.max(0, Math.min(index, tasks.length))
          tasks.splice(at, 0, task)
          return { ...g, tasks }
        }),
      }))
    },
    [updatePlan],
  )

  /** Insert an empty "delay" before the current block, or append at the end. */
  const insertGotDelayed = useCallback(
    (
      groupId: string,
      now: Date = new Date(),
      concreteOccurrence = false,
    ): boolean => {
      const group = plan.groups.find((g) => g.id === groupId)
      if (!group) return false
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) =>
          applyGotDelayed(g, now, concreteOccurrence),
        ),
      }))
      return true
    },
    [plan.groups, updatePlan],
  )

  const reorderTasks = useCallback(
    (groupId: string, fromIndex: number, toIndex: number) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (
            fromIndex === toIndex ||
            fromIndex < 0 ||
            toIndex < 0 ||
            fromIndex >= g.tasks.length ||
            toIndex >= g.tasks.length
          ) {
            return g
          }
          const tasks = [...g.tasks]
          const [moved] = tasks.splice(fromIndex, 1)
          if (!moved) return g
          tasks.splice(toIndex, 0, moved)
          return { ...g, tasks }
        }),
      }))
    },
    [updatePlan],
  )

  const setAnchor = useCallback(
    (groupId: string, anchor: StackAnchor) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({ ...g, anchor })),
      }))
    },
    [updatePlan],
  )

  const replaceTasks = useCallback(
    (groupId: string, tasks: Task[]) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({ ...g, tasks })),
      }))
    },
    [updatePlan],
  )

  const shiftStack = useCallback(
    (groupId: string, deltaMs: number) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          anchor: shiftAnchor(g.anchor, deltaMs),
        })),
      }))
    },
    [updatePlan],
  )

  const setTaskDuration = useCallback(
    (groupId: string, taskId: string, durationMinutes: number) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          tasks: g.tasks.map((t) =>
            t.id === taskId
              ? { ...t, durationMinutes: Math.max(1, durationMinutes) }
              : t,
          ),
        })),
      }))
    },
    [updatePlan],
  )

  const clearGroupTasks = useCallback(
    (groupId: string) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          tasks: [],
        })),
      }))
    },
    [updatePlan],
  )

  const setGroupEnabled = useCallback(
    (groupId: string, enabled: boolean) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          const next = { ...g }
          if (enabled) delete next.enabled
          else next.enabled = false
          return next
        }),
      }))
    },
    [updatePlan],
  )

  const setGroupName = useCallback(
    (groupId: string, name: string) => {
      const trimmed = name.trim()
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (trimmed) return { ...g, name: trimmed }
          const next = { ...g }
          delete next.name
          return next
        }),
      }))
    },
    [updatePlan],
  )

  /** Save the group's current blocks + anchor as the checkpoint to revert to later. */
  const saveCheckpoint = useCallback(
    (groupId: string) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => ({
          ...g,
          checkpoint: createCheckpoint(g.tasks, g.anchor),
        })),
      }))
    },
    [updatePlan],
  )

  /** Replace the group's blocks (and anchor, when saved) with its checkpoint. */
  const revertToCheckpoint = useCallback(
    (groupId: string) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (!g.checkpoint) return g
          let anchor = g.anchor
          if (g.checkpoint.anchor) {
            anchor = { ...g.checkpoint.anchor }
            if (isAnchorPinCurrent(g)) {
              anchor = {
                ...anchorOnDay(anchor, new Date(g.anchor.at)),
                pinned: true,
                ...(typeof g.anchor.pinnedAt === 'string'
                  ? { pinnedAt: g.anchor.pinnedAt }
                  : {}),
              }
            }
          }
          return {
            ...g,
            tasks: tasksFromCheckpoint(g.checkpoint),
            ...(g.checkpoint.anchor ? { anchor } : {}),
          }
        }),
      }))
    },
    [updatePlan],
  )

  /** Directly set (or clear) a group's checkpoint, e.g. to undo a save/revert. */
  const setCheckpoint = useCallback(
    (groupId: string, checkpoint: BlockGroupCheckpoint | undefined) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (checkpoint) return { ...g, checkpoint }
          const next = { ...g }
          delete next.checkpoint
          return next
        }),
      }))
    },
    [updatePlan],
  )

  const setGroupColor = useCallback(
    (groupId: string, color: string | undefined) => {
      const trimmed = color?.trim()
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (trimmed) return { ...g, color: trimmed }
          const next = { ...g }
          delete next.color
          return next
        }),
      }))
    },
    [updatePlan],
  )

  /** Flip to Starts and capture intended end for execution mode. */
  const beginExecution = useCallback(
    (groupId: string, now: Date = new Date()) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) =>
          prepareGroupForExecution(g, now),
        ),
      }))
    },
    [updatePlan],
  )

  const setIntendedEndAt = useCallback(
    (groupId: string, intendedEndAt: string | undefined) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          if (intendedEndAt) return { ...g, intendedEndAt }
          const next = { ...g }
          delete next.intendedEndAt
          return next
        }),
      }))
    },
    [updatePlan],
  )

  const setCalendarGuests = useCallback(
    (groupId: string, guestsByCalendar: Record<string, CalendarGuest[]>) => {
      // Guest bookkeeping is plan metadata, not calendar-content editing; it
      // must not itself schedule an automatic calendar rewrite.
      updatePlan(
        (prev) => ({
          groups: mapGroup(prev.groups, groupId, (g) => {
            const merged = mergeCalendarGuests(g.calendarGuests, guestsByCalendar)
            if (!merged) {
              if (!g.calendarGuests) return g
              const next = { ...g }
              delete next.calendarGuests
              return next
            }
            return { ...g, calendarGuests: merged }
          }),
        }),
        { countsAsContentEdit: false },
      )
    },
    [updatePlan],
  )

  const clearIntendedEndAt = useCallback(
    (groupId: string) => {
      updatePlan((prev) => ({
        groups: mapGroup(prev.groups, groupId, (g) => {
          const hadIntended = Boolean(g.intendedEndAt)
          const hadDone = g.tasks.some((t) => t.done === true)
          if (!hadIntended && !hadDone) return g
          const next = { ...g }
          delete next.intendedEndAt
          if (hadDone) {
            next.tasks = g.tasks.map((t) => {
              if (!t.done) return t
              const { done: _d, ...rest } = t
              return rest
            })
          }
          return next
        }),
      }))
    },
    [updatePlan],
  )

  /** Reset to a blank plan (e.g. on sign-out, before the next account's data loads). */
  const clear = useCallback(() => {
    setPlan(defaultPlan())
  }, [])

  /** Apply a plan pulled from cross-device sync (already normalized). */
  const replacePlan = useCallback((next: Plan) => {
    setPlan(next)
  }, [])

  const findGroupForTask = useCallback(
    (taskId: string): BlockGroup | undefined =>
      plan.groups.find((g) => g.tasks.some((t) => t.id === taskId)),
    [plan.groups],
  )

  return {
    plan,
    localEditRevision,
    addGroup,
    removeGroup,
    duplicateGroup,
    insertGroupAt,
    addGroupFromArchived,
    moveGroup,
    addTask,
    addTasks,
    insertTasksAt,
    updateTask,
    removeTask,
    insertTaskAt,
    insertGotDelayed,
    reorderTasks,
    setAnchor,
    replaceTasks,
    shiftStack,
    setTaskDuration,
    clearGroupTasks,
    setGroupEnabled,
    setGroupName,
    setGroupColor,
    saveCheckpoint,
    revertToCheckpoint,
    setCheckpoint,
    beginExecution,
    setIntendedEndAt,
    setCalendarGuests,
    clearIntendedEndAt,
    clear,
    replacePlan,
    findGroupForTask,
  }
}
