export const SCREENSHOT_DEMO_CONTENT = {
  plans: {
    morning: {
      id: 'demo-plan-weekday-morning',
      name: 'Weekday morning',
      color: '#0f6e56',
      anchor: { kind: 'end', minutesFromBase: 40 },
      tasks: [
        {
          key: 'wake-up',
          title: 'Wake up',
          durationMinutes: 30,
          doneWhenRunning: true,
        },
        {
          key: 'brush-teeth',
          title: 'Brush teeth',
          durationMinutes: 5,
          doneWhenRunning: true,
        },
        {
          key: 'shower',
          title: 'Shower',
          durationMinutes: 15,
          doneWhenRunning: true,
        },
        {
          key: 'breakfast',
          title: 'Breakfast',
          durationMinutes: 20,
        },
        {
          key: 'pack-bag',
          title: 'Pack bag',
          durationMinutes: 10,
        },
        {
          key: 'walk-to-work',
          title: 'Walk to work',
          durationMinutes: 15,
        },
      ],
    },
    weekend: {
      id: 'demo-plan-weekend-morning',
      name: 'Weekend morning',
      color: '#c27803',
      enabled: false,
      anchor: { kind: 'start', minutesFromBase: 100 },
      tasks: [
        {
          key: 'weekend-wake-up',
          title: 'Wake up',
          durationMinutes: 30,
        },
        {
          key: 'weekend-brush-teeth',
          title: 'Brush teeth',
          durationMinutes: 5,
        },
        {
          key: 'weekend-shower',
          title: 'Shower',
          durationMinutes: 15,
        },
        {
          key: 'weekend-breakfast',
          title: 'Breakfast',
          durationMinutes: 20,
        },
        {
          key: 'weekend-pack-bag',
          title: 'Pack bag',
          durationMinutes: 10,
        },
        {
          key: 'weekend-walk',
          title: 'Walk',
          durationMinutes: 15,
        },
      ],
    },
    evening: {
      id: 'demo-plan-wind-down',
      name: 'Wind down for bed',
      color: '#526ac9',
      enabled: false,
      anchor: { kind: 'start', minutesFromBase: 700 },
      tasks: [
        {
          key: 'evening-tidy',
          title: 'Evening tidy',
          durationMinutes: 15,
        },
        {
          key: 'wash-up',
          title: 'Wash up',
          durationMinutes: 10,
        },
        {
          key: 'read',
          title: 'Read',
          durationMinutes: 20,
        },
      ],
    },
  },
  calendars: {
    personal: {
      id: 'demo-calendar-personal',
      summary: 'Personal',
      backgroundColor: '#4285f4',
      foregroundColor: '#ffffff',
    },
    work: {
      id: 'demo-calendar-work',
      summary: 'Work',
      backgroundColor: '#8e24aa',
      foregroundColor: '#ffffff',
    },
  },
  events: [
    {
      calendar: 'work',
      key: 'standup',
      title: 'Team standup',
      startMinutesFromBase: 40,
      endMinutesFromBase: 70,
    },
    {
      calendar: 'work',
      key: 'focus-time',
      title: 'Focus time',
      startMinutesFromBase: 70,
      endMinutesFromBase: 160,
    },
    {
      calendar: 'personal',
      key: 'lunch',
      title: 'Lunch break',
      startMinutesFromBase: 220,
      endMinutesFromBase: 280,
    },
    {
      calendar: 'work',
      key: 'project-review',
      title: 'Project review',
      startMinutesFromBase: 340,
      endMinutesFromBase: 400,
    },
  ],
  libraryCategories: [
    {
      name: 'Morning',
      blocks: [
        { title: 'Wake up', durationMinutes: 30 },
        { title: 'Brush teeth', durationMinutes: 5 },
        { title: 'Shower', durationMinutes: 15 },
        { title: 'Breakfast', durationMinutes: 20 },
        { title: 'Pack bag', durationMinutes: 10 },
        { title: 'Walk to work', durationMinutes: 15 },
      ],
    },
    {
      name: 'Work',
      blocks: [
        { title: 'Email & messages', durationMinutes: 20 },
        { title: 'Meeting (30m)', durationMinutes: 30 },
        { title: 'Meeting (60m)', durationMinutes: 60 },
        { title: 'Quick task', durationMinutes: 15 },
        { title: 'Deep work', durationMinutes: 60 },
        { title: 'Focus work', durationMinutes: 45 },
        { title: 'Lunch', durationMinutes: 30 },
        { title: 'Break', durationMinutes: 15 },
        { title: 'Wrap up', durationMinutes: 15 },
        { title: 'Walk to car', durationMinutes: 5 },
      ],
    },
    {
      name: 'Evening',
      blocks: [
        { title: 'Drive home', durationMinutes: 30 },
        { title: 'Carpool', durationMinutes: 40 },
        { title: 'Evening walk', durationMinutes: 20 },
        { title: 'Make dinner', durationMinutes: 30 },
        { title: 'Eat dinner', durationMinutes: 20 },
        { title: 'Clean up dinner', durationMinutes: 15 },
        { title: 'Chores', durationMinutes: 20 },
        { title: 'Family time', durationMinutes: 45 },
        { title: 'Personal project', durationMinutes: 30 },
        { title: 'Dregs and teeth', durationMinutes: 15 },
        { title: 'Evening tidy', durationMinutes: 15 },
        { title: 'Wind down', durationMinutes: 30 },
        { title: 'Read', durationMinutes: 30 },
        { title: 'Time block for tomorrow', durationMinutes: 10 },
        { title: 'Sleep (7h)', durationMinutes: 420 },
        { title: 'Sleep (8h)', durationMinutes: 480 },
      ],
    },
  ],
  archive: {
    id: 'demo-archived-weekly-reset',
    name: 'Weekly reset',
    tasks: [
      { title: 'Review the week', durationMinutes: 20 },
      { title: 'Clear desktop + downloads', durationMinutes: 15 },
      { title: 'Plan next week', durationMinutes: 25 },
    ],
  },
  settings: {
    clockFormat: '12h',
  },
} satisfies ScreenshotDemoContent

export type ScreenshotDemoTaskContent = {
  key: string
  title: string
  durationMinutes: number
  note?: string
  location?: string
  color?: string
  empty?: boolean
  doneWhenRunning?: boolean
  alarm?: {
    offsetMinutes: number
    soundId: string
    name: string
  }
}

export type ScreenshotDemoPlanContent = {
  id: string
  name: string
  color: string
  enabled?: boolean
  anchor: {
    kind: 'start' | 'end'
    minutesFromBase: number
  }
  tasks: ScreenshotDemoTaskContent[]
}

export type ScreenshotDemoContent = {
  plans: {
    morning: ScreenshotDemoPlanContent
    weekend: ScreenshotDemoPlanContent
    evening: ScreenshotDemoPlanContent
  }
  calendars: {
    personal: {
      id: string
      summary: string
      backgroundColor: string
      foregroundColor: string
    }
    work: {
      id: string
      summary: string
      backgroundColor: string
      foregroundColor: string
    }
  }
  events: {
    calendar: 'personal' | 'work'
    key: string
    title: string
    startMinutesFromBase: number
    endMinutesFromBase: number
  }[]
  libraryCategories: {
    name: string
    blocks: {
      title: string
      durationMinutes: number
    }[]
  }[]
  archive: {
    id: string
    name: string
    tasks: {
      title: string
      durationMinutes: number
    }[]
  }
  settings: {
    clockFormat: '12h' | '24h' | 'compact'
  }
}
