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
import { ReadOnlyIcon, StarIcon, TrashIcon } from './icons'
import { useFixedMenu } from '../hooks/useFixedMenu'
import { FixedMenuPortal } from './FixedMenuPortal'
import { attachReorderDragListeners } from '../lib/reorderDrag'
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
import {
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  THEME_OPTIONS,
  type ThemePreference,
} from '../lib/theme'
import {
  CLOCK_FORMAT_OPTIONS,
  formatClockTime,
  resolveClockFormat,
  type ClockFormat,
} from '../lib/clockFormat'

/** Sample time rendered under each clock-format option ("9:30 PM" / "21:30" / "9:30p"). */
const CLOCK_FORMAT_SAMPLE = new Date(2020, 0, 1, 21, 30)
import { TimeScrubInput } from './TimeScrubInput'
import { SoundPreviewButton } from './SoundPreviewButton'
import {
  countAlarmSoundUses,
  DEFAULT_ALARM_SOUND_ID,
  effectiveAlarmSoundId,
  orderedAlarmSounds,
  type AlarmSound,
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
  type CustomSoundMeta,
} from '../lib/customSounds'
import {
  getSoundPreviewState,
  subscribeSoundPreview,
} from '../lib/soundPreview'
import { isAnyMenuOpen } from '../lib/menuDismiss'

type SettingsSectionId =
  | 'planning'
  | 'calendar'
  | 'interface'
  | 'execution'
  | 'app'

export type AccountDeletionUiState = {
  phase:
    | 'idle'
    | 'checking'
    | 'checkingPending'
    | 'ready'
    | 'reauthenticating'
    | 'deleting'
    | 'pending'
    | 'localCleanup'
    | 'cleaningLocal'
    | 'complete'
  error?: string
}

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
  accountDeletion: AccountDeletionUiState
  accountDeletionLocked: boolean
  onPreflightAccountDeletion: () => void
  onConfirmAccountDeletion: () => void
  onRetryAccountDeletion: () => void
  onClose: () => void
}

