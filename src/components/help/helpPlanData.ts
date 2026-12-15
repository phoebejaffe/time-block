import {
  createBlockGroup,
  createSavedBlock,
  createTask,
  type BlockGroup,
  type BlockLibrary,
} from '../../lib/tasks'
import { demoIso } from './demoUtils'

export type DemoKind = 'build' | 'push'

export const DEMO_LIBRARY: BlockLibrary = {
  updatedAt: '2026-12-15T00:00:00.000Z',
  categories: [
    {
      id: 'help-errands',
      name: 'Errands',
      blocks: [
        createSavedBlock({ id: 'help-drive', title: 'Drive downtown', durationMinutes: 25 }),
        createSavedBlock({ id: 'help-grocery', title: 'Grocery run', durationMinutes: 45 }),
        createSavedBlock({ id: 'help-post', title: 'Post office', durationMinutes: 15 }),
      ],
    },
    {
      id: 'help-chores',
      name: 'Chores',
      blocks: [
        createSavedBlock({ id: 'help-laundry', title: 'Laundry', durationMinutes: 30 }),
        createSavedBlock({ id: 'help-dishes', title: 'Dishes', durationMinutes: 20 }),
      ],
    },
  ],
}

export function initialGroup(kind: DemoKind): BlockGroup {
  if (kind === 'push') {
    return createBlockGroup({
      id: 'help-push-demo',
      name: 'Evening routine',
      anchor: { kind: 'start', at: demoIso(18, 0) },
      tasks: [
        createTask({ title: 'Cook dinner', durationMinutes: 30 }),
        createTask({ title: 'Eat', durationMinutes: 20 }),
        createTask({ title: 'Clean up', durationMinutes: 15 }),
      ],
    })
  }
  const exampleDay = new Date()
  exampleDay.setDate(exampleDay.getDate() + 1)
  return createBlockGroup({
    id: 'help-build-demo',
    name: 'Errands',
    anchor: { kind: 'start', at: demoIso(13, 0, exampleDay) },
    tasks: [createTask({ title: 'Drive downtown', durationMinutes: 25 })],
  })
}
