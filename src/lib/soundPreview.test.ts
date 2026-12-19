import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AlarmSound } from './alarmSounds'
import {
  getSoundPreviewState,
  isSoundPreviewActive,
  startSoundPreview,
  stopSoundPreview,
  stopSoundPreviewOwnedBy,
  subscribeSoundPreview,
} from './soundPreview'

const chime: AlarmSound = {
  id: 'chime',
  label: 'Chime',
  nativeFilename: 'timeblock-chime.caf',
  previewUrl: 'sounds/timeblock-chime.mp3',
}

const bell: AlarmSound = {
  id: 'bell',
  label: 'Bell',
  nativeFilename: 'timeblock-bell.caf',
  previewUrl: 'sounds/timeblock-bell.mp3',
}

// The module is a playback singleton — reset it between tests so ownership
// assertions don't leak across cases.
afterEach(() => {
  stopSoundPreview()
})

describe('sound preview ownership', () => {
  it('is inactive for any token before playback starts', () => {
    expect(isSoundPreviewActive(Symbol('button'))).toBe(false)
    expect(getSoundPreviewState()).toBeNull()
  })

  it('activates only the starting token once playback begins', () => {
    const owner = Symbol('owner')
    const bystander = Symbol('bystander')
    startSoundPreview(chime, owner)

    expect(isSoundPreviewActive(owner)).toBe(true)
    expect(isSoundPreviewActive(bystander)).toBe(false)
    expect(getSoundPreviewState()).toEqual({
      soundId: 'chime',
      elapsedSeconds: 0,
    })
  })

  it('ignores a stop request from a foreign token', () => {
    const owner = Symbol('owner')
    const foreign = Symbol('foreign')
    startSoundPreview(chime, owner)

    stopSoundPreviewOwnedBy(foreign)

    expect(isSoundPreviewActive(owner)).toBe(true)
    expect(getSoundPreviewState()).not.toBeNull()
  })

  it('stops when the owning token asks', () => {
    const owner = Symbol('owner')
    startSoundPreview(chime, owner)

    stopSoundPreviewOwnedBy(owner)

    expect(isSoundPreviewActive(owner)).toBe(false)
    expect(getSoundPreviewState()).toBeNull()
  })

  it('hands ownership to the newer preview when one starts over another', () => {
    const first = Symbol('first')
    const second = Symbol('second')
    startSoundPreview(chime, first)
    startSoundPreview(bell, second)

    // Starting a preview stops whatever played before, so the first button
    // must not still think it owns playback.
    expect(isSoundPreviewActive(first)).toBe(false)
    expect(isSoundPreviewActive(second)).toBe(true)
    expect(getSoundPreviewState()).toEqual({
      soundId: 'bell',
      elapsedSeconds: 0,
    })

    // And the displaced owner's stop request can no longer kill the new preview.
    stopSoundPreviewOwnedBy(first)
    expect(isSoundPreviewActive(second)).toBe(true)
  })

  it('notifies subscribers on start and stop', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSoundPreview(listener)
    const owner = Symbol('owner')

    startSoundPreview(chime, owner)
    expect(listener).toHaveBeenCalled()

    const callsAfterStart = listener.mock.calls.length
    stopSoundPreviewOwnedBy(owner)
    expect(listener.mock.calls.length).toBeGreaterThan(callsAfterStart)

    unsubscribe()
  })
})
