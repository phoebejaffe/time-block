// Operator tooling for the account-deletion validation matrix — not part of
// any deployed function (it ships in the source zip like the test files do,
// but nothing imports it). Authenticates exactly like every staging-*.sh
// script: the operator's `gcloud auth login` token, nothing else.
//
//   node server/assertDeletion.js snapshot --project P --uid U --out snap.json
//   node server/assertDeletion.js verify --project P --uid DELETED \
//       [--pre-snapshot deleted-before.json] \
//       [--control-uid C --control-snapshot control-before.json]
//
// snapshot captures one user's footprint as content hashes — enough to prove
// byte-for-byte equality later without writing user data to disk. verify
// asserts a deleted user is gone from every store AND that a control user's
// re-snapshot matches its pre-deletion capture exactly. Exit 1 itemizes
// every failure; exit 0 means every assertion held.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        args[key] = true
      } else {
        args[key] = next
        i++
      }
    } else {
      args._.push(argv[i])
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0]
const PROJECT = args.project || 'time-block-staging-502417'
const REGION = args.region || 'us-west1'
const BUCKET = args.bucket || `${PROJECT}.firebasestorage.app`

if (!['snapshot', 'verify'].includes(command) || !args.uid) {
  console.error('usage: node server/assertDeletion.js snapshot|verify --project P --uid U [--out f] [--pre-snapshot f] [--control-uid C --control-snapshot f]')
  process.exit(2)
}

