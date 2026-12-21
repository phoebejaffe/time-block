#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const supervisedChild = args[0] === '--supervised-child'
let root = scriptRoot
if (supervisedChild && process.env.TIMEBLOCK_DEV_ROOT) {
  root = path.resolve(process.env.TIMEBLOCK_DEV_ROOT)
}

const slotCount = 7
const defaultSlotStart = 3412
const userPortConfigPath = path.join(os.homedir(), '.config', 'time-block', 'worktree-dev.json')

function parsePortBase(value, source) {
  if (value === undefined || value === null || value === '') return undefined
  const portBase = Number(value)
  if (!Number.isInteger(portBase) || portBase < 1024 || portBase + slotCount - 1 > 65535) {
    throw new Error(`${source} must be an integer port base from 1024 through ${65535 - slotCount + 1}`)
  }
  return portBase
}

function booleanConfig(value) {
  return value === true || value === 'true' || value === 1 || value === '1'
}

function readUserPortConfig() {
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(userPortConfigPath, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error(`Could not read ${userPortConfigPath}: ${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${userPortConfigPath} must contain a JSON object`)
  }
  return parsed
}

function worktreePortConfig() {
  const fileConfig = readUserPortConfig()
  const configuredSlotStart =
    parsePortBase(process.env.TIMEBLOCK_WORKTREE_PORT_BASE, 'TIMEBLOCK_WORKTREE_PORT_BASE') ??
    parsePortBase(fileConfig.portBase, `${userPortConfigPath} portBase`) ??
    defaultSlotStart
  const configuredBrowserSlotStart =
    parsePortBase(
      process.env.TIMEBLOCK_WORKTREE_BROWSER_PORT_BASE,
      'TIMEBLOCK_WORKTREE_BROWSER_PORT_BASE',
    ) ??
    parsePortBase(fileConfig.browserPortBase, `${userPortConfigPath} browserPortBase`) ??
    configuredSlotStart
  const supervisor =
    process.env.TIMEBLOCK_DEV_SUPERVISOR === undefined
      ? booleanConfig(fileConfig.supervisor)
      : booleanConfig(process.env.TIMEBLOCK_DEV_SUPERVISOR)
  return {
    slotStart: configuredSlotStart,
    browserSlotStart: configuredBrowserSlotStart,
    supervisor,
  }
}

const { slotStart, browserSlotStart, supervisor } = worktreePortConfig()
const slotEnd = slotStart + slotCount - 1
const browserSlotEnd = browserSlotStart + slotCount - 1
const slotPorts = Array.from({ length: slotCount }, (_, index) => slotStart + index)
const mainPort = slotStart - 1

function browserPortFor(port) {
  return browserSlotStart + (port - slotStart)
}

function viteBin() {
  return path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
}

function git(gitArgs, cwd = root) {
  return execFileSync('git', gitArgs, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function gitInfo() {
  const gitDir = path.resolve(root, git(['rev-parse', '--git-dir']))
  const commonDir = path.resolve(root, git(['rev-parse', '--git-common-dir']))
  return { gitDir, commonDir, isLinkedWorktree: gitDir !== commonDir }
}

function requireDependencies() {
  if (!fs.existsSync(viteBin())) {
    console.error('Dependencies are missing in this worktree. Run npm install first.')
    process.exit(1)
  }
}

function runPlainVite() {
  requireDependencies()
  const result = spawnSync(process.execPath, [viteBin(), ...args], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  process.exit(result.signal ? 1 : (result.status ?? 0))
}

function registryPath(commonDir) {
  return path.join(commonDir, 'worktree-dev-ports.json')
}

function readRegistry(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && parsed.slots && typeof parsed.slots === 'object') {
      return { version: 1, slots: parsed.slots }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`Ignoring unreadable worktree port registry: ${error.message}`)
    }
  }
  return { version: 1, slots: {} }
}

