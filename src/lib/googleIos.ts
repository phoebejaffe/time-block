import type { SocialLoginPlugin } from '@capgo/capacitor-social-login'

// Lazy: the plugin's web bundle runs side effects at import time that assume
// a browser/native runtime — never load it off the iOS path.
let socialLogin: SocialLoginPlugin | null = null
async function getSocialLogin(): Promise<SocialLoginPlugin> {
  if (!socialLogin) {
    socialLogin = (await import('@capgo/capacitor-social-login')).SocialLogin
  }
  return socialLogin
}

/**
 * iOS session backend for google.ts — the native counterpart of the web
 * GIS-popup → token-exchange-function flow.
 *
 * The GoogleSignIn SDK owns the refresh token in its Keychain and mints
 * access tokens on demand; the JS side keeps only a localStorage mirror
 * (access token + expiry + scope) for diagnostics and expiry math — same
 * shape the web backend persists. `refresh_token: 'native-sdk'` is written
 * as a sentinel so the shared refresh machinery (and its "session changed
 * mid-flight" guard) treats the SDK as the refresh source.
 */
export type IosTokenPayload = {
  access_token?: string
  expires_in?: number
  scope?: string
  id_token?: string
  refresh_token?: string
}

/** Fill in after creating the iOS OAuth client in the Google Cloud console. */
const PRODUCTION_IOS_CLIENT_ID =
  '597708660954-sbgdrk7hgsuc88g6nvd0l380gui0ogck.apps.googleusercontent.com'

function getIosClientId(): string {
  const envId = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID as string | undefined
  const id = import.meta.env.DEV
    ? envId
    : envId || PRODUCTION_IOS_CLIENT_ID
  if (!id || id.includes('YOUR-IOS-CLIENT-ID')) {
    throw new Error(
      'Missing iOS OAuth client ID. Create one at console.cloud.google.com/apis/credentials ' +
        '(project time-blocker-502417), set VITE_GOOGLE_IOS_CLIENT_ID in .env for dev and ' +
        'PRODUCTION_IOS_CLIENT_ID in googleIos.ts for release builds.',
    )
  }
  return id
}

let initPromise: Promise<void> | null = null

export function ensureIosAuth(): Promise<void> {
  if (!initPromise) {
    initPromise = getSocialLogin()
      .then((sl) =>
        sl.initialize({ google: { iOSClientId: getIosClientId() } }),
      )
      .then(() => undefined)
      .catch((err) => {
        initPromise = null
        throw err
      })
  }
  return initPromise
}

function expirySeconds(expires?: string): number | undefined {
  if (!expires) return undefined
  const ms = new Date(expires).getTime() - Date.now()
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : undefined
}

/** Interactive native sign-in; also silently restores a previous sign-in. */
export async function iosSignIn(
  scopes: string,
  forcePrompt = false,
): Promise<IosTokenPayload> {
  await ensureIosAuth()
  const sl = await getSocialLogin()
  const res = await sl.login({
    provider: 'google',
    options: {
      scopes: scopes.split(/\s+/).filter(Boolean),
      ...(forcePrompt ? { forcePrompt: true } : {}),
    },
  })
  const result = res.result
  if (result.responseType === 'offline') {
    throw new Error('Google sign-in returned an offline-mode response')
  }
  if (!result.accessToken?.token) {
    throw new Error('Google sign-in returned no access token')
  }
  return {
    access_token: result.accessToken.token,
    expires_in: expirySeconds(result.accessToken.expires),
    id_token: result.idToken ?? undefined,
    refresh_token: 'native-sdk',
    scope: scopes,
  }
}

function signedOutError(): Error & { status: number } {
  const err = new Error('Google session expired — sign in again') as Error & {
    status: number
  }
  err.status = 401
  return err
}

/**
 * Silent token mint for the shared refresh path. 401 when the SDK has no
 * session (maps onto the same "signed out" handling as a revoked refresh
 * token on web); other failures bubble as transient/offline.
 */
export async function iosRefreshSession(): Promise<IosTokenPayload> {
  await ensureIosAuth()
  const sl = await getSocialLogin()
  const { isLoggedIn } = await sl.isLoggedIn({ provider: 'google' })
  if (!isLoggedIn) throw signedOutError()
  const auth = await sl.getAuthorizationCode({ provider: 'google' })
  if (!auth.accessToken) {
    throw new Error('Native sign-in returned no access token')
  }
  return {
    access_token: auth.accessToken,
    id_token: auth.jwt ?? undefined,
    refresh_token: 'native-sdk',
  }
}

export async function iosSignOut(strict = false): Promise<void> {
  if (strict) await ensureIosAuth()
  else await ensureIosAuth().catch(() => {})
  const sl = strict
    ? await getSocialLogin()
    : await getSocialLogin().catch(() => null)
  if (!sl) return
  if (strict) await sl.logout({ provider: 'google' })
  else await sl.logout({ provider: 'google' }).catch(() => {})
}
