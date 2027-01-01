// APNs Live Activity seam-push scheduler.
//
// App-side Live Activity updates get delivered but never drawn on
// continuously-presented surfaces (iOS 26/27 defect) — a priority-10 APNs
// update push is the one transport that forces a re-render. This function
// fires one at every block boundary, on the dot, even when the app is dead.
//
// Routes (both POST):
//   /schedule — app publishes {idToken, activityId, token, env, state,
//     runId?} (or ends with {idToken, ended: true, activityId? runId?} —
//     at least one of the two). Stores laPush/{activityId} and creates one
//     Cloud Task per future block boundary. Task names are deterministic,
//     so republishes are idempotent; tasks firing for a seam no longer in
//     the doc no-op.
//     runId is the client's immutable execution-run id; when omitted it
//     falls back to the serialized content state's top-level
//     executionRunId (a mismatch between the two is bad_request). Runs
//     rotate through successor activities over a run's life, so ending by
//     activityId alone can miss the live successor — ending by runId is
//     durable. An activityId-only end upgrades to a run end when the target
//     doc carries a runId, except when activityOnly:true explicitly marks
//     an internal predecessor retirement inside a still-active run. A run
//     end writes terminal marker laEndedRuns/{uid}:{runId}
//     FIRST, then every laPush doc of that uid+runId gets an end push
//     (best-effort) and is deleted (or marked ended on transient push
//     failure so a retry can re-push). Once the marker exists, publishes
//     for that run are suppressed with {ok:true, endedRun:true} and all
//     queued seam/rotate/endcheck tasks no-op.
//   /send — invoked by Cloud Tasks at a seam (OIDC-verified). Reads the
//     doc fresh — mid-run edits propagate automatically — and pushes the
//     latest state. Dead tokens (410/BadDeviceToken on both envs) delete
//     the doc. Every task type re-checks the terminal ended-run marker
//     fresh before acting — tasks may have been enqueued before the end.
//
// Required env (see server/README.md for the deploy command):
//   APNS_KEY_B64   base64-encoded .p8 auth key ("Sandbox & Production" scope)
//   APNS_KEY_ID    the key's 10-char ID
//   APNS_TEAM_ID   Apple team ID
//   APNS_BUNDLE    bundle id, e.g. day.timeblock.app
//   TASKS_QUEUE    projects/<p>/locations/<l>/queues/<q>
//   LA_BASE_URL    this function's URL — OIDC audience on /send
//   TASKS_SA       service-account email Cloud Tasks signs OIDC tokens as
//   FIREBASE_PROJECT_ID  Firebase/GCP project id
//   LA_ALLOWED_ORIGINS   optional comma-separated browser origins; defaults to production

import { createPrivateKey, sign } from 'node:crypto'
import http2 from 'node:http2'
import admin from 'firebase-admin'
import { CloudTasksClient } from '@google-cloud/tasks'
import { OAuth2Client } from 'google-auth-library'
import { http } from '@google-cloud/functions-framework'
import {
  createAccountDeletionService,
  createAccountDeletionHandlers,
  TOMBSTONE_COLLECTION,
} from './accountDeletion.js'
import {
  ACTIVITY_TTL_S,
  rotationDeadline,
  shouldArmRotateTask,
} from './laRotation.js'
import { upsertInstallationTokenUnlessDeleting } from './laStartOwnership.js'
import {
  isSameDeviceRunLineage,
  laRotateCollapseId,
  laRotateDocPath,
} from './laLineage.js'
import { resolveLaOrigins } from './laOrigins.js'
import { createProblemReportHandler } from './problemReports.js'
import { deleteLinearTicketsForUid } from './linear.js'

const REF_EPOCH_S = 978307200 // 2001-01-01 → unix; APNs content-state Dates are offsets from this
const DISMISS_AFTER_S = 600 // plan-complete cards linger 10min, then self-dismiss via event:end
const STALE_GRACE_S = 90 // pushes declare stale-date = next expected render + grace
const END_CHECK_DELAY_S = 75 // seams=0 publishes get a deferred end-check task
// iOS ends a Live Activity ~8h after creation and its update push token dies
// with it (measured: five activities expired at 7.999h). Rotating onto a
// push-started successor before the wall keeps long runs rendering.
// Cloud Tasks rejects scheduleTime more than 30 days out (INVALID_ARGUMENT,
// which would 500 the whole publish) — only queue tasks inside the window.
// Farther seams stay on the doc and arm via later republishes.
const TASK_HORIZON_S = 30 * 24 * 3600 - 3600
const MAX_SEAM_TASKS = 250 // per-publish task-creation bound (quota)
const APNS_TIMEOUT_MS = 5_000 // a hung APNs socket must not stall the function
const LA_START_TTL_S = 90 * 24 * 3600 // push-to-start tokens expire if a device vanishes
// Terminal ended-run markers outlive every artifact they suppress: Cloud
// Tasks can't queue past 30d, so nothing a marker governs can fire later.
const ENDED_RUN_TTL_S = 35 * 24 * 3600
// activityId → Cloud Task names + doc paths; installationId → doc paths.
// Both are client-supplied — keep them to the safe charset (UUIDs fit).
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/
const TOKEN_MAX_LEN = 1024 // APNs tokens are hex; bound length only

admin.initializeApp({
  credential: admin.credential.applicationDefault(),
  projectId: process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT,
})
const db = admin.firestore()
const tasksClient = new CloudTasksClient()
const oidc = new OAuth2Client()
const deletionTombstoneRef = (uid) =>
  db.collection(TOMBSTONE_COLLECTION).doc(uid)

async function isAccountDeleting(uid) {
  if (typeof uid !== 'string' || uid.length === 0) return false
  return (await deletionTombstoneRef(uid).get()).exists
}

async function writeIfAccountActive(uid, ref, data, options = { merge: true }) {
  return db.runTransaction(async (transaction) => {
    const tombstone = await transaction.get(deletionTombstoneRef(uid))
    if (tombstone.exists) return false
    transaction.set(ref, data, options)
    return true
  })
}

// Terminal end marker for a whole execution run. ':' can't appear in
// either id (both are ID_RE charset), so the key is unambiguous. Never
// parse the id back apart — it is only ever constructed.
const endedRunRef = (uid, runId) => db.doc(`laEndedRuns/${uid}:${runId}`)