function writeRegistry(file, registry) {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(registry, null, 2)}\n`)
  fs.renameSync(temporary, file)
}

function normalizeRegistry(registry) {
  const seenPaths = new Set()
  for (const [portText, lease] of Object.entries(registry.slots)) {
    const port = Number(portText)
    if (!slotPorts.includes(port) || !lease || typeof lease !== 'object') {
      delete registry.slots[portText]
      continue
    }
    if (typeof lease.path === 'string') {
      if (seenPaths.has(lease.path)) {
        delete registry.slots[portText]
        continue
      }
      seenPaths.add(lease.path)
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function acquireLock(lockPath) {
  const started = Date.now()
  for (;;) {
    try {
      fs.mkdirSync(lockPath)
      return () => fs.rmSync(lockPath, { recursive: true, force: true })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > 30_000) {
          fs.rmSync(lockPath, { recursive: true, force: true })
        }
      } catch {}
      if (Date.now() - started > 10_000) {
        throw new Error('Timed out waiting for the worktree port registry lock')
      }
      await sleep(50)
    }
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer()
    tester.unref()
    tester.once('error', () => resolve(false))
    tester.listen({ host: '127.0.0.1', port }, () => {
      tester.close(() => resolve(true))
    })
  })
}

function leaseTime(lease) {
  const time = Date.parse(lease?.updatedAt ?? '')
  return Number.isFinite(time) ? time : 0
}

function pruneMissingWorktrees(registry) {
  normalizeRegistry(registry)
  for (const [port, lease] of Object.entries(registry.slots)) {
    if (!lease || typeof lease.path !== 'string' || !fs.existsSync(lease.path)) {
      delete registry.slots[port]
    }
  }
}

async function allocatePort(commonDir, branch, { managed = false } = {}) {
  const file = registryPath(commonDir)
  const release = await acquireLock(`${file}.lock`)
  try {
    const registry = readRegistry(file)
    pruneMissingWorktrees(registry)
    const now = new Date().toISOString()
    const existingPort = slotPorts.find((candidate) => registry.slots[String(candidate)]?.path === root)
    if (existingPort !== undefined) {
      const lease = {
        ...registry.slots[String(existingPort)],
        path: root,
        branch,
        updatedAt: now,
      }
      if (managed) delete lease.pid
      else lease.pid = process.pid
      registry.slots[String(existingPort)] = lease
      writeRegistry(file, registry)
      return existingPort
    }

    const free = new Map(
      await Promise.all(slotPorts.map(async (port) => [port, await isPortFree(port)])),
    )
    const port = slotPorts.find((candidate) => free.get(candidate) && !registry.slots[String(candidate)])
    if (port === undefined) {
      throw new Error(
        `No worktree dev ports are available in ${slotStart}-${slotEnd}. ` +
          'Run node scripts/dev-server.js --list to inspect the leases; release an inactive worktree with ' +
          'node scripts/dev-server.js --release from that worktree.',
      )
    }

    registry.slots[String(port)] = {
      path: root,
      branch,
      updatedAt: now,
      ...(managed ? {} : { pid: process.pid }),
    }
    writeRegistry(file, registry)
    return port
  } finally {
    release()
  }
}

function primaryWorktreePath() {
  const firstLine = git(['worktree', 'list', '--porcelain'])
    .split('\n')
    .find((line) => line.startsWith('worktree '))
  return firstLine?.slice('worktree '.length)
}

function copyEnvIfNeeded() {
  const target = path.join(root, '.env')
  if (fs.existsSync(target)) return
  const primary = primaryWorktreePath()
  if (!primary || path.resolve(primary) === root) return
  const source = path.join(primary, '.env')
  if (!fs.existsSync(source)) return
  try {
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
    fs.chmodSync(target, 0o600)
    console.log('Copied .env from the primary checkout into this worktree.')
  } catch (error) {
    if (error.code !== 'EEXIST') {
      console.warn(`Could not copy .env into this worktree: ${error.message}`)
    }
  }
}

function readEnvAssignments(file) {
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values[match[1]] = value
  }
  return values
}

function usableEnvValue(value) {
  return typeof value === 'string' && value.length > 0 && !/your-/i.test(value)
}

async function importVite() {
  const require = createRequire(path.join(root, 'package.json'))
  const viteEntry = require.resolve('vite')
  return import(pathToFileURL(viteEntry).href)
}

async function applyPublicEnvDefaults() {
  const defaultsFile = path.join(root, 'dev-public.env')
  if (!fs.existsSync(defaultsFile)) return
  requireDependencies()
  const { loadEnv } = await importVite()
  const fileEnv = loadEnv('development', root, 'VITE_')
  for (const [key, value] of Object.entries(readEnvAssignments(defaultsFile))) {
    if (!usableEnvValue(process.env[key]) && !usableEnvValue(fileEnv[key])) {
      process.env[key] = value
    }
  }
}

function currentBranch(info) {
  const branch = git(['branch', '--show-current'])
  if (branch) return branch
  const revision = git(['rev-parse', '--short', 'HEAD'])
  return `${path.basename(info.gitDir)} @ ${revision}`
}

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  )
}

function worktreeTitlePlugin(label) {
  const desiredTitle = `[${label}] Time Block`
  const title = escapeHtml(desiredTitle)
  const scriptTitle = JSON.stringify(desiredTitle).replace(/</g, '\\u003c')
  const script =
    `<script>(()=>{const desired=${scriptTitle};` +
    'const apply=()=>{if(document.title!==desired)document.title=desired};' +
    'apply();const element=document.querySelector("title");' +
    'if(element)new MutationObserver(apply).observe(element,{childList:true,characterData:true,subtree:true})' +
    '})()</script>'
  return {
    name: 'timeblock-worktree-title',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`)
        .replace('</head>', `${script}</head>`)
    },
  }
}

