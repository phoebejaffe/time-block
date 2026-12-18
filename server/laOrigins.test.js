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
  assert.equal(origins.has('http://localhost:3410'), true)
  assert.equal(origins.has('https://timeblock.day'), false)
})
