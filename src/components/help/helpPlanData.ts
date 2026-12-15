import {
  createBlockGroup,
  createCheckpoint,
  createSavedBlock,
  createTask,
  type BlockGroup,
  type BlockLibrary,
} from '../../lib/tasks'
import { DEFAULT_ALARM_SOUND_ID } from '../../lib/alarmSounds'
import { demoIso } from './demoUtils'

export type DemoKind = 'build' | 'push' | 'advanced'
export type AdvancedDemoScenario =
  | 'pinned'
  | 'spacers'
  | 'checkpoint'
  | 'library'
  | 'iphone'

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
    {
      id: 'help-errands',
      name: 'Errands',
      blocks: [
        createSavedBlock({ id: 'help-grocery', title: 'Grocery run', durationMinutes: 45 }),
        createSavedBlock({ id: 'help-post', title: 'Post office', durationMinutes: 15 }),
      ],
    },
    {
      id: 'help-chores',
      name: 'Home',
      blocks: [
        createSavedBlock({ id: 'help-laundry', title: 'Laundry', durationMinutes: 30 }),
        createSavedBlock({ id: 'help-dishes', title: 'Dishes', durationMinutes: 20 }),
      ],
    },
  ],
}

function initialAdvancedGroup(scenario: AdvancedDemoScenario): BlockGroup {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)

  if (scenario === 'pinned') {
    const saturday = new Date()
    const daysUntilSaturday = (6 - saturday.getDay() + 7) % 7 || 7
    saturday.setDate(saturday.getDate() + daysUntilSaturday)
    return createBlockGroup({
      id: 'help-advanced-pinned',
      name: 'Bedtime routine',
      anchor: { kind: 'end', at: demoIso(22, 0, saturday), pinned: true },
      tasks: [
        createTask({ title: 'Get ready for bed', durationMinutes: 15 }),
        createTask({ title: 'Read', durationMinutes: 20 }),
      ],
    })
  }

  if (scenario === 'spacers') {
    return createBlockGroup({
      id: 'help-advanced-spacers',
      name: 'A flexible afternoon',
      anchor: { kind: 'start', at: demoIso(12, 0, tomorrow) },
      tasks: [
        createTask({ title: 'Lunch break', durationMinutes: 30, empty: true }),
        createTask({ title: 'Laundry', durationMinutes: 30, disabled: true }),
        createTask({ title: 'Tidy the kitchen', durationMinutes: 15 }),
      ],
    })
  }

  if (scenario === 'checkpoint') {
    const anchor = { kind: 'end' as const, at: demoIso(8, 30, tomorrow) }
    const savedTasks = [
      createTask({ title: 'Get dressed', durationMinutes: 15 }),
      createTask({ title: 'Have breakfast', durationMinutes: 20 }),
    ]
    const group = createBlockGroup({
      id: 'help-advanced-checkpoint',
      name: 'Morning routine',
      anchor,
      tasks: [
        ...savedTasks,
        createTask({ title: 'Grab an umbrella', durationMinutes: 2 }),
      ],
    })
    return { ...group, checkpoint: createCheckpoint(savedTasks, anchor) }
  }

  if (scenario === 'library') {
    return createBlockGroup({
      id: 'help-advanced-library',
      name: 'Saturday errands',
      anchor: { kind: 'start', at: demoIso(10, 0, tomorrow) },
      tasks: [createTask({ title: 'Grocery run', durationMinutes: 45 })],
    })
  }

  return createBlockGroup({
    id: 'help-advanced-iphone',
    name: 'Get ready for the bus',
    anchor: { kind: 'end', at: demoIso(13, 15, tomorrow) },
    tasks: [
      createTask({
        title: 'Get dressed',
        durationMinutes: 15,
        alarms: [
          {
            id: 'help-leave-alarm',
            pin: 'end',
            offsetMinutes: 0,
            name: 'Time to leave',
            soundId: DEFAULT_ALARM_SOUND_ID,
          },
        ],
      }),
      createTask({ title: 'Pack my bag', durationMinutes: 10 }),
    ],
  })
}

export function initialGroup(
  kind: DemoKind,
  scenario?: AdvancedDemoScenario,
): BlockGroup {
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
  if (kind === 'advanced') {
    return initialAdvancedGroup(scenario ?? 'spacers')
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