// runId comes top-level on /schedule requests; as a fallback the
// serialized content state's top-level executionRunId is the same
// immutable id (the client stamps it there so it survives rotation
// handoffs). Both present and different → the request is internally
// inconsistent. A state-carried id outside the safe charset is ignored
// rather than fatal — it just can't key a doc.
function extractRunId(body) {
  let top = null
  if (body?.runId != null) {
    if (typeof body.runId !== 'string' || !ID_RE.test(body.runId)) {
      return { error: true }
    }
    top = body.runId
  }
  let fromState = null
  if (typeof body?.state === 'string') {
    try {
      const erid = JSON.parse(body.state)?.executionRunId
      if (typeof erid === 'string' && ID_RE.test(erid)) fromState = erid
    } catch {
      // state is validated later on the publish path — nothing to do here
    }
  }
  if (top && fromState && top !== fromState) return { error: true }
  return { runId: top ?? fromState }
}

const LA_ORIGINS = resolveLaOrigins(process.env.LA_ALLOWED_ORIGINS)

function applyCors(req, res) {
  const origin = req.get('origin')
  if (origin && LA_ORIGINS.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin)
    res.set('Vary', 'Origin')
  }
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.set('Access-Control-Allow-Headers', 'Content-Type')
}

// ---------- APNs sender (port of tools/apns-push.mjs) ----------

let apnsKey = null
function getApnsKey() {
  if (!apnsKey) {
    apnsKey = createPrivateKey(Buffer.from(process.env.APNS_KEY_B64, 'base64'))
  }
  return apnsKey
}

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function makeApnsJwt() {
  const unsigned = `${b64u({ alg: 'ES256', kid: process.env.APNS_KEY_ID })}.${b64u({ iss: process.env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) })}`
  const sig = sign('sha256', Buffer.from(unsigned), {
    key: getApnsKey(),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
  return `${unsigned}.${sig}`
}

function postApns({ token, env, aps, collapseId, expireAt }) {
  return new Promise((resolve, reject) => {
    const host = env === 'production' ? 'api.push.apple.com' : 'api.sandbox.push.apple.com'
    const client = http2.connect(`https://${host}`)
    client.on('error', reject)
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      authorization: `bearer ${makeApnsJwt()}`,
      'apns-topic': `${process.env.APNS_BUNDLE}.push-type.liveactivity`,
      'apns-push-type': 'liveactivity',
      'apns-priority': '10',
      // APNs stores one push per collapse-id for an unreachable device —
      // per-activity (or per-installation start) ids mean a backlog coalesces
      // to the latest state instead of replaying stale frames.
      ...(collapseId ? { 'apns-collapse-id': collapseId } : {}),
      // Deliver-by bound: a seam update past its stale-date is worse than
      // nothing (renders an old frame over a superseded one).
      ...(expireAt != null
        ? { 'apns-expiration': String(Math.floor(expireAt)) }
        : {}),
      'content-type': 'application/json',
    })
    // No socket timeout meant a dead connection never resolved — the
    // function then hit its own deadline and the push was lost anyway.
    req.setTimeout(APNS_TIMEOUT_MS, () => {
      req.close(http2.constants.NGHTTP2_CANCEL)
      client.close()
      reject(new Error('apns_timeout'))
    })
    let status
    let resp = ''
    req.on('response', (h) => {
      status = h[':status']
    })
    req.on('data', (c) => {
      resp += c
    })
    req.on('end', () => {
      client.close()
      resolve({ status, resp })
    })
    req.on('error', reject)
    req.end(JSON.stringify({ aps }))
  })
}

// Debug builds hold sandbox tokens; store builds hold production ones. If
// the reported env guesses wrong, the other host answers BadDeviceToken —
// retry it once rather than trusting the flag.
async function sendLaPush(doc, aps, opts) {
  let r = await postApns({ token: doc.token, env: doc.env, aps, ...opts })
  if (r.status === 400 && r.resp.includes('BadDeviceToken')) {
    r = await postApns({
      token: doc.token,
      env: doc.env === 'sandbox' ? 'production' : 'sandbox',
      aps,
      ...opts,
    })
  }
  return r
}

// ---------- state shape conversion ----------
// The app ships serializeActivity()'s ISO-8601 JSON; APNs decodes
// content-state with a default JSONDecoder, which wants Dates as Doubles
// of seconds-since-2001-01-01.

const toUnixS = (v) => (typeof v === 'number' ? v + REF_EPOCH_S : Date.parse(v) / 1000)
const toRefS = (v) => (typeof v === 'number' ? v : Date.parse(v) / 1000 - REF_EPOCH_S)

function toWireState(stateStr) {
  const s = typeof stateStr === 'string' ? JSON.parse(stateStr) : stateStr
  return {
    ...s,
    startedAt: toRefS(s.startedAt),
    group: {
      ...s.group,
      blocks: (s.group?.blocks ?? []).map((b) => ({
        ...b,
        startAt: toRefS(b.startAt),
        endAt: toRefS(b.endAt),
      })),
    },
    ...(Array.isArray(s.upcomingAlarms)
      ? {
          upcomingAlarms: s.upcomingAlarms.map((alarm) => ({
            ...alarm,
            fireAt: toRefS(alarm.fireAt),
          })),
        }
      : {}),
  }
}

// Publishes come from two producers whose serializations differ — the JS
// client (ISO-8601 strings) and the native plugin (ref-epoch numbers,
// Swift key order). Compare normalized forms or alternating producers
// flip-flop `stateChanged` and force an immediate push on every publish.
function sortKeysDeep(v) {
  if (Array.isArray(v)) return v.map(sortKeysDeep)
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v).sort()) out[k] = sortKeysDeep(v[k])
    return out
  }
  return v
}

const canonicalState = (stateStr) => {
  try {
    return JSON.stringify(sortKeysDeep(toWireState(stateStr)))
  } catch {
    return null
  }
}

// Every future non-done block boundary — matches the LA view's
// currentBlock/nextBlock derivation (startAt <= now < endAt, !done).
function seamTimes(stateStr) {
  const s = typeof stateStr === 'string' ? JSON.parse(stateStr) : stateStr
  const nowS = Date.now() / 1000
  const times = new Set()
  for (const b of s.group?.blocks ?? []) {
    if (b.done) continue
    for (const t of [b.startAt, b.endAt]) {
      const sec = Math.round(toUnixS(t))
      if (sec > nowS) times.add(sec)
    }
  }
  return [...times].sort((a, b) => a - b)
}

