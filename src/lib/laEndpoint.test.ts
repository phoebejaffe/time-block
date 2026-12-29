import { describe, expect, it } from 'vitest'
import { PRODUCTION_LA_ENDPOINT, resolveLaEndpoint } from './laEndpoint'

describe('resolveLaEndpoint', () => {
  it('honors the env override and strips trailing slashes', () => {
    expect(resolveLaEndpoint(' https://example.test/la/ ', false)).toBe(
      'https://example.test/la',
    )
  })

  it('falls back to the production backend in production builds', () => {
    expect(resolveLaEndpoint(undefined, true)).toBe(PRODUCTION_LA_ENDPOINT)
    expect(resolveLaEndpoint('  ', true)).toBe(PRODUCTION_LA_ENDPOINT)
  })

  it('stays unconfigured outside production without an override', () => {
    expect(resolveLaEndpoint(undefined, false)).toBeNull()
  })
})
