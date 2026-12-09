import { describe, expect, it } from 'vitest'
import {
  ALARM_SOUNDS,
  DEFAULT_ALARM_SOUND_ID,
  effectiveAlarmSoundId,
  getAlarmSound,
} from './alarmSounds'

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
})
