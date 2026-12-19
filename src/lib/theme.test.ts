import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getThemePreference,
  resolveTheme,
  setThemePreference,
  THEME_STORAGE_KEY,
} from './theme'

describe('theme preference', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = ''
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
  })

  it('defaults to system and validates stored values', () => {
    localStorage.removeItem(THEME_STORAGE_KEY)
    expect(getThemePreference()).toBe('system')
    localStorage.setItem(THEME_STORAGE_KEY, 'midnight')
    expect(getThemePreference()).toBe('system')
    setThemePreference('dark')
    expect(getThemePreference()).toBe('dark')
    setThemePreference('light')
    expect(getThemePreference()).toBe('light')
  })

  it('resolves system against the OS appearance', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})
