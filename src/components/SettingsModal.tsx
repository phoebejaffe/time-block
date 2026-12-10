import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AlarmDiagnostics } from './AlarmDiagnostics'
import { AuthSessionDiagnostics } from './AuthSessionDiagnostics'
import { EditIcon, ReadOnlyIcon, TrashIcon } from './icons'
import {
  guestEmailKey,
  isValidEmail,
  type SavedCalendarUser,
} from '../lib/savedCalendarUsers'
import {
  isCalendarWritable,
  type GoogleCalendar,
} from '../lib/calendarApi'
import type { BlockLibrary, Plan } from '../lib/tasks'
import {
  migratePlan,
  normalizeBlockLibrary,
} from '../lib/tasks'
import {
  defaultPlanArchive,
  normalizePlanArchive,
  type PlanArchive,
  type PlanArchiveChangeOptions,
  type PlanArchiveUpdate,
} from '../lib/planArchive'
import type { SessionDiagnostics } from '../lib/google'
import type { UserSettings } from '../lib/userSettings'
import {
  normalizeUserSettings,
  FONT_SCALE_OPTIONS,
  TIME_STEP_MINUTES_OPTIONS,
  type FontScale,
  type TimeStepMinutes,
} from '../lib/userSettings'
import { TimeScrubInput } from './TimeScrubInput'
import { SoundPreviewButton } from './SoundPreviewButton'
import {
  ALARM_SOUNDS,
  DEFAULT_ALARM_SOUND_ID,
  resolveAlarmSound,
} from '../lib/alarmSounds'
import {
  deleteCustomSound,
  getCustomSounds,
  renameCustomSound,
  subscribeCustomSounds,
  uploadCustomSound,
  CustomSoundError,
  CustomSoundTooLongError,
  CUSTOM_SOUND_FADE_OUT_SECONDS,
  formatSoundDuration,
  MAX_CUSTOM_SOUND_SECONDS,
} from '../lib/customSounds'
import {
  getSoundPreviewState,
  subscribeSoundPreview,
} from '../lib/soundPreview'
import {
  scheduleTestAlarm,
  scheduleLibrarySoundsTestAlarm,
  previewLibrarySoundsTestTone,
  TEST_ALARM_LEAD_SECONDS,
} from '../lib/iosAlarms'
import { isIOS } from '../lib/platform'

type SettingsSectionId =
  | 'planning'
  | 'calendar'
  | 'interface'
  | 'execution'
  | 'app'

type SettingsModalProps = {
  settings: UserSettings
  onChangeSettings: (next: UserSettings) => void
  targetCalendarId: string
  onTargetCalendarChange: (id: string) => void
  calendars: GoogleCalendar[]
  writableCalendars: GoogleCalendar[]
  savedUsers: SavedCalendarUser[]
  onChangeSavedUsers: (users: SavedCalendarUser[]) => void
  blockLibrary: BlockLibrary
  onReplaceBlockLibrary: (library: BlockLibrary) => void
  plan: Plan
  onReplacePlan: (plan: Plan) => void
  planArchive: PlanArchive
  onReplacePlanArchive: (
    update: PlanArchiveUpdate,
    options?: PlanArchiveChangeOptions,
  ) => void
  onShowNotice?: (text: string) => void
  authDiagnostics?: SessionDiagnostics
  authSignedIn?: boolean
  authTestRefreshBusy?: boolean
  onAuthTestRefresh?: () => void
  onClose: () => void
}

const SECTIONS: { id: SettingsSectionId; label: string }[] = [
  { id: 'planning', label: 'Planning' },
  { id: 'calendar', label: 'Calendars' },
  { id: 'interface', label: 'Interface' },
  { id: 'execution', label: 'Running Plans' },
  { id: 'app', label: 'App' },
]

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function readJsonFile(file: File): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      try {
        resolve(JSON.parse(String(reader.result)))
      } catch {
        reject(new Error('That file is not valid JSON.'))
      }
    }
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsText(file)
  })
}

