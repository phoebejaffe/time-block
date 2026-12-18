import { describe, expect, it } from 'vitest'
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
