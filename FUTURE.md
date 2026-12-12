# Future ideas

Deferred product ideas that are intentionally not part of the current implementation.

## Known potential issues

- **Run replacement sync is not acknowledged before teardown** — replacing a
  running plan clears the old local run and starts the new one before the
  debounced Firestore write confirms the new `executionOwner`. If the app
  closes during the debounce, the device is offline, or the write fails,
  this device may have switched runs while other devices or the next launch
  still see the previous run; alarm state can then disagree. Most likely
  around offline use or closing immediately after replacement. Deferred for
  now.

## Alarms

- **Private lock-screen alarm titles** — add an optional privacy mode that shows generic alarm/Live Activity titles such as “Time Block alarm” instead of potentially sensitive block titles while the device is locked.
- **Take over alarms on this iPhone** — explicitly transfer execution alarm ownership from the device that started the run to another capable iOS device.
- **Gentle notification delivery** — let individual cues choose a regular notification instead of a Focus-breaking alarm for lower-stakes transitions.
- **Alarm templates** — reusable combinations such as “wrap-up + hard stop” or “start cue + midpoint check-in.”
- **Group-level alarms** — cues for the plan starting, wrapping up, or leaving before a fixed calendar commitment.
- **Escalating sounds** — longer or progressively more insistent sounds for alarms that must not be missed.
- **User-provided alarm sounds** — shipped on this branch: uploads transcode
  to WAV client-side, live in Firebase Storage under
  `users/{uid}/sounds/{id}.wav` (registry on the synced user doc, capped at
  25), and install into `~/Library/Sounds` on the alarm-owner iOS device
  before scheduling. The `spike/library-sounds-alarm` branch verified
  AlarmKit plays `~/Library/Sounds` files on iOS 27.2.1; early iOS 26 builds
  were reported buggy, so the bundled-sound fallback remains.
  Remaining polish ideas: rename inline, duration display, sound packs.
