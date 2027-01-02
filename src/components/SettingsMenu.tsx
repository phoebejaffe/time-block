import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BlockLibraryModal } from './BlockLibraryModal'
import { FixedMenuPortal } from './FixedMenuPortal'
import {
  SettingsModal,
  type AccountDeletionUiState,
} from './SettingsModal'
export type { AccountDeletionUiState } from './SettingsModal'
import type { BlockLibrary, Plan } from '../lib/tasks'
import type {
  PlanArchive,
  PlanArchiveChangeOptions,
  PlanArchiveUpdate,
} from '../lib/planArchive'
import type { SavedCalendarUser } from '../lib/savedCalendarUsers'
import type { NoticeOptions } from '../lib/notice'
import type { SessionDiagnostics } from '../lib/google'
import type { GoogleCalendar } from '../lib/calendarApi'
import type { UserSettings } from '../lib/userSettings'
import { hardReloadApp } from '../lib/hardReload'
import { isIOS } from '../lib/platform'
import {
  isScreenshotDemoMode,
  screenshotDemoStep,
} from '../lib/screenshotDemo'
import { openChangelog } from '../lib/changelog'
import { openHelp } from '../lib/helpModal'
import { problemReportsAvailable } from '../lib/problemReports'
import { ReportProblemModal } from './ReportProblemModal'
import { useFixedMenu } from '../hooks/useFixedMenu'
import {
  getThemePreference,
  setThemePreference,
  subscribeTheme,
  THEME_OPTIONS,
  type ThemePreference,
} from '../lib/theme'

type SettingsMenuProps = {
  busy?: boolean
  signedIn?: boolean
  onSignIn?: () => void
  onSignOut?: () => void
  authDiagnostics?: SessionDiagnostics
  authSignedIn?: boolean
  authTestRefreshBusy?: boolean
  onAuthTestRefresh?: () => void
  blockLibrary: BlockLibrary
  onReplaceBlockLibrary: (library: BlockLibrary) => void
  onOpenArchivedPlans?: () => void
  plan: Plan
  onReplacePlan: (plan: Plan) => void
  planArchive: PlanArchive
  onReplacePlanArchive: (
    update: PlanArchiveUpdate,
    options?: PlanArchiveChangeOptions,
  ) => void
  onShowNotice?: (text: string, options?: NoticeOptions) => void
  onClearNotice?: () => void
  savedCalendarUsers: SavedCalendarUser[]
  onReplaceSavedCalendarUsers: (users: SavedCalendarUser[]) => void
  settings: UserSettings
  onReplaceSettings: (settings: UserSettings) => void
  targetCalendarId: string
  onTargetCalendarChange: (id: string) => void
  calendars: GoogleCalendar[]
  writableCalendars: GoogleCalendar[]
  /** Show the unread dot on "What's new". */
  changelogUnread?: boolean
  accountDeletion: AccountDeletionUiState
  accountDeletionLocked: boolean
  onPreflightAccountDeletion: () => void
  onConfirmAccountDeletion: () => void
  onRetryAccountDeletion: () => void
}

const SHARE_APP_URL = 'https://timeblock.day/'

function formatBuildTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const date = `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`
  const time = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(d)
  return `Build time: ${date} at ${time}`
}