async function isHttpResponsive(port) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 1000)
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: controller.signal,
      redirect: 'manual',
    })
    return response.status < 500
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}

async function waitForHttp(port, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await isHttpResponsive(port)) return true
    await sleep(250)
  }
  return false
}

async function portStatus(port) {
  if (await isHttpResponsive(port)) return 'serving'
  return (await isPortFree(port)) ? 'free' : 'in use'
}

async function listLeases() {
  const info = gitInfo()
  const registry = readRegistry(registryPath(info.commonDir))
  pruneMissingWorktrees(registry)
  const browserRange =
    browserSlotStart === slotStart ? '' : `; browser ports ${browserSlotStart}-${browserSlotEnd}`
  console.log(
    `Worktree dev ports ${slotStart}-${slotEnd}${browserRange} ` +
      `(registry: ${registryPath(info.commonDir)})`,
  )
  if (mainPort >= 1024) {
    const mainStatus = await portStatus(mainPort)
    const mainBrowserPort = browserSlotStart - 1
    const mainMapping =
      mainBrowserPort === mainPort ? `${mainPort}` : `${mainPort} -> localhost:${mainBrowserPort}`
    console.log(`${mainMapping}  ${mainStatus}  reserved for the main-branch instance`)
  }
  for (const port of slotPorts) {
    const lease = registry.slots[String(port)]
    const status = await portStatus(port)
    const browserPort = browserPortFor(port)
    const mapping = browserPort === port ? `${port}` : `${port} -> localhost:${browserPort}`
    if (!lease) {
      console.log(`${mapping}  ${status}  unassigned`)
    } else {
      const age = leaseTime(lease) ? `  leased ${lease.updatedAt}` : ''
      console.log(`${mapping}  ${status}  ${lease.branch ?? '(unknown branch)'}  ${lease.path}${age}`)
    }
  }
}

async function pruneLeases() {
  const info = gitInfo()
  const file = registryPath(info.commonDir)
  const release = await acquireLock(`${file}.lock`)
  try {
    const registry = readRegistry(file)
    pruneMissingWorktrees(registry)
    writeRegistry(file, registry)
    console.log('Pruned invalid, duplicate, and missing-worktree dev port leases.')
  } finally {
    release()
  }
}

