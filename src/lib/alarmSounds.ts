import {
  customSoundFilename,
  getCustomSoundMeta,
  isCustomSoundId,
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
