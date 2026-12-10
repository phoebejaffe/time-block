import { useMemo, useState, useSyncExternalStore } from 'react'
import {
  DEFAULT_ALARM_SOUND_ID,
  orderedAlarmSounds,
  resolveAlarmSound,
} from '../lib/alarmSounds'
import {
  getAlarmSoundOrder,
  getCustomSounds,
  subscribeCustomSounds,
} from '../lib/customSounds'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { FixedMenuPortal } from './FixedMenuPortal'
import { SoundPreviewButton } from './SoundPreviewButton'

type AlarmSoundSelectProps = {
  value: string
  onChange: (soundId: string) => void
  /** Portal the dropdown above a modal (block library editor). */
  menuOverModal?: boolean
}

/** Bundled + custom sound picker: each option has an inline preview play/stop button. */
export function AlarmSoundSelect({
  value,
  onChange,
  menuOverModal = false,
}: AlarmSoundSelectProps) {
  const [open, setOpen] = useState(false)
  const customSounds = useSyncExternalStore(
    subscribeCustomSounds,
    getCustomSounds,
  )
  const soundOrder = useSyncExternalStore(
    subscribeCustomSounds,
    getAlarmSoundOrder,
  )
  const sounds = useMemo(
    () => orderedAlarmSounds(soundOrder, customSounds),
    [soundOrder, customSounds],
  )
  const menu = useFixedMenu<HTMLButtonElement>({
    open,
    align: 'start',
    onClose: () => setOpen(false),
  })
  const current =
    resolveAlarmSound(value) ?? resolveAlarmSound(DEFAULT_ALARM_SOUND_ID)

  return (
    <>
      <button
        ref={menu.triggerRef}
        type="button"
        className="task-form-alarm-sound-btn"
        aria-label="Alarm sound"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((isOpen) => !isOpen)}
      >
        <span className="task-form-alarm-sound-label">{current?.label}</span>
        <svg
          width="9"
          height="9"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <FixedMenuPortal
        open={open}
        dropdownRef={menu.dropdownRef}
        style={menu.style}
        className={[
          'task-new-menu-dropdown',
          'alarm-sound-menu',
          menuOverModal ? 'is-over-modal' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {sounds.map((sound) => (
          <div className="alarm-sound-option" key={sound.id}>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={sound.id === current?.id}
              className={[
                'calendar-menu-item',
                'alarm-sound-option-label',
                sound.id === current?.id ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                onChange(sound.id)
                setOpen(false)
              }}
            >
              {sound.label}
            </button>
            <SoundPreviewButton soundId={sound.id} />
          </div>
        ))}
      </FixedMenuPortal>
    </>
  )
}
