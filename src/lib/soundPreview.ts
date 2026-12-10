import type { AlarmSound } from './alarmSounds'
import { isCustomSoundId } from './customSounds'
import { ensureCustomSoundInstalled } from './iosAlarms'
import { TimeBlockBridge } from './nativeBridge'
import { isIOS } from './platform'

// Singleton preview playback: starting one preview stops any other, and a
// preview stops when its button unmounts (modal close, editor cancel, …).
let activeAudio: HTMLAudioElement | null = null
let activeToken: symbol | null = null
let activeSound: AlarmSound | null = null
let activeNativePlaybackId: string | null = null
let activeEndTimer: ReturnType<typeof setTimeout> | null = null
let activeStartedAt = 0
let progressTimer: ReturnType<typeof setInterval> | null = null
let nextNativePreviewId = 0
let previewStateCache: {
  soundId: string
  elapsedSeconds: number
} | null = null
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

function clearProgressTimer() {
  if (progressTimer == null) return
  clearInterval(progressTimer)
  progressTimer = null
}

function clearActivePlayback() {
  clearEndTimer()
  clearProgressTimer()
  activeAudio = null
  activeToken = null
  activeSound = null
  activeNativePlaybackId = null
  activeStartedAt = 0
  previewStateCache = null
}

function elapsedSeconds(): number {
  if (activeAudio) return activeAudio.currentTime
  if (activeNativePlaybackId && activeStartedAt) {
    return (Date.now() - activeStartedAt) / 1000
  }
  return 0
}

/**
 * What's previewing + how far in — for "0:06/0:30"-style UI. Returns a
 * stable snapshot (unchanged objects) for useSyncExternalStore.
 */
export function getSoundPreviewState(): {
  soundId: string
  elapsedSeconds: number
} | null {
  if (activeToken == null || !activeSound) return null
  const elapsed = Math.floor(elapsedSeconds())
  if (
    !previewStateCache ||
    previewStateCache.soundId !== activeSound.id ||
    previewStateCache.elapsedSeconds !== elapsed
  ) {
    previewStateCache = { soundId: activeSound.id, elapsedSeconds: elapsed }
  }
  return previewStateCache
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
    activeStartedAt = Date.now()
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
  activeSound = sound
  // Tick subscribers so elapsed/duration UI counts along with playback.
  progressTimer = setInterval(notify, 250)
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
