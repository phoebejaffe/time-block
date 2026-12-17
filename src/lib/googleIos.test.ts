import { beforeEach, describe, expect, it, vi } from 'vitest'

// The native social-login plugin is a Capacitor module whose web bundle runs
// side effects at import time — mock the module boundary and drive it with
// canned payloads (see @capgo/capacitor-social-login definitions.d.ts for
// the real shapes).
const socialLogin = vi.hoisted(() => ({
  initialize: vi.fn(),
  login: vi.fn(),
  isLoggedIn: vi.fn(),
  getAuthorizationCode: vi.fn(),
  logout: vi.fn(),
}))

vi.mock('@capgo/capacitor-social-login', () => ({
  SocialLogin: socialLogin,
}))

// google.ts branches on isIOS(); force the iOS path so refreshAccessToken and
// signOut exercise the real googleIos functions against the mocked plugin.
vi.mock('./platform', () => ({
  isIOS: () => true,
  seedPlatform: () => {},
}))

// .env supplies real Firebase config to tests — gate it off so a successful
// refresh doesn't fire a real signInWithCredential network call.
vi.mock('./firebase', () => ({
  isFirebaseConfigured: () => false,
  getFirebaseAuth: () => ({ currentUser: null }),
}))

const SESSION_KEY = 'time-blocking.google-session'
const REMEMBER_KEY = 'time-blocking.google-remember'
const READ_SCOPES =
  'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly'
const WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events'
const OPENID_SCOPES = 'openid email profile'
const ALL_SCOPES = `${READ_SCOPES} ${WRITE_SCOPE} ${OPENID_SCOPES}`

function googleProfile() {
  return {
    email: 'user@example.com',
    familyName: 'User',
    givenName: 'Test',
    id: '123',
    name: 'Test User',
    imageUrl: null,
  }
}

function onlineLoginResult(
  overrides: {
    token?: string
    expires?: string
    idToken?: string | null
  } = {},
) {
  return {
    provider: 'google',
    result: {
      responseType: 'online',
      accessToken:
        overrides.token === undefined
          ? null
          : { token: overrides.token, expires: overrides.expires },
      idToken: overrides.idToken === undefined ? 'id-token-jwt' : overrides.idToken,
      profile: googleProfile(),
    },
  }
}

let store: Map<string, string>

function seedExpiredSession(scope: string) {
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({
      access_token: 'expired-access-token',
      expires_at: Date.now() - 60_000,
      scope,
      refresh_token: 'native-sdk',
    }),
  )
  // writeStoredSession always sets both keys — mirror a real signed-in state.
  localStorage.setItem(REMEMBER_KEY, '1')
}

beforeEach(() => {
  // googleIos.ts caches the plugin handle and the initialize() promise at
  // module scope — re-import per test so each starts from a clean slate.
  vi.resetModules()
  vi.resetAllMocks()
  socialLogin.initialize.mockResolvedValue(undefined)
  socialLogin.logout.mockResolvedValue(undefined)
  // getIosClientId() reads the env override in DEV mode.
  vi.stubEnv('VITE_GOOGLE_IOS_CLIENT_ID', 'test-ios-client-id')

  store = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      },
    },
  })
})

describe('ensureIosAuth', () => {
  it('initializes the plugin once with the iOS client ID', async () => {
    const { ensureIosAuth } = await import('./googleIos')
    await ensureIosAuth()
    await ensureIosAuth()

    expect(socialLogin.initialize).toHaveBeenCalledTimes(1)
    expect(socialLogin.initialize).toHaveBeenCalledWith({
      google: { iOSClientId: 'test-ios-client-id' },
    })
  })

  it('retries initialization after a failure instead of caching it', async () => {
    socialLogin.initialize
      .mockRejectedValueOnce(new Error('native init failed'))
      .mockResolvedValueOnce(undefined)
    const { ensureIosAuth } = await import('./googleIos')

    await expect(ensureIosAuth()).rejects.toThrow('native init failed')
    await expect(ensureIosAuth()).resolves.toBeUndefined()
    expect(socialLogin.initialize).toHaveBeenCalledTimes(2)
  })
})

