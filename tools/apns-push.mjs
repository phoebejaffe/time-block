#!/usr/bin/env node
// One-shot or scheduled APNs priority-10 Live Activity update push.
//
// Prerequisites:
//   1. An APNs Auth Key (.p8) from developer.apple.com → Keys, plus its
//      Key ID and your Team ID. The key's environment scope must cover the
//      endpoint used ("Sandbox & Production" covers both) — scope is fixed
//      at creation; a wrong-scope key yields BadEnvironmentKeyInToken.
//   2. The activity's push token + content-state blob, from the Xcode
//      console: `[TimeBlock:ext] ... LA <id> push token <hex>` and
//      `LA <id> apns state <json>` (drained from the diag file).
//
// Usage:
//   node tools/apns-push.mjs --key AuthKey_KID.p8 --keyId KID --teamId TID \
//     --token <hex> --state '<json>' [--schedule] [--prod]
//
// --state may also be @path/to/file.json. The tool stamps
// content-state.startedAt to send-time so the LA header visibly proves
// the render (default-strategy Date = seconds since 2001-01-01).
//
// --schedule fires one update at every future block boundary in the blob
// (each startAt/endAt) — APNs transit latency lands the render just past
// the seam, which is exactly when the view's Date()-derived block picks
// up. Keep it running for the whole run. Note the blob is a snapshot: if
// the plan is edited mid-run, restart with the newest `apns state` line.

import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http2 from 'node:http2'

const REF_EPOCH_S = 978307200 // 2001-01-01 00:00:00 UTC in unix seconds

function arg(name, required = true) {
  const i = process.argv.indexOf(`--${name}`)
  const v = i >= 0 ? process.argv[i + 1] : undefined
  if (required && !v) {
    console.error(`missing --${name}`)
    process.exit(1)
  }
  return v
}

const key = createPrivateKey(readFileSync(arg('key')))
const keyId = arg('keyId')
const teamId = arg('teamId')
const token = arg('token')
let stateJson = arg('state')
if (stateJson.startsWith('@')) stateJson = readFileSync(stateJson.slice(1), 'utf8')
const state = JSON.parse(stateJson)
const bundleId = arg('bundle', false) ?? 'day.timeblock.app'
const prod = process.argv.includes('--prod')
const schedule = process.argv.includes('--schedule')

// ES256 JWT (APNs token auth, valid ~1h) — re-signed per send.
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function makeJwt() {
  const unsigned = `${b64u({ alg: 'ES256', kid: keyId })}.${b64u({ iss: teamId, iat: Math.floor(Date.now() / 1000) })}`
  const sig = sign('sha256', Buffer.from(unsigned), {
    key,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
  return `${unsigned}.${sig}`
}

function sendPush() {
  return new Promise((resolve, reject) => {
    // Stamp send-time so a successful render is visible in the LA header.
    state.startedAt = Date.now() / 1000 - REF_EPOCH_S
    const body = JSON.stringify({
      aps: {
        timestamp: Math.floor(Date.now() / 1000),
        event: 'update',
        'content-state': state,
      },
    })
    const host = prod ? 'api.push.apple.com' : 'api.sandbox.push.apple.com'
    const client = http2.connect(`https://${host}`)
    client.on('error', reject)
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      authorization: `bearer ${makeJwt()}`,
      'apns-topic': `${bundleId}.push-type.liveactivity`,
      'apns-push-type': 'liveactivity',
      'apns-priority': '10',
      'content-type': 'application/json',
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
    req.end(body)
  })
}

async function main() {
  if (!schedule) {
    const { status, resp } = await sendPush()
    console.log(`APNs → ${status}${resp ? ' ' + resp : ''}`)
    return
  }
  const nowS = Date.now() / 1000
  const seams = (state.group?.blocks ?? [])
    .flatMap((b) => [b.startAt, b.endAt])
    .filter((t) => typeof t === 'number')
    .map((t) => Math.round(t + REF_EPOCH_S))
    .filter((s) => s > nowS - 5)
    .sort((a, b) => a - b)
    .filter((s, i, arr) => i === 0 || s - arr[i - 1] >= 3)
  if (!seams.length) {
    console.log('no future block boundaries in state')
    return
  }
  console.log(`scheduling ${seams.length} seam pushes:`)
  for (const s of seams) {
    console.log(`  ${new Date(s * 1000).toLocaleString()}`)
  }
  await Promise.all(
    seams.map(
      (s) =>
        new Promise((resolve) => {
          const delay = Math.max(0, s * 1000 - Date.now())
          setTimeout(() => {
            sendPush()
              .then(({ status, resp }) => {
                console.log(
                  `${new Date().toLocaleTimeString()} APNs → ${status}${resp ? ' ' + resp : ''}`,
                )
              })
              .catch((e) => console.error(`${new Date().toLocaleTimeString()} send failed:`, e))
              .finally(resolve)
          }, delay)
        }),
    ),
  )
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