// ---------- Cloud Tasks ----------

async function scheduleSeamTasks(activityId, seams) {
  const queue = process.env.TASKS_QUEUE
  const base = process.env.LA_BASE_URL
  const sa = process.env.TASKS_SA
  // The stored seam list keeps EVERY future boundary (the last one marks
  // plan completion for /send), but tasks can only queue inside the 30d
  // window and within the per-publish count cap.
  const horizon = Math.floor(Date.now() / 1000) + TASK_HORIZON_S
  let created = 0
  let scheduled = 0
  for (const seam of seams) {
    if (seam > horizon || scheduled >= MAX_SEAM_TASKS) break
    try {
      await tasksClient.createTask({
        parent: queue,
        task: {
          name: `${queue}/tasks/la-${activityId}-${seam}`,
          scheduleTime: { seconds: seam },
          httpRequest: {
            httpMethod: 'POST',
            url: `${base}/send`,
            headers: { 'Content-Type': 'application/json' },
            oidcToken: { serviceAccountEmail: sa, audience: base },
            body: Buffer.from(JSON.stringify({ activityId, seam })).toString('base64'),
          },
        },
      })
      created++
    } catch (e) {
      // ALREADY_EXISTS → a task for this seam is already queued; keep it.
      if (e.code !== 6) throw e
    }
    scheduled++
  }
  return created
}

// Standalone activity-rotation task, armed for every run whose plan
// outlives the 8h wall. Rotation is always time-driven — never carried by
// a seam push — because the seam trigger ("next seam lands past the wall")
// also fired at seams nowhere near the wall: a plan with one giant block
// (e.g. an 8h sleep block) rotated minutes after birth, adding a wasted
// successor generation whose card could strand as a zombie.
async function scheduleRotateTask(activityId, bornAt, at) {
  const queue = process.env.TASKS_QUEUE
  const base = process.env.LA_BASE_URL
  const sa = process.env.TASKS_SA
  try {
    await tasksClient.createTask({
      parent: queue,
      task: {
        name: `${queue}/tasks/la-${activityId}-rotate-${bornAt}`,
        scheduleTime: { seconds: at },
        httpRequest: {
          httpMethod: 'POST',
          url: `${base}/send`,
          headers: { 'Content-Type': 'application/json' },
          oidcToken: { serviceAccountEmail: sa, audience: base },
          body: Buffer.from(
            JSON.stringify({ activityId, rotateFor: bornAt }),
          ).toString('base64'),
        },
      },
    })
  } catch (e) {
    if (e.code !== 6) throw e
  }
}

// A human-readable alert is mandatory on start pushes — make it carry the
// block the successor opens on rather than noise.
function rotateAlert(wire, nowS) {
  const name = wire.group?.name ?? 'Time Block'
  const blocks = wire.group?.blocks ?? []
  const cur = blocks.find(
    (b) => !b.done && toUnixS(b.startAt) <= nowS && toUnixS(b.endAt) > nowS,
  )
  const next = blocks.find((b) => !b.done && toUnixS(b.startAt) > nowS)
  const title = cur?.title ?? next?.title
  return title
    ? { title: name, body: `Now: ${title}` }
    : { title: name, body: 'Plan continues' }
}

// Push-start a successor activity (fresh 8h clock + fresh update token via
// input-push-token), then end the old one so its card can't linger as a
// zombie. Returns 'rotated' on success, 'unavailable' when no push-to-start
// token exists or it's dead (fall back to normal pushes — the old activity
// may have minutes left), 'retry' on transient failure (Cloud Tasks retries).
async function tryRotate(activityId, d, wire, nowS, staleAtS) {
  if (await isAccountDeleting(d.uid)) return 'unavailable'
  if (!d.installationId) return 'unavailable'
  const snap = await db.doc(`laStart/${d.installationId}`).get()
  const p2s = snap.exists ? snap.data() : null
  if (typeof p2s?.token !== 'string' || !p2s.token) return 'unavailable'
  const aps = {
    timestamp: nowS,
    event: 'start',
    'content-state': wire,
    'attributes-type': 'TimeBlockActivityAttributes',
    attributes: {
      groupName: wire.group?.name ?? '',
      groupColor: wire.group?.color ?? '',
    },
    alert: rotateAlert(wire, nowS),
    'input-push-token': 1,
    ...(staleAtS != null ? { 'stale-date': staleAtS } : {}),
  }
  if (await isAccountDeleting(d.uid)) return 'unavailable'
  const r = await sendLaPush(
    { token: p2s.token, env: p2s.env ?? d.env },
    aps,
    { collapseId: laRotateCollapseId(d.installationId, d.runId), expireAt: nowS + 3600 },
  )
  console.log(`rotate start ${activityId} → ${r.status} ${r.resp}`)
  if (r.status === 200) {
    const e = await sendLaPush(
      d,
      {
        timestamp: nowS,
        event: 'end',
        'dismissal-date': nowS,
        'content-state': wire,
      },
      { collapseId: `la-${activityId}`, expireAt: nowS + 300 },
    )
    console.log(`rotate end ${activityId} → ${e.status} ${e.resp}`)
    // Record the successor's true birth: its /schedule can arrive much
    // later (the app may be dead at rotate time), and without this the
    // successor's ~8h clock would restart at publish time — pushing its
    // own rotation past the wall iOS already enforced.
    const stored = await writeIfAccountActive(
      d.uid,
      db.doc(laRotateDocPath(d.installationId, d.runId)),
      {
        uid: d.uid,
        predecessorId: activityId,
        bornAt: nowS,
        expiresAt: new Date((nowS + ACTIVITY_TTL_S) * 1000),
        // Lineage marker: the successor inherits the run, so its publish
        // may only adopt this birth timestamp for the SAME run — otherwise
        // a new run on the same device would inherit a stale clock.
        ...(typeof d.runId === 'string' ? { runId: d.runId } : {}),
      },
      { merge: true },
    )
    if (!stored) return 'unavailable'
    return 'rotated'
  }
  if (r.status === 410 || (r.status === 400 && r.resp.includes('BadDeviceToken'))) {
    return 'unavailable'
  }
  return 'retry'
}

