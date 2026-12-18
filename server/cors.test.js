import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLoopbackWebOrigin } from './cors.js'

test('accepts loopback web origins on any port', () => {
  for (const origin of [
    'http://localhost:3410',
    'http://localhost:3411',
    'http://127.0.0.1:5199',
    'http://[::1]:3000',
    'https://localhost:3411',
  ]) {
    assert.equal(isLoopbackWebOrigin(origin), true, origin)
  }
})

test('rejects non-loopback and non-web origins', () => {
  for (const origin of [
    'https://timeblock.day',
    'http://192.168.1.20:3410',
    'http://localhost.evil.example:3410',
    'capacitor://localhost',
    'not-a-url',
    '',
  ]) {
    assert.equal(isLoopbackWebOrigin(origin), false, origin)
  }
})