export function SettingsModal({
  settings,
  onChangeSettings,
  targetCalendarId,
  onTargetCalendarChange,
  calendars,
  writableCalendars,
  savedUsers,
  onChangeSavedUsers,
  blockLibrary,
  onReplaceBlockLibrary,
  plan,
  onReplacePlan,
  planArchive,
  onReplacePlanArchive,
  onShowNotice,
  authDiagnostics,
  authSignedIn,
  authTestRefreshBusy,
  onAuthTestRefresh,
  onClose,
}: SettingsModalProps) {
  const [active, setActive] = useState<SettingsSectionId>('planning')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [addingUser, setAddingUser] = useState(false)
  const [peopleError, setPeopleError] = useState<string | null>(null)
  const [dataError, setDataError] = useState<string | null>(null)
  const [testingAlarm, setTestingAlarm] = useState(false)
  const [testingSpike, setTestingSpike] = useState(false)
  const [uploadingSound, setUploadingSound] = useState(false)
  const [soundError, setSoundError] = useState<string | null>(null)
  const [pendingSoundLabel, setPendingSoundLabel] = useState('')
  const [renamingSoundId, setRenamingSoundId] = useState<string | null>(null)
  const [renameSoundDraft, setRenameSoundDraft] = useState('')
  const customSounds = useSyncExternalStore(
    subscribeCustomSounds,
    getCustomSounds,
  )
  const soundPreview = useSyncExternalStore(
    subscribeSoundPreview,
    getSoundPreviewState,
  )
  const libraryFileRef = useRef<HTMLInputElement>(null)
  const plansFileRef = useRef<HTMLInputElement>(null)
  const soundFileRef = useRef<HTMLInputElement>(null)
  const titleId = useId()

  const hidden = useMemo(
    () => new Set(settings.hiddenCalendarIds),
    [settings.hiddenCalendarIds],
  )
  const libraryBlockCount = useMemo(
    () =>
      blockLibrary.categories.reduce((n, category) => n + category.blocks.length, 0),
    [blockLibrary.categories],
  )
  const archivedPlanCount = useMemo(
    () => planArchive.folders.reduce((n, folder) => n + folder.plans.length, 0),
    [planArchive.folders],
  )

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function patch(partial: Partial<UserSettings>) {
    onChangeSettings(normalizeUserSettings({ ...settings, ...partial }))
  }

  async function onTestAlarm() {
    if (testingAlarm) return
    setTestingAlarm(true)
    try {
      const result = await scheduleTestAlarm(settings.defaultAlarmSoundId)
      onShowNotice?.(
        result.delivery === 'unavailable'
          ? 'Could not schedule the test alarm — check alarm and notification permissions in Settings.'
          : `Test alarm scheduled — it fires in about ${TEST_ALARM_LEAD_SECONDS} seconds.`,
      )
    } catch {
      onShowNotice?.(
        'Could not schedule the test alarm — the app may need an update.',
      )
    } finally {
      setTestingAlarm(false)
    }
  }

  async function onSpikeLibrarySoundsTest() {
    if (testingSpike) return
    setTestingSpike(true)
    try {
      const result = await scheduleLibrarySoundsTestAlarm()
      onShowNotice?.(
        result.delivery === 'unavailable'
          ? 'Could not schedule the Library/Sounds test alarm — check alarm and notification permissions in Settings.'
          : `Library/Sounds test alarm scheduled — it fires in about ${TEST_ALARM_LEAD_SECONDS} seconds with the synthesized tone.`,
      )
    } catch {
      onShowNotice?.(
        'Could not schedule the Library/Sounds test alarm — the app may need an update.',
      )
    } finally {
      setTestingSpike(false)
    }
  }

  async function onSpikeLibrarySoundsPreview() {
    try {
      await previewLibrarySoundsTestTone()
    } catch {
      onShowNotice?.('Could not play the Library/Sounds test tone.')
    }
  }

  async function uploadSound(file: File, trimToFit: boolean) {
    try {
      const label = file.name.replace(/\.[^.]+$/, '').trim() || 'Custom sound'
      const id = await uploadCustomSound(file, label, { trimToFit })
      onShowNotice?.('Custom sound added.')
      startSoundRename(id, label)
    } catch (err) {
      if (err instanceof CustomSoundTooLongError) {
        if (
          window.confirm(
            `${file.name} is ${formatSoundDuration(err.durationSeconds)} long — ` +
              `alarm sounds can be at most ${MAX_CUSTOM_SOUND_SECONDS} seconds. ` +
              `Use the first ${MAX_CUSTOM_SOUND_SECONDS} seconds with a ` +
              `${CUSTOM_SOUND_FADE_OUT_SECONDS}-second fade-out?`,
          )
        ) {
          await uploadSound(file, true)
        }
        return
      }
      setSoundError(
        err instanceof CustomSoundError || err instanceof Error
          ? err.message
          : 'Could not add that sound.',
      )
    }
  }

  async function onPickSoundFile(file: File) {
    setPendingSoundLabel(
      file.name.replace(/\.[^.]+$/, '').trim() || 'Custom sound',
    )
    setUploadingSound(true)
    setSoundError(null)
    try {
      await uploadSound(file, false)
    } finally {
      setUploadingSound(false)
      setPendingSoundLabel('')
    }
  }

  function startSoundRename(id: string, label: string) {
    setRenamingSoundId(id)
    setRenameSoundDraft(label)
  }

  function commitSoundRename() {
    if (renamingSoundId) {
      void renameCustomSound(renamingSoundId, renameSoundDraft)
    }
    setRenamingSoundId(null)
  }

  function addUser(event: React.FormEvent) {
    event.preventDefault()
    const trimmedName = name.trim()
    const trimmedEmail = email.trim()
    if (!trimmedName) {
      setPeopleError('Add a name.')
      return
    }
    if (!isValidEmail(trimmedEmail)) {
      setPeopleError('Enter a valid email.')
      return
    }
    const key = guestEmailKey(trimmedEmail)
    if (savedUsers.some((user) => guestEmailKey(user.email) === key)) {
      setPeopleError('That email is already saved.')
      return
    }
    onChangeSavedUsers([
      ...savedUsers,
      { id: crypto.randomUUID(), name: trimmedName, email: trimmedEmail },
    ])
    setName('')
    setEmail('')
    setPeopleError(null)
    setAddingUser(false)
  }

  function removeUser(id: string) {
    onChangeSavedUsers(savedUsers.filter((user) => user.id !== id))
  }

  function toggleHiddenCalendar(id: string) {
    const next = new Set(hidden)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    patch({ hiddenCalendarIds: [...next] })
  }

  async function importLibrary(file: File) {
    setDataError(null)
    try {
      const raw = await readJsonFile(file)
      const body =
        raw &&
        typeof raw === 'object' &&
        'blockLibrary' in (raw as object)
          ? (raw as { blockLibrary: unknown }).blockLibrary
          : raw
      const next = normalizeBlockLibrary(body)
      if (
        !window.confirm(
          'Replace your block library with this file? This cannot be undone from Settings.',
        )
      ) {
        return
      }
      onReplaceBlockLibrary(next)
      onShowNotice?.('Block library imported.')
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Import failed.')
    }
  }

  async function importPlans(file: File) {
    setDataError(null)
    try {
      const raw = await readJsonFile(file)
      if (!raw || typeof raw !== 'object') {
        throw new Error('That file does not look like a plans export.')
      }
      const data = raw as {
        plan?: unknown
        planArchive?: unknown
      }
      const nextPlan = migratePlan(data.plan)
      if (!nextPlan) {
        throw new Error('Could not read Home plans from that file.')
      }
      const nextArchive =
        data.planArchive != null
          ? normalizePlanArchive(data.planArchive)
          : defaultPlanArchive()
      if (
        !window.confirm(
          'Replace Home plans and archived plans with this file? This cannot be undone from Settings.',
        )
      ) {
        return
      }
      onReplacePlan(nextPlan)
      onReplacePlanArchive(nextArchive, { allowDestructive: true })
      onShowNotice?.('Plans imported.')
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Import failed.')
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog modal-dialog-wide settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <h2 id={titleId}>Settings</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="settings-shell">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((section, index) => (
              <button
                key={section.id}
                type="button"
                className={[
                  'settings-nav-item',
                  active === section.id ? 'is-active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ animationDelay: `${index * 35}ms` }}
                onClick={() => setActive(section.id)}
              >
                {section.label}
              </button>
            ))}
          </nav>

          <div className="settings-modal-body" key={active}>
            {active === 'planning' && (
              <section className="settings-section settings-section-enter">
                <h3 className="settings-section-title">New plans</h3>
                <p className="muted settings-section-hint">
                  Defaults for creating new plans.
                </p>
                <div className="settings-field-row">
                  <label className="settings-field">
                    <span>Anchor</span>
                    <select
                      value={settings.defaultAnchorKind}
                      onChange={(e) =>
                        patch({
                          defaultAnchorKind: e.target.value as 'start' | 'end',
                        })
                      }
                    >
                      <option value="end">Ends at</option>
                      <option value="start">Starts at</option>
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Time</span>
                    <TimeScrubInput
                      value={settings.defaultAnchorTime}
                      stepMinutes={settings.timeStepMinutes}
                      aria-label="Default plan time"
                      onChange={(hhmm) =>
                        patch({ defaultAnchorTime: hhmm || '09:00' })
                      }
                    />
                  </label>
                </div>
                <label className="settings-field">
                  <span>Length of custom blocks</span>
                  <div className="settings-inline-input">
                    <input
                      type="number"
                      min={1}
                      max={24 * 60}
                      value={settings.defaultBlockMinutes}
                      onChange={(e) =>
                        patch({
                          defaultBlockMinutes: Number(e.target.value) || 30,
                        })
                      }
                    />
                    <span className="muted">minutes</span>
                  </div>
                </label>
              </section>
            )}

            {active === 'calendar' && (
              <section className="settings-section settings-section-enter">
                <h3 className="settings-section-title">Saved users</h3>
                <p className="muted settings-section-hint">
                  People you can invite when adding a plan to your calendar.
                </p>
                {savedUsers.length === 0 && !addingUser ? (
                  <p className="muted settings-section-empty">
                    No saved users yet.
                  </p>
                ) : savedUsers.length > 0 ? (
                  <ul className="settings-saved-users">
                    {savedUsers.map((user) => (
                      <li key={user.id} className="settings-saved-user">
                        <div className="settings-saved-user-text">
                          <span className="settings-saved-user-name">
                            {user.name.trim() || 'Untitled'}
                          </span>
                          <span className="muted settings-saved-user-email">
                            {user.email}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove ${user.name || user.email}`}
                          onClick={() => removeUser(user.id)}
                        >
                          <TrashIcon />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {addingUser ? (
                  <form className="settings-saved-user-form" onSubmit={addUser}>
                    <label>
                      Name
                      <input
                        value={name}
                        onChange={(e) => {
                          setName(e.target.value)
                          setPeopleError(null)
                        }}
                        autoComplete="name"
                        autoFocus
                      />
                    </label>
                    <label>
                      Email
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value)
                          setPeopleError(null)
                        }}
                        autoComplete="email"
                      />
                    </label>
                    <div className="settings-saved-user-form-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setAddingUser(false)
                          setName('')
                          setEmail('')
                          setPeopleError(null)
                        }}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="btn btn-primary btn-sm">
                        Add
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="settings-text-link"
                    onClick={() => setAddingUser(true)}
                  >
                    Add user
                  </button>
                )}
                {peopleError && (
                  <p className="settings-section-error">{peopleError}</p>
                )}

                <h3 className="settings-section-title settings-section-title-spaced">
                  Default target calendar
                </h3>
                <p className="muted settings-section-hint">
                  When adding blocks to a calendar, this is the default.
                </p>
                <label className="settings-field">
                  <span className="sr-only">Default target calendar</span>
                  <select
                    value={
                      writableCalendars.some((c) => c.id === targetCalendarId)
                        ? targetCalendarId
                        : ''
                    }
                    onChange={(e) => onTargetCalendarChange(e.target.value)}
                    aria-label="Default target calendar"
                  >
                    <option value="">Primary / first writable</option>
                    {writableCalendars.map((cal) => (
                      <option key={cal.id} value={cal.id}>
                        {cal.summary}
                      </option>
                    ))}
                  </select>
                </label>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Hide calendars
                </h3>
                <p className="muted settings-section-hint">
                  Applies across the entire app. A lock marks read-only
                  calendars. Overlay checks in the toolbar stay in sync
                  across devices; hiding a calendar here does not forget
                  that check.
                </p>
                {calendars.length === 0 ? (
                  <p className="muted settings-section-empty">
                    Sign in to load your Google calendars.
                  </p>
                ) : (
                  <ul className="settings-calendar-list">
                    {calendars.map((cal) => (
                      <li key={cal.id} className="settings-calendar-row">
                        <label>
                          <input
                            type="checkbox"
                            checked={!hidden.has(cal.id)}
                            onChange={() => toggleHiddenCalendar(cal.id)}
                          />
                          <span
                            className="settings-calendar-swatch"
                            style={{
                              background: cal.backgroundColor || '#4285f4',
                            }}
                            aria-hidden
                          />
                          <span className="settings-calendar-name">
                            {cal.summary}
                            {cal.primary ? (
                              <span className="muted"> · primary</span>
                            ) : null}
                          </span>
                          {!isCalendarWritable(cal) ? (
                            <span
                              className="settings-calendar-access"
                              title="Read-only"
                              aria-hidden
                            >
                              <ReadOnlyIcon />
                            </span>
                          ) : null}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {active === 'interface' && (
              <section className="settings-section settings-section-enter">
                <h3 className="settings-section-title">Time & duration step</h3>
                <p className="muted settings-section-hint">
                  Scrubbing and time inputs snap to this grid.
                </p>
                <label className="settings-field">
                  <span className="sr-only">Step size</span>
                  <select
                    value={settings.timeStepMinutes}
                    onChange={(e) => {
                      const n = Number(e.target.value) as TimeStepMinutes
                      if (!TIME_STEP_MINUTES_OPTIONS.includes(n)) return
                      patch({ timeStepMinutes: n })
                    }}
                    aria-label="Time and duration step"
                  >
                    {TIME_STEP_MINUTES_OPTIONS.map((mins) => (
                      <option key={mins} value={mins}>
                        {mins === 1 ? '1 minute' : `${mins} minutes`}
                      </option>
                    ))}
                  </select>
                </label>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Text size
                </h3>
                <p className="muted settings-section-hint">
                  Scales text across the whole app; the middle stop is the
                  default.
                </p>
                <div className="settings-field">
                  <div className="settings-slider">
                    <input
                      type="range"
                      min={0}
                      max={FONT_SCALE_OPTIONS.length - 1}
                      step={1}
                      value={FONT_SCALE_OPTIONS.indexOf(settings.fontScale)}
                      aria-label="Text size"
                      aria-valuetext={`${Math.round(settings.fontScale * 100)}%${settings.fontScale === 1 ? ' (default)' : ''}`}
                      onChange={(e) => {
                        const scale =
                          FONT_SCALE_OPTIONS[Number(e.target.value)]
                        if (scale == null) return
                        patch({ fontScale: scale })
                      }}
                    />
                    <div className="settings-slider-ticks" aria-hidden>
                      {FONT_SCALE_OPTIONS.map((scale: FontScale) => (
                        <span
                          key={scale}
                          className={
                            scale === settings.fontScale ? 'is-active' : ''
                          }
                        />
                      ))}
                    </div>
                  </div>
                  <div className="settings-slider-labels">
                    <span className="muted">Smaller</span>
                    <span className="muted">
                      {settings.fontScale === 1
                        ? 'Default'
                        : `${Math.round(settings.fontScale * 100)}%`}
                    </span>
                    <span className="muted">Larger</span>
                  </div>
                </div>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Undo windows
                </h3>
                <p className="muted settings-section-hint">
                  How long the Undo action stays available — 0s disables undo.
                </p>
                <div className="settings-field-row">
                  <label className="settings-field">
                    <span>Quick undo</span>
                    <div className="settings-inline-input">
                      <input
                        type="number"
                        min={0}
                        max={120}
                        value={settings.quickUndoSeconds}
                        onChange={(e) =>
                          patch({
                            quickUndoSeconds: Number(e.target.value) || 0,
                          })
                        }
                      />
                      <span className="muted">sec</span>
                    </div>
                    <span className="muted settings-field-note">
                      Blocks, delays, archive, stack moves
                    </span>
                  </label>
                  <label className="settings-field">
                    <span>Major undo</span>
                    <div className="settings-inline-input">
                      <input
                        type="number"
                        min={0}
                        max={300}
                        value={settings.majorUndoSeconds}
                        onChange={(e) =>
                          patch({
                            majorUndoSeconds: Number(e.target.value) || 0,
                          })
                        }
                      />
                      <span className="muted">sec</span>
                    </div>
                    <span className="muted settings-field-note">
                      Plans, defaults, folders, categories
                    </span>
                  </label>
                </div>
              </section>
            )}

            {active === 'execution' && (
              <section className="settings-section settings-section-enter">
                <h3 className="settings-section-title">Run auto-end</h3>
                <p className="muted settings-section-hint">
                  After the last active block finishes, the running plan ends
                  automatically after this much time.
                </p>
                <label className="settings-field">
                  <span>Auto-end after</span>
                  <div className="settings-inline-input">
                    <input
                      type="number"
                      min={1}
                      max={24}
                      value={settings.executionAutoEndHours}
                      onChange={(e) =>
                        patch({
                          executionAutoEndHours: Number(e.target.value) || 2,
                        })
                      }
                    />
                    <span className="muted">hours</span>
                  </div>
                </label>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Alarms
                </h3>
                <p className="muted settings-section-hint">
                  Blocks can have alarms while a plan runs on iPhone. This is
                  the sound they use unless an alarm overrides it.
                </p>
                <label className="settings-field">
                  <span>Default alarm sound</span>
                  <div className="settings-inline-input settings-sound-row">
                    <select
                      value={
                        resolveAlarmSound(settings.defaultAlarmSoundId)
                          ? settings.defaultAlarmSoundId
                          : DEFAULT_ALARM_SOUND_ID
                      }
                      onChange={(e) =>
                        patch({ defaultAlarmSoundId: e.target.value })
                      }
                      aria-label="Default alarm sound"
                    >
                      {ALARM_SOUNDS.map((sound) => (
                        <option key={sound.id} value={sound.id}>
                          {sound.label}
                        </option>
                      ))}
                      {Object.entries(customSounds).length > 0 && (
                        <optgroup label="My sounds">
                          {Object.entries(customSounds).map(([id, meta]) => (
                            <option key={id} value={id}>
                              {meta.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    <SoundPreviewButton
                      soundId={settings.defaultAlarmSoundId}
                    />
                  </div>
                </label>
                {isIOS() && (
                  <div className="settings-field">
                    <div className="settings-inline-input">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={testingAlarm}
                        onClick={onTestAlarm}
                      >
                        {testingAlarm ? 'Scheduling…' : 'Test alarm'}
                      </button>
                      <span className="muted">
                        Fires a real alarm {TEST_ALARM_LEAD_SECONDS} seconds
                        out with the default sound — leave the app or lock the
                        screen to see how it arrives.
                      </span>
                    </div>
                    <div className="settings-inline-input">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={testingSpike}
                        onClick={onSpikeLibrarySoundsTest}
                      >
                        {testingSpike
                          ? 'Scheduling…'
                          : 'Test Library/Sounds alarm'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={onSpikeLibrarySoundsPreview}
                      >
                        Preview spike tone
                      </button>
                      <span className="muted">
                        Spike: synthesizes a distinctive tone into
                        Library/Sounds and fires a real alarm with it —
                        verifies whether AlarmKit plays sounds that aren't in
                        the app bundle.
                      </span>
                    </div>
                  </div>
                )}

                <h3 className="settings-section-title settings-section-title-spaced">
                  Custom alarm sounds
                </h3>
                <p className="muted settings-section-hint">
                  Custom alerts can be up to 30 seconds (if you submit
                  longer files, Time Block can trim them for you). Alarms
                  only fire on the iPhone app, but you can customize the
                  available alarms here.
                </p>
                {Object.keys(customSounds).length === 0 &&
                !uploadingSound ? (
                  <p className="muted settings-section-empty">
                    No custom sounds yet.
                  </p>
                ) : (
                  <ul className="settings-saved-users">
                    {Object.entries(customSounds)
                      .sort(([, a], [, b]) =>
                        a.createdAt.localeCompare(b.createdAt),
                      )
                      .map(([id, meta]) => (
                        <li key={id} className="settings-saved-user">
                          <div className="settings-sound-main">
                            {renamingSoundId === id ? (
                              <input
                                className="settings-sound-rename"
                                value={renameSoundDraft}
                                aria-label={`Rename ${meta.label}`}
                                autoFocus
                                onChange={(e) =>
                                  setRenameSoundDraft(e.target.value)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitSoundRename()
                                  if (e.key === 'Escape')
                                    setRenamingSoundId(null)
                                }}
                                onBlur={commitSoundRename}
                              />
                            ) : (
                              <>
                                <span className="settings-saved-user-name">
                                  {meta.label}
                                </span>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  aria-label={`Rename ${meta.label}`}
                                  onClick={() =>
                                    startSoundRename(id, meta.label)
                                  }
                                >
                                  <EditIcon />
                                </button>
                              </>
                            )}
                          </div>
                          <span className="muted settings-sound-duration">
                            {soundPreview?.soundId === id
                              ? `${formatSoundDuration(
                                  soundPreview.elapsedSeconds,
                                )}/${formatSoundDuration(meta.durationSeconds)}`
                              : formatSoundDuration(meta.durationSeconds)}
                          </span>
                          <SoundPreviewButton soundId={id} />
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Delete ${meta.label}`}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Delete "${meta.label}"? Alarms using it will fall back to the default sound.`,
                                )
                              ) {
                                void deleteCustomSound(id)
                              }
                            }}
                          >
                            <TrashIcon />
                          </button>
                        </li>
                      ))}
                    {uploadingSound && (
                      <li
                        className="settings-saved-user settings-sound-pending"
                        aria-busy="true"
                      >
                        <div className="settings-sound-main">
                          <span className="settings-saved-user-name">
                            {pendingSoundLabel}
                          </span>
                        </div>
                        <span className="skeleton-bar" />
                      </li>
                    )}
                  </ul>
                )}
                <button
                  type="button"
                  className="settings-text-link"
                  disabled={uploadingSound}
                  onClick={() => soundFileRef.current?.click()}
                >
                  {uploadingSound ? 'Adding…' : 'Add sound'}
                </button>
                <input
                  ref={soundFileRef}
                  type="file"
                  accept="audio/*"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void onPickSoundFile(file)
                  }}
                />
                {soundError && (
                  <p className="settings-section-error">{soundError}</p>
                )}

                <h3 className="settings-section-title settings-section-title-spaced">
                  Live Activity
                </h3>
                <p className="muted settings-section-hint">
                  Show the current block and upcoming alarms on your iPhone
                  lock screen while a plan runs.
                </p>
                <label className="settings-field settings-checkbox-field">
                  <input
                    type="checkbox"
                    checked={settings.executionLiveActivityEnabled}
                    onChange={(e) =>
                      patch({ executionLiveActivityEnabled: e.target.checked })
                    }
                  />
                  <span>Show Live Activity while a plan runs</span>
                </label>
              </section>
            )}

            {active === 'app' && (
              <section className="settings-section settings-section-enter">
                <h3 className="settings-section-title">Export & import</h3>
                <p className="muted settings-section-hint">
                  Download JSON backups, or replace local synced data from a
                  file. Imports overwrite what you have now.
                </p>

                <div className="settings-data-card">
                  <div>
                    <strong>Block library</strong>
                    <p className="muted">
                      Categories and reusable blocks
                      {blockLibrary.categories.length === 0
                        ? ' — empty'
                        : ` — ${blockLibrary.categories.length} categor${
                            blockLibrary.categories.length === 1 ? 'y' : 'ies'
                          } · ${libraryBlockCount} block${
                            libraryBlockCount === 1 ? '' : 's'
                          }`}
                    </p>
                  </div>
                  <div className="settings-data-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        downloadJson('time-block-library.json', {
                          format: 'time-block-library',
                          version: 1,
                          exportedAt: new Date().toISOString(),
                          blockLibrary,
                        })
                        onShowNotice?.('Block library exported.')
                      }}
                    >
                      Export
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => libraryFileRef.current?.click()}
                    >
                      Import
                    </button>
                    <input
                      ref={libraryFileRef}
                      type="file"
                      accept="application/json,.json"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (file) void importLibrary(file)
                      }}
                    />
                  </div>
                </div>

                <div className="settings-data-card">
                  <div>
                    <strong>Plans</strong>
                    <p className="muted">
                      Home plans plus archived plans
                      {` — ${plan.groups.length} plan${
                        plan.groups.length === 1 ? '' : 's'
                      } · ${archivedPlanCount} archived plan${
                        archivedPlanCount === 1 ? '' : 's'
                      }`}
                    </p>
                  </div>
                  <div className="settings-data-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        downloadJson('time-block-plans.json', {
                          format: 'time-block-plans',
                          version: 1,
                          exportedAt: new Date().toISOString(),
                          plan,
                          planArchive,
                        })
                        onShowNotice?.('Plans exported.')
                      }}
                    >
                      Export
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => plansFileRef.current?.click()}
                    >
                      Import
                    </button>
                    <input
                      ref={plansFileRef}
                      type="file"
                      accept="application/json,.json"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (file) void importPlans(file)
                      }}
                    />
                  </div>
                </div>
                {dataError && (
                  <p className="settings-section-error">{dataError}</p>
                )}

                <h3 className="settings-section-title settings-section-title-spaced">
                  Session diagnostics
                </h3>
                <p className="muted settings-section-hint">
                  Token and scope details for debugging Google sign-in.
                </p>
                {authDiagnostics ? (
                  <AuthSessionDiagnostics
                    diagnostics={authDiagnostics}
                    signedIn={authSignedIn ?? false}
                    testBusy={authTestRefreshBusy}
                    onTestRefresh={onAuthTestRefresh}
                  />
                ) : (
                  <p className="muted settings-section-empty">
                    Diagnostics unavailable until Google auth has started.
                  </p>
                )}

                <h3 className="settings-section-title settings-section-title-spaced">
                  Alarm diagnostics
                </h3>
                <p className="muted settings-section-hint">
                  Persistent local evidence for alarm scheduling and
                  reconciliation on this device.
                </p>
                <AlarmDiagnostics onShowNotice={onShowNotice} />
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
