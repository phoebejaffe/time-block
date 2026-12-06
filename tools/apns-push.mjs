#!/usr/bin/env node
// One-shot APNs priority-10 Live Activity update push.
//
// Prerequisites:
//   1. An APNs Auth Key (.p8) from developer.apple.com → Keys, plus its
//      Key ID and your Team ID.
//   2. The activity's push token + content-state blob, from the Xcode
//      console: `[TimeBlock:ext] ... LA <id> push token <hex>` and
//      `LA <id> apns state <json>` (drained from the diag file).
//
// Usage:
//   node tools/apns-push.mjs --key AuthKey_KID.p8 --keyId KID --teamId TID \
//     --token <hex> --state '<json>' [--prod]
//
// --state may also be @path/to/file.json. The tool stamps
// content-state.startedAt to send-time so the LA header visibly proves
// the render (default-strategy Date = seconds since 2001-01-01).

import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http2 from 'node:http2'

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

// ES256 JWT (APNs token auth, valid ~1h).
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const unsigned = `${b64u({ alg: 'ES256', kid: keyId })}.${b64u({ iss: teamId, iat: Math.floor(Date.now() / 1000) })}`
const sig = sign('sha256', Buffer.from(unsigned), {
  key,
  dsaEncoding: 'ieee-p1363',
}).toString('base64url')
const jwt = `${unsigned}.${sig}`

// Stamp send-time so a successful render is visible in the LA header.
state.startedAt = Date.now() / 1000 - 978307200
const body = JSON.stringify({
  aps: {
    timestamp: Math.floor(Date.now() / 1000),
    event: 'update',
    'content-state': state,
  },
})

const host = prod ? 'api.push.apple.com' : 'api.sandbox.push.apple.com'
const client = http2.connect(`https://${host}`)
client.on('error', (e) => {
  console.error('connection error:', e)
  process.exit(1)
})
const req = client.request({
  ':method': 'POST',
  ':path': `/3/device/${token}`,
  authorization: `bearer ${jwt}`,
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
  console.log(`APNs → ${status}${resp ? ' ' + resp : ''}`)
  client.close()
})
req.end(body)
