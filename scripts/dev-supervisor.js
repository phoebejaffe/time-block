#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const childScript = path.join(root, 'scripts', 'dev-server.js')
const slotCount = 7
const defaultSlotStart = 3412
const userPortConfigPath = path.join(os.homedir(), '.config', 'time-block', 'worktree-dev.json')
const reconcileIntervalMs = 1_000
const startupTimeoutMs = 30_000
const dependencyHealthTimeoutMs = 1_500
const dependencyUnhealthyRestartMs = 15_000

function parsePortBase(value) {
  if (value === undefined || value === null || value === '') return undefined
  const portBase = Number(value)
  if (!Number.isInteger(portBase) || portBase < 1024 || portBase + slotCount - 1 > 65535) return undefined
  return portBase
}

function readUserPortConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(userPortConfigPath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const fileConfig = readUserPortConfig()
const slotStart =
  parsePortBase(process.env.TIMEBLOCK_WORKTREE_PORT_BASE) ??
  parsePortBase(fileConfig.portBase) ??
  defaultSlotStart
const slotPorts = Array.from({ length: slotCount }, (_, index) => slotStart + index)
const mainPort = slotStart - 1

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`)
}

function git(gitArgs, cwd = root) {
  return execFileSync('git', gitArgs, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function commonGitDir() {
  return path.resolve(root, git(['rev-parse', '--git-common-dir']))
}

function registryPath() {
  return path.join(commonGitDir(), 'worktree-dev-ports.json')
}

function readRegistry(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && parsed.slots && typeof parsed.slots === 'object') {
      return parsed.slots
    }
  } catch {}
  return {}
}

function currentBranch(worktreePath) {
  try {
    return git(['branch', '--show-current'], worktreePath) || path.basename(worktreePath)
  } catch {
    return path.basename(worktreePath)
  }
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function leaseTime(lease) {
  const time = Date.parse(lease?.updatedAt ?? '')
  return Number.isFinite(time) ? time : 0
}

function isTcpOpen(port) {
  return new Promise((resolve) => {
    let finished = false
    const done = (value) => {
      if (finished) return
      finished = true
      socket.destroy()
      resolve(value)
    }
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(700)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), dependencyHealthTimeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: 'manual' })
  } catch {
    return undefined
  } finally {
    clearTimeout(timeout)
  }
}

function optimizedDependencyUrls(source) {
  const urls = new Set()
  for (const match of source.matchAll(/["'](\/node_modules\/\.vite\/deps\/[^"']+)["']/g)) {
    urls.add(match[1])
  }
  return [...urls]
}

async function optimizedDependenciesHealthy(port) {
  const mainResponse = await fetchWithTimeout(`http://127.0.0.1:${port}/src/main.tsx`)
  if (!mainResponse || mainResponse.status !== 200) return false
  const dependencyUrls = optimizedDependencyUrls(await mainResponse.text())
  if (dependencyUrls.length === 0) return false
  const responses = await Promise.all(
    dependencyUrls.map((dependencyUrl) =>
      fetchWithTimeout(`http://127.0.0.1:${port}${dependencyUrl}`, { method: 'HEAD' }),
    ),
  )
  return responses.every((response) => response?.status === 200)
}

function desiredTargets() {
  const targets = new Map()
  targets.set(mainPort, {
    port: mainPort,
    root,
    label: currentBranch(root),
    lease: undefined,
    main: true,
  })

  const seenPaths = new Set([path.resolve(root)])
  for (const [portText, lease] of Object.entries(readRegistry(registryPath()))) {
    const port = Number(portText)
    if (!slotPorts.includes(port) || !lease || typeof lease.path !== 'string') continue
    const worktreePath = path.resolve(lease.path)
    if (seenPaths.has(worktreePath) || !fs.existsSync(worktreePath)) continue
    seenPaths.add(worktreePath)
    targets.set(port, {
      port,
      root: worktreePath,
      label: lease.branch || currentBranch(worktreePath),
      lease,
      main: false,
    })
  }
  return targets
}

const children = new Map()
const failures = new Map()
const missingDependencyNotices = new Map()
const dependencyUnhealthySince = new Map()
const dependencyRecovery = new Map()
let reconciling = false
let shuttingDown = false

function prefixedPipe(stream, prefix, write) {
  let pending = ''
  stream.on('data', (chunk) => {
    pending += chunk.toString()
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (line) write(`${prefix} ${line}\n`)
    }
  })
  stream.on('end', () => {
    if (pending) write(`${prefix} ${pending}\n`)
  })
}

function markFailure(key) {
  const previous = failures.get(key)?.count ?? 0
  const count = previous + 1
  const delay = Math.min(1_000 * 2 ** (count - 1), 15_000)
  failures.set(key, { count, nextAt: Date.now() + delay })
}

