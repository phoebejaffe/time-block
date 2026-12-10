/** Allowed appearance preferences (`system` follows the OS). */
export const THEME_OPTIONS = ['system', 'light', 'dark'] as const
export type ThemePreference = (typeof THEME_OPTIONS)[number]

/**
 * Appearance is a per-device preference: phones and laptops share the same
 * account but rarely share the room they're in, so this lives in
 * localStorage rather than the synced user doc.
 */
export const THEME_STORAGE_KEY = 'time-block:theme'

const listeners = new Set<() => void>()

export function getThemePreference(): ThemePreference {
  const stored = localStorage.getItem(THEME_STORAGE_KEY)
  return THEME_OPTIONS.includes(stored as ThemePreference)
    ? (stored as ThemePreference)
    : 'system'
}

export function setThemePreference(pref: ThemePreference): void {
  localStorage.setItem(THEME_STORAGE_KEY, pref)
  applyThemePreference(pref)
  listeners.forEach((listener) => listener())
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function resolveTheme(
  pref: ThemePreference,
  systemDark: boolean,
): 'light' | 'dark' {
  if (pref !== 'system') return pref
  return systemDark ? 'dark' : 'light'
}

export function applyThemePreference(pref: ThemePreference): void {
  document.documentElement.dataset.theme = resolveTheme(
    pref,
    window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
}

/** Applies the stored preference before React mounts. */
export function seedTheme(): void {
  applyThemePreference(getThemePreference())
}
