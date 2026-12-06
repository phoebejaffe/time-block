import { useEffect, useState } from 'react'
import { DEFAULT_ALARM_SOUND_ID, getAlarmSound } from '../lib/alarmSounds'

// Singleton preview playback: starting one preview stops any other, and a
// preview stops when its button unmounts (modal close, editor cancel, …).
let activeAudio: HTMLAudioElement | null = null
let activeToken: symbol | null = null
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((listener) => listener())
}

export function stopSoundPreview() {
  if (!activeAudio) return
  try {
    activeAudio.pause()
  } catch {
    /* ignore */
  }
  activeAudio = null
  activeToken = null
  notify()
}

function startSoundPreview(url: string, token: symbol) {
  stopSoundPreview()
  const audio = new Audio(url)
  activeAudio = audio
  activeToken = token
  audio.addEventListener('ended', () => {
    if (activeAudio === audio) {
      activeAudio = null
      activeToken = null
      notify()
    }
  })
  void audio.play().catch(() => {
    if (activeAudio === audio) {
      activeAudio = null
      activeToken = null
      notify()
    }
  })
  notify()
}

/**
 * Small play/stop toggle that previews a bundled alarm sound in the browser.
 * Pass the alarm's sound id; undefined resolves to the built-in default.
 */
export function SoundPreviewButton({ soundId }: { soundId?: string }) {
  const [token] = useState(() => Symbol('sound-preview'))
  const [playing, setPlaying] = useState(false)
  const sound =
    getAlarmSound(soundId ?? DEFAULT_ALARM_SOUND_ID) ??
    getAlarmSound(DEFAULT_ALARM_SOUND_ID)

  useEffect(() => {
    function sync() {
      setPlaying(activeToken === token && activeAudio != null)
    }
    listeners.add(sync)
    return () => {
      listeners.delete(sync)
      if (activeToken === token) stopSoundPreview()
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
        playing ? `Stop ${sound.label} preview` : `Play ${sound.label} preview`
      }
      aria-pressed={playing}
      title={playing ? 'Stop preview' : `Preview ${sound.label}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (playing) {
          stopSoundPreview()
        } else {
          startSoundPreview(sound.previewUrl, token)
        }
      }}
    >
      {playing ? (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <rect x="5" y="5" width="14" height="14" rx="2" />
        </svg>
      ) : (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M8 5v14l11-7z" />
        </svg>
      )}
    </button>
  )
}
