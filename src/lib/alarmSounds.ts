import {
  customSoundFilename,
  getCustomSoundMeta,
  isCustomSoundId,
  type CustomSoundMap,
} from './customSounds'

export type AlarmSound = {
  id: string
  label: string
  nativeFilename: string
  previewUrl: string
}

export const ALARM_SOUNDS: readonly AlarmSound[] = [
  {
    id: 'vibrate-only',
    label: 'Vibrate only',
    nativeFilename: 'timeblock-vibrate-only.caf',
    previewUrl: 'sounds/timeblock-vibrate-only.mp3',
  },
  {
    id: 'chime',
    label: 'Chime',
    nativeFilename: 'timeblock-chime.caf',
    previewUrl: 'sounds/timeblock-chime.mp3',
  },
  {
    id: 'temple',
    label: 'Temple',
    nativeFilename: 'timeblock-temple.caf',
    previewUrl: 'sounds/timeblock-temple.mp3',
  },
  {
    id: 'bells',
    label: 'Bells',
    nativeFilename: 'timeblock-bells.caf',
    previewUrl: 'sounds/timeblock-bells.mp3',
  },
  {
    id: 'mallet',
    label: 'Mallet',
    nativeFilename: 'timeblock-mallet.caf',
    previewUrl: 'sounds/timeblock-mallet.mp3',
  },
  {
    id: 'glass',
    label: 'Glass',
    nativeFilename: 'timeblock-glass.caf',
    previewUrl: 'sounds/timeblock-glass.mp3',
  },
  {
    id: 'double-ping',
    label: 'Double ping',
    nativeFilename: 'timeblock-double-ping.caf',
    previewUrl: 'sounds/timeblock-double-ping.mp3',
  },
  {
    id: 'rising-chime',
    label: 'Rising chime',
    nativeFilename: 'timeblock-rising-chime.caf',
    previewUrl: 'sounds/timeblock-rising-chime.mp3',
  },
]

export const DEFAULT_ALARM_SOUND_ID = 'vibrate-only'

export function getAlarmSound(id: string | undefined): AlarmSound | undefined {
  return ALARM_SOUNDS.find((sound) => sound.id === id)
}

/**
 * Bundled sounds plus registered custom sounds. Custom entries synthesize an
 * AlarmSound view over the synced registry: `nativeFilename` is the file
 * installed under iOS Library/Sounds and `previewUrl` the storage download
 * URL.
 */
export function resolveAlarmSound(id: string | undefined): AlarmSound | undefined {
  const bundled = getAlarmSound(id)
  if (bundled) return bundled
  if (id && isCustomSoundId(id)) {
    const meta = getCustomSoundMeta(id)
    if (meta) {
      return {
        id,
        label: meta.label,
        nativeFilename: customSoundFilename(id),
        previewUrl: meta.downloadUrl,
      }
    }
  }
  return undefined
}

/**
 * Bundled + custom sounds in the user's saved display order. Saved-order
 * ids that no longer resolve are skipped; sounds absent from the saved
 * order keep their default positions (bundled catalog order, then custom
 * sounds oldest-first) after the ordered ones.
 */
export function orderedAlarmSounds(
  order: readonly string[] | undefined,
  customs: CustomSoundMap,
): AlarmSound[] {
  const seen = new Set<string>()
  const out: AlarmSound[] = []
  const push = (id: string) => {
    if (seen.has(id)) return
    const bundled = getAlarmSound(id)
    const meta = bundled ? undefined : customs[id]
    if (!bundled && !(meta && isCustomSoundId(id))) return
    seen.add(id)
    out.push(
      bundled ?? {
        id,
        label: meta!.label,
        nativeFilename: customSoundFilename(id),
        previewUrl: meta!.downloadUrl,
      },
    )
  }
  for (const id of order ?? []) push(id)
  for (const sound of ALARM_SOUNDS) push(sound.id)
  for (const [id] of Object.entries(customs).sort(([, a], [, b]) =>
    a.createdAt.localeCompare(b.createdAt),
  )) {
    push(id)
  }
  return out
}

/** Resolve an optional per-alarm override over the synced default, falling back to vibrate-only. */
export function effectiveAlarmSoundId(
  soundId: string | undefined,
  defaultSoundId: string = DEFAULT_ALARM_SOUND_ID,
): string {
  const candidate = soundId?.trim() ? soundId : defaultSoundId
  if (isCustomSoundId(candidate) && getCustomSoundMeta(candidate)) {
    return candidate
  }
  return getAlarmSound(candidate)?.id ?? DEFAULT_ALARM_SOUND_ID
}
