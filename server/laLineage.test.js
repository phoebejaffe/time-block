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