// Deferred "is the plan really over?" check — fires END_CHECK_DELAY_S
// after a seams=0 publish; /send re-reads the doc and decides then.
async function scheduleEndCheck(activityId, checkAt) {
  const queue = process.env.TASKS_QUEUE
  const base = process.env.LA_BASE_URL
  const sa = process.env.TASKS_SA
  try {
    await tasksClient.createTask({
      parent: queue,
      task: {
        name: `${queue}/tasks/la-${activityId}-endcheck-${checkAt}`,
        scheduleTime: { seconds: checkAt },
        httpRequest: {
          httpMethod: 'POST',
          url: `${base}/send`,
          headers: { 'Content-Type': 'application/json' },
          oidcToken: { serviceAccountEmail: sa, audience: base },
          body: Buffer.from(
            JSON.stringify({ activityId, endCheck: checkAt }),
          ).toString('base64'),
        },
      },
    })
  } catch (e) {
    if (e.code !== 6) throw e
  }
}

// End-push one stored activity and retire its registration. A dead token or
// unparseable state is retirable immediately; transient APNs failures keep
// the doc ended-marked so a later explicit end/dedupe pass can retry the push.
async function endPushAndRetireLaDoc(id, snap, nowS, logPrefix = 'end push') {
  const d = snap.data()
  let wire = null
  try {
    wire = toWireState(d.state)
  } catch { /* unparseable stored state — skip the push */ }
  let retirable = true
  if (wire) {
    try {
      const r = await sendLaPush(
        d,
        {
          timestamp: nowS,
          event: 'end',
          'dismissal-date': nowS,
          'content-state': wire,
        },
        { collapseId: `la-${id}`, expireAt: nowS + 300 },
      )
      console.log(`${logPrefix} ${id} → ${r.status} ${r.resp}`)
      retirable =
        r.status === 200 ||
        r.status === 410 ||
        (r.status === 400 && r.resp.includes('BadDeviceToken'))
      if (!retirable) {
        console.warn(`${logPrefix} ${id} transiently failed (${r.status}) — marking doc ended for retry`)
      }
    } catch (e) {
      retirable = false
      console.warn(`${logPrefix} ${id} threw — marking doc ended for retry:`, e.message ?? e)
    }
  }
  if (retirable) {
    await snap.ref.delete()
  } else {
    await snap.ref.set({ ended: true }, { merge: true })
  }
  return retirable
}

// A newly registered generation supersedes earlier registrations for the
// same execution lineage on the same installation. End-push those
// predecessors rather than merely dropping their docs: without the push
// their cards can remain visible as zombies while the backend keeps no
// channel through which to clear them.
async function retireSupersededLineageDocs({
  uid,
  installationId,
  runId,
  keepActivityId,
  nowS,
}) {
  const q = await db.collection('laPush').where('uid', '==', uid).get()
  let retired = 0
  let retryPending = false
  for (const doc of q.docs) {
    if (doc.id === keepActivityId) continue
    const data = doc.data()
    if (!isSameDeviceRunLineage(data, installationId, runId)) continue
    const retirable = await endPushAndRetireLaDoc(
      doc.id,
      doc,
      nowS,
      'lineage end push',
    )
    retired++
    if (!retirable) retryPending = true
  }
  if (retired > 0) {
    console.log(
      `lineage dedupe keep=${keepActivityId} run=${runId} uid8=${uid.slice(0, 8)} retired=${retired} retryPending=${retryPending}`,
    )
  }
  return { retired, retryPending }
}

async function verifyTasksOidc(req) {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '')
  if (!m) return false
  try {
    const ticket = await oidc.verifyIdToken({
      idToken: m[1],
      audience: process.env.LA_BASE_URL,
    })
    return ticket.getPayload()?.email === process.env.TASKS_SA
  } catch {
    return false
  }
}

// ---------- routes ----------