async function releaseLease() {
  const info = gitInfo()
  const file = registryPath(info.commonDir)
  const release = await acquireLock(`${file}.lock`)
  try {
    const registry = readRegistry(file)
    let removed = false
    for (const [port, lease] of Object.entries(registry.slots)) {
      if (lease.path === root) {
        delete registry.slots[port]
        removed = true
      }
    }
    if (removed) writeRegistry(file, registry)
    console.log(removed ? 'Released this worktree’s reserved dev port.' : 'This worktree has no reserved dev port.')
  } finally {
    release()
  }
}

async function createWorktreeServer({ port, label }) {
  requireDependencies()
  const { createServer } = await importVite()
  const browserPort = browserPortFor(port)
  const server = await createServer({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    clearScreen: false,
    plugins: [worktreeTitlePlugin(label)],
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      warmup: { clientFiles: ['./src/main.tsx'] },
      ws: browserPort === port ? undefined : { clientPort: browserPort },
    },
  })

  await server.listen()
  console.log(`\nWorktree dev server`)
  console.log(`  label: ${label}`)
  console.log(`  port:  ${port} (internal pool ${slotStart}-${slotEnd})`)
  console.log(`  open:  http://localhost:${browserPort}/`)
  if (browserPort !== port) {
    console.log(`  vite:  http://localhost:${port}/ is internal only; use the open URL for OAuth/HMR.`)
  }
}

async function runSupervisedChild() {
  const port = Number(process.env.TIMEBLOCK_DEV_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('TIMEBLOCK_DEV_PORT must be a valid port for --supervised-child')
  }
  const label = process.env.TIMEBLOCK_DEV_LABEL?.trim() || path.basename(root)
  copyEnvIfNeeded()
  await applyPublicEnvDefaults()
  await createWorktreeServer({ port, label })
}

function printSupervisedReady(port, label, ready, { main = false } = {}) {
  const browserPort = browserPortFor(port)
  console.log(`\n${main ? 'Main' : 'Worktree'} dev server is managed by the persistent VM supervisor.`)
  console.log(`  label: ${label}`)
  console.log(`  open:  http://localhost:${browserPort}/`)
  if (ready) {
    console.log('  status: responding to HTTP')
  } else {
    console.log('  status: not responding yet; check ~/Library/Logs/time-block-dev-supervisor.log')
  }
}

async function main() {
  if (supervisedChild) {
    await runSupervisedChild()
    return
  }
  if (args[0] === '--list') {
    await listLeases()
    return
  }
  if (args[0] === '--prune') {
    await pruneLeases()
    return
  }
  if (args[0] === '--release') {
    await releaseLease()
    return
  }
  const info = gitInfo()
  if (info.isLinkedWorktree) {
    copyEnvIfNeeded()
  }
  await applyPublicEnvDefaults()

  if (args.length > 0 || process.env.PORT || process.env.TIMEBLOCK_WORKTREE_DEV === '0') {
    runPlainVite()
    return
  }

  if (supervisor) {
    if (info.isLinkedWorktree) {
      const branch = currentBranch(info)
      const label = process.env.TIMEBLOCK_DEV_LABEL?.trim() || branch
      const port = await allocatePort(info.commonDir, branch, { managed: true })
      console.log(`Reserved port ${port} for ${label}; waiting for the supervised server…`)
      const ready = await waitForHttp(port, 30_000)
      printSupervisedReady(port, label, ready)
      if (!ready) process.exit(1)
      return
    }

    const label = process.env.TIMEBLOCK_DEV_LABEL?.trim() || currentBranch(info)
    console.log(`Main dev server is managed by the persistent VM supervisor; waiting for port ${mainPort}…`)
    const ready = await waitForHttp(mainPort, 30_000)
    printSupervisedReady(mainPort, label, ready, { main: true })
    if (!ready) process.exit(1)
    return
  }

  if (!info.isLinkedWorktree) {
    runPlainVite()
    return
  }

  requireDependencies()
  const branch = currentBranch(info)
  const label = process.env.TIMEBLOCK_DEV_LABEL?.trim() || branch
  const port = await allocatePort(info.commonDir, branch)
  await createWorktreeServer({ port, label })
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
