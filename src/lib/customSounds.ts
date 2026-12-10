import {
  deleteObject,
  getDownloadURL,
  getStorage,
  ref,
  uploadBytes,
} from 'firebase/storage'
import { getFirebaseApp } from './firebase'
import { TimeBlockBridge } from './nativeBridge'
import { isIOS } from './platform'

/**
 * User-provided alarm sounds. The registry lives on the synced user doc
 * (`customSounds` map, capped at MAX_CUSTOM_SOUNDS by firestore.rules) and
 * audio lives in Firebase Storage at `users/{uid}/sounds/{id}.wav`.
 *
 * Uploads are transcoded client-side to mono 44.1kHz 16-bit WAV — legal for
 * both UNNotificationSound/AlarmKit and browser playback — so iOS installs
 * are a straight copy into Library/Sounds (verified by the
 * spike/library-sounds-alarm branch).
 *
 * The registry is mirrored in this module so non-React code (alarm
 * resolution, previews, the run scheduler) can consult it without prop
 * drilling. useUserData binds the synced state + writer.
 */

export const CUSTOM_SOUND_ID_PREFIX = 'custom-'
/** firestore.rules caps the registry at this size. */
export const MAX_CUSTOM_SOUNDS = 25
/** Alarm sounds longer than 30s fall back to the system sound on iOS. */
export const MAX_CUSTOM_SOUND_SECONDS = 30
/** Fade applied to the tail when a too-long upload is trimmed to fit. */
export const CUSTOM_SOUND_FADE_OUT_SECONDS = 3
/** storage.rules caps uploads at 4 MiB — 30s of mono 44.1kHz s16 WAV is ~2.6MB. */
export const MAX_CUSTOM_SOUND_BYTES = 4 * 1024 * 1024
/** Reject absurdly large source files before decoding. */
export const MAX_UPLOAD_FILE_BYTES = 64 * 1024 * 1024

export type CustomSoundMeta = {
  label: string
  durationSeconds: number
  sizeBytes: number
  /** Storage path: users/{uid}/sounds/{id}.wav */
  storagePath: string
  /** Bearer-token download URL — preview/foreground playback + iOS install. */
  downloadUrl: string
  createdAt: string
}

export type CustomSoundMap = Record<string, CustomSoundMeta>

export function isCustomSoundId(id: string | undefined): boolean {
  return typeof id === 'string' && id.startsWith(CUSTOM_SOUND_ID_PREFIX)
}

/** Filename used under iOS ~/Library/Sounds and as the Storage object name. */
export function customSoundFilename(id: string): string {
  return `${id}.wav`
}

export function customSoundStoragePath(uid: string, id: string): string {
  return `users/${uid}/sounds/${customSoundFilename(id)}`
}

// --- module registry ----------------------------------------------------

let registry: CustomSoundMap = {}
let soundOrder: string[] = []
let registryUid: string | null = null
let registryWriter: ((next: CustomSoundMap) => void) | null = null
const listeners = new Set<() => void>()