describe('iosSignIn', () => {
  it('maps the plugin payload onto the stored-session shape', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    socialLogin.login.mockResolvedValue(
      onlineLoginResult({ token: 'ya29.access', expires }),
    )
    const { iosSignIn } = await import('./googleIos')

    const payload = await iosSignIn(ALL_SCOPES)

    expect(socialLogin.initialize).toHaveBeenCalledTimes(1)
    expect(socialLogin.login).toHaveBeenCalledWith({
      provider: 'google',
      options: { scopes: ALL_SCOPES.split(' ') },
    })
    expect(payload.access_token).toBe('ya29.access')
    expect(payload.id_token).toBe('id-token-jwt')
    expect(payload.refresh_token).toBe('native-sdk')
    expect(payload.scope).toBe(ALL_SCOPES)
    expect(payload.expires_in).toBeGreaterThan(3500)
    expect(payload.expires_in).toBeLessThanOrEqual(3600)
  })

  it('splits the scope string into a clean array for the native prompt', async () => {
    socialLogin.login.mockResolvedValue(onlineLoginResult({ token: 'tok' }))
    const { iosSignIn } = await import('./googleIos')

    await iosSignIn('openid  email\n\tprofile')

    expect(socialLogin.login).toHaveBeenCalledWith({
      provider: 'google',
      options: { scopes: ['openid', 'email', 'profile'] },
    })
  })

  it('omits expires_in when the plugin returns no expiry', async () => {
    socialLogin.login.mockResolvedValue(
      onlineLoginResult({ token: 'tok', idToken: null }),
    )
    const { iosSignIn } = await import('./googleIos')

    const payload = await iosSignIn(ALL_SCOPES)

    expect(payload.expires_in).toBeUndefined()
    expect(payload.id_token).toBeUndefined()
  })

  it('omits expires_in when the returned expiry is already in the past', async () => {
    const expires = new Date(Date.now() - 60_000).toISOString()
    socialLogin.login.mockResolvedValue(
      onlineLoginResult({ token: 'tok', expires }),
    )
    const { iosSignIn } = await import('./googleIos')

    const payload = await iosSignIn(ALL_SCOPES)

    expect(payload.expires_in).toBeUndefined()
  })

  it('rejects an offline-mode response', async () => {
    socialLogin.login.mockResolvedValue({
      provider: 'google',
      result: { responseType: 'offline', serverAuthCode: 'server-code' },
    })
    const { iosSignIn } = await import('./googleIos')

    await expect(iosSignIn(ALL_SCOPES)).rejects.toThrow('offline-mode')
  })

  it('rejects when the plugin returns no access token', async () => {
    socialLogin.login.mockResolvedValue(onlineLoginResult())
    const { iosSignIn } = await import('./googleIos')

    await expect(iosSignIn(ALL_SCOPES)).rejects.toThrow('no access token')
  })
})

