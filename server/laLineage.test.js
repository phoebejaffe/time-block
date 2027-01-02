import test from 'node:test'
import assert from 'node:assert/strict'
import { isSameDeviceRunLineage } from './laLineage.js'

test('matches only the same run on the same installation', () => {
  const doc = { runId: 'run-1', installationId: 'install-1' }
  assert.equal(isSameDeviceRunLineage(doc, 'install-1', 'run-1'), true)
  assert.equal(isSameDeviceRunLineage(doc, 'install-2', 'run-1'), false)
  assert.equal(isSameDeviceRunLineage(doc, 'install-1', 'run-2'), false)
})

test('does not match legacy docs missing either lineage dimension', () => {
  assert.equal(
    isSameDeviceRunLineage({ runId: 'run-1' }, 'install-1', 'run-1'),
    false,
  )
  assert.equal(
    isSameDeviceRunLineage({ installationId: 'install-1' }, 'install-1', 'run-1'),
    false,
  )
})

test('laRotateDocPath keys handoffs per run and keeps the legacy bare key', async () => {
  const { laRotateDocPath } = await import('./laLineage.js')
  assert.equal(laRotateDocPath('install-1', 'run-1'), 'laRotate/install-1:run-1')
  assert.equal(laRotateDocPath('install-1', 'run-2'), 'laRotate/install-1:run-2')
  assert.equal(laRotateDocPath('install-1', undefined), 'laRotate/install-1')
  assert.equal(laRotateDocPath('install-1', null), 'laRotate/install-1')
})

test('laRotateCollapseId is per-run for scoped runs and legacy otherwise', async () => {
  const { laRotateCollapseId } = await import('./laLineage.js')
  const first = laRotateCollapseId('install-1', 'run-1')
  const second = laRotateCollapseId('install-1', 'run-2')
  assert.notEqual(first, second)
  assert.equal(laRotateCollapseId('install-1', 'run-1'), first)
  assert.equal(laRotateCollapseId('install-1', undefined), 'la-start-install-1')
})

test('laRotateCollapseId stays within the APNs 64-byte limit for UUID ids', async () => {
  const { laRotateCollapseId } = await import('./laLineage.js')
  const id = laRotateCollapseId(
    '5f17f40b-5b88-4e35-b4dd-cb4de86c3f52',
    'd977c5fb-0062-4e63-bbfa-c45169021d30',
  )
  assert.ok(Buffer.byteLength(id, 'utf8') <= 64)
  assert.match(id, /^la-start-[A-Za-z0-9_-]{40}$/)
})