async function handleSchedule(req, res) {
  const {
    idToken,
    activityId,
    token,
    env,
    state,
    ended,
    installationId,
    pushToStartToken,
    activityOnly,
  } = req.body ?? {}
  const activityIdValid =
    typeof activityId === 'string' && ID_RE.test(activityId)
  if (activityId != null && !activityIdValid) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  const { runId, error: runIdError } = extractRunId(req.body ?? {})
  if (runIdError) {
    console.log(`runId mismatch/invalid activity=${activityId ?? '-'}`)
    res.status(400).json({ error: 'bad_request' })
    return
  }
  if (ended) {
    // End targets a whole run (runId) or one activity (legacy activityId);
    // either suffices, but a bare "ended" with neither is meaningless.
    if (!runId && !activityIdValid) {
      res.status(400).json({ error: 'bad_request' })
      return
    }
  } else if (!activityIdValid) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  // Two credentials can authorize a publish: the signed-in user's Firebase
  // id token (the JS client), or the device's push-to-start token
  // (installationId + pushToStartToken matching the stored laStart doc —
  // a bearer secret only that device holds). The device path lets the
  // plugin publish a push-started successor's token when iOS launched
  // the app natively but the webview never ran (locked-phone wake).
  let uid
  let auth
  if (typeof idToken === 'string' && idToken.length > 0) {
    try {
      uid = (await admin.auth().verifyIdToken(idToken)).uid
      auth = 'firebase'
    } catch {
      res.status(401).json({ error: 'bad_token' })
      return
    }
  } else if (
    typeof installationId === 'string' &&
    ID_RE.test(installationId) &&
    typeof pushToStartToken === 'string' &&
    pushToStartToken.length > 0 &&
    pushToStartToken.length <= TOKEN_MAX_LEN
  ) {
    const startSnap = await db.doc(`laStart/${installationId}`).get()
    const startDoc = startSnap.exists ? startSnap.data() : null
    if (
      !startDoc ||
      startDoc.token !== pushToStartToken ||
      startDoc.env !== env
    ) {
      res.status(401).json({ error: 'bad_device_token' })
      return
    }
    uid = startDoc.uid
    auth = 'device'
  } else {
    res.status(401).json({ error: 'bad_token' })
    return
  }
  if (await isAccountDeleting(uid)) {
    // End requests converge as accepted no-ops: deletion itself end-pushes
    // and deletes every owned activity, so a device outbox holding an end
    // for this account can drop its entry instead of retrying a 410
    // forever. Publishes stay rejected — no new state may be written.
    if (ended) {
      res.json({ ok: true, endedAccepted: true, matched: 0 })
      return
    }
    res.status(410).json({ error: 'account_deleting' })
    return
  }
  if (ended) {
    const nowS = Math.floor(Date.now() / 1000)
    // The legacy activityId target is resolved first: if that doc carries
    // a runId the end upgrades to a run end even when the client only knew
    // the activity — the user means "stop this run", and a push-started
    // rotation successor of the same run must die with it.
    let legacySnap = null
    if (activityIdValid) {
      const s = await db.doc(`laPush/${activityId}`).get()
      if (s.exists && s.data().uid === uid) legacySnap = s
    }
    // Cleanup-only end requests must never write the terminal run marker,
    // even if a caller accidentally supplies both fields.
    let effectiveRunId = activityOnly === true ? null : (runId ?? null)
    if (!effectiveRunId && legacySnap && activityOnly !== true) {
      const dr = legacySnap.data().runId
      if (typeof dr === 'string' && ID_RE.test(dr)) effectiveRunId = dr
    }

    // Terminal marker BEFORE anything else — once written, the end is
    // durable: publishes of this run are suppressed and every queued
    // seam/rotate/endcheck task no-ops, even if the pushes below all fail.
    if (effectiveRunId) {
      const stored = await writeIfAccountActive(
        uid,
        endedRunRef(uid, effectiveRunId),
        {
          uid,
          runId: effectiveRunId,
          endedAt: admin.firestore.FieldValue.serverTimestamp(),
          auth,
          expiresAt: new Date(Date.now() + ENDED_RUN_TTL_S * 1000),
        },
        { merge: true },
      )
      if (!stored) {
        res.status(410).json({ error: 'account_deleting' })
        return
      }
    }

    // Gather every doc of the run: the uid-scoped collection query keeps
    // this bounded (a composite uid+runId index can't be assumed, so the
    // runId filter is applied in memory — per-user doc counts are tiny).
    // Docs of a newer/different runId are never touched; a runId-less doc
    // is only ended when it exactly matches the supplied legacy activityId.
    const toEnd = new Map()
    let endPushRetryPending = false
    if (effectiveRunId) {
      const q = await db
        .collection('laPush')
        .where('uid', '==', uid)
        .get()
      for (const doc of q.docs) {
        if (doc.data().runId === effectiveRunId) toEnd.set(doc.id, doc)
      }
    }
    if (legacySnap && !toEnd.has(legacySnap.id)) {
      const dr = legacySnap.data().runId
      if (!effectiveRunId || !dr || dr === effectiveRunId) {
        toEnd.set(legacySnap.id, legacySnap)
      }
    }

    let matched = 0
    for (const [id, snap] of toEnd) {
      // End-push clears the card immediately — ended activities' frames
      // otherwise linger on surfaces as zombies. Best-effort: the terminal
      // marker has already ended the run durably, so APNs failures only
      // control whether this exact dismissal needs another attempt.
      const retirable = await endPushAndRetireLaDoc(id, snap, nowS)
      if (!retirable) endPushRetryPending = true
      matched++
    }
    console.log(
      `end request activity=${activityId ?? '-'} run=${effectiveRunId ?? '-'} auth=${auth} uid=${uid} matched=${matched}`,
    )
    // endedAccepted distinguishes a completed end from one the client
    // outbox should retry. A run end with matched=0 is accepted: docs may
    // not exist yet, and their publishes will be suppressed. If the marker
    // is durable but a zombie-dismissal push transiently failed, report
    // false so the outbox retries the exact end and clears that doc.
    // activityOnly ends have no terminal marker — accepting one that
    // matched nothing would drop the client's retry while a racing first
    // publish can still recreate the predecessor's doc, so they are only
    // accepted when an exact target doc was actually retired.
    res.json({
      ok: true,
      endedAccepted:
        (effectiveRunId != null || matched > 0) && !endPushRetryPending,
      matched,
    })
    return
  }

  const ref = db.doc(`laPush/${activityId}`)

  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > TOKEN_MAX_LEN ||
    typeof state !== 'string' ||
    (env !== 'sandbox' && env !== 'production') ||
    state.length > 100_000
  ) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  const existing = await ref.get()
  if (existing.exists && existing.data().uid !== uid) {
    res.status(403).json({ error: 'forbidden' })
    return
  }
  // A terminally-ended run must never render again — suppress the publish
  // entirely (no doc, no tasks, no push) with a success-shaped response.
  // An error here would just make the client retry a publish that can
  // never legitimately succeed. Legacy runId-less publishes skip this.
  if (runId) {
    const endedMarker = await endedRunRef(uid, runId).get()
    if (endedMarker.exists) {
      console.log(`publish suppressed ${activityId} run=${runId} uid=${uid} — run terminally ended`)
      res.json({ ok: true, endedRun: true })
      return
    }
  }
  // Auxiliary ids are validated before touching doc paths — a malformed
  // installationId degrades rotation rather than failing the publish.
  const cleanInstallationId =
    typeof installationId === 'string' && ID_RE.test(installationId)
      ? installationId
      : null
  const cleanPushToStartToken =
    typeof pushToStartToken === 'string' &&
    pushToStartToken.length <= TOKEN_MAX_LEN
      ? pushToStartToken
      : null
  // The push-to-start token is per-(device, attributes-type) — it outlives
  // any one activity, so it lives in its own doc keyed by installation id
  // (laPush docs self-delete at terminal pushes). TTL keeps vanished-device
  // tokens from accumulating — refreshed on every publish.
  if (cleanInstallationId && cleanPushToStartToken) {
    const claim = await upsertInstallationTokenUnlessDeleting(
      db,
      `laStart/${cleanInstallationId}`,
      deletionTombstoneRef(uid),
      {
        uid,
        token: cleanPushToStartToken,
        env,
        expiresAt: new Date(Date.now() + LA_START_TTL_S * 1000),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    )
    if (claim !== 'stored') {
      if (claim === 'account_deleting') {
        res.status(410).json({ error: 'account_deleting' })
      } else {
        res.status(403).json({ error: 'forbidden' })
      }
      return
    }
  }
  let seams
  try {
    seams = seamTimes(state)
  } catch {
    res.status(400).json({ error: 'bad_state' })
    return
  }
  // A boundary-free publish for a doc that no longer exists is usually a
  // lagging republish after the terminal seam already end-pushed and
  // deleted it — but it can also be the legitimate first registration of a
  // late-started or already-overdue run. Either way the doc must persist:
  // dropping it meant a later explicit run end found nothing to end-push,
  // so the completed card could linger as a zombie with no channel to
  // clear it. What recreation must not do is fire an immediate update push
  // (that would resurrect the completed card early) — the deferred
  // end-check below makes the real decision one delay later.
  const firstRegistration = !existing.exists
  const boundaryFreeRecreation = firstRegistration && seams.length === 0
  let bornAtS = Math.floor(Date.now() / 1000)
  if (existing.exists) {
    bornAtS = existing.data().bornAt ?? bornAtS
  } else if (cleanInstallationId) {
    // A successor the server push-started at rotate time publishes later —
    // possibly hours later when the app was dead. The rotation's handoff
    // doc carries its true birth so the ~8h clock doesn't restart at
    // publish time and push the next rotation past the wall.
    const scopedPath = laRotateDocPath(cleanInstallationId, runId)
    const legacyPath = laRotateDocPath(cleanInstallationId, undefined)
    // Pre-multi-run servers wrote every handoff under the bare installation
    // key; check it too so a rotate that happened across this deploy still
    // finds its successor's birth. Both paths are the same doc for legacy
    // run-less publishes, hence the path guard.
    let chainPath = scopedPath
    let chain = await db.doc(chainPath).get()
    if (!chain.exists && scopedPath !== legacyPath) {
      chainPath = legacyPath
      chain = await db.doc(chainPath).get()
    }
    const c = chain.exists ? chain.data() : null
    if (
      c &&
      c.uid === uid &&
      c.predecessorId !== activityId &&
      typeof c.bornAt === 'number' &&
      c.bornAt <= bornAtS &&
      bornAtS - c.bornAt < ACTIVITY_TTL_S
    ) {
      // Lineage-exact adoption: the handoff is only this run's birth time
      // when both sides name the same run (or both predate runIds). A mixed
      // match — one side legacy, the other run-scoped — must not adopt:
      // a new run inheriting a predecessor chain's partially-spent clock
      // would rotate needlessly, and every extra generation is a card that
      // can strand as a zombie. Either way the handoff is consumed so it
      // cannot affect a later publish.
      const lineageMatches = (c.runId ?? null) === (runId ?? null)
      if (lineageMatches) bornAtS = c.bornAt
      await db.doc(chainPath).delete()
    }
  }
  const nowSec = Math.floor(Date.now() / 1000)
  const endCheckAt =
    seams.length === 0 ? nowSec + END_CHECK_DELAY_S : null
  const docData = {
    uid,
    token,
    env,
    state,
    seams,
    ended: false,
    bornAt: bornAtS,
    endCheckAt,
    ...(runId ? { runId } : {}),
    ...(cleanInstallationId ? { installationId: cleanInstallationId } : {}),
    // Firestore TTL sweeps docs once expiresAt passes — the catch-all for
    // orphans whose tasks never got created (normal docs self-delete at
    // their terminal push). The doc must outlive both its last seam push
    // (plus the card's dismissal window) and any scheduled end-check —
    // a seams=0 publish left this at epoch-0, so the sweep could reap it
    // before its own deferred check ran.
    expiresAt: new Date(
      Math.max(
        (seams[seams.length - 1] ?? 0) + DISMISS_AFTER_S,
        nowSec + 2 * END_CHECK_DELAY_S,
      ) * 1000,
    ),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }
  // Serialize publish writes with deletion tombstones and terminal-run
  // markers so neither a concurrent delete nor a run end can be undone.
  const written = await db.runTransaction(async (transaction) => {
    const tombstone = await transaction.get(deletionTombstoneRef(uid))
    if (tombstone.exists) return 'deleting'
    if (runId) {
      const marker = await transaction.get(endedRunRef(uid, runId))
      if (marker.exists) return 'ended'
    }
    transaction.set(ref, docData, { merge: true })
    return 'written'
  })
  if (written !== 'written') {
    if (written === 'deleting') {
      res.status(410).json({ error: 'account_deleting' })
    } else {
      console.log(`publish suppressed ${activityId} run=${runId} uid=${uid} — ended mid-publish`)
      res.json({ ok: true, endedRun: true })
    }
    return
  }
  const created = await scheduleSeamTasks(activityId, seams)
  // The activity dies ~8h after birth. Rotation is always the standalone
  // time-driven task at the wall — never a seam push — so the number of
  // successor generations is exactly the number of walls the run crosses.
  if (shouldArmRotateTask(bornAtS, seams, nowSec)) {
    await scheduleRotateTask(activityId, bornAtS, rotationDeadline(bornAtS))
  }
  // Only a first publish introduces a generation. Refreshes of an existing
  // doc must not win the lineage race merely because a stale activity kept
  // republishing its token.
  if (firstRegistration && runId && cleanInstallationId) {
    try {
      await retireSupersededLineageDocs({
        uid,
        installationId: cleanInstallationId,
        runId,
        keepActivityId: activityId,
        nowS: nowSec,
      })
    } catch (e) {
      console.warn(`lineage dedupe ${activityId} run=${runId} failed:`, e.message ?? e)
    }
  }
  // Log only a uid prefix: enough to correlate one user's lines when
  // debugging, without turning log excerpts into complete account keys
  // when they get pasted into issues or threads. Correlation by uid for
  // an active run is always possible via the laPush doc, which stores it.
  console.log(
    `schedule ${activityId} uid8=${uid.slice(0, 8)} auth=${auth} env=${env} seams=${seams.length} created=${created} bornAt=${bornAtS}`,
  )

  // State changes (block marked done, plan edited, delays) must render
  // now — seam tasks only cover time-driven boundaries. Publishes always
  // send `update`, never `end`: seams=0 can be transient (mid-edit gap,
  // all-done-then-undone, plan started after its times) and an ended
  // activity can't be revived — it would freeze on its last frame.
  const stateChanged =
    !existing.exists ||
    canonicalState(existing.data().state) !== canonicalState(state)
  // Boundary-free recreation never pushes immediately — see above. The
  // registration is stored and the end-check is armed either way, so a
  // genuinely finished plan still gets ended + dismissed on schedule and
  // an explicit end finds the doc it needs.
  if (stateChanged && !boundaryFreeRecreation) {
    // The end may have landed while this publish was in flight (after the
    // transactional write but before now). Rendering an update over the
    // end push would resurrect the card — recheck, retire the just-written
    // doc, and report suppression. Tasks already queued above no-op on the
    // marker when they fire.
    if (runId) {
      const endedMarker = await endedRunRef(uid, runId).get()
      if (endedMarker.exists) {
        console.log(`publish ${activityId} run=${runId} ended in flight — retiring doc, no push`)
        await ref.delete().catch(() => {})
        res.json({ ok: true, endedRun: true })
        return
      }
    }
    const wire = toWireState(state)
    wire.startedAt = Date.now() / 1000 - REF_EPOCH_S
    const nowS = Math.floor(Date.now() / 1000)
    const staleAt = (seams[0] ?? nowS) + STALE_GRACE_S
    const r = await sendLaPush(
      { token, env },
      {
        timestamp: nowS,
        event: 'update',
        'stale-date': staleAt,
        'content-state': wire,
      },
      { collapseId: `la-${activityId}`, expireAt: staleAt },
    )
    console.log(`immediate push ${activityId} → ${r.status} ${r.resp}`)
    if (r.status === 410 || (r.status === 400 && r.resp.includes('BadDeviceToken'))) {
      await ref.delete()
      res.json({ ok: true, seams: 0, created: 0, deadToken: true })
      return
    }
  }

  // A publish with no future seams might be plan completion — or a
  // transient mid-edit state. Defer the end decision to a check task:
  // at fire time it re-reads the doc, so a plan that gained blocks back
  // is left alone while a genuinely finished one gets ended + dismissed.
  if (endCheckAt != null) await scheduleEndCheck(activityId, endCheckAt)
  res.json({ ok: true, seams: seams.length, created })
}

