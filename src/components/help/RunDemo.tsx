import { useState } from 'react'
import {
  applyGotDelayed,
  createBlockGroup,
  createTask,
  resolveStack,
  type BlockGroup,
  type Task,
} from '../../lib/tasks'
import { RunSheetContent } from '../RunSheet'
import { DemoHint, DemoResetButton } from './demoBits'

function initialGroup(): BlockGroup {
  const start = new Date(Date.now() - 3 * 60_000)
  const group = createBlockGroup({
    id: 'help-run-demo',
    name: 'Bedtime routine',
    anchor: { kind: 'start', at: start.toISOString(), pinned: true },
    tasks: [
      createTask({ title: 'Put phone away', durationMinutes: 5 }),
      createTask({ title: 'Brush teeth', durationMinutes: 5 }),
      createTask({ title: 'Read in bed', durationMinutes: 15 }),
    ],
  })
  const end = resolveStack(group.tasks, group.anchor).at(-1)?.end
  return end
    ? { ...group, intendedEndAt: end.toISOString() }
    : group
}

/** Use the app's actual run sheet against an isolated in-memory plan. */
export function RunDemo() {
  const [group, setGroup] = useState(initialGroup)

  function updateTask(task: Task) {
    setGroup((current) => ({
      ...current,
      tasks: current.tasks.map((item) => (item.id === task.id ? task : item)),
    }))
  }

  return (
    <div className="help-demo help-demo-run">
      <DemoResetButton onReset={() => setGroup(initialGroup())} />
      <RunSheetContent
        group={group}
        scrollToCurrentOnMount={false}
        onClose={() => {}}
        onEnd={() => setGroup(initialGroup())}
        onGotDelayed={() =>
          setGroup((current) => applyGotDelayed(current, new Date(), true))
        }
        onUpdateTask={updateTask}
        onEditTask={() => {}}
      />
      <DemoHint>
        Check off blocks as you go or add a delay to the run
      </DemoHint>
    </div>
  )
}
