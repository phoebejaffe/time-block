import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_DELETION_PENDING_KEY,
  ACCOUNT_LOCAL_STORAGE_KEYS,
  PRESERVED_DEVICE_LOCAL_STORAGE_KEYS,
  AccountDeletionError,
  accountDeletionErrorMessage,
  clearAccountLocalStorage,
  clearPendingAccountDeletion,
  readPendingAccountDeletion,
  savePendingAccountDeletion,
} from './accountDeletion'
import { CALENDAR_SYNC_OUTBOX_STORAGE_KEY } from './calendarSyncOutbox'

async function loadWithEndpoint(endpoint = 'https://la.example.com') {
  vi.resetModules()
  vi.stubEnv('VITE_LA_ENDPOINT', endpoint)
  return await import('./accountDeletion')
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function memoryStorage(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    },
  } as Storage & { values: Map<string, string> }
}

describe('account deletion local state', () => {
  it('clears account data while preserving device-only and unrelated keys', () => {
    expect(ACCOUNT_LOCAL_STORAGE_KEYS).toContain(CALENDAR_SYNC_OUTBOX_STORAGE_KEY)
    const storage = memoryStorage({
      ...Object.fromEntries(ACCOUNT_LOCAL_STORAGE_KEYS.map((key) => [key, 'account'])),
      ...Object.fromEntries(
        PRESERVED_DEVICE_LOCAL_STORAGE_KEYS.map((key) => [key, 'device']),
      ),
      'third-party:preference': 'leave-me',
    })

    clearAccountLocalStorage(storage)

    for (const key of ACCOUNT_LOCAL_STORAGE_KEYS) {
      expect(storage.getItem(key)).toBeNull()
    }
    for (const key of PRESERVED_DEVICE_LOCAL_STORAGE_KEYS) {
      expect(storage.getItem(key)).toBe('device')
    }
    expect(storage.getItem('third-party:preference')).toBe('leave-me')
  })

  it('persists and clears a retry marker for the same uid', () => {
    const storage = memoryStorage()

    savePendingAccountDeletion('uid-A', 'server-pending', storage)
    expect(readPendingAccountDeletion(storage)).toBe('uid-A')
    clearPendingAccountDeletion(storage)
    expect(readPendingAccountDeletion(storage)).toBeNull()
    expect(ACCOUNT_DELETION_PENDING_KEY).toBe(
      'time-block:account-deletion-pending:v1',
    )
  })

  it('classifies recent-login and backend errors into actionable messages', () => {
    expect(
      accountDeletionErrorMessage({
        code: 'auth/requires-recent-login',
      }),
    ).toMatch(/Sign in again with Google/)
    expect(
      accountDeletionErrorMessage(
        new AccountDeletionError(
          'deletion_incomplete',
          'Deletion is still in progress.',
          ['storage-sounds'],
        ),
      ),
    ).toBe('Deletion is still in progress.')
    expect(accountDeletionErrorMessage(new Error('offline'))).toBe('offline')
  })
})

describe('preflightAccountDeletion', () => {
  it('maps an explicit pending:false rejection to deletion_not_started', async () => {
    const mod = await loadWithEndpoint()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { ready: false, error: 'deletion_unavailable', pending: false },
          503,
        ),
      ),
    )

    const error = await mod.preflightAccountDeletion('token').catch(
      (caught: unknown) => caught,
    )
    // The re-imported module has its own class identity after resetModules.
    expect(error).toBeInstanceOf(mod.AccountDeletionError)
    expect((error as InstanceType<typeof mod.AccountDeletionError>).code).toBe(
      'deletion_not_started',
    )
  })

  it('keeps ambiguous unavailability as deletion_unavailable', async () => {
    const { preflightAccountDeletion } = await loadWithEndpoint()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ ready: false, error: 'deletion_unavailable' }, 503),
      ),
    )

    const error = await preflightAccountDeletion('token').catch(
      (caught: unknown) => caught,
    )
    expect((error as AccountDeletionError).code).toBe('deletion_unavailable')
  })

  it('returns pending and completed status for retry decisions', async () => {
    const { preflightAccountDeletion } = await loadWithEndpoint()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ ready: true, pending: true, version: 1 }),
      ),
    )

    const result = await preflightAccountDeletion('token')
    expect(result.pending).toBe(true)
    expect(result.completed).toBeUndefined()
  })
})

describe('deleteAccountOnServer', () => {
  it('distinguishes definitive pre-tombstone rejections from incomplete deletion', async () => {
    const { deleteAccountOnServer } = await loadWithEndpoint()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: 'deletion_unavailable' }, 503),
      ),
    )
    const unavailable = await deleteAccountOnServer('token').catch(
      (caught: unknown) => caught,
    )
    expect((unavailable as AccountDeletionError).code).toBe(
      'deletion_unavailable',
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { error: 'deletion_incomplete', remaining: ['firebase-auth'] },
          503,
        ),
      ),
    )
    const incomplete = await deleteAccountOnServer('token').catch(
      (caught: unknown) => caught,
    )
    expect((incomplete as AccountDeletionError).code).toBe(
      'deletion_incomplete',
    )
    expect((incomplete as AccountDeletionError).remaining).toEqual([
      'firebase-auth',
    ])

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'deletion_failed' }, 500)),
    )
    const failed = await deleteAccountOnServer('token').catch(
      (caught: unknown) => caught,
    )
    expect((failed as AccountDeletionError).code).toBe('deletion_failed')
  })
})