describe('iosRefreshSession', () => {
  it('mints a new access token and returns no scope claim of its own', async () => {
    socialLogin.isLoggedIn.mockResolvedValue({ isLoggedIn: true })
    socialLogin.getAuthorizationCode.mockResolvedValue({
      accessToken: 'fresh-access-token',
      jwt: 'fresh-jwt',
    })
    const { iosRefreshSession } = await import('./googleIos')

    const payload = await iosRefreshSession()

    expect(socialLogin.isLoggedIn).toHaveBeenCalledWith({ provider: 'google' })
    expect(socialLogin.getAuthorizationCode).toHaveBeenCalledWith({
      provider: 'google',
    })
    expect(payload).toEqual({
      access_token: 'fresh-access-token',
      id_token: 'fresh-jwt',
      refresh_token: 'native-sdk',
    })
    // No scope key at all — scope bookkeeping is google.ts's job.
    expect('scope' in payload).toBe(false)
    expect('expires_in' in payload).toBe(false)
  })

  it('rejects with a 401 when the SDK has no session', async () => {
    socialLogin.isLoggedIn.mockResolvedValue({ isLoggedIn: false })
    const { iosRefreshSession } = await import('./googleIos')

    const err = await iosRefreshSession().catch((e: unknown) => e)

    expect(err).toBeInstanceOf(Error)
    expect((err as { status?: number }).status).toBe(401)
    expect(socialLogin.getAuthorizationCode).not.toHaveBeenCalled()
  })

  it('rejects when the SDK mints no access token', async () => {
    socialLogin.isLoggedIn.mockResolvedValue({ isLoggedIn: true })
    socialLogin.getAuthorizationCode.mockResolvedValue({})
    const { iosRefreshSession } = await import('./googleIos')

    await expect(iosRefreshSession()).rejects.toThrow('no access token')
  })
})

describe('iosSignOut', () => {
  it('logs the google provider out of the native SDK', async () => {
    const { iosSignOut } = await import('./googleIos')

    await iosSignOut()

    expect(socialLogin.logout).toHaveBeenCalledWith({ provider: 'google' })
  })

  it('still resolves when plugin initialization fails', async () => {
    socialLogin.initialize.mockRejectedValue(new Error('init boom'))
    const { iosSignOut } = await import('./googleIos')

    await expect(iosSignOut()).resolves.toBeUndefined()
  })

  it('swallows a native logout failure', async () => {
    socialLogin.logout.mockRejectedValue(new Error('logout boom'))
    const { iosSignOut } = await import('./googleIos')

    await expect(iosSignOut()).resolves.toBeUndefined()
  })
})

describe('iOS session through google.ts', () => {
  it('refreshAccessToken keeps prior scopes when the plugin returns none', async () => {
    socialLogin.isLoggedIn.mockResolvedValue({ isLoggedIn: true })
    socialLogin.getAuthorizationCode.mockResolvedValue({
      accessToken: 'fresh-ios-token',
    })
    seedExpiredSession(ALL_SCOPES)
    const { refreshAccessToken } = await import('./google')

    await expect(refreshAccessToken('timer')).resolves.toBe(true)

    const stored = JSON.parse(localStorage.getItem(SESSION_KEY)!)
    expect(stored.access_token).toBe('fresh-ios-token')
    expect(stored.refresh_token).toBe('native-sdk')
    // The plugin payload carried no scope — the stored grant must be a union
    // of what was there before, not a replacement. (Match on the split set:
    // 'calendar.events' is a substring of 'calendar.events.readonly', so a
    // substring assertion could not tell the write scope apart.)
    const storedScopes = new Set<string>(String(stored.scope).split(' '))
    expect(storedScopes.has(WRITE_SCOPE)).toBe(true)
    expect(storedScopes.has('openid')).toBe(true)
    expect(
      storedScopes.has(
        'https://www.googleapis.com/auth/calendar.events.readonly',
      ),
    ).toBe(true)
  })

  it('refreshAccessToken returns false and clears the session on a 401', async () => {
    socialLogin.isLoggedIn.mockResolvedValue({ isLoggedIn: false })
    seedExpiredSession(ALL_SCOPES)
    const { refreshAccessToken } = await import('./google')

    await expect(refreshAccessToken('timer')).resolves.toBe(false)

    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
  })

  it('signOut logs out of the native SDK and clears the stored session', async () => {
    seedExpiredSession(ALL_SCOPES)
    const { signOut } = await import('./google')

    signOut()

    await vi.waitFor(() => {
      expect(socialLogin.logout).toHaveBeenCalledWith({ provider: 'google' })
    })
    expect(localStorage.getItem(SESSION_KEY)).toBeNull()
    expect(localStorage.getItem(REMEMBER_KEY)).toBeNull()
  })
})