async function handleSend(req, res) {
  if (!(await verifyTasksOidc(req))) {
    res.status(403).json({ error: 'forbidden' })
    return
  }
  const { activityId, seam, endCheck, rotateFor } = req.body ?? {}
  if (typeof activityId !== 'string' || !ID_RE.test(activityId)) {
    res.status(204).send('')
    return
  }
  const ref = db.doc(`laPush/${activityId}`)
  const snap = await ref.get()
  if (!snap.exists) {
    res.status(204).send('')
    return
  }
  const d = snap.data()
  if (typeof d.uid === 'string' && (await isAccountDeleting(d.uid))) {
    res.status(204).send('')
    return
  }

  // Checked fresh for EVERY task type — seam, endcheck, rotate: tasks are
  // enqueued long before they fire, so an end that landed in between must
  // stop anything here from rendering or push-starting a successor. The
  // d.ended mark covers docs retired after a transiently-failed end push;
  // the terminal marker covers the whole run regardless of doc state.
  let runEnded = false
  if (typeof d.runId === 'string' && typeof d.uid === 'string') {
    const marker = await endedRunRef(d.uid, d.runId).get()
    runEnded = marker.exists
  }
  if (d.ended || runEnded) {
    console.log(
      `send ${activityId} no-op — ${d.ended ? 'doc ended-marked' : ''}${d.ended && runEnded ? ' + ' : ''}${runEnded ? `run ${d.runId} terminally ended` : ''}`,
    )
    res.status(204).send('')
    return
  }

  // Standalone rotation: fired at bornAt + ~7.75h when no block seam could
  // carry the handoff. bornAt must match — a task for a replaced doc no-ops.
  if (rotateFor != null) {
    if (d.ended || d.bornAt !== rotateFor) {
      res.status(204).send('')
      return
    }
    let wire = null
    try {
      wire = toWireState(d.state)
    } catch { /* leave wire null — can't render a successor, still no-op */ }
    if (wire) {
      wire.startedAt = Date.now() / 1000 - REF_EPOCH_S
      const nowS = Math.floor(Date.now() / 1000)
      const nextSeam = Array.isArray(d.seams)
        ? d.seams.find((s) => s > nowS)
        : undefined
      const outcome = await tryRotate(
        activityId,
        d,
        wire,
        nowS,
        nextSeam != null ? nextSeam + STALE_GRACE_S : null,
      )
      if (outcome === 'rotated') await ref.delete()
      else if (outcome === 'retry') {
        res.status(502).send('rotate_failed')
        return
      }
      // 'unavailable' — leave the doc; dying-token seams self-clean on 410.
    }
    res.status(204).send('')
    return
  }

  // Deferred completion check from a seams=0 publish: end only if the
  // plan STILL has no future boundaries — blocks re-added in between
  // mean the publish was a transient state, not completion.
  if (endCheck) {
    if (
      Object.hasOwn(d, 'endCheckAt') &&
      d.endCheckAt !== endCheck
    ) {
      res.status(204).send('')
      return
    }
    const stillDone =
      !d.ended && Array.isArray(d.seams) && !d.seams.some((s) => s > Date.now() / 1000)
    if (stillDone) {
      let wire = null
      try {
        wire = toWireState(d.state)
      } catch { /* leave wire null — skip push, still clean up */ }
      if (wire) {
        wire.startedAt = Date.now() / 1000 - REF_EPOCH_S
        const nowS = Math.floor(Date.now() / 1000)
        const r = await sendLaPush(
          d,
          {
            timestamp: nowS,
            event: 'end',
            'dismissal-date': nowS + DISMISS_AFTER_S,
            'content-state': wire,
          },
          { collapseId: `la-${activityId}`, expireAt: nowS + DISMISS_AFTER_S },
        )
        console.log(`endcheck push ${activityId} → ${r.status} ${r.resp}`)
      }
      await ref.delete()
    }
    res.status(204).send('')
    return
  }

  // Stale task (seam edited away or run ended) → no-op.
  if (d.ended || !Array.isArray(d.seams) || !d.seams.includes(seam)) {
    res.status(204).send('')
    return
  }
  let wire
  try {
    wire = toWireState(d.state)
  } catch {
    res.status(204).send('')
    return
  }
  // Stamp send-time: every push's content-state is unique, and the LA's
  // header timestamp proves the render landed.
  wire.startedAt = Date.now() / 1000 - REF_EPOCH_S
  const nowS = Math.floor(Date.now() / 1000)
  // The final seam is plan completion: an end-push renders the completed
  // state and schedules its own dismissal 10min later — works app-dead.
  const isLast = d.seams[d.seams.length - 1] === seam
  // stale-date marks the card out-of-date if the next expected render
  // never lands (missed push, dead token, suspended app) — Apple's
  // designed answer for exactly this failure mode.
  // Rotation is never seam-driven: the standalone rotate task fires at the
  // wall (see /schedule). Seam pushes here just render the block change.
  const nextSeam = d.seams.find((s) => s > seam)
  const r = await sendLaPush(
    d,
    isLast
      ? {
          timestamp: nowS,
          event: 'end',
          'dismissal-date': seam + DISMISS_AFTER_S,
          'content-state': wire,
        }
      : {
          timestamp: nowS,
          event: 'update',
          'stale-date': (nextSeam ?? seam) + STALE_GRACE_S,
          'content-state': wire,
        },
    {
      collapseId: `la-${activityId}`,
      expireAt: isLast ? seam + DISMISS_AFTER_S : (nextSeam ?? seam) + STALE_GRACE_S,
    },
  )
  console.log(`seam push ${activityId}@${seam} → ${r.status} ${r.resp}`)
  if (r.status === 200) {
    if (isLast) await ref.delete() // terminal push delivered; nothing left to schedule
    res.status(200).send('')
    return
  }
  // Permanently dead token → retire the doc; don't let tasks retry it.
  if (r.status === 410 || (r.status === 400 && r.resp.includes('BadDeviceToken'))) {
    await ref.delete()
    res.status(200).send('')
    return
  }
  res.status(502).send(r.resp || 'apns_error') // 5xx → Cloud Tasks retries
}

