# Future ideas

Deferred product ideas that are intentionally not part of the current implementation.

## Alarms

- **Private lock-screen alarm titles** — add an optional privacy mode that shows generic alarm/Live Activity titles such as “Time Block alarm” instead of potentially sensitive block titles while the device is locked.
- **Take over alarms on this iPhone** — explicitly transfer execution alarm ownership from the device that started the run to another capable iOS device.
- **Gentle notification delivery** — let individual cues choose a regular notification instead of a Focus-breaking alarm for lower-stakes transitions.
- **Alarm templates** — reusable combinations such as “wrap-up + hard stop” or “start cue + midpoint check-in.”
- **Group-level alarms** — cues for the plan starting, wrapping up, or leaving before a fixed calendar commitment.
- **Escalating sounds** — longer or progressively more insistent sounds for alarms that must not be missed.
- **User-provided alarm sounds** — verified feasible: the `spike/library-sounds-alarm`
  branch proved AlarmKit plays a `.caf` installed at runtime into
  `~/Library/Sounds` (not the bundle) on a physical iPhone running iOS 27.2.1
  (`installSpikeLibrarySound` + the Test Library/Sounds alarm button in
  Settings). Older forum reports called `Library/Sounds` broken for AlarmKit
  on early iOS 26 builds, so shipping this should keep the bundled fallback.
  Remaining work: synced sound registry + audio storage (Firebase Storage or
  similar), transcode to CAF/WAV ≤30s, picker UI, download-before-scheduling
  ordering on the alarm-owner device.
