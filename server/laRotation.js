// Pure rotation-planning logic for the Live Activity seam-push scheduler,
// extracted so node:test can cover it without Firestore/APNs wiring.
//
// Rotation exists because iOS kills every Live Activity roughly 8h after
// creation. The backend push-starts a successor at the deadline and
// end-pushes the old card, so a long run keeps a live card indefinitely.

export const ACTIVITY_TTL_S = 8 * 3600
export const ROTATE_MARGIN_S = 15 * 60

/** When the current activity must be replaced, in unix seconds. */
export function rotationDeadline(bornAtS) {
  return bornAtS + ACTIVITY_TTL_S - ROTATE_MARGIN_S
}

/**
 * Whether a standalone rotate task should be armed for this registration.
 *
 * Rotation is ALWAYS time-driven: it fires at the wall regardless of block
 * seams. The previous design let the last seam before the wall carry the
 * handoff, but the trigger condition — "the next seam lands past the
 * wall" — also fired at seams nowhere near the wall. For a plan with one
 * giant block (e.g. an 8h sleep block) the first seam minutes after birth
 * already satisfied it, so the activity rotated almost immediately and the
 * successor inherited the same mid-gap death — a wasted extra generation
 * per run, and each generation is another card that can strand as a
 * zombie. Rotating exactly at the wall is never worse: content state is
 * re-rendered at rotate time, so a mid-block handoff draws correctly.
 *
 * Arming is pointless when the plan ends before the wall (the final seam
 * end-push retires everything) or when the wall is already past (nothing
 * left to save).
 */
export function shouldArmRotateTask(bornAtS, seams, nowS) {
  const rotateAt = rotationDeadline(bornAtS)
  const lastSeam = Array.isArray(seams) && seams.length > 0
    ? seams[seams.length - 1]
    : null
  return lastSeam != null && lastSeam > rotateAt && rotateAt > nowS
}
