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
  assert.equal(laRotateCollapseId('install-1', 'run-1'), 'la-start-install-1-run-1')
  assert.equal(laRotateCollapseId('install-1', 'run-2'), 'la-start-install-1-run-2')
  assert.equal(laRotateCollapseId('install-1', undefined), 'la-start-install-1')
})