async function sendAccountDeletionEndPush(activity) {
  if (
    typeof activity.token !== 'string' ||
    !activity.token ||
    (activity.env !== 'sandbox' && activity.env !== 'production')
  ) {
    return false
  }
  let wire
  try {
    wire = toWireState(activity.state)
  } catch {
    return false
  }
  const nowS = Math.floor(Date.now() / 1000)
  wire.startedAt = nowS - REF_EPOCH_S
  const response = await sendLaPush(
    activity,
    {
      timestamp: nowS,
      event: 'end',
      'dismissal-date': nowS,
      'content-state': wire,
    },
    { expireAt: nowS + 300 },
  )
  return (
    response.status === 200 ||
    response.status === 410 ||
    (response.status === 400 && response.resp.includes('BadDeviceToken'))
  )
}

const storageBucket = admin.storage().bucket(
  process.env.FIREBASE_STORAGE_BUCKET ||
    `${process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT || 'unconfigured'}.firebasestorage.app`,
)

const deleteAccountData = createAccountDeletionService({
  db,
  auth: admin.auth(),
  bucket: storageBucket,
  tasksClient,
  queue: process.env.TASKS_QUEUE,
  sendEndPush: sendAccountDeletionEndPush,
  deleteLinearTickets: deleteLinearTicketsForUid,
  deleteFieldValue: admin.firestore.FieldValue.delete(),
})