export function subscribeCustomSounds(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getCustomSounds(): CustomSoundMap {
  return registry
}

export function getCustomSoundMeta(id: string): CustomSoundMeta | undefined {
  return registry[id]
}

export function customSoundIds(): Set<string> {
  return new Set(Object.keys(registry))
}

export function customSoundCount(): number {
  return Object.keys(registry).length
}

/** Called by useUserData when the synced document changes. */
export function setCustomSoundRegistry(next: CustomSoundMap): void {
  registry = next
  listeners.forEach((listener) => listener())
}

/** Synced `settings.alarmSoundOrder`, mirrored so pickers can read it without prop drilling. */
export function setAlarmSoundOrder(next: string[] | undefined): void {
  soundOrder = next ?? []
  listeners.forEach((listener) => listener())
}

export function getAlarmSoundOrder(): string[] {
  return soundOrder
}

/** Called by useUserData on sign-in/sign-out; writes go through sync. */
export function bindCustomSoundStore(
  uid: string | null,
  writer: ((next: CustomSoundMap) => void) | null,
): void {
  registryUid = uid
  registryWriter = writer
}

// --- normalization ------------------------------------------------------

export function normalizeCustomSounds(raw: unknown): CustomSoundMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: CustomSoundMap = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCustomSoundId(id) || !value || typeof value !== 'object') continue
    const v = value as Partial<CustomSoundMeta>
    if (
      typeof v.label !== 'string' ||
      !v.label.trim() ||
      typeof v.storagePath !== 'string' ||
      !v.storagePath ||
      typeof v.downloadUrl !== 'string' ||
      !v.downloadUrl ||
      typeof v.createdAt !== 'string' ||
      !v.createdAt
    ) {
      continue
    }
    out[id] = {
      label: v.label.trim().slice(0, 80),
      durationSeconds:
        typeof v.durationSeconds === 'number' && Number.isFinite(v.durationSeconds)
          ? v.durationSeconds
          : 0,
      sizeBytes:
        typeof v.sizeBytes === 'number' && Number.isFinite(v.sizeBytes)
          ? v.sizeBytes
          : 0,
      storagePath: v.storagePath,
      downloadUrl: v.downloadUrl,
      createdAt: v.createdAt,
    }
    if (Object.keys(out).length >= MAX_CUSTOM_SOUNDS) break
  }
  return out
}

// --- WAV encoding -------------------------------------------------------

/** Interleave-free WAV (16-bit PCM, mono) encoder — pure, unit-testable. */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate: number,
): Blob {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true) // bit depth
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!))
    view.setInt16(
      44 + i * bytesPerSample,
      Math.round(clamped * 32767),
      true,
    )
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Linear ramp to silence over the last `fadeSeconds` of the buffer. */
export function applyFadeOut(
  samples: Float32Array<ArrayBuffer>,
  sampleRate: number,
  fadeSeconds: number,
): Float32Array<ArrayBuffer> {
  const fadeFrames = Math.min(
    samples.length,
    Math.max(0, Math.round(fadeSeconds * sampleRate)),
  )
  if (fadeFrames === 0) return samples
  const out = samples.slice()
  const start = samples.length - fadeFrames
  for (let i = 0; i < fadeFrames; i++) {
    out[start + i] = samples[start + i]! * (1 - (i + 1) / fadeFrames)
  }
  return out
}

/**
 * Decode an uploaded audio file and re-render it as mono 44.1kHz PCM —
 * rejects non-audio files and enforces the duration cap. When
 * `trimToSeconds` is passed, an over-long file renders its first
 * `trimToSeconds` instead of throwing, optionally with a tail fade-out.
 */
export async function transcodeToWav(
  file: File,
  opts?: { trimToSeconds?: number; fadeOutSeconds?: number },
): Promise<{ blob: Blob; durationSeconds: number }> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new Error('That file is too large to use as an alarm sound.')
  }
  const bytes = await file.arrayBuffer()
  const decodeContext = new AudioContext()
  try {
    const decoded = await decodeContext
      .decodeAudioData(bytes)
      .catch(() => {
        throw new CustomSoundError(
          'Could not read audio from that file — use a format like MP3, WAV, or M4A.',
        )
      })
    const durationSeconds = decoded.duration
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new Error('That file does not look like audio.')
    }
    if (
      durationSeconds > MAX_CUSTOM_SOUND_SECONDS &&
      opts?.trimToSeconds == null
    ) {
      throw new CustomSoundTooLongError(durationSeconds)
    }
    const renderSeconds = Math.min(
      durationSeconds,
      opts?.trimToSeconds ?? durationSeconds,
    )
    const targetRate = 44_100
    const frameCount = Math.max(1, Math.ceil(renderSeconds * targetRate))
    const renderContext = new OfflineAudioContext(1, frameCount, targetRate)
    const source = renderContext.createBufferSource()
    source.buffer = decoded
    source.connect(renderContext.destination)
    source.start(0)
    const rendered = await renderContext.startRendering()
    let samples = rendered.getChannelData(0)
    if (renderSeconds < durationSeconds && opts?.fadeOutSeconds) {
      samples = applyFadeOut(samples, targetRate, opts.fadeOutSeconds)
    }
    return {
      blob: encodeWavPcm16(samples, targetRate),
      durationSeconds: renderSeconds,
    }
  } finally {
    void decodeContext.close().catch(() => {})
  }
}

