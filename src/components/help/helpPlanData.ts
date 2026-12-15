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
      id: 'help-getting-ready',
      name: 'Getting ready',
      blocks: [
        createSavedBlock({ id: 'help-pack-bag', title: 'Pack my bag', durationMinutes: 10 }),
        createSavedBlock({ id: 'help-fill-bottle', title: 'Fill water bottle', durationMinutes: 3 }),
        createSavedBlock({ id: 'help-keys-wallet', title: 'Find keys and wallet', durationMinutes: 3 }),
        createSavedBlock({ id: 'help-put-shoes', title: 'Put on shoes', durationMinutes: 2 }),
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
    name: 'Get ready for the bus',
    anchor: { kind: 'end', at: demoIso(13, 15, exampleDay) },
    tasks: [createTask({ title: 'Get dressed', durationMinutes: 15 })],
  })
}
