import { useEffect, useState } from 'react'
import {
  DEFAULT_ALARM_SOUND_ID,
  resolveAlarmSound,
} from '../lib/alarmSounds'
import {
  isSoundPreviewActive,
  startSoundPreview,
  stopSoundPreview,
  stopSoundPreviewOwnedBy,
  subscribeSoundPreview,
} from '../lib/soundPreview'

/**
 * Small play/stop toggle that previews a bundled alarm sound in the browser.
 * Pass the alarm's sound id; undefined resolves to the built-in default.
 */
export function SoundPreviewButton({ soundId }: { soundId?: string }) {
  const [token] = useState(() => Symbol('sound-preview'))
  const [playing, setPlaying] = useState(false)
  const sound =
    resolveAlarmSound(soundId ?? DEFAULT_ALARM_SOUND_ID) ??
    resolveAlarmSound(DEFAULT_ALARM_SOUND_ID)

  useEffect(() => {
    const sync = () => setPlaying(isSoundPreviewActive(token))
    const unsubscribe = subscribeSoundPreview(sync)
    return () => {
      unsubscribe()
      stopSoundPreviewOwnedBy(token)
    }
  }, [token])

  if (!sound?.previewUrl) return null

  return (
    <button
      type="button"
      className={[
        'sound-preview-btn',
        playing ? 'is-playing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={
        playing ? `Pause ${sound.label} preview` : `Play ${sound.label} preview`
      }
      aria-pressed={playing}
      title={playing ? 'Pause preview' : `Preview ${sound.label}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (playing) {
          stopSoundPreview()
        } else {
          startSoundPreview(sound, token)
        }
      }}
    >
      {playing ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
      ) : (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M8 5v14l11-7z" />
        </svg>
      )}
    </button>
  )
}