// --- storage + registry mutations ----------------------------------------

export class CustomSoundError extends Error {}

/** "1:25"-style duration label for uploaded sounds. */
export function formatSoundDuration(seconds: number): string {
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** Upload decoded fine but exceeds the alarm duration cap — UI can offer a trim. */
export class CustomSoundTooLongError extends CustomSoundError {
  readonly durationSeconds: number
  constructor(durationSeconds: number) {
    super(
      `That file is ${formatSoundDuration(durationSeconds)} long — alarm sounds can be at most ${MAX_CUSTOM_SOUND_SECONDS} seconds.`,
    )
    this.durationSeconds = durationSeconds
  }
}

function soundStorageRef(uid: string, id: string) {
  return ref(getStorage(getFirebaseApp()), customSoundStoragePath(uid, id))
}

/**
 * Transcode + upload + register a custom sound. The storage write happens
 * before the registry update — storage.rules allows it while the registry
 * is under the cap, so ordering doesn't depend on a flushed Firestore write.
 */
export async function uploadCustomSound(
  file: File,
  label: string,
  opts?: { trimToFit?: boolean },
): Promise<string> {
  if (!registryUid || !registryWriter) {
    throw new CustomSoundError('Sign in before adding sounds.')
  }
  if (customSoundCount() >= MAX_CUSTOM_SOUNDS) {
    throw new CustomSoundError(
      `You can keep at most ${MAX_CUSTOM_SOUNDS} custom sounds — delete one first.`,
    )
  }
  const trimmedLabel = label.trim().slice(0, 80)
  if (!trimmedLabel) throw new CustomSoundError('Name the sound first.')

  const { blob, durationSeconds } = await transcodeToWav(
    file,
    opts?.trimToFit
      ? {
          trimToSeconds: MAX_CUSTOM_SOUND_SECONDS,
          fadeOutSeconds: CUSTOM_SOUND_FADE_OUT_SECONDS,
        }
      : undefined,
  )
  if (blob.size > MAX_CUSTOM_SOUND_BYTES) {
    throw new CustomSoundError('The transcoded sound is too large.')
  }

  const id = `${CUSTOM_SOUND_ID_PREFIX}${crypto.randomUUID()}`
  const storageRef = soundStorageRef(registryUid, id)
  try {
    await uploadBytes(storageRef, blob, { contentType: 'audio/wav' })
  } catch {
    throw new CustomSoundError('Could not upload the sound file.')
  }
  const downloadUrl = await getDownloadURL(storageRef)
  const meta: CustomSoundMeta = {
    label: trimmedLabel,
    durationSeconds,
    sizeBytes: blob.size,
    storagePath: storageRef.fullPath,
    downloadUrl,
    createdAt: new Date().toISOString(),
  }
  registryWriter({ ...registry, [id]: meta })
  return id
}

/** Remove the registry entry, the stored file, and the on-device copy. */
export async function deleteCustomSound(id: string): Promise<void> {
  const meta = registry[id]
  if (!meta || !registryUid || !registryWriter) return
  const next = { ...registry }
  delete next[id]
  registryWriter(next)
  await Promise.allSettled([
    deleteObject(soundStorageRef(registryUid, id)),
    isIOS()
      ? TimeBlockBridge.removeLibrarySound({
          soundFile: customSoundFilename(id),
        })
      : Promise.resolve(),
  ])
}

export async function renameCustomSound(id: string, label: string): Promise<void> {
  const meta = registry[id]
  const trimmed = label.trim().slice(0, 80)
  if (!meta || !trimmed || !registryWriter) return
  registryWriter({ ...registry, [id]: { ...meta, label: trimmed } })
}
