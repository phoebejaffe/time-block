/** Floating summon control for the hidden mobile calendar pane. */
export function MobileCalendarOpenButton({
  onOpen,
  autoFocus = false,
}: {
  onOpen: () => void
  autoFocus?: boolean
}) {
  return (
    <button
      type="button"
      className="cal-toggle cal-toggle-floating"
      aria-label="Show calendar"
      title="Show calendar"
      autoFocus={autoFocus}
      onClick={onOpen}
    >
      ◷ Calendar
    </button>
  )
}
