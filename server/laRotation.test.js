import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTIVITY_TTL_S,
  ROTATE_MARGIN_S,
  rotationDeadline,
  shouldArmRotateTask,
} from './laRotation.js'

const HOUR = 3600

test('rotationDeadline is 7h45m after birth', () => {
  const born = 1_800_000_000
  assert.equal(
    rotationDeadline(born),
    born + ACTIVITY_TTL_S - ROTATE_MARGIN_S,
  )
  assert.equal(rotationDeadline(born) - born, 7.75 * HOUR)
})

test('arms rotation for an overnight plan with one giant block', () => {
  // Regression: the 11:20pm "sleep plan" — a 15min block, then an 8h
  // sleep block ending 7:35am. The old seam-driven logic rotated the
  // activity at the FIRST seam (15 minutes after birth) because the next
  // seam landed past the wall. Rotation must instead be armed as a
  // standalone task at the wall itself.
  const born = 1_800_000_000
  const seams = [born + 15 * 60, born + 8.25 * HOUR] // talk-end, sleep-end
  const armed = shouldArmRotateTask(born, seams, born)
  assert.equal(armed, true)
  // …and the arm time is the wall, not any seam.
  const wall = rotationDeadline(born)
  assert.ok(wall > born + 7 * HOUR)
  assert.ok(!seams.includes(wall))
})

test('arms rotation for frequent-seam plans that outlive the wall', () => {
  const born = 1_800_000_000
  // 30-minute blocks for 12 hours
  const seams = []
  for (let i = 1; i <= 24; i++) seams.push(born + i * 30 * 60)
  assert.equal(shouldArmRotateTask(born, seams, born), true)
})

test('does not arm when the plan ends before the wall', () => {
  const born = 1_800_000_000
  const seams = [born + HOUR, born + 2 * HOUR] // plan ends 2h in
  assert.equal(shouldArmRotateTask(born, seams, born), false)
})

test('does not arm when the wall is already past', () => {
  const born = 1_800_000_000
  const wall = rotationDeadline(born)
  const seams = [born + 9 * HOUR] // plan outlives the wall…
  // …but the publish arrives after the wall — nothing left to save.
  assert.equal(shouldArmRotateTask(born, seams, wall + 1), false)
  // Just before the wall still arms.
  assert.equal(shouldArmRotateTask(born, seams, wall - 1), true)
})

test('does not arm for boundary-free plans', () => {
  const born = 1_800_000_000
  assert.equal(shouldArmRotateTask(born, [], born), false)
})
