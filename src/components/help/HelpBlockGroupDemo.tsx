import { useContext, useState } from 'react'
import {
  createCheckpoint,
  createSavedBlock,
  createTask,
  isTaskDisabled,
  resolveStack,
  stackDayKey,
  tasksFromCheckpoint,
  type Task,
} from '../../lib/tasks'
import { DEFAULT_ALARM_SOUND_ID } from '../../lib/alarmSounds'
import {
  stackPushFingerprint,
  type PushSnapshot,
  type PushedEvent,
} from '../../lib/pushedEvents'
import { HelpPlanContext } from './helpPlanContext'
import {
  DEMO_LIBRARY,
  initialGroup,
  type AdvancedDemoScenario,
  type DemoKind,
} from './helpPlanData'
import { BlockGroupPanel } from '../TaskSidebar'
import { DemoHint, DemoResetButton } from './demoBits'

const noop = () => {}
const DEMO_CALENDAR_ID = 'help-demo-calendar'

/** Render the real plan editor and library picker against isolated demo data. */
export function HelpBlockGroupDemo({
  kind,
  scenario,
  menuOverModal = true,
}: {
  kind: DemoKind
  scenario?: AdvancedDemoScenario
  menuOverModal?: boolean
}) {
  const sharedPlan = useContext(HelpPlanContext)
  const [localGroup, setLocalGroup] = useState(() => initialGroup(kind, scenario))
  const group = kind === 'build' && sharedPlan ? sharedPlan.group : localGroup
  const setGroup = kind === 'build' && sharedPlan
    ? sharedPlan.setGroup
    : setLocalGroup
  const [editingId, setEditingId] = useState<string | null>(null)
  const [blockLibrary, setBlockLibrary] = useState(DEMO_LIBRARY)
  const [pushedEvents, setPushedEvents] = useState<PushedEvent[]>([])
  const [pushSnapshots, setPushSnapshots] = useState<PushSnapshot[]>([])

  function reset() {
    if (kind === 'build' && sharedPlan) sharedPlan.reset()
    else setLocalGroup(initialGroup(kind, scenario))
    setEditingId(null)
    setBlockLibrary(DEMO_LIBRARY)
    setPushedEvents([])
    setPushSnapshots([])
  }

  function updateTask(task: Task) {
    setGroup((current) => ({
      ...current,
      tasks: current.tasks.map((item) => (item.id === task.id ? task : item)),
    }))
  }

  function insertTask(task: Task, index: number) {
    setGroup((current) => {
      const tasks = [...current.tasks]
      tasks.splice(Math.max(0, Math.min(index, tasks.length)), 0, task)
      return { ...current, tasks }
    })
  }

  function addLibraryBlocks(inputs: Omit<Task, 'id'>[], index?: number) {
    setGroup((current) => {
      const tasks = [...current.tasks]
      const at = Math.max(0, Math.min(index ?? tasks.length, tasks.length))
      tasks.splice(at, 0, ...inputs.map((input) => createTask(input)))
      return { ...current, tasks }
    })
  }

  function reorderTasks(from: number, to: number) {
    setGroup((current) => {
      const tasks = [...current.tasks]
      const [task] = tasks.splice(from, 1)
      if (!task) return current
      tasks.splice(Math.max(0, Math.min(to, tasks.length)), 0, task)
      return { ...current, tasks }
    })
  }

  function addTaskToLibrary(task: Task) {
    const block = createSavedBlock({
      title: task.title,
      durationMinutes: task.durationMinutes,
      ...(task.empty ? { empty: true } : {}),
      ...(task.note ? { note: task.note } : {}),
      ...(task.location ? { location: task.location } : {}),
      ...(task.color ? { color: task.color } : {}),
      ...(task.alarms ? { alarms: task.alarms } : {}),
    })
    setBlockLibrary((current) => {
      const existing = current.categories.find(
        (category) => category.id === 'help-saved',
      )
      return {
        ...current,
        categories: existing
          ? current.categories.map((category) =>
              category.id === 'help-saved'
                ? { ...category, blocks: [...category.blocks, block] }
                : category,
            )
          : [
              ...current.categories,
              { id: 'help-saved', name: 'Saved from plan', blocks: [block] },
            ],
      }
    })
  }

  function syncToCalendar() {
    const dayKey = stackDayKey(group.tasks, group.anchor)
    const pushedAt = new Date().toISOString()
    const tasksToPush = group.tasks.filter(
      (task) => !task.empty && !isTaskDisabled(task),
    )
    setPushedEvents((current) => [
      ...current.filter(
        (event) =>
          event.groupId !== group.id ||
          event.dayKey !== dayKey ||
          event.calendarId !== DEMO_CALENDAR_ID,
      ),
      ...tasksToPush.map((task) => ({
        calendarId: DEMO_CALENDAR_ID,
        eventId: `help-${task.id}`,
        taskId: task.id,
        groupId: group.id,
        dayKey,
        pushedAt,
      })),
    ])
    setPushSnapshots((current) => [
      ...current.filter(
        (snapshot) =>
          snapshot.groupId !== group.id ||
          snapshot.dayKey !== dayKey ||
          snapshot.calendarId !== DEMO_CALENDAR_ID,
      ),
      {
        calendarId: DEMO_CALENDAR_ID,
        groupId: group.id,
        dayKey,
        fingerprint: stackPushFingerprint(resolveStack(group.tasks, group.anchor)),
        savedAt: pushedAt,
      },
    ])
  }

  return (
    <div
      className={[
        'help-demo',
        'help-plan-demo',
        `help-plan-${kind}`,
        scenario ? `help-scenario-${scenario}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <DemoResetButton onReset={reset} />
      <BlockGroupPanel
        group={group}
        collapsedLabel={group.name ?? 'Plan'}
        canDeleteGroup={false}
        canMoveGroupUp={false}
        canMoveGroupDown={false}
        pushedEvents={pushedEvents}
        pushSnapshots={pushSnapshots}
        editingId={editingId}
        onEditingIdChange={setEditingId}
        onInsertTask={insertTask}
        onUpdate={updateTask}
        onRemove={(id) =>
          setGroup((current) => ({
            ...current,
            tasks: current.tasks.filter((task) => task.id !== id),
          }))
        }
        onReorder={reorderTasks}
        onAnchorChange={(anchor) =>
          setGroup((current) => ({ ...current, anchor }))
        }
        onDeleteGroup={noop}
        onDuplicateGroup={noop}
        onArchiveGroup={noop}
        onMoveGroupUp={noop}
        onMoveGroupDown={noop}
        onSaveCheckpoint={() =>
          setGroup((current) => ({
            ...current,
            checkpoint: createCheckpoint(current.tasks, current.anchor),
          }))
        }
        onRevertToCheckpoint={() =>
          setGroup((current) => {
            if (!current.checkpoint) return current
            return {
              ...current,
              tasks: tasksFromCheckpoint(current.checkpoint),
              anchor: current.checkpoint.anchor ?? current.anchor,
            }
          })
        }
        onSetGroupEnabled={(enabled) =>
          setGroup((current) => ({ ...current, enabled }))
        }
        onOpenCommit={kind === 'push' ? syncToCalendar : noop}
        onDeleteFromCalendar={noop}
        onTaskEditPreview={noop}
        onRenameGroup={(name) =>
          setGroup((current) => {
            const next = { ...current }
            const trimmed = name.trim()
            if (trimmed) next.name = trimmed
            else delete next.name
            return next
          })
        }
        onSetGroupColor={(color) =>
          setGroup((current) => ({ ...current, color }))
        }
        blockLibrary={blockLibrary}
        onAddFromLibrary={addLibraryBlocks}
        onAddToLibrary={addTaskToLibrary}
        menuOverModal={menuOverModal}
        timeStepMinutes={5}
        defaultBlockMinutes={30}
        defaultAlarmSoundId={DEFAULT_ALARM_SOUND_ID}
      />
      {kind === 'build' && (
        <DemoHint>
          Start with a library block, then adjust the plan for today
        </DemoHint>
      )}
      {kind === 'push' && (
        <DemoHint>
          Add to calendar, change a duration, then update the shifted blocks
        </DemoHint>
      )}
    </div>
  )
}
