import { afterEach, describe, expect, it } from 'vitest'
import {
  applyFadeOut,
  customSoundFilename,
  customSoundIds,
  customSoundStoragePath,
  CustomSoundTooLongError,
  encodeWavPcm16,
  getCustomSoundMeta,
  isCustomSoundId,
  MAX_CUSTOM_SOUNDS,
  normalizeCustomSounds,
  setCustomSoundRegistry,
  type CustomSoundMeta,
} from './customSounds'

function meta(overrides: Partial<CustomSoundMeta> = {}): CustomSoundMeta {
  return {
    label: 'Gong',
    durationSeconds: 4.2,
    sizeBytes: 370_000,
    storagePath: 'users/u1/sounds/custom-abc.wav',
    downloadUrl: 'https://firebasestorage.example/sound.wav?token=t',
    createdAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  }
}

afterEach(() => {
  setCustomSoundRegistry({})
})

describe('isCustomSoundId', () => {
  it('matches the custom- prefix only', () => {
    expect(isCustomSoundId('custom-123')).toBe(true)
    expect(isCustomSoundId('custom-')).toBe(true)
    expect(isCustomSoundId('chime')).toBe(false)
    expect(isCustomSoundId('acustom-1')).toBe(false)
    expect(isCustomSoundId(undefined)).toBe(false)
  })
})

describe('customSoundFilename/storagePath', () => {
  it('derives the Library/Sounds + Storage names from the id', () => {
    expect(customSoundFilename('custom-abc')).toBe('custom-abc.wav')
    expect(customSoundStoragePath('u1', 'custom-abc')).toBe(
      'users/u1/sounds/custom-abc.wav',
    )
  })
})

describe('normalizeCustomSounds', () => {
  it('keeps well-formed entries', () => {
    const out = normalizeCustomSounds({ 'custom-abc': meta() })
    expect(out['custom-abc']?.label).toBe('Gong')
  })

  it('drops non-map, non-custom ids, and malformed entries', () => {
    expect(normalizeCustomSounds(null)).toEqual({})
    expect(normalizeCustomSounds('x')).toEqual({})
    expect(normalizeCustomSounds([meta()])).toEqual({})
    expect(
      normalizeCustomSounds({
        chime: meta(),
        'custom-bad1': { ...meta(), label: '' },
        'custom-bad2': { ...meta(), downloadUrl: 42 },
        'custom-bad3': { ...meta(), storagePath: undefined },
        'custom-ok': meta(),
      }),
    ).toEqual({ 'custom-ok': meta() })
  })

  it('trims over-long labels', () => {
    const out = normalizeCustomSounds({
      'custom-a': meta({ label: `  ${'x'.repeat(200)}  ` }),
    })
    expect(out['custom-a']?.label).toHaveLength(80)
  })

  it('caps the registry at MAX_CUSTOM_SOUNDS', () => {
    const many: Record<string, CustomSoundMeta> = {}
    for (let i = 0; i < MAX_CUSTOM_SOUNDS + 5; i++) {
      many[`custom-${i}`] = meta()
    }
    expect(Object.keys(normalizeCustomSounds(many))).toHaveLength(
      MAX_CUSTOM_SOUNDS,
    )
  })
})

describe('registry', () => {
  it('exposes entries and ids after setCustomSoundRegistry', () => {
    setCustomSoundRegistry({ 'custom-a': meta() })
    expect(getCustomSoundMeta('custom-a')?.label).toBe('Gong')
    expect(getCustomSoundMeta('custom-missing')).toBeUndefined()
    expect(customSoundIds()).toEqual(new Set(['custom-a']))
  })
})

describe('applyFadeOut', () => {
  it('ramps the tail to silence and leaves the rest untouched', () => {
    // 10 samples at 10 samples/sec → fadeSeconds 0.5 fades the last 5.
    const samples = new Float32Array(10).fill(1)
    const out = applyFadeOut(samples, 10, 0.5)
    expect([...out.slice(0, 5)]).toEqual([1, 1, 1, 1, 1])
    expect(out[9]).toBe(0)
    for (let i = 5; i < 10; i++) {
      expect(out[i]).toBeLessThan(1)
      if (i > 5) expect(out[i]!).toBeLessThan(out[i - 1]!)
    }
  })

  it('returns the input unchanged for a zero-length fade', () => {
    const samples = new Float32Array([0.5, -0.5])
    expect(applyFadeOut(samples, 44_100, 0)).toBe(samples)
  })

  it('caps the fade at the buffer length', () => {
    const out = applyFadeOut(new Float32Array([1, 1]), 44_100, 10)
    expect(out[1]).toBe(0)
    expect(out[0]).toBeCloseTo(0.5)
  })
})

describe('CustomSoundTooLongError', () => {
  it('carries the decoded duration for the trim prompt', () => {
    const err = new CustomSoundTooLongError(84.4)
    expect(err.durationSeconds).toBe(84.4)
    expect(err.message).toContain('1:24')
  })
})

describe('encodeWavPcm16', () => {
  it('writes a well-formed RIFF/WAVE header', async () => {
    const samples = new Float32Array(100)
    const blob = encodeWavPcm16(samples, 44_100)
    expect(blob.size).toBe(44 + 200)
    const view = new DataView(await blob.arrayBuffer())
    const text = (off: number, len: number) =>
      String.fromCharCode(
        ...new Uint8Array(view.buffer.slice(off, off + len)),
      )
    expect(text(0, 4)).toBe('RIFF')
    expect(text(8, 4)).toBe('WAVE')
    expect(text(12, 4)).toBe('fmt ')
    expect(text(36, 4)).toBe('data')
    expect(view.getUint16(20, true)).toBe(1) // PCM
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(44_100)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(200)
    expect(view.getUint32(4, true)).toBe(36 + 200)
  })

  it('encodes samples as clamped 16-bit PCM', async () => {
    const blob = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 2, -2]), 44_100)
    const view = new DataView(await blob.arrayBuffer())
    expect(view.getInt16(44, true)).toBe(0)
    expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 32767))
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 32767))
    expect(view.getInt16(50, true)).toBe(32767)
    expect(view.getInt16(52, true)).toBe(-32767)
  })
})