function stopChild(key, entry, reason) {
  if (!children.has(key)) return
  children.delete(key)
  dependencyUnhealthySince.delete(key)
  entry.stopping = true
  log(`[${entry.port}] stopping ${entry.root} (${reason})`)
  try {
    entry.child.kill('SIGTERM')
  } catch {}
  const timer = setTimeout(() => {
    if (entry.child.exitCode === null) {
      try {
        entry.child.kill('SIGKILL')
      } catch {}
    }
  }, 5_000)
  timer.unref()
}

function startChild(target) {
  const key = String(target.port)
  const prefix = `[${target.port}]`
  log(`${prefix} starting ${target.root} (${target.label})`)
  const child = spawn(process.execPath, [childScript, '--supervised-child'], {
    cwd: target.root,
    env: {
      ...process.env,
      TIMEBLOCK_DEV_ROOT: target.root,
      TIMEBLOCK_DEV_PORT: String(target.port),
      TIMEBLOCK_DEV_LABEL: target.label,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const entry = {
    child,
    port: target.port,
    root: target.root,
    label: target.label,
    startedAt: Date.now(),
    stopping: false,
  }
  children.set(key, entry)
  prefixedPipe(child.stdout, prefix, (text) => process.stdout.write(text))
  prefixedPipe(child.stderr, prefix, (text) => process.stderr.write(text))
  child.on('error', (error) => {
    log(`${prefix} failed to start: ${error.message}`)
  })
  child.on('exit', (code, signal) => {
    if (children.get(key)?.child === child) children.delete(key)
    if (!entry.stopping && !shuttingDown) {
      markFailure(key)
      log(`${prefix} exited (${signal ?? `code ${code ?? 'unknown'}`})`)
    }
  })
}

async function reconcile() {
  if (reconciling || shuttingDown) return
  reconciling = true
  try {
    const targets = desiredTargets()

    for (const [key, entry] of [...children.entries()]) {
      const target = targets.get(entry.port)
      if (!target || path.resolve(target.root) !== path.resolve(entry.root)) {
        stopChild(key, entry, 'no longer assigned')
      }
    }

    const health = new Map(
      await Promise.all(
        [...targets.keys()].map(async (port) => [port, await isTcpOpen(port)]),
      ),
    )
    const dependencyHealth = new Map(
      await Promise.all(
        [...targets.keys()].map(async (port) => [
          port,
          health.get(port) === true ? await optimizedDependenciesHealthy(port) : false,
        ]),
      ),
    )

    for (const target of targets.values()) {
      const key = String(target.port)
      const healthy = health.get(target.port) === true
      const dependenciesHealthy = dependencyHealth.get(target.port) === true
      const entry = children.get(key)
      if (healthy) failures.delete(key)

      if (entry) {
        if (!healthy && Date.now() - entry.startedAt > startupTimeoutMs) {
          stopChild(key, entry, 'did not start listening')
        } else if (healthy) {
          if (dependenciesHealthy) {
            dependencyUnhealthySince.delete(key)
            dependencyRecovery.delete(key)
          } else {
            const now = Date.now()
            const unhealthySince = dependencyUnhealthySince.get(key) ?? now
            dependencyUnhealthySince.set(key, unhealthySince)
            const recovery = dependencyRecovery.get(key)
            if (now - unhealthySince > dependencyUnhealthyRestartMs && (!recovery || now >= recovery.nextAt)) {
              const count = (recovery?.count ?? 0) + 1
              const nextAt = now + Math.min(15_000 * 2 ** (count - 1), 120_000)
              dependencyRecovery.set(key, { count, nextAt })
              stopChild(key, entry, 'optimized dependencies stopped responding')
            }
          }
        }
        continue
      }
      if (healthy) continue

      if (
        target.lease &&
        processIsAlive(target.lease.pid) &&
        Date.now() - leaseTime(target.lease) < startupTimeoutMs
      ) {
        continue
      }

      if (!fs.existsSync(path.join(target.root, 'node_modules', 'vite', 'bin', 'vite.js'))) {
        const lastNotice = missingDependencyNotices.get(key) ?? 0
        if (Date.now() - lastNotice > 60_000) {
          log(`[${target.port}] waiting for dependencies in ${target.root}; run npm install there`)
          missingDependencyNotices.set(key, Date.now())
        }
        continue
      }
      missingDependencyNotices.delete(key)

      const failure = failures.get(key)
      if (failure && Date.now() < failure.nextAt) continue
      startChild(target)
    }
  } catch (error) {
    log(`reconcile failed: ${error.message}`)
  } finally {
    reconciling = false
  }
}

function shutdown() {
  shuttingDown = true
  for (const [key, entry] of [...children.entries()]) {
    stopChild(key, entry, 'supervisor stopping')
  }
  setTimeout(() => process.exit(0), 1_000)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

log(`time-block dev supervisor starting; main port ${mainPort}, worktree ports ${slotPorts[0]}-${slotPorts.at(-1)}`)
await reconcile()
setInterval(reconcile, reconcileIntervalMs)