const handleProblemReport = createProblemReportHandler({
  admin,
  db,
  bucket: storageBucket,
})

async function checkAccountDeletionReadiness(uid) {
  const blockers = []
  const projectId = process.env.FIREBASE_PROJECT_ID || ''
  const bucketName = process.env.FIREBASE_STORAGE_BUCKET
  const queue = process.env.TASKS_QUEUE

  if (!projectId) blockers.push('project_not_configured')
  if (!bucketName) blockers.push('storage_bucket_not_configured')
  if (!queue) blockers.push('tasks_queue_not_configured')
  if (!process.env.LA_BASE_URL?.startsWith('https://')) {
    blockers.push('endpoint_not_configured')
  } else if (projectId) {
    try {
      const endpoint = new URL(process.env.LA_BASE_URL)
      const belongsToProject = endpoint.hostname.endsWith(
        `-${projectId}.cloudfunctions.net`,
      )
      const isLaFunction = endpoint.pathname.replace(/\/+$/, '').endsWith('/la')
      if (!belongsToProject || !isLaFunction) {
        blockers.push('endpoint_wrong_project')
      }
    } catch {
      blockers.push('endpoint_not_configured')
    }
  }
  if (!process.env.TASKS_SA) blockers.push('tasks_service_account_not_configured')
  if (projectId && queue && !queue.startsWith(`projects/${projectId}/`)) {
    blockers.push('tasks_queue_wrong_project')
  }
  if (
    projectId &&
    bucketName &&
    bucketName !== `${projectId}.firebasestorage.app` &&
    bucketName !== `${projectId}.appspot.com`
  ) {
    blockers.push('storage_bucket_wrong_project')
  }
  if (
    !process.env.APNS_KEY_B64 ||
    !process.env.APNS_KEY_ID ||
    !process.env.APNS_TEAM_ID ||
    !process.env.APNS_BUNDLE
  ) {
    blockers.push('apns_not_configured')
  } else {
    try {
      getApnsKey()
    } catch {
      blockers.push('apns_key_unavailable')
    }
  }

  try {
    await admin.auth().getUser(uid)
  } catch {
    blockers.push('auth_account_unavailable')
  }
  try {
    await db.doc(`_accountDeletionHealth/${projectId}`).get()
  } catch {
    blockers.push('firestore_unavailable')
  }
  if (bucketName) {
    try {
      const [exists] = await admin.storage().bucket(bucketName).exists()
      if (!exists) blockers.push('storage_bucket_unavailable')
    } catch {
      blockers.push('storage_bucket_unavailable')
    }
  }
  if (queue) {
    try {
      await tasksClient.getQueue({ name: queue })
    } catch {
      blockers.push('tasks_queue_unavailable')
    }
  }

  return { ready: blockers.length === 0, blockers }
}

const { handlePreflight, handleDelete } = createAccountDeletionHandlers({
  admin,
  db,
  deleteAccount: deleteAccountData,
  checkReadiness: checkAccountDeletionReadiness,
  enabled: () => process.env.ACCOUNT_DELETION_ENABLED === 'true',
})

http('la', async (req, res) => {
  applyCors(req, res)
  if (req.method === 'OPTIONS') {
    res.status(204).send('')
    return
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method_not_allowed' })
    return
  }
  const path = (req.path || '/').replace(/\/+$/, '') || '/'
  try {
    if (path.endsWith('/schedule')) {
      await handleSchedule(req, res)
    } else if (path.endsWith('/send')) {
      await handleSend(req, res)
    } else if (path.endsWith('/delete-account/preflight')) {
      await handlePreflight(req, res)
    } else if (path.endsWith('/delete-account')) {
      await handleDelete(req, res)
    } else if (path.endsWith('/problem-report')) {
      await handleProblemReport(req, res)
    } else {
      res.status(404).json({ error: 'not_found' })
    }
  } catch (err) {
    console.error('la function error:', err)
    res.status(500).json({ error: 'internal_error' })
  }
})
