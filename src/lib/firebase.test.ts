import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
} from 'firebase/auth'
import {
  clearIndexedDbPersistence,
  initializeFirestore,
  terminate,
} from 'firebase/firestore'
import {
  clearFirestorePersistenceForAccountDeletion,
  getFirebaseAuth,
  getFirestoreDb,
} from './firebase'

const mocks = vi.hoisted(() => ({
  callOrder: [] as string[],
  clearMode: 'resolve' as 'resolve' | 'never',
  firestoreInstance: { kind: 'firestore' },
}))

vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ kind: 'app' })),
}))

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: {},
  browserSessionPersistence: {},
  indexedDBLocalPersistence: {},
  getAuth: vi.fn(() => ({ kind: 'auth' })),
  initializeAuth: vi.fn(() => ({ kind: 'auth' })),
}))

vi.mock('firebase/firestore', () => ({
  clearIndexedDbPersistence: vi.fn(async () => {
    mocks.callOrder.push('clear')
    if (mocks.clearMode === 'never') {
      await new Promise(() => {})
    }
  }),
  getFirestore: vi.fn(() => mocks.firestoreInstance),
  initializeFirestore: vi.fn(() => mocks.firestoreInstance),
  persistentLocalCache: vi.fn(() => ({ kind: 'cache' })),
  persistentMultipleTabManager: vi.fn(() => ({ kind: 'tabs' })),
  terminate: vi.fn(async () => {
    mocks.callOrder.push('terminate')
  }),
}))

function stubFirebaseTestEnvironment() {
  vi.stubGlobal('indexedDB', {})
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'test-api-key')
  vi.stubEnv('VITE_FIREBASE_AUTH_DOMAIN', 'test.firebaseapp.com')
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'test-project')
  vi.stubEnv('VITE_FIREBASE_APP_ID', 'test-app-id')
}

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.callOrder.length = 0
  mocks.clearMode = 'resolve'
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('firebase auth initialization', () => {
  it('initializes auth without the unused popup/redirect resolver', () => {
    stubFirebaseTestEnvironment()

    const auth = getFirebaseAuth()

    expect(auth).toEqual({ kind: 'auth' })
    expect(getAuth).not.toHaveBeenCalled()
    expect(initializeAuth).toHaveBeenCalledWith(
      { kind: 'app' },
      {
        persistence: [
          indexedDBLocalPersistence,
          browserLocalPersistence,
          browserSessionPersistence,
        ],
      },
    )
  })
})

describe('firebase persistence lifecycle', () => {
  it('terminates Firestore before clearing its persistent cache for account deletion', async () => {
    stubFirebaseTestEnvironment()
    const db = getFirestoreDb()
    expect(initializeFirestore).toHaveBeenCalled()

    await clearFirestorePersistenceForAccountDeletion()

    expect(mocks.callOrder).toEqual(['terminate', 'clear'])
    expect(terminate).toHaveBeenCalledWith(db)
    expect(clearIndexedDbPersistence).toHaveBeenCalledWith(db)
  })

  it('clears a pre-existing cache even when Firestore was not started in this session', async () => {
    stubFirebaseTestEnvironment()

    await clearFirestorePersistenceForAccountDeletion()

    expect(initializeFirestore).toHaveBeenCalled()
    expect(mocks.callOrder).toEqual(['terminate', 'clear'])
    expect(clearIndexedDbPersistence).toHaveBeenCalledWith(mocks.firestoreInstance)
  })

  it('bounds cache cleanup when another tab keeps IndexedDB blocked', async () => {
    vi.useFakeTimers()
    mocks.clearMode = 'never'
    stubFirebaseTestEnvironment()

    const cleanup = clearFirestorePersistenceForAccountDeletion()
    const assertion = expect(cleanup).rejects.toThrow(
      'Timed out clearing the Firestore offline cache',
    )
    await vi.advanceTimersByTimeAsync(5_000)

    await assertion
  })
})
