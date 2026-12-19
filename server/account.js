// The account-lifecycle function. v1 has exactly one route — deleteAccount —
// and it is deliberately a separate Cloud Function from auth/la: it is the
// only service holding destructive privileges (Firestore delete, Storage
// delete, Auth user delete, Cloud Tasks delete), so least-privilege means
// keeping those grants off the token-exchange and push services entirely.
//
// The whole function is inert unless ACCOUNT_DELETION_ENABLED === 'true' —
// the kill switch is evaluated before the request body is even parsed, so
// disabled mode provably performs zero writes. Deploy pipelines wire it
// explicitly to 'false' until the validation matrix says otherwise.
import admin from 'firebase-admin'
import { CloudTasksClient } from '@google-cloud/tasks'
import { http } from '@google-cloud/functions-framework'
import { deleteUserAccount, isReauthFresh, DeletionError } from './accountDeletion.js'

// la.js initializes the shared admin app when it loads first; reuse it.
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: process.env.FIREBASE_PROJECT_ID || 'time-blocker-502417',
  })
}
const db = admin.firestore()
const tasksClient = new CloudTasksClient()

const PROJECT = process.env.FIREBASE_PROJECT_ID || 'time-blocker-502417'
const TASKS_QUEUE_PATH =
  process.env.TASKS_QUEUE || `projects/${PROJECT}/locations/us-west1/queues/la-seams`
const STORAGE_BUCKET = process.env.FIREBASE_STORAGE_BUCKET || `${PROJECT}.firebasestorage.app`

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const uid8 = (uid) => uid.slice(0, 8)

function applyCors(req, res) {
  const origin = req.get('origin')
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin)
    res.set('Vary', 'Origin')
  }
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.set('Access-Control-Allow-Headers', 'Content-Type')
  res.set('Access-Control-Max-Age', '3600')
}

async function handleDeleteAccount(req, res) {
  const idToken = typeof req.body?.id_token === 'string' ? req.body.id_token : ''
  if (!idToken) {
    res.status(400).json({ error: 'missing_id_token' })
    return
  }
  const refreshToken = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : ''

  let decoded
  try {
    decoded = await admin.auth().verifyIdToken(idToken)
  } catch {
    res.status(401).json({ error: 'invalid_id_token' })
    return
  }
  const uid = decoded.uid
  const nowS = Math.floor(Date.now() / 1000)
  // Destruction requires a recent sign-in: a stolen hour-old token must not
  // be able to delete an account. The client reauthenticates and retries.
  if (!isReauthFresh(decoded.auth_time, nowS)) {
    res.status(401).json({ error: 'reauth_required' })
    return
  }

  try {
    const summary = await deleteUserAccount(
      {
        db,
        authAdmin: admin.auth(),
        storageBucket: admin.storage().bucket(STORAGE_BUCKET),
        tasksClient,
        tasksQueuePath: TASKS_QUEUE_PATH,
        fetchFn: fetch,
        log: (msg) => console.log(`deleteAccount uid8=${uid8(uid)} ${msg}`),
      },
      uid,
      refreshToken,
    )
    console.log(`deleteAccount uid8=${uid8(uid)} ok ${JSON.stringify(summary)}`)
    res.json({ ok: true, deleted: summary })
  } catch (err) {
    if (err instanceof DeletionError) {
      // Every step is idempotent by construction — the client can simply
      // call again and the sequence resumes where it failed.
      console.error(`deleteAccount uid8=${uid8(uid)} failed at ${err.step}: ${err.cause?.message}`)
      res.status(500).json({ error: 'deletion_failed', step: err.step, retryable: true })
    } else {
      console.error(`deleteAccount uid8=${uid8(uid)} unexpected: ${err.message}`)
      res.status(500).json({ error: 'internal_error' })
    }
  }
}

http('account', async (req, res) => {
  applyCors(req, res)

  if (req.method === 'OPTIONS') {
    res.status(204).send('')
    return
  }

  // Kill switch first, before the body is consulted at all: disabled mode
  // is a pure function of the environment and writes nothing anywhere.
  if (process.env.ACCOUNT_DELETION_ENABLED !== 'true') {
    res.status(403).json({ error: 'deletion_disabled' })
    return
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method_not_allowed' })
    return
  }

  const path = (req.path || '/').replace(/\/+$/, '') || '/'
  try {
    if (path.endsWith('/deleteAccount') || path === '/') {
      await handleDeleteAccount(req, res)
    } else {
      res.status(404).json({ error: 'not_found' })
    }
  } catch (err) {
    console.error('account function error:', err)
    res.status(500).json({ error: 'internal_error' })
  }
})