const SECTIONS: { id: SettingsSectionId; label: string }[] = [
  { id: 'interface', label: 'Interface' },
  { id: 'planning', label: 'Planning' },
  { id: 'calendar', label: 'Calendars' },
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
  accountDeletion,
  accountDeletionLocked,
  onPreflightAccountDeletion,
  onConfirmAccountDeletion,
  onRetryAccountDeletion,
  onClose,
}: SettingsModalProps) {
  const [active, setActive] = useState<SettingsSectionId>('interface')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [addingUser, setAddingUser] = useState(false)
  const [peopleError, setPeopleError] = useState<string | null>(null)
  const [dataError, setDataError] = useState<string | null>(null)
  const [uploadingSound, setUploadingSound] = useState(false)
  const [soundError, setSoundError] = useState<string | null>(null)
  const [showDeleteAccount, setShowDeleteAccount] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  useEffect(() => {
    if (accountDeletion.phase !== 'ready') setDeleteConfirmation('')
  }, [accountDeletion.phase])
  const [pendingSoundLabel, setPendingSoundLabel] = useState('')
  const [renamingSoundId, setRenamingSoundId] = useState<string | null>(null)
  const [renameSoundDraft, setRenameSoundDraft] = useState('')
  const [alarmDragIndex, setAlarmDragIndex] = useState<number | null>(null)
  const [alarmDropIndex, setAlarmDropIndex] = useState<number | null>(null)
  const alarmDropIndexRef = useRef<number | null>(null)
  const alarmListRef = useRef<HTMLUListElement>(null)
  const customSounds = useSyncExternalStore(
    subscribeCustomSounds,
    getCustomSounds,
  )
  const soundPreview = useSyncExternalStore(
    subscribeSoundPreview,
    getSoundPreviewState,
  )
  const theme = useSyncExternalStore(subscribeTheme, getThemePreference)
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
  const alarmSounds = useMemo(
    () => orderedAlarmSounds(settings.alarmSoundOrder, customSounds),
    [settings.alarmSoundOrder, customSounds],
  )
  const defaultSoundId = effectiveAlarmSoundId(
    undefined,
    settings.defaultAlarmSoundId,
  )

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function patch(partial: Partial<UserSettings>) {
    onChangeSettings(normalizeUserSettings({ ...settings, ...partial }))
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

  function alarmLineIndexFromY(clientY: number): number {
    const list = alarmListRef.current
    if (!list) return 0
    const rows = list.querySelectorAll<HTMLElement>('[data-alarm-index]')
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i]!.getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) return i
    }
    return rows.length
  }

  function commitAlarmOrder(fromIndex: number, insertIndex: number) {
    const ids = alarmSounds.map((sound) => sound.id)
    let toIndex = insertIndex
    if (fromIndex < insertIndex) toIndex -= 1
    if (toIndex === fromIndex || fromIndex < 0 || fromIndex >= ids.length) {
      return
    }
    const [moved] = ids.splice(fromIndex, 1)
    if (!moved) return
    ids.splice(toIndex, 0, moved)
    patch({ alarmSoundOrder: ids })
  }

  function beginAlarmDrag(e: React.PointerEvent<HTMLElement>, index: number) {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    attachReorderDragListeners({
      handle: e.currentTarget,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      shouldAbortMove: (dx, dy) => Math.abs(dy) < Math.abs(dx),
      onActivate: () => {
        alarmDropIndexRef.current = index
        setAlarmDragIndex(index)
        setAlarmDropIndex(index)
        document.body.classList.add('is-task-reordering')
      },
      onMove: (ev) => {
        const next = alarmLineIndexFromY(ev.clientY)
        if (alarmDropIndexRef.current !== next) {
          alarmDropIndexRef.current = next
          setAlarmDropIndex(next)
        }
      },
      onEnd: (_ev, didActivate) => {
        const insertAt = alarmDropIndexRef.current
        document.body.classList.remove('is-task-reordering')
        setAlarmDragIndex(null)
        setAlarmDropIndex(null)
        alarmDropIndexRef.current = null
        if (didActivate && insertAt != null) {
          commitAlarmOrder(index, insertAt)
        }
      },
      autoScroll: true,
      onAutoScroll: (clientY) => {
        const next = alarmLineIndexFromY(clientY)
        if (alarmDropIndexRef.current !== next) {
          alarmDropIndexRef.current = next
          setAlarmDropIndex(next)
        }
      },
    })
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
                  Auto-sync
                </h3>
                <p className="muted settings-section-hint">
                  After adding a plan to your calendar, Time Block can keep
                  calendar events up to date automatically. This setting turns
                  auto-sync on by default.
                </p>
                <label className="settings-field settings-checkbox-field">
                  <input
                    type="checkbox"
                    checked={settings.calendarAutoSyncDefaultEnabled}
                    onChange={(e) =>
                      patch({
                        calendarAutoSyncDefaultEnabled: e.target.checked,
                      })
                    }
                  />
                  <span>Auto-sync on by default</span>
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
                <h3 className="settings-section-title">Appearance</h3>
                <p className="muted settings-section-hint">
                  Light, dark, or follow the system setting. Applies to this
                  device only.
                </p>
                <div className="settings-field">
                  <div className="segmented segmented-3" aria-label="Appearance">
                    {THEME_OPTIONS.map((option: ThemePreference) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={theme === option}
                        className={theme === option ? 'active' : ''}
                        onClick={() => setThemePreference(option)}
                      >
                        {option === 'system'
                          ? 'System'
                          : option === 'light'
                            ? 'Light'
                            : 'Dark'}
                      </button>
                    ))}
                  </div>
                </div>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Clock format
                </h3>
                <p className="muted settings-section-hint">
                  How times render on blocks, the calendar, and alarm lists.
                  Follows this device until you choose.
                </p>
                <div className="settings-field">
                  <div className="segmented segmented-3" aria-label="Clock format">
                    {CLOCK_FORMAT_OPTIONS.map((option: ClockFormat) => (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={
                          resolveClockFormat(settings.clockFormat) === option
                        }
                        className={
                          resolveClockFormat(settings.clockFormat) === option
                            ? 'active'
                            : ''
                        }
                        onClick={() => patch({ clockFormat: option })}
                      >
                        {option === '12h'
                          ? '12-hour'
                          : option === '24h'
                            ? '24-hour'
                            : 'Compact'}
                        <span className="segmented-example">
                          {formatClockTime(CLOCK_FORMAT_SAMPLE, option)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <h3 className="settings-section-title settings-section-title-spaced">
                  Time & duration step
                </h3>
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
                  <div className="settings-slider-labels" aria-hidden>
                    {FONT_SCALE_OPTIONS.map((scale: FontScale) => (
                      <span
                        key={scale}
                        className={
                          scale === settings.fontScale ? 'is-active' : ''
                        }
                      >
                        {Math.round(scale * 100)}%
                      </span>
                    ))}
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
                <h3 className="settings-section-title">Alarms</h3>
                <ul className="settings-saved-users" ref={alarmListRef}>
                  {alarmSounds.map((sound, index) => {
                    const meta = customSounds[sound.id]
                    const suppressDropLine =
                      alarmDragIndex == null ||
                      alarmDropIndex == null ||
                      alarmDropIndex === alarmDragIndex ||
                      alarmDropIndex === alarmDragIndex + 1
                    return (
                      <AlarmSoundRow
                        key={sound.id}
                        sound={sound}
                        index={index}
                        meta={meta}
                        isDefault={sound.id === defaultSoundId}
                        renaming={renamingSoundId === sound.id}
                        renameDraft={renameSoundDraft}
                        previewElapsed={
                          soundPreview?.soundId === sound.id
                            ? soundPreview.elapsedSeconds
                            : null
                        }
                        dragging={alarmDragIndex === index}
                        dropLineBefore={
                          !suppressDropLine && alarmDropIndex === index
                        }
                        dropLineAfter={
                          !suppressDropLine &&
                          index === alarmSounds.length - 1 &&
                          alarmDropIndex === alarmSounds.length
                        }
                        onDragPointerDown={(e) => beginAlarmDrag(e, index)}
                        onRenameDraftChange={setRenameSoundDraft}
                        onRenameCommit={commitSoundRename}
                        onRenameCancel={() => setRenamingSoundId(null)}
                        onSetDefault={() =>
                          patch({ defaultAlarmSoundId: sound.id })
                        }
                        onStartRename={() =>
                          meta && startSoundRename(sound.id, meta.label)
                        }
                        onDelete={() => {
                          if (!meta) return
                          const isDefault =
                            settings.defaultAlarmSoundId === sound.id
                          const uses = countAlarmSoundUses(sound.id, {
                            plan,
                            blockLibrary,
                            planArchive,
                          })
                          const roles: string[] = []
                          if (isDefault)
                            roles.push('the default alarm sound')
                          if (uses > 0)
                            roles.push(
                              `used by ${uses} alarm${uses === 1 ? '' : 's'}`,
                            )
                          const detail = roles.length
                            ? ` It's ${roles.join(' and ')}.`
                            : ''
                          const fallback = isDefault
                            ? ' The default becomes Vibrate only.'
                            : uses > 0
                              ? ' Those alarms fall back to the default sound.'
                              : ''
                          if (
                            window.confirm(
                              `Delete "${meta.label}"?${detail}${fallback}`,
                            )
                          ) {
                            void deleteCustomSound(sound.id)
                            if (isDefault) {
                              patch({
                                defaultAlarmSoundId: DEFAULT_ALARM_SOUND_ID,
                              })
                            }
                          }
                        }}
                      />
                    )
                  })}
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
                <button
                  type="button"
                  className="settings-text-link"
                  disabled={uploadingSound}
                  onClick={() => soundFileRef.current?.click()}
                >
                  {uploadingSound ? 'Adding…' : 'Add custom alarm'}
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
                <p className="muted settings-section-hint">
                  Limited to 30 seconds, but Time Block can trim longer files
                  for you.
                </p>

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

                <h3 className="settings-section-title settings-section-title-spaced">
                  Run auto-end
                </h3>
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
                <AlarmDiagnostics
                  defaultAlarmSoundId={settings.defaultAlarmSoundId}
                  onShowNotice={onShowNotice}
                />

                <h3 className="settings-section-title settings-section-title-spaced">
                  Delete account
                </h3>
                {accountDeletion.phase === 'complete' ? (
                  <p className="muted settings-section-hint">
                    Account deletion and local cleanup completed.
                  </p>
                ) : accountDeletionLocked ? (
                  <div className="settings-delete-card">
                    <p>
                      Deletion is not complete yet. Keep this account signed in
                      on this device and retry to finish the remaining cleanup.
                    </p>
                    {accountDeletion.error && (
                      <p className="settings-section-error" role="alert">
                        {accountDeletion.error}
                      </p>
                    )}
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={
                        accountDeletion.phase === 'checkingPending' ||
                        accountDeletion.phase === 'deleting' ||
                        accountDeletion.phase === 'cleaningLocal'
                      }
                      onClick={onRetryAccountDeletion}
                    >
                      {accountDeletion.phase === 'checkingPending'
                        ? 'Checking deletion…'
                        : accountDeletion.phase === 'localCleanup'
                          ? 'Retry local cleanup'
                          : accountDeletion.phase === 'cleaningLocal'
                            ? 'Cleaning up…'
                            : accountDeletion.phase === 'deleting'
                              ? 'Deleting…'
                              : 'Retry deletion'}
                    </button>
                  </div>
                ) : (
                  <>
                    <p className="muted settings-section-hint">
                      Permanently remove your Time Block account and synced
                      data. Export your plans or block library first if you
                      want a copy.
                    </p>
                    {!showDeleteAccount ? (
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        onClick={() => setShowDeleteAccount(true)}
                      >
                        Delete account…
                      </button>
                    ) : (
                      <div className="settings-delete-card">
                        <p>
                          This deletes your synced plans, block library,
                          archived plans, synced settings, uploaded custom alarm
                          sounds, sign-in/account data, and Live Activity
                          operational data.
                        </p>
                        <p>
                          Google Calendar events created by Time Block will
                          remain in Google Calendar. Manage or delete those
                          events there separately. Time Block will also lose
                          the tracking data that identifies which events it
                          previously created.
                        </p>
                        <p>
                          A Live Activity on another offline device may stay
                          visible until that device reconnects or iOS expires
                          it.
                        </p>
                        {accountDeletion.error && (
                          <p className="settings-section-error" role="alert">
                            {accountDeletion.error}
                          </p>
                        )}
                        {accountDeletion.phase === 'ready' ? (
                          <>
                            <label className="settings-delete-confirm">
                              Type <strong>DELETE</strong> to continue
                              <input
                                autoComplete="off"
                                value={deleteConfirmation}
                                onChange={(event) =>
                                  setDeleteConfirmation(event.target.value)
                                }
                                aria-label="Type DELETE to confirm account deletion"
                              />
                            </label>
                            <button
                              type="button"
                              className="btn btn-danger"
                              disabled={deleteConfirmation !== 'DELETE'}
                              onClick={onConfirmAccountDeletion}
                            >
                              Continue with Google verification
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={
                              accountDeletion.phase === 'checking' ||
                              accountDeletion.phase === 'reauthenticating' ||
                              accountDeletion.phase === 'deleting'
                            }
                            onClick={onPreflightAccountDeletion}
                          >
                            {accountDeletion.phase === 'checking'
                              ? 'Checking service…'
                              : accountDeletion.phase === 'reauthenticating'
                                ? 'Verifying with Google…'
                                : accountDeletion.phase === 'deleting'
                                  ? 'Deleting…'
                                  : 'Check availability'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={
                            accountDeletion.phase === 'checking' ||
                            accountDeletion.phase === 'reauthenticating' ||
                            accountDeletion.phase === 'deleting' ||
                            accountDeletionLocked
                          }
                          onClick={() => {
                            setShowDeleteAccount(false)
                            setDeleteConfirmation('')
                          }}
                        >
                          Cancel
                        </button>
                        <p className="muted settings-section-hint">
                          A small amount of service data and backups may remain
                          for their normal retention period. Need help?{' '}
                          <a href="mailto:privacy@timeblock.day">
                            Contact privacy support
                          </a>
                          .
                        </p>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function AlarmSoundRow({
  sound,
  index,
  meta,
  isDefault,
  renaming,
  renameDraft,
  previewElapsed,
  dragging,
  dropLineBefore,
  dropLineAfter,
  onDragPointerDown,
  onRenameDraftChange,
  onRenameCommit,
  onRenameCancel,
  onSetDefault,
  onStartRename,
  onDelete,
}: {
  sound: AlarmSound
  index: number
  meta?: CustomSoundMeta
  isDefault: boolean
  renaming: boolean
  renameDraft: string
  previewElapsed: number | null
  dragging: boolean
  dropLineBefore: boolean
  dropLineAfter: boolean
  onDragPointerDown: (e: React.PointerEvent<HTMLElement>) => void
  onRenameDraftChange: (value: string) => void
  onRenameCommit: () => void
  onRenameCancel: () => void
  onSetDefault: () => void
  onStartRename: () => void
  onDelete: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useFixedMenu({
    open: menuOpen,
    align: 'end',
    onClose: () => setMenuOpen(false),
  })

  return (
    <li
      data-alarm-index={index}
      className={[
        'settings-saved-user',
        'settings-alarm-row',
        dragging ? 'is-dragging' : '',
        dropLineBefore ? 'drop-line-before' : '',
        dropLineAfter ? 'drop-line-after' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div
        className="settings-sound-main settings-alarm-main"
        onPointerDown={renaming ? undefined : onDragPointerDown}
      >
        {renaming ? (
          <input
            className="settings-sound-rename"
            value={renameDraft}
            aria-label={`Rename ${sound.label}`}
            autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onRenameDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onRenameCommit()
              if (e.key === 'Escape') onRenameCancel()
            }}
            onBlur={onRenameCommit}
          />
        ) : (
          <>
            <span className="settings-saved-user-name">{sound.label}</span>
            {isDefault && (
              <span
                className="settings-alarm-default"
                role="img"
                aria-label="Default alarm sound"
                title="Default alarm sound"
              >
                <StarIcon />
              </span>
            )}
          </>
        )}
      </div>
      {meta && (
        <span className="muted settings-sound-duration">
          {previewElapsed != null
            ? `${formatSoundDuration(previewElapsed)}/${formatSoundDuration(
                meta.durationSeconds,
              )}`
            : formatSoundDuration(meta.durationSeconds)}
        </span>
      )}
      <SoundPreviewButton soundId={sound.id} />
      <div className="task-new-menu settings-alarm-menu" ref={menuRef}>
        <button
          type="button"
          ref={menu.triggerRef}
          className="icon-btn"
          aria-label={`Options for ${sound.label}`}
          aria-expanded={menuOpen}
          aria-haspopup="true"
          onClick={() => setMenuOpen((open) => !open)}
        >
          ···
        </button>
        <FixedMenuPortal
          open={menuOpen}
          dropdownRef={menu.dropdownRef}
          style={menu.style}
          className="task-new-menu-dropdown is-over-modal"
        >
          <button
            type="button"
            role="menuitem"
            className="calendar-menu-item"
            disabled={isDefault}
            onClick={() => {
              setMenuOpen(false)
              onSetDefault()
            }}
          >
            Set as default
          </button>
          {meta && (
            <>
              <div className="calendar-menu-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onStartRename()
                }}
              >
                Rename
              </button>
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  onDelete()
                }}
              >
                Delete
              </button>
            </>
          )}
        </FixedMenuPortal>
      </div>
    </li>
  )
}
