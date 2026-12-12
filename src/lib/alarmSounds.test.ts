import { afterEach, describe, expect, it } from 'vitest'
import {
  ALARM_SOUNDS,
  countAlarmSoundUses,
  DEFAULT_ALARM_SOUND_ID,
  effectiveAlarmSoundId,
  getAlarmSound,
  orderedAlarmSounds,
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
    expect(effectiveAlarmSoundId('chime', 'temple')).toBe('chime')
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

  it('orders bundled sounds by catalog order when no saved order exists', () => {
    const ordered = orderedAlarmSounds(undefined, {
      'custom-abc': customMeta(),
    })
    expect(ordered.map((s) => s.id)).toEqual([
      ...ALARM_SOUNDS.map((s) => s.id),
      'custom-abc',
    ])
  })

  it('intermingles bundled and custom sounds per the saved order', () => {
    const customs = {
      'custom-abc': customMeta({ label: 'Gong' }),
      'custom-def': customMeta({
        label: 'Chirp',
        createdAt: '2026-12-11T00:00:00.000Z',
      }),
    }
    const ordered = orderedAlarmSounds(
      ['custom-def', 'chime', 'custom-abc'],
      customs,
    )
    expect(ordered.map((s) => s.id)).toEqual([
      'custom-def',
      'chime',
      'custom-abc',
      'vibrate-only',
      'temple',
      'rising-chime',
    ])
    expect(ordered[0]?.label).toBe('Chirp')
    expect(ordered[0]?.nativeFilename).toBe('custom-def.wav')
  })

  it('skips missing ids and appends unlisted customs oldest-first', () => {
    const customs = {
      'custom-new': customMeta({ createdAt: '2026-12-11T00:00:00.000Z' }),
      'custom-old': customMeta({ createdAt: '2026-12-09T00:00:00.000Z' }),
    }
    const ordered = orderedAlarmSounds(['gone', 'temple'], customs)
    expect(ordered[0]?.id).toBe('temple')
    expect(ordered.map((s) => s.id).slice(-2)).toEqual([
      'custom-old',
      'custom-new',
    ])
    expect(ordered).toHaveLength(ALARM_SOUNDS.length + 2)
  })

  it('counts alarm rules naming the sound across plan, library, and archive', () => {
    const alarm = (soundId?: string) => ({
      id: 'a',
      pin: 'end' as const,
      offsetMinutes: 0,
      ...(soundId ? { soundId } : {}),
    })
    const task = (alarms?: ReturnType<typeof alarm>[]) => ({
      title: 'T',
      durationMinutes: 30,
      ...(alarms ? { alarms } : {}),
    })
    const plan = {
      groups: [
        {
          id: 'g1',
          anchor: { kind: 'start' as const, at: '2026-10-01T10:00:00.000Z' },
          tasks: [
            { id: 't1', ...task([alarm('custom-gong'), alarm(), alarm('chime')]) },
            { id: 't2', ...task() },
          ],
          checkpoint: {
            savedAt: '2026-10-01T00:00:00.000Z',
            tasks: [task([alarm('custom-gong')])],
          },
        },
      ],
    }
    const blockLibrary = {
      categories: [
        { id: 'c1', name: 'C', blocks: [{ id: 'b1', ...task([alarm('custom-gong')]) }] },
      ],
      updatedAt: '',
    }
    const planArchive = {
      folders: [
        {
          id: 'f1',
          name: 'F',
          plans: [
            {
              id: 'p1',
              anchor: { kind: 'start' as const, at: '2026-10-01T10:00:00.000Z' },
              archivedAt: '2026-10-01T00:00:00.000Z',
              tasks: [task([alarm('custom-gong'), alarm('custom-gong')])],
              checkpoint: {
                savedAt: '2026-10-01T00:00:00.000Z',
                tasks: [task([alarm('custom-gong')])],
              },
            },
          ],
        },
      ],
      updatedAt: '',
    }

    // plan task (1) + plan checkpoint (1) + library (1) + archived plan (2)
    // + archived checkpoint (1).
    expect(countAlarmSoundUses('custom-gong', { plan, blockLibrary, planArchive })).toBe(6)
    expect(countAlarmSoundUses('chime', { plan, blockLibrary, planArchive })).toBe(1)
    expect(countAlarmSoundUses('custom-missing', { plan, blockLibrary, planArchive })).toBe(0)
    expect(countAlarmSoundUses('custom-gong', {})).toBe(0)
  })
})
