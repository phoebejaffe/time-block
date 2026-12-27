import { initializeApp, type FirebaseApp } from 'firebase/app'
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  type Auth,
} from 'firebase/auth'
import {
  clearIndexedDbPersistence,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  type Firestore,
} from 'firebase/firestore'
import { isIOS } from './platform'

export type FirebaseConfig = {
  apiKey: string
  authDomain: string
  projectId: string
  appId: string
  storageBucket: string
}

let app: FirebaseApp | null = null
let auth: Auth | null = null
let db: Firestore | null = null

/** Public web SDK config for the deployed GitHub Pages app. */
const PRODUCTION_FIREBASE: FirebaseConfig = {
  apiKey: 'AIzaSyAlQTWVXXRsg9iHd-AUCvazJJvAWPOh-Z8',
  authDomain: 'time-blocker-502417.firebaseapp.com',
  projectId: 'time-blocker-502417',
  appId: '1:597708660954:web:423dc9ab0248c4bce5c5e3',
  storageBucket: 'time-blocker-502417.firebasestorage.app',
}

function readEnvConfig(): FirebaseConfig | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined
  const authDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined
  if (!apiKey || !authDomain || !projectId || !appId) return null
  if (apiKey.includes('your-') || projectId.includes('your-')) return null
  const storageBucket =
    (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined) ??
    `${projectId}.firebasestorage.app`
  return { apiKey, authDomain, projectId, appId, storageBucket }
}

function readConfig(): FirebaseConfig | null {
  const fromEnv = readEnvConfig()
  if (fromEnv) return fromEnv
  if (import.meta.env.PROD) return PRODUCTION_FIREBASE
  return null
}

/** True when all VITE_FIREBASE_* vars needed by the web SDK are set. */
export function isFirebaseConfigured(): boolean {
  return readConfig() != null
}

export function getFirebaseApp(): FirebaseApp {
  if (!app) {
    const config = readConfig()
    if (!config) {
      throw new Error(
        'Missing Firebase config. Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID in .env (see .env.example).',
      )
    }
    app = initializeApp(config)
  }
  return app
}

export function getFirebaseAuth(): Auth {
  if (!auth) {
    const app = getFirebaseApp()
    if (isIOS()) {
      // getAuth()'s default popupRedirectResolver proactively initializes a
      // gapi.iframes iframe on iOS — and the gapi script never loads inside
      // WKWebView — leaving _initializationPromise pending and the whole
      // auth operation queue dead (signInWithCredential never resolves).
      // Popup/redirect auth isn't used on iOS, so initialize without it.
      auth = initializeAuth(app, {
        persistence: [
          indexedDBLocalPersistence,
          browserLocalPersistence,
          browserSessionPersistence,
        ],
      })
    } else {
      auth = getAuth(app)
    }
  }
  return auth
}

function createFirestore(app: FirebaseApp): Firestore {
  return typeof indexedDB === 'undefined'
    ? getFirestore(app)
    : initializeFirestore(app, {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      })
}

export function getFirestoreDb(): Firestore {
  if (!db) db = createFirestore(getFirebaseApp())
  return db
}

export async function clearFirestorePersistenceForAccountDeletion(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const current = db ?? createFirestore(getFirebaseApp())
  db = null
  await terminate(current)
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      clearIndexedDbPersistence(current),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error('Timed out clearing the Firestore offline cache'))
        }, 5_000)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}
