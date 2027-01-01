import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'

// The module reads the Firebase auth state for the id token, so firebase is
// fully mocked — the shape is driven through this hoisted state per test.
const firebaseState = vi.hoisted(() => ({
  idToken: 'test-id-token' as string | null,
}))

vi.mock('./firebase', () => ({
  isFirebaseConfigured: () => true,
  getFirebaseAuth: () => ({
    currentUser: firebaseState.idToken
      ? { getIdToken: async () => firebaseState.idToken }
      : null,
  }),
}))

async function loadWithEndpoint(endpoint = 'https://la.example.com') {
  vi.resetModules()
  vi.stubEnv('VITE_LA_ENDPOINT', endpoint)
  return await import('./laPush')
}

/** postLa only reads ok/status/json — a plain object mirrors google.refresh.test.ts. */
function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function postedBody(fetchMock: Mock): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]![1] as RequestInit
  return JSON.parse(init.body as string) as Record<string, unknown>
}

let fetchMock: Mock

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  firebaseState.idToken = 'test-id-token'
})

function stubFetch(impl: () => Promise<Response>) {
  fetchMock = vi.fn(impl)
  vi.stubGlobal('fetch', fetchMock)
}

describe('publishLiveActivityPush', () => {
  it('posts the registration, state, extras, and id token to the schedule endpoint', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ deadToken: false }))

    const result = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'sandbox' },
      '{"blocks":[]}',
      {
        installationId: 'install-1',
        pushToStartToken: 'start-token-1',
        runId: 'run-1',
      },
    )

    expect(result).toEqual({ deadToken: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://la.example.com/schedule')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(postedBody(fetchMock)).toEqual({
      activityId: 'activity-1',
      token: 'push-token-1',
      env: 'sandbox',
      state: '{"blocks":[]}',
      installationId: 'install-1',
      pushToStartToken: 'start-token-1',
      runId: 'run-1',
      idToken: 'test-id-token',
    })
  })

  it('surfaces a dead token only when the server reports one', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ deadToken: true }))
    const dead = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
      'state',
    )
    expect(dead).toEqual({ deadToken: true })

    // A body without the flag — or no parseable body at all — is not dead.
    stubFetch(async () => jsonResponse({ ok: true }))
    const alive = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
      'state',
    )
    expect(alive).toEqual({ deadToken: false })
  })

  it('surfaces terminal end suppression separately from a successful publish', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ ok: true, endedRun: true }))

    const result = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
      'state',
      { runId: 'run-1' },
    )

    expect(result).toEqual({ deadToken: false, endedRun: true })
  })

  it('throws with the status attached on a non-2xx response', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ error: 'nope' }, 500))

    const error = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
      'state',
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('la schedule → 500')
    expect((error as Error & { status?: number }).status).toBe(500)
  })

  it('throws without fetching when there is no id token yet', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint()
    firebaseState.idToken = null
    stubFetch(async () => jsonResponse({}))

    await expect(
      publishLiveActivityPush(
        { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
        'state',
      ),
    ).rejects.toThrow('la publish skipped: no id token')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects without fetching when the endpoint is not configured', async () => {
    const { publishLiveActivityPush } = await loadWithEndpoint('')
    stubFetch(async () => jsonResponse({}))

    const error = await publishLiveActivityPush(
      { activityId: 'activity-1', token: 'push-token-1', env: 'production' },
      'state',
    ).catch((caught: unknown) => caught)
    expect((error as Error).message).toBe(
      'la backend unavailable: missing endpoint',
    )
    expect((error as Error & { code?: string }).code).toBe(
      'la-endpoint-missing',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('endLiveActivityPush', () => {
  it('posts ended:true with the bare activity id for a string target', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ endedAccepted: true }))

    await endLiveActivityPush('activity-1')

    expect(postedBody(fetchMock)).toEqual({
      activityId: 'activity-1',
      ended: true,
      idToken: 'test-id-token',
    })
  })

  it('passes object targets through with run/activity scoping', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ endedAccepted: true }))

    await endLiveActivityPush({ runId: 'run-1', activityOnly: true })

    expect(postedBody(fetchMock)).toEqual({
      runId: 'run-1',
      activityOnly: true,
      ended: true,
      idToken: 'test-id-token',
    })
  })

  it('rejects a missing endpoint so end outbox entries are retained', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint('')
    stubFetch(async () => jsonResponse({ endedAccepted: true }))

    const error = await endLiveActivityPush('activity-1').catch(
      (caught: unknown) => caught,
    )
    expect((error as Error & { code?: string }).code).toBe(
      'la-endpoint-missing',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('swallows a 410 because deletion already retired the activity', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ error: 'account_deleting' }, 410))

    await expect(endLiveActivityPush('activity-1')).resolves.toBeUndefined()
  })

  it('rethrows other non-2xx statuses', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ error: 'boom' }, 500))

    const error = await endLiveActivityPush('activity-1').catch(
      (caught: unknown) => caught,
    )
    expect((error as Error & { status?: number }).status).toBe(500)
  })

  it('throws la-end-not-accepted when the server declines the end', async () => {
    const { endLiveActivityPush } = await loadWithEndpoint()
    stubFetch(async () => jsonResponse({ endedAccepted: false }))

    const error = await endLiveActivityPush('activity-1').catch(
      (caught: unknown) => caught,
    )
    expect((error as Error).message).toBe('la end was not durably accepted')
    expect((error as Error & { code?: string }).code).toBe(
      'la-end-not-accepted',
    )
  })
})
