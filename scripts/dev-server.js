#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const args = process.argv.slice(2)
const slotStart = 3411
const slotCount = 8
const slotPorts = Array.from({ length: slotCount }, (_, index) => slotStart + index)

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
  if (!fs.existsSync(viteBin)) {
    console.error('Dependencies are missing in this worktree. Run npm install first.')
    process.exit(1)
  }
}

function runPlainVite() {
  requireDependencies()
  const result = spawnSync(process.execPath, [viteBin, ...args], {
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
    tester.listen({ host: 'localhost', port }, () => {
      tester.close(() => resolve(true))
    })
  })
}

function leaseTime(lease) {
  const time = Date.parse(lease?.updatedAt ?? '')
  return Number.isFinite(time) ? time : 0
}

function canReuseLease(lease) {
  return Date.now() - leaseTime(lease) > 30_000
}

function pruneMissingWorktrees(registry) {
  for (const [port, lease] of Object.entries(registry.slots)) {
    if (!lease || typeof lease.path !== 'string' || !fs.existsSync(lease.path)) {
      delete registry.slots[port]
    }
  }
}

async function allocatePort(commonDir, branch) {
  const file = registryPath(commonDir)
  const release = await acquireLock(`${file}.lock`)
  try {
    const registry = readRegistry(file)
    pruneMissingWorktrees(registry)
    const free = new Map(
      await Promise.all(slotPorts.map(async (port) => [port, await isPortFree(port)])),
    )
    const existing = Object.entries(registry.slots).find(([, lease]) => lease.path === root)
    const now = new Date().toISOString()

    if (existing) {
      const [key, lease] = existing
      const port = Number(key)
      if (!free.get(port)) {
        throw new Error(
          `This worktree is reserved on localhost:${port}, but that port is already in use. ` +
            'If another agent is already serving it, use that URL; otherwise stop the process or run ' +
            'node scripts/dev-server.js --release.',
        )
      }
      registry.slots[key] = { ...lease, branch, updatedAt: now, pid: process.pid }
      writeRegistry(file, registry)
      return port
    }

    let port = slotPorts.find((candidate) => !registry.slots[String(candidate)] && free.get(candidate))
    if (port === undefined) {
      port = slotPorts
        .filter((candidate) => {
          const lease = registry.slots[String(candidate)]
          return lease && free.get(candidate) && canReuseLease(lease)
        })
        .sort((left, right) => leaseTime(registry.slots[String(left)]) - leaseTime(registry.slots[String(right)]))[0]
    }
    if (port === undefined) {
      throw new Error(
        `No worktree dev ports are available in ${slotStart}-${slotStart + slotCount - 1}. ` +
          'Run node scripts/dev-server.js --list to inspect the leases or stop an existing dev server.',
      )
    }

    registry.slots[String(port)] = { path: root, branch, updatedAt: now, pid: process.pid }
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

async function applyPublicEnvDefaults() {
  const defaultsFile = path.join(root, 'dev-public.env')
  if (!fs.existsSync(defaultsFile)) return
  requireDependencies()
  const { loadEnv } = await import('vite')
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

async function listLeases() {
  const info = gitInfo()
  const registry = readRegistry(registryPath(info.commonDir))
  pruneMissingWorktrees(registry)
  console.log(
    `Worktree dev ports ${slotStart}-${slotStart + slotCount - 1} ` +
      `(registry: ${registryPath(info.commonDir)})`,
  )
  for (const port of slotPorts) {
    const lease = registry.slots[String(port)]
    const status = (await isPortFree(port)) ? 'free' : 'in use'
    if (!lease) {
      console.log(`${port}  ${status}  unassigned`)
    } else {
      console.log(`${port}  ${status}  ${lease.branch ?? '(unknown branch)'}  ${lease.path}`)
    }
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

async function main() {
  if (args[0] === '--list') {
    await listLeases()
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

  if (!info.isLinkedWorktree) {
    runPlainVite()
    return
  }

  requireDependencies()
  const branch = currentBranch(info)
  const label = process.env.TIMEBLOCK_DEV_LABEL?.trim() || branch
  const port = await allocatePort(info.commonDir, branch)
  const { createServer } = await import('vite')
  const server = await createServer({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    clearScreen: false,
    plugins: [worktreeTitlePlugin(label)],
    server: {
      host: 'localhost',
      port,
      strictPort: true,
    },
  })

  await server.listen()
  console.log(`\nWorktree dev server`)
  console.log(`  label: ${label}`)
  console.log(`  port:  ${port} (pool ${slotStart}-${slotStart + slotCount - 1})`)
  server.printUrls()
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
