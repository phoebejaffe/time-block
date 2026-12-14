#!/usr/bin/env node
// Per-workspace dev-server port registry. Setup reserves a port for each
// worktree so parallel workspaces never collide (vite runs strictPort).
// State: ~/.paradev/time-block-ports.json — { "<worktree path>": <port> }
//
// Usage: port.js reserve <path> | release <path> | get <path> | free

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')

const FILE = path.join(os.homedir(), '.paradev', 'time-block-ports.json')
const LOCK = `${FILE}.lock`
const BASE_PORT = 3410
const NUM_PORTS = 20 // 3410–3429

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function acquireLock() {
  for (let i = 0; i < 300; i++) {
    try {
      fs.mkdirSync(LOCK)
      return
    } catch {
      // After ~10s assume the holder died and break the stale lock once.
      if (i === 200) {
        try {
          fs.rmdirSync(LOCK)
        } catch {}
      }
      sleepSync(50)
    }
  }
  throw new Error(`timed out waiting for ${LOCK}`)
}

function releaseLock() {
  try {
    fs.rmdirSync(LOCK)
  } catch {}
}

function readRegistry() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch {
    return {}
  }
}

function writeRegistry(reg) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, `${JSON.stringify(reg, null, 2)}\n`)
}

// Vite binds `localhost`, which can mean 127.0.0.1 and/or ::1 — a port is
// free only if both specific addresses bind (SO_REUSEADDR lets a wildcard
// bind overlap a specific one, so probing `::` alone misses real conflicts).
function isFree(port) {
  const tryBind = (host) =>
    new Promise((resolve) => {
      const srv = net.createServer()
      srv.unref()
      srv.once('error', () => resolve(false))
      srv.once('listening', () => srv.close(() => resolve(true)))
      srv.listen(port, host)
    })
  return Promise.all([tryBind('127.0.0.1'), tryBind('::1')]).then(([v4, v6]) => v4 && v6)
}

async function firstFree(reg) {
  const taken = new Set(Object.values(reg))
  for (let p = BASE_PORT; p < BASE_PORT + NUM_PORTS; p++) {
    if (!taken.has(p) && (await isFree(p))) return p
  }
  throw new Error(`no free port in ${BASE_PORT}–${BASE_PORT + NUM_PORTS - 1}`)
}

async function main() {
  const [cmd, key] = process.argv.slice(2)
  const locked = cmd === 'reserve' || cmd === 'release'
  if (locked) acquireLock()
  try {
    const reg = readRegistry()
    switch (cmd) {
      case 'reserve': {
        if (reg[key]) {
          console.log(reg[key])
          return
        }
        // Prune worktrees that were deleted without teardown.
        for (const k of Object.keys(reg)) {
          if (!fs.existsSync(k)) delete reg[k]
        }
        const port = await firstFree(reg)
        reg[key] = port
        writeRegistry(reg)
        console.log(port)
        return
      }
      case 'release': {
        if (key in reg) {
          delete reg[key]
          writeRegistry(reg)
        }
        return
      }
      case 'get': {
        if (reg[key]) console.log(reg[key])
        return
      }
      case 'free': {
        console.log(await firstFree(reg))
        return
      }
      default:
        throw new Error(`usage: port.js reserve|release|get <path> | free`)
    }
  } finally {
    if (locked) releaseLock()
  }
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
