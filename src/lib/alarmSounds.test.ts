import { afterEach, describe, expect, it } from 'vitest'
import {
  ALARM_SOUNDS,
  DEFAULT_ALARM_SOUND_ID,
  effectiveAlarmSoundId,
  getAlarmSound,
  resolveAlarmSound,
} from './alarmSounds'
import { setCustomSoundRegistry, type CustomSoundMeta } from './customSounds'

function customMeta(overrides: Partial<CustomSoundMeta> = {}): CustomSoundMeta {
  return {
    label: 'Gong',
    durationSeconds: 4.2,
    sizeBytes: 370_000,
    storagePath: 'users/u1/sounds/custom-abc.wav',
    downloadUrl: 'https://storage.example/custom-abc.wav?token=t',
    createdAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  }
}

afterEach(() => {
  setCustomSoundRegistry({})
})

describe('alarm sounds', () => {
  it('puts vibrate-only first and makes it the default', () => {
    expect(ALARM_SOUNDS[0]?.id).toBe('vibrate-only')
    expect(ALARM_SOUNDS[0]?.label).toBe('Vibrate only')
    expect(DEFAULT_ALARM_SOUND_ID).toBe('vibrate-only')
  })

  it('uses the timeblock-<id> naming convention for native files and previews', () => {
    for (const sound of ALARM_SOUNDS) {
      expect(sound.nativeFilename).toBe(`timeblock-${sound.id}.caf`)
      expect(sound.previewUrl).toBe(`sounds/timeblock-${sound.id}.mp3`)
    }
  })

  it('finds known sounds only', () => {
    expect(getAlarmSound('temple')?.label).toBe('Temple')
    expect(getAlarmSound('future')).toBeUndefined()
    expect(getAlarmSound(undefined)).toBeUndefined()
  })

  it('resolves override, default, and vibrate-only fallback', () => {
    expect(DEFAULT_ALARM_SOUND_ID).toBe('vibrate-only')
    expect(effectiveAlarmSoundId('glass', 'temple')).toBe('glass')
    expect(effectiveAlarmSoundId(undefined, 'temple')).toBe('temple')
    expect(effectiveAlarmSoundId('', 'temple')).toBe('temple')
    expect(effectiveAlarmSoundId('future', 'temple')).toBe('vibrate-only')
    expect(effectiveAlarmSoundId(undefined, 'future')).toBe('vibrate-only')
    expect(effectiveAlarmSoundId(undefined, undefined)).toBe('vibrate-only')
  })

  it('resolves registered custom sounds as AlarmSound views', () => {
    setCustomSoundRegistry({ 'custom-abc': customMeta() })
    expect(resolveAlarmSound('custom-abc')).toEqual({
      id: 'custom-abc',
      label: 'Gong',
      nativeFilename: 'custom-abc.wav',
      previewUrl: 'https://storage.example/custom-abc.wav?token=t',
    })
    expect(resolveAlarmSound('custom-missing')).toBeUndefined()
  })

  it('treats registered custom ids as effective, deleted ones fall back', () => {
    setCustomSoundRegistry({
      'custom-abc': customMeta(),
      'custom-def': customMeta(),
    })
    expect(effectiveAlarmSoundId('custom-abc', 'temple')).toBe('custom-abc')
    expect(effectiveAlarmSoundId(undefined, 'custom-def')).toBe('custom-def')
    expect(effectiveAlarmSoundId('custom-gone', 'temple')).toBe('vibrate-only')
    expect(effectiveAlarmSoundId(undefined, 'custom-gone')).toBe('vibrate-only')
  })
})
