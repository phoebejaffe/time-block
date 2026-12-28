import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeScopeStrings, signIn, signOut } from './google'

vi.mock('./firebase', () => ({
  isFirebaseConfigured: () => false,
  getFirebaseAuth: () => ({ currentUser: null }),
}))

const AUTH_SCOPES =
  'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events openid email profile'

describe('mergeScopeStrings', () => {
  it('unions scopes from multiple strings', () => {
    expect(
      mergeScopeStrings(
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/calendar.events',
      ),
    ).toBe(
      'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events',
    )
  })

  it('keeps earlier scopes when a narrower auth response omits them', () => {
    const previous =
      'https://www.googleapis.com/auth/calendar.readonly openid email profile'
    const latest =
      'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events'
    const merged = mergeScopeStrings(previous, latest)
    expect(merged).toContain('openid')
    expect(merged).toContain('calendar.events')
  })
})

describe('sign-in OAuth scopes', () => {
  beforeEach(() => {
    localStorage.clear()
    document.head.innerHTML = ''
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id')

    for (const src of [
      'https://apis.google.com/js/api.js',
      'https://accounts.google.com/gsi/client',
    ]) {
      const script = document.createElement('script')
      script.type = 'text/plain'
      script.setAttribute('src', src)
      script.dataset.loaded = 'true'
      document.head.appendChild(script)
    }
  })

  afterEach(() => {
    signOut()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('requests the full verified scope set on the initial web sign-in', async () => {
    const initCodeClient = vi.fn(
      (config: {
        callback: (response: { code: string }) => void
      }) => ({
        requestCode: () => config.callback({ code: 'auth-code' }),
      }),
    )
    vi.stubGlobal('gapi', {
      load: (_api: string, options: { callback: () => void }) =>
        options.callback(),
      client: {
        init: vi.fn(async () => undefined),
        setToken: vi.fn(),
        getToken: vi.fn(() => ({ access_token: 'access-token' })),
      },
    })
    vi.stubGlobal('google', {
      accounts: {
        oauth2: {
          initCodeClient,
          revoke: vi.fn(),
        },
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'access-token',
          expires_in: 3600,
          scope: AUTH_SCOPES,
        }),
      })),
    )

    await signIn()

    expect(initCodeClient).toHaveBeenCalledWith(
      expect.objectContaining({ scope: AUTH_SCOPES }),
    )
  })
})
