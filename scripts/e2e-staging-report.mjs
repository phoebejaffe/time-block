// Throwaway end-to-end harness for the problem-report pipeline on staging.
// Mirrors the client exactly: storage upload -> firestore report doc ->
// POST /problem-report, then verifies the Linear ticket and its signed
// attachment link, and cleans up after itself.
//
// Usage: node scripts/e2e-staging-report.mjs
// Requires: gcloud authed as a user with roles/iam.serviceAccountTokenCreator
// on the la runtime service account (grant it temporarily, remove after):
//   gcloud iam service-accounts add-iam-policy-binding timeblock-la-runtime@time-block-staging-502417.iam.gserviceaccount.com \
//     --member="user:you@example.com" --role="roles/iam.serviceAccountTokenCreator" \
//     --project time-block-staging-502417
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithCustomToken, deleteUser } from 'firebase/auth'
import { getFirestore, doc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore'
import { getStorage, ref, uploadBytes } from 'firebase/storage'
import { execSync } from 'node:child_process'

// Target env vars: TB_PROJECT (default staging), TB_FIREBASE_API_KEY,
// TB_FIREBASE_APP_ID, TB_LA_SA (signing identity used to mint tokens —
// staging uses the dedicated runtime SA, prod the default compute SA).
const PROJECT = process.env.TB_PROJECT || 'time-block-staging-502417'
const REGION = 'us-west1'
const ENDPOINT = `https://${REGION}-${PROJECT}.cloudfunctions.net/la`
const IS_PROD = PROJECT === 'time-blocker-502417'
const LA_SA = process.env.TB_LA_SA || (IS_PROD
  ? '597708660954-compute@developer.gserviceaccount.com'
  : `timeblock-la-runtime@${PROJECT}.iam.gserviceaccount.com`)
const TEST_UID = `e2e-report-${Date.now().toString(36)}`
const API_KEY = process.env.TB_FIREBASE_API_KEY || 'AIzaSyAyTPPnn4WwcuPrp14pzzAZI0YWIgWyb7w'

const firebaseConfig = {
  apiKey: API_KEY,
  authDomain: `${PROJECT}.firebaseapp.com`,
  projectId: PROJECT,
  storageBucket: `${PROJECT}.firebasestorage.app`,
  appId: process.env.TB_FIREBASE_APP_ID || '1:642025731586:web:bceb13f51eb0ae8c69591b',
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url')
}

async function mintCustomToken(uid) {
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({
    iss: LA_SA,
    sub: LA_SA,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now,
    exp: now + 3600,
    uid,
  }))
  const unsigned = `${header}.${claims}`
  const accessToken = execSync('gcloud auth print-access-token').toString().trim()
  const response = await fetch(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${LA_SA}:signBlob`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ payload: Buffer.from(unsigned).toString('base64') }),
    },
  )
  if (!response.ok) {
    throw new Error(`signBlob failed: ${response.status} ${await response.text()}`)
  }
  const { signedBlob } = await response.json()
  const signature = Buffer.from(signedBlob, 'base64').toString('base64url')
  return `${unsigned}.${signature}`
}

// 1x1 transparent PNG
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

const reportId = crypto.randomUUID()
let app, user
const results = { steps: [] }
function step(name, ok, detail = '') {
  results.steps.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) process.exitCode = 1
}

try {
  // --- auth
  const customToken = await mintCustomToken(TEST_UID)
  step('mint custom token via signBlob', true)
  app = initializeApp(firebaseConfig)
  const auth = getAuth(app)
  const cred = await signInWithCustomToken(auth, customToken)
  user = cred.user
  step('firebase sign-in', user.uid === TEST_UID, `uid ${user.uid}`)

  // --- storage upload (client shape)
  const storage = getStorage(app)
  const objectName = 'att-0-e2e-test.png'
  const storagePath = `problemReports/${TEST_UID}/${reportId}/${objectName}`
  const storageRef = ref(storage, storagePath)
  await uploadBytes(storageRef, PNG_BYTES, { contentType: 'image/png' })
  step('attachment upload accepted by storage rules', true)

  // --- oversized/wrong-type negative check: text upload must be rejected
  let rejected = false
  try {
    await uploadBytes(
      ref(storage, `problemReports/${TEST_UID}/${reportId}/att-1-evil.png`),
      new Blob(['hello'], { type: 'text/plain' }),
      { contentType: 'text/plain' },
    )
  } catch {
    rejected = true
  }
  step('non-media upload rejected by storage rules', rejected)

  // --- firestore report doc (client schema v2)
  const db = getFirestore(app)
  const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000)
  await setDoc(doc(db, 'problemReports', reportId), {
    schemaVersion: 2,
    reportId,
    uid: TEST_UID,
    summary: 'E2E staging test report — please ignore',
    description: 'Automated end-to-end pipeline verification.',
    attachments: [
      {
        name: 'e2e-test.png',
        size: PNG_BYTES.length,
        contentType: 'image/png',
        storagePath,
      },
    ],
    log: 'e2e diagnostic log line',
    deviceId: 'e2e-device',
    deviceLabel: 'E2E harness',
    platform: 'web',
    appBuildTime: new Date().toISOString(),
    expiresAt: Timestamp.fromDate(expiresAt),
    createdAt: serverTimestamp(),
  })
  step('report document accepted by firestore rules', true)

  // --- negative: reading the report back must be denied
  let readDenied = false
  try {
    const { getDoc } = await import('firebase/firestore')
    await getDoc(doc(db, 'problemReports', reportId))
  } catch {
    readDenied = true
  }
  step('report read-back denied by firestore rules', readDenied)

  // --- backend ticket filing
  const idToken = await user.getIdToken()
  const ticketResponse = await fetch(`${ENDPOINT}/problem-report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken, reportId }),
    signal: AbortSignal.timeout(30_000),
  })
  const ticketBody = await ticketResponse.json().catch(() => ({}))
  step(
    'backend files ticket',
    ticketResponse.ok && Boolean(ticketBody.ticketId),
    `HTTP ${ticketResponse.status} ${JSON.stringify(ticketBody)}`,
  )
  const ticketId = ticketBody.ticketId

  // --- idempotent retry returns the same ticket
  const retry = await fetch(`${ENDPOINT}/problem-report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken, reportId }),
    signal: AbortSignal.timeout(30_000),
  })
  const retryBody = await retry.json().catch(() => ({}))
  step(
    'retry dedupes to same ticket',
    retryBody.ticketId === ticketId && retryBody.existing === true,
    JSON.stringify(retryBody),
  )

  if (ticketId) {
    // --- verify Linear content + signed link
    const linearKey = execSync(
      `gcloud secrets versions access latest --secret=linear-api-key --project ${PROJECT}`,
    ).toString().trim()
    const linearGraphql = async (query, variables) => {
      const response = await fetch('https://api.linear.app/graphql', {
        method: 'POST',
        headers: {
          Authorization: linearKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      })
      return { ok: response.ok, body: await response.json().catch(() => ({})) }
    }
    const issueResult = await linearGraphql(
      'query ($id: String!) { issue(id: $id) { id title description } }',
      { id: ticketId },
    )
    const issue = issueResult.body?.data?.issue ?? {}
    step(
      'linear ticket exists with report text',
      issueResult.ok && issue.description?.includes('Automated end-to-end pipeline verification'),
      `title: ${issue.title}`,
    )
    // Linear normalizes markdown links to angle-bracket form: [n](<url>)
    const linkMatch = issue.description?.match(/\(<(https:\/\/storage\.googleapis\.com\/[^>]+)>/) ?? issue.description?.match(/\((https:\/\/storage\.googleapis\.com\/[^)]+)\)/)
    step('ticket contains a signed attachment link', Boolean(linkMatch))
    if (linkMatch) {
      const download = await fetch(linkMatch[1])
      const bytes = Buffer.from(await download.arrayBuffer())
      step(
        'signed link downloads the attachment',
        download.ok && bytes.equals(PNG_BYTES),
        `HTTP ${download.status}, ${bytes.length} bytes${download.ok ? '' : ' — ' + bytes.toString('utf8').slice(0, 300)}`,
      )
    }
    // cleanup: delete the test ticket (linear moves it to trash)
    const del = await linearGraphql(
      'mutation ($id: String!) { issueDelete(id: $id) { success } }',
      { id: ticketId },
    )
    step('test ticket cleaned up', del.ok && del.body?.data?.issueDelete?.success === true)
  }

  // --- cleanup firestore + storage best effort (report would expire in 7d anyway)
  // client can't delete per rules — use gcloud? objects expire via lifecycle;
  // the doc expires via TTL. no cleanup possible client-side: expected.
} finally {
  if (user) {
    try {
      await deleteUser(user)
      step('test auth user removed', true)
    } catch (err) {
      step('test auth user removed', false, String(err))
    }
  }
}
