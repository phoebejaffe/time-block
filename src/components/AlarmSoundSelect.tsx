import { useRef, useState, useSyncExternalStore } from 'react'
import {
  ALARM_SOUNDS,
  DEFAULT_ALARM_SOUND_ID,
  resolveAlarmSound,
} from '../lib/alarmSounds'
import {
  deleteCustomSound,
  getCustomSounds,
  subscribeCustomSounds,
  uploadCustomSound,
  CustomSoundError,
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
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const customSounds = useSyncExternalStore(
    subscribeCustomSounds,
    getCustomSounds,
  )
  const menu = useFixedMenu<HTMLButtonElement>({
    open,
    align: 'start',
    onClose: () => setOpen(false),
  })
  const current =
    resolveAlarmSound(value) ?? resolveAlarmSound(DEFAULT_ALARM_SOUND_ID)
  const customEntries = Object.entries(customSounds).sort(
    ([, a], [, b]) => a.createdAt.localeCompare(b.createdAt),
  )

  async function onPickFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploading(true)
    setError(null)
    try {
      const label = file.name.replace(/\.[^.]+$/, '').trim() || 'Custom sound'
      const id = await uploadCustomSound(file, label)
      onChange(id)
      setOpen(false)
    } catch (err) {
      setError(
        err instanceof CustomSoundError || err instanceof Error
          ? err.message
          : 'Could not add that sound.',
      )
    } finally {
      setUploading(false)
    }
  }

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
        {ALARM_SOUNDS.map((sound) => (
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
        {customEntries.length > 0 && (
          <div className="alarm-sound-section-label">My sounds</div>
        )}
        {customEntries.map(([id, meta]) => (
          <div className="alarm-sound-option" key={id}>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={id === current?.id}
              className={[
                'calendar-menu-item',
                'alarm-sound-option-label',
                id === current?.id ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                onChange(id)
                setOpen(false)
              }}
            >
              {meta.label}
            </button>
            <SoundPreviewButton soundId={id} />
            <button
              type="button"
              className="alarm-sound-delete"
              aria-label={`Delete ${meta.label}`}
              title={`Delete ${meta.label}`}
              onClick={() => {
                void deleteCustomSound(id)
              }}
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                aria-hidden
              >
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        ))}
        <div className="alarm-sound-option">
          <button
            type="button"
            className="calendar-menu-item alarm-sound-option-label"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? 'Adding…' : '＋ Add sound…'}
          </button>
        </div>
        {error && <div className="alarm-sound-error">{error}</div>}
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            void onPickFile(e)
          }}
        />
      </FixedMenuPortal>
    </>
  )
}
