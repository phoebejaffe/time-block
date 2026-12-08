import { useEffect, useState } from 'react'
import {
  DEFAULT_ALARM_SOUND_ID,
  getAlarmSound,
  type AlarmSound,
} from '../lib/alarmSounds'
import { TimeBlockBridge } from '../lib/nativeBridge'
import { isIOS } from '../lib/platform'

// Singleton preview playback: starting one preview stops any other, and a
// preview stops when its button unmounts (modal close, editor cancel, …).
let activeAudio: HTMLAudioElement | null = null
let activeToken: symbol | null = null
let activeNativePlaybackId: string | null = null
let activeEndTimer: ReturnType<typeof setTimeout> | null = null
let nextNativePreviewId = 0
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((listener) => listener())
}

function clearEndTimer() {
  if (activeEndTimer == null) return
  clearTimeout(activeEndTimer)
  activeEndTimer = null
}

function clearActivePlayback() {
  clearEndTimer()
  activeAudio = null
  activeToken = null
  activeNativePlaybackId = null
}

export function stopSoundPreview() {
  const nativePlaybackId = activeNativePlaybackId
  if (activeAudio) {
    try {
      activeAudio.pause()
    } catch {
      /* ignore */
    }
  }
  clearActivePlayback()
  if (nativePlaybackId) {
    void TimeBlockBridge.stopAlarmSoundPreview({
      playbackId: nativePlaybackId,
    }).catch(() => {})
  }
  notify()
}

function finishIfCurrent(token: symbol, nativePlaybackId: string | null = null) {
  if (activeToken !== token) return
  if (nativePlaybackId && activeNativePlaybackId !== nativePlaybackId) return
  clearActivePlayback()
  notify()
}

function startWebSoundPreview(sound: AlarmSound, token: symbol) {
  const audio = new Audio(sound.previewUrl)
  activeAudio = audio
  audio.addEventListener('ended', () => {
    if (activeAudio === audio) finishIfCurrent(token)
  })
  void audio.play().catch(() => {
    if (activeAudio === audio) finishIfCurrent(token)
  })
}

function startNativeSoundPreview(sound: AlarmSound, token: symbol) {
  const playbackId = `alarm-preview-${++nextNativePreviewId}`
  activeNativePlaybackId = playbackId
  void TimeBlockBridge.playAlarmSoundPreview({
    soundFile: sound.nativeFilename,
    playbackId,
  }).then(({ duration }) => {
    if (activeToken !== token || activeNativePlaybackId !== playbackId) {
      void TimeBlockBridge.stopAlarmSoundPreview({ playbackId }).catch(() => {})
      return
    }
    const durationMs = Number.isFinite(duration) ? duration * 1000 + 150 : 6000
    activeEndTimer = setTimeout(
      () => finishIfCurrent(token, playbackId),
      durationMs,
    )
  }).catch(() => {
    finishIfCurrent(token, playbackId)
  })
}

function startSoundPreview(sound: AlarmSound, token: symbol) {
  stopSoundPreview()
  activeToken = token
  if (isIOS()) {
    startNativeSoundPreview(sound, token)
  } else {
    startWebSoundPreview(sound, token)
  }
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
      setPlaying(
        activeToken === token &&
          (activeAudio != null || activeNativePlaybackId != null),
      )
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