function accessToken() {
  return execFileSync('gcloud', ['auth', 'print-access-token'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function googleApi(method, url, body) {
  const resp = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken()}`,
      'x-goog-user-project': PROJECT,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await resp.json().catch(() => ({}))
  return { status: resp.status, data }
}

// --- canonical hashing ---------------------------------------------------
// JSON.stringify with sorted keys at every depth, so identical content
// hashes identically regardless of API key ordering.
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
}

function hash(value) {
  return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 32)
}

// --- firestore REST helpers ----------------------------------------------
// Raw typed-values JSON is hashed directly — closer to the stored bytes
// than any decoded form, which is exactly what equality comparison wants.

const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`

async function firestoreGetDoc(path) {
  const { status, data } = await googleApi('GET', `${FIRESTORE}/${path}`)
  if (status === 404) return null
  if (status !== 200) throw new Error(`firestore get ${path} → ${status}: ${JSON.stringify(data).slice(0, 200)}`)
  return data
}

async function firestoreListCollection(path) {
  // paginates defensively; staging collections are small but correctness first
  const docs = []
  let pageToken = ''
  do {
    const url = `${FIRESTORE}/${path}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
    const { status, data } = await googleApi('GET', url)
    if (status === 404) return docs
    if (status !== 200) throw new Error(`firestore list ${path} → ${status}: ${JSON.stringify(data).slice(0, 200)}`)
    docs.push(...(data.documents || []))
    pageToken = data.nextPageToken || ''
  } while (pageToken)
  return docs
}

async function firestoreQueryByUid(collection) {
  const { status, data } = await googleApi('POST', `${FIRESTORE}:runQuery`, {
    structuredQuery: {
      from: [{ collectionId: collection }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'uid' },
          op: 'EQUAL',
          value: { stringValue: UID_UNDER_TEST },
        },
      },
    },
  })
  if (status !== 200) throw new Error(`firestore query ${collection} → ${status}: ${JSON.stringify(data).slice(0, 200)}`)
  return (data || []).filter((row) => row.document).map((row) => row.document)
}

const docId = (doc) => doc.name.split('/').pop()

// --- per-user snapshot ---------------------------------------------------

let UID_UNDER_TEST = ''

async function snapshotUser(uid) {
  UID_UNDER_TEST = uid
  const snap = { uid, capturedAt: new Date().toISOString() }

  const auth = await googleApi(
    'POST',
    `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`,
    { localId: [uid] },
  )
  if (auth.status !== 200) throw new Error(`auth lookup → ${auth.status}: ${JSON.stringify(auth.data).slice(0, 200)}`)
  const users = auth.data.users || []
  snap.authUser = users.length
    ? { exists: true, disabled: Boolean(users[0].disabled), providerCount: (users[0].providerUserInfo || []).length }
    : { exists: false }

  const userDoc = await firestoreGetDoc(`users/${uid}`)
  snap.userDoc = userDoc ? hash(userDoc) : null

  const fragments = await firestoreListCollection(`users/${uid}/fragments`)
  snap.fragments = Object.fromEntries(fragments.map((d) => [docId(d), hash(d)]).sort())

  snap.liveActivity = {}
  for (const collection of ['laPush', 'laStart', 'laRotate']) {
    const docs = await firestoreQueryByUid(collection)
    snap.liveActivity[collection] = Object.fromEntries(docs.map((d) => [docId(d), hash(d)]).sort())
  }
  // laEndedRuns keys embed the uid — scan and prefix-filter client-side.
  // Marker docs are a few hundred bytes per run, and this script only ever
  // runs against validation projects.
  const ended = await firestoreListCollection('laEndedRuns')
  snap.liveActivity.laEndedRuns = Object.fromEntries(
    ended
      .filter((d) => docId(d).startsWith(`${uid}:`))
      .map((d) => [docId(d), hash(d)])
      .sort(),
  )

  const objects = []
  let pageToken = ''
  do {
    const url = `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o?prefix=${encodeURIComponent(`users/${uid}/`)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
    const { status, data } = await googleApi('GET', url)
    if (status !== 200) throw new Error(`storage list → ${status}: ${JSON.stringify(data).slice(0, 200)}`)
    objects.push(...(data.items || []))
    pageToken = data.nextPageToken || ''
  } while (pageToken)
  snap.storage = Object.fromEntries(objects.map((o) => [o.name, o.md5Hash || '']).sort())

  return snap
}

function listTaskNames() {
  const out = execFileSync(
    'gcloud',
    ['tasks', 'list', '--queue', 'la-seams', '--location', REGION, '--project', PROJECT, '--format=value(name)'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

// --- commands ------------------------------------------------------------

async function cmdSnapshot() {
  const snap = await snapshotUser(args.uid)
  const json = JSON.stringify(snap, null, 2)
  if (args.out) {
    writeFileSync(args.out, json + '\n')
    console.log(`snapshot written to ${args.out}`)
  } else {
    console.log(json)
  }
  const counts = {
    authUser: snap.authUser.exists,
    userDoc: snap.userDoc !== null,
    fragments: Object.keys(snap.fragments).length,
    laPush: Object.keys(snap.liveActivity.laPush).length,
    laStart: Object.keys(snap.liveActivity.laStart).length,
    laRotate: Object.keys(snap.liveActivity.laRotate).length,
    laEndedRuns: Object.keys(snap.liveActivity.laEndedRuns).length,
    storageObjects: Object.keys(snap.storage).length,
  }
  console.error(`captured uid8=${args.uid.slice(0, 8)}: ${JSON.stringify(counts)}`)
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

async function cmdVerify() {
  const failures = []
  const check = (label, ok, detail = '') => {
    if (!ok) failures.push(label)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail && !ok ? ` — ${detail}` : ''}`)
  }
  const uid = args.uid
  console.log(`verifying deletion of uid8=${uid.slice(0, 8)}`)

  // 1. every store must be empty for the deleted user
  const after = await snapshotUser(uid)
  check('auth user is gone', after.authUser.exists === false)
  check('users/{uid} doc is gone', after.userDoc === null)
  check('fragments are gone', Object.keys(after.fragments).length === 0,
    `remaining: ${Object.keys(after.fragments).join(',')}`)
  for (const c of ['laPush', 'laStart', 'laRotate', 'laEndedRuns']) {
    check(`${c} docs are gone`, Object.keys(after.liveActivity[c]).length === 0,
      `remaining: ${Object.keys(after.liveActivity[c]).join(',')}`)
  }
  check('storage objects are gone', Object.keys(after.storage).length === 0,
    `remaining: ${Object.keys(after.storage).join(',')}`)

  // 2. no queued cloud tasks remain for the deleted user's activities
  if (args['pre-snapshot']) {
    const pre = loadJson(args['pre-snapshot'])
    const activityIds = Object.keys(pre.liveActivity?.laPush || {})
    if (activityIds.length === 0) {
      console.log('SKIP cloud tasks — pre-snapshot captured no activities')
    } else {
      const orphans = listTaskNames().filter((name) =>
        activityIds.some((id) => name.includes(`/tasks/la-${id}-`)),
      )
      check('queued cloud tasks are gone', orphans.length === 0,
        `remaining: ${orphans.map((n) => n.split('/').pop()).join(',')}`)
    }
  } else {
    console.log('SKIP cloud tasks — pass --pre-snapshot to enable')
  }

  // 3. control user byte-for-byte unaffected
  if (args['control-uid'] && args['control-snapshot']) {
    const before = loadJson(args['control-snapshot'])
    const controlNow = await snapshotUser(args['control-uid'])
    const drift = []
    const compareObj = (label, a, b) => {
      const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})])
      for (const k of keys) {
        if ((a || {})[k] !== (b || {})[k]) drift.push(`${label}.${k}`)
      }
    }
    if (before.userDoc !== controlNow.userDoc) drift.push('userDoc')
    compareObj('fragments', before.fragments, controlNow.fragments)
    for (const c of ['laPush', 'laStart', 'laRotate', 'laEndedRuns']) {
      compareObj(c, before.liveActivity?.[c], controlNow.liveActivity?.[c])
    }
    compareObj('storage', before.storage, controlNow.storage)
    check('control user is byte-for-byte unaffected', drift.length === 0,
      `drifted: ${drift.join(',')}`)
  } else {
    console.log('SKIP control comparison — pass --control-uid and --control-snapshot')
  }

  if (failures.length) {
    console.error(`\n${failures.length} assertion(s) failed`)
    process.exit(1)
  }
  console.log('\nall assertions passed')
}

if (command === 'snapshot') {
  await cmdSnapshot()
} else {
  await cmdVerify()
}
