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

/**
 * Last-applied text scale, cached per-device so the synced `fontScale`
 * doesn't pop seconds after boot when Firestore lands. The root font size
 * drives every rem in the app; 1 restores the UA default.
 */
export const FONT_SCALE_STORAGE_KEY = 'time-block:font-scale'

export function applyFontScale(scale: number): void {
  document.documentElement.style.fontSize = scale === 1 ? '' : `${scale}em`
  localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(scale))
}

/**
 * Applies the cached text scale before React mounts, paired with the
 * inline seed script in `index.html` (which covers the pre-module window
 * on cold start). Any plausible positive scale applies — a stale value is
 * corrected as soon as settings sync lands.
 */
export function seedFontScale(): void {
  const scale = Number(localStorage.getItem(FONT_SCALE_STORAGE_KEY))
  if (scale > 0 && scale !== 1 && scale < 3) {
    document.documentElement.style.fontSize = `${scale}em`
  }
}
