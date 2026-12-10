import type { AlarmSound } from './alarmSounds'
import { isCustomSoundId } from './customSounds'
import { ensureCustomSoundInstalled } from './iosAlarms'
import { TimeBlockBridge } from './nativeBridge'
import { isIOS } from './platform'

// Singleton preview playback: starting one preview stops any other, and a
// preview stops when its button unmounts (modal close, editor cancel, …).
let activeAudio: HTMLAudioElement | null = null
let activeToken: symbol | null = null
let activeNativePlaybackId: string | null = null
let activeEndTimer: ReturnType<typeof setTimeout> | null = null
let nextNativePreviewId = 0
const listeners = new Set<() => void>()

export function subscribeSoundPreview(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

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

/** True while this button's token owns a live preview (drives the play/pause icon). */
export function isSoundPreviewActive(token: symbol): boolean {
  return (
    activeToken === token &&
    (activeAudio != null || activeNativePlaybackId != null)
  )
}

/** Stop playback only if this button's token owns it — an unmount can't kill another preview. */
export function stopSoundPreviewOwnedBy(token: symbol): void {
  if (activeToken === token) stopSoundPreview()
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

export function startSoundPreview(sound: AlarmSound, token: symbol) {
  stopSoundPreview()
  activeToken = token
  if (isIOS()) {
    // Custom sounds must be downloaded into Library/Sounds before the
    // native preview can resolve them; bundled sounds skip the hop.
    if (isCustomSoundId(sound.id)) {
      void ensureCustomSoundInstalled(sound.id)
        .catch(() => {})
        .finally(() => {
          if (activeToken === token) startNativeSoundPreview(sound, token)
        })
    } else {
      startNativeSoundPreview(sound, token)
    }
  } else {
    startWebSoundPreview(sound, token)
  }
  notify()
}