export function SettingsMenu({
  busy,
  signedIn,
  onSignIn,
  onSignOut,
  authDiagnostics,
  authSignedIn,
  authTestRefreshBusy,
  onAuthTestRefresh,
  blockLibrary,
  onReplaceBlockLibrary,
  onOpenArchivedPlans,
  plan,
  onReplacePlan,
  planArchive,
  onReplacePlanArchive,
  onShowNotice,
  onClearNotice,
  savedCalendarUsers,
  onReplaceSavedCalendarUsers,
  settings,
  onReplaceSettings,
  targetCalendarId,
  onTargetCalendarChange,
  calendars,
  writableCalendars,
  changelogUnread = false,
  accountDeletion,
  accountDeletionLocked,
  onPreflightAccountDeletion,
  onConfirmAccountDeletion,
  onRetryAccountDeletion,
}: SettingsMenuProps) {
  const screenshotStep = isScreenshotDemoMode() ? screenshotDemoStep() : null
  const [open, setOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(screenshotStep === 'library')
  const [settingsOpen, setSettingsOpen] = useState(screenshotStep === 'settings')
  const [reportProblemOpen, setReportProblemOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const menu = useFixedMenu({
    open,
    align: 'start',
    constrainHeight: true,
    onClose: () => setOpen(false),
  })
  const theme = useSyncExternalStore(subscribeTheme, getThemePreference)
  const buildTime = useMemo(() => formatBuildTime(__BUILD_TIME__), [])

  async function shareAppLink() {
    try {
      await navigator.clipboard.writeText(SHARE_APP_URL)
      onShowNotice?.('Link copied.')
    } catch {
      onShowNotice?.("Couldn't copy the link.")
    }
  }

  return (
    <div className="settings-menu" ref={menuRef}>
      <button
        type="button"
        ref={menu.triggerRef}
        className="btn btn-text btn-icon"
        aria-label="Menu"
        aria-expanded={open}
        aria-haspopup="true"
        title="Menu"
        onClick={() => setOpen((v) => !v)}
      >
        <MenuIcon />
      </button>
      <FixedMenuPortal
        open={open}
        dropdownRef={menu.dropdownRef}
        style={menu.style}
        className="settings-menu-dropdown"
      >
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setOpen(false)
            setLibraryOpen(true)
          }}
        >
          Block library
        </button>
        {onOpenArchivedPlans && (
          <button
            type="button"
            role="menuitem"
            className="calendar-menu-item"
            onClick={() => {
              setOpen(false)
              onOpenArchivedPlans()
            }}
          >
            Archived plans
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setOpen(false)
            setSettingsOpen(true)
          }}
        >
          Settings
        </button>
        <div className="settings-menu-theme" role="group" aria-label="Appearance">
          <div className="segmented segmented-3">
            {THEME_OPTIONS.map((option: ThemePreference) => (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={theme === option}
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
        <div className="calendar-menu-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setOpen(false)
            openChangelog()
          }}
        >
          {changelogUnread && <span className="menu-dot" aria-hidden="true" />}
          What&apos;s new
        </button>
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setOpen(false)
            openHelp()
          }}
        >
          How Time Block works
        </button>
        {problemReportsAvailable() && (
          <button
            type="button"
            role="menuitem"
            className="calendar-menu-item"
            onClick={() => {
              setOpen(false)
              setReportProblemOpen(true)
            }}
          >
            Report a problem
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="calendar-menu-item"
          onClick={() => {
            setOpen(false)
            void shareAppLink()
          }}
        >
          Share app
        </button>
        <div className="calendar-menu-sep" role="separator" />
        <a
          role="menuitem"
          className="calendar-menu-item"
          href={`${SHARE_APP_URL}privacy.html`}
          target="_blank"
          rel="noreferrer"
          onClick={() => setOpen(false)}
        >
          Privacy policy
        </a>
        <a
          role="menuitem"
          className="calendar-menu-item"
          href={`${SHARE_APP_URL}terms.html`}
          target="_blank"
          rel="noreferrer"
          onClick={() => setOpen(false)}
        >
          Terms of service
        </a>
        {!isIOS() && (
          <button
            type="button"
            role="menuitem"
            className="calendar-menu-item"
            onClick={() => {
              setOpen(false)
              void hardReloadApp()
            }}
          >
            Reload app
          </button>
        )}
        {signedIn
          ? onSignOut && (
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  onSignOut()
                }}
              >
                Sign out
              </button>
            )
          : onSignIn && (
              <button
                type="button"
                role="menuitem"
                className="calendar-menu-item"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  onSignIn()
                }}
              >
                Sign in
              </button>
            )}
        <div className="calendar-menu-sep" role="separator" />
        <p className="settings-menu-build">{buildTime}</p>
      </FixedMenuPortal>
      {reportProblemOpen && (
        <ReportProblemModal
          signedIn={signedIn === true}
          onClose={() => setReportProblemOpen(false)}
        />
      )}
      {libraryOpen && (
        <BlockLibraryModal
          library={blockLibrary}
          onChange={onReplaceBlockLibrary}
          onClose={() => setLibraryOpen(false)}
          onShowNotice={onShowNotice}
          onClearNotice={onClearNotice}
          majorUndoSeconds={settings.majorUndoSeconds}
          quickUndoSeconds={settings.quickUndoSeconds}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onChangeSettings={onReplaceSettings}
          targetCalendarId={targetCalendarId}
          onTargetCalendarChange={onTargetCalendarChange}
          calendars={calendars}
          writableCalendars={writableCalendars}
          savedUsers={savedCalendarUsers}
          onChangeSavedUsers={onReplaceSavedCalendarUsers}
          blockLibrary={blockLibrary}
          onReplaceBlockLibrary={onReplaceBlockLibrary}
          plan={plan}
          onReplacePlan={onReplacePlan}
          planArchive={planArchive}
          onReplacePlanArchive={onReplacePlanArchive}
          onShowNotice={(text) => onShowNotice?.(text)}
          authDiagnostics={authDiagnostics}
          authSignedIn={authSignedIn}
          authTestRefreshBusy={authTestRefreshBusy}
          onAuthTestRefresh={onAuthTestRefresh}
          accountDeletion={accountDeletion}
          accountDeletionLocked={accountDeletionLocked}
          onPreflightAccountDeletion={onPreflightAccountDeletion}
          onConfirmAccountDeletion={onConfirmAccountDeletion}
          onRetryAccountDeletion={onRetryAccountDeletion}
          onClose={() => {
            if (!accountDeletionLocked) setSettingsOpen(false)
          }}
        />
      )}
    </div>
  )
}

function MenuIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  )
}
