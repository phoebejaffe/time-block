import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/platform', () => ({
  isIOS: vi.fn(),
  seedPlatform: vi.fn(),
}))

import { isIOS } from '../lib/platform'
import { defaultPlanArchive } from '../lib/planArchive'
import { defaultBlockLibrary, defaultPlan } from '../lib/tasks'
import { defaultUserSettings } from '../lib/userSettings'
import { SettingsMenu } from './SettingsMenu'

const noop = () => {}

function renderMenu() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <SettingsMenu
        signedIn
        onSignOut={noop}
        blockLibrary={defaultBlockLibrary()}
        onReplaceBlockLibrary={noop}
        onOpenArchivedPlans={noop}
        plan={defaultPlan()}
        onReplacePlan={noop}
        planArchive={defaultPlanArchive()}
        onReplacePlanArchive={noop}
        savedCalendarUsers={[]}
        onReplaceSavedCalendarUsers={noop}
        settings={defaultUserSettings()}
        onReplaceSettings={noop}
        targetCalendarId=""
        onTargetCalendarChange={noop}
        calendars={[]}
        writableCalendars={[]}
        accountDeletion={{ phase: 'idle' }}
        accountDeletionLocked={false}
        onPreflightAccountDeletion={noop}
        onConfirmAccountDeletion={noop}
        onRetryAccountDeletion={noop}
      />,
    )
  })
  return {
    container,
    cleanup() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function openMenu(container: HTMLElement) {
  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Menu"]',
  )
  expect(button).toBeTruthy()
  return click(button!)
}

function menuItemLabels(): string[] {
  return [...document.body.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent?.trim() ?? '',
  )
}

describe('SettingsMenu', () => {
  beforeEach(() => {
    vi.mocked(isIOS).mockReset()
  })

  it('places Reload app immediately above Sign out on web', async () => {
    vi.mocked(isIOS).mockReturnValue(false)
    const view = renderMenu()
    try {
      await openMenu(view.container)
      const labels = menuItemLabels()
      expect(labels.indexOf('Reload app')).toBeGreaterThanOrEqual(0)
      expect(labels.indexOf('Sign out')).toBe(labels.indexOf('Reload app') + 1)
    } finally {
      view.cleanup()
    }
  })

  it('omits Reload app in the iOS shell', async () => {
    vi.mocked(isIOS).mockReturnValue(true)
    const view = renderMenu()
    try {
      await openMenu(view.container)
      expect(menuItemLabels()).not.toContain('Reload app')
      expect(menuItemLabels()).toContain('Sign out')
    } finally {
      view.cleanup()
    }
  })
})
