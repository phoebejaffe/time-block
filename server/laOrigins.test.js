import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveLaOrigins } from './laOrigins.js'

test('defaults the hosted browser origin to production', () => {
  const origins = resolveLaOrigins('')
  assert.equal(origins.has('https://timeblock.day'), true)
  assert.equal(origins.has('capacitor://localhost'), true)
})

test('uses configured hosted origins while retaining native and local origins', () => {
  const origins = resolveLaOrigins(' https://staging.example.com, ,https://staging.web.app ')
  assert.equal(origins.has('https://staging.example.com'), true)
  assert.equal(origins.has('https://staging.web.app'), true)
  assert.equal(origins.has('capacitor://localhost'), true)
  for (const port of [3410, 3411, 3418]) {
    assert.equal(origins.has(`http://localhost:${port}`), true)
    assert.equal(origins.has(`http://127.0.0.1:${port}`), true)
  }
  assert.equal(origins.has('https://timeblock.day'), false)
})
