import { describe, expect, it } from 'vitest'
import {
  ALARM_SOUNDS,
  DEFAULT_ALARM_SOUND_ID,
  effectiveAlarmSoundId,
  getAlarmSound,
} from './alarmSounds'

describe('alarm sounds', () => {
  it('defines the seven bundled sounds with native files and previews', () => {
    expect(ALARM_SOUNDS.map((sound) => sound.id)).toEqual([
      'chime',
      'temple',
      'bells',
      'mallet',
      'glass',
      'double-ping',
      'rising-chime',
    ])
    expect(ALARM_SOUNDS.map((sound) => sound.label)).toEqual([
      'Chime',
      'Temple',
      'Bells',
      'Mallet',
      'Glass',
      'Double ping',
      'Rising chime',
    ])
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

  it('resolves override, default, and chime fallback', () => {
    expect(DEFAULT_ALARM_SOUND_ID).toBe('chime')
    expect(effectiveAlarmSoundId('glass', 'temple')).toBe('glass')
    expect(effectiveAlarmSoundId(undefined, 'temple')).toBe('temple')
    expect(effectiveAlarmSoundId('', 'temple')).toBe('temple')
    expect(effectiveAlarmSoundId('future', 'temple')).toBe('chime')
    expect(effectiveAlarmSoundId(undefined, 'future')).toBe('chime')
    expect(effectiveAlarmSoundId(undefined, undefined)).toBe('chime')
  })
})
