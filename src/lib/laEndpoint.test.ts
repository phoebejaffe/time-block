import { describe, expect, it } from 'vitest'
import {
  PRODUCTION_LA_ENDPOINT,
  resolveLaEndpoint,
  resolveLaEndpointDetails,
} from './laEndpoint'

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

  it('reports the resolution source without exposing the endpoint as a log field', () => {
    expect(resolveLaEndpointDetails('https://example.test/la', true).source).toBe(
      'env-override',
    )
    expect(resolveLaEndpointDetails(undefined, true).source).toBe(
      'production-fallback',
    )
    expect(resolveLaEndpointDetails(undefined, false).source).toBe('missing')
  })
})
