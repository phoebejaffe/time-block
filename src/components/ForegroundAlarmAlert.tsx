import { useEffect, useRef, useState } from 'react'
import { resolveAlarmSound } from '../lib/alarmSounds'
import { logDiagnostic } from '../lib/appDiagnostics'
import type { ForegroundAlarmOccurrence } from '../lib/blockAlarms'
import { stopSoundPreview } from '../lib/soundPreview'
import { TaskTitle } from './TaskTitle'

export function ForegroundAlarmAlert({
  occurrence,
  onStop,
  onDelay5,
}: {
  occurrence: ForegroundAlarmOccurrence
  onStop: () => void
  onDelay5: () => void
}) {
  const { alarm } = occurrence
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const sound = resolveAlarmSound(alarm.effectiveSoundId)

  useEffect(() => {
    if (!sound?.previewUrl) return
    stopSoundPreview()
    const audio = new Audio(sound.previewUrl)
    audio.loop = true
    audioRef.current = audio
    void audio.play().catch(() => {
      setAudioBlocked(true)
      logDiagnostic('alarm', 'foreground-audio-blocked', {
        key: alarm.key,
        sound: alarm.effectiveSoundId,
      })
    })
    return () => {
      audio.pause()
      if (audioRef.current === audio) audioRef.current = null
    }
  }, [alarm.effectiveSoundId, alarm.key, sound?.previewUrl])

  function retryAudio() {
    const audio = audioRef.current
    if (!audio || !audioBlocked) return
    void audio.play().then(() => setAudioBlocked(false)).catch(() => {})
  }

  return (
    <div className="foreground-alarm-backdrop" role="presentation" onClick={retryAudio}>
      <div
        className="foreground-alarm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="foreground-alarm-title"
      >
        <div className="foreground-alarm-icon" aria-hidden>🔔</div>
        <p className="foreground-alarm-timing">{alarm.timingLabel}</p>
        <h2 id="foreground-alarm-title">
          {alarm.name ? alarm.name : <TaskTitle title={alarm.taskTitle} />}
        </h2>
        <p className="foreground-alarm-body">{alarm.alertBody}</p>
        {audioBlocked && (
          <p className="foreground-alarm-audio-note">
            Tap the alert once if the sound did not start.
          </p>
        )}
        <div className="foreground-alarm-actions">
          <button type="button" className="btn btn-ghost" onClick={onDelay5}>
            Delay 5 min
          </button>
          <button type="button" className="btn btn-primary foreground-alarm-stop" onClick={onStop} autoFocus>
            Stop
          </button>
        </div>
      </div>
    </div>
  )
}
