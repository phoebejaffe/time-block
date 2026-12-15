import { useEffect } from 'react'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { CalendarStackDemo } from './help/CalendarStackDemo'
import { RunDemo } from './help/RunDemo'
import { HelpBlockGroupDemo } from './help/HelpBlockGroupDemo'
import { HelpPlanDemoProvider } from './help/HelpPlanDemoProvider'
import './help/help.css'

type HowItWorksModalProps = {
  onClose: () => void
}

function HelpSection({
  title,
  flip,
  copy,
  demo,
}: {
  title: string
  flip?: boolean
  copy: React.ReactNode
  demo: React.ReactNode
}) {
  return (
    <section className={flip ? 'help-section help-section-flip' : 'help-section'}>
      <div className="help-section-copy">
        <h3>{title}</h3>
        {copy}
      </div>
      {demo}
    </section>
  )
}

export function HowItWorksModal({ onClose }: HowItWorksModalProps) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isAnyMenuOpen()) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog modal-dialog-help"
        role="dialog"
        aria-modal="true"
        aria-labelledby="how-it-works-title"
      >
        <div className="modal-header">
          <h2 id="how-it-works-title">How Time Block works</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <HelpPlanDemoProvider>
        <div className="modal-body help-modal-body">
          <p>
            Plan with blocks, compare them with your calendar, then follow the
            plan as your day unfolds. Try each demo.
          </p>

          <HelpSection
            title="Start with your block library"
            copy={
              <>
                <p>
                  Pick familiar blocks and add them in the order you choose.
                  Set a start or end time, then adjust the order, details, or
                  colors. Add a custom block only when you need one.
                </p>
              </>
            }
            demo={<HelpBlockGroupDemo kind="build" />}
          />

          <HelpSection
            title="See time as space"
            copy={
              <p>
                See the same plan beside real calendar events. Drag the stack to
                find a time that fits around what&apos;s already scheduled.
              </p>
            }
            demo={<CalendarStackDemo />}
          />

          <HelpSection
            title="Run it"
            flip
            copy={
              <p>
                Start a plan when you&apos;re ready. Check blocks off as you go;
                add a delay if the day slips behind, and Time Block will help
                you get back on track.
              </p>
            }
            demo={<RunDemo />}
          />

          <HelpSection
            title="Push it to Google Calendar"
            copy={
              <p>
                Add blocks as Google Calendar events. If you change the plan
                later, update the calendar to match.
              </p>
            }
            demo={<HelpBlockGroupDemo kind="push" />}
          />

          <div className="help-appendix">
            <h3 className="help-appendix-title">More to explore</h3>
            <details>
              <summary>Reusable plans and pinned days</summary>
              <p>
                Most plans repeat from day to day, so Time Block treats the
                anchor as a reusable time and makes its best guess about which
                day a plan belongs to, shown beside the start or end time. When
                a plan belongs on one specific date, tap that day and choose
                the date — the pin icon means it stays put; tap × to make it
                reusable again. Starting a run pins the day automatically, so
                an overnight plan stays attached to the evening it began even
                if you stop and restart after midnight.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Keep a bedtime routine reusable, then
                pin one copy to Saturday.
              </p>
            </details>
            <details>
              <summary>Empty and disabled blocks</summary>
              <p>
                Need a gap that isn&apos;t a real task — lunch, a buffer? Mark
                a block empty from its editor&apos;s ··· menu and it holds time
                without ever going to Google Calendar. Or disable a block
                you&apos;re skipping today: it crosses out and drops out of the
                layout without leaving the list.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Leave 30 minutes for lunch without
                making a calendar event, or disable laundry just for today.
              </p>
            </details>
            <details>
              <summary>Save as default</summary>
              <p>
                Once a list is right, <strong>Save as default</strong> in the
                plan ··· menu snapshots it. After a day of one-off changes,{' '}
                <strong>Revert</strong> puts the default back. Once you have
                one, the menu label becomes <strong>Update default</strong>.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Save your usual morning routine,
                change it for tomorrow, then choose <strong>Revert</strong>.
              </p>
            </details>
            <details>
              <summary>Organizing the block library</summary>
              <p>
                Open <strong>Block library</strong> from the app menu to group
                blocks into categories, edit their titles, lengths, notes, and
                locations, or reorder them. You can also add the block
                you&apos;re editing straight from its row ··· menu.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Keep “Grocery run” and “Post office”
                together under Errands.
              </p>
            </details>
            <details>
              <summary>Archived plans</summary>
              <p>
                Park a plan you don&apos;t need right now — exam week, a trip —
                with <strong>Archive</strong> in its ··· menu. It waits in{' '}
                <strong>Archived plans</strong> at the bottom of the sidebar,
                and <strong>Duplicate plan</strong> stamps a fresh copy back
                onto Home anytime.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Archive an exam-week plan, then
                duplicate it when finals return.
              </p>
            </details>
            <details>
              <summary>Sharing plans with guests</summary>
              <p>
                When you Add or Update, you can pick several calendars at once
                and tap <strong>+ Invite users</strong> on a calendar row to
                attach guests — no invitation email is ever sent. People you
                invite often can live in Saved users in Settings.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Add your partner as a guest on a
                shared dinner plan.
              </p>
            </details>
            <details>
              <summary>Getting around the calendar</summary>
              <p>
                Pinch or ⌘/Ctrl-scroll to zoom the grid. Use ‹ › to change
                days, <strong>Today</strong> to jump back, and the calendar ···
                menu for Day / 3 Day / Week, which calendars to show, and
                all-day events.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Switch to 3 Day to plan Friday through
                Sunday, then zoom into one day.
              </p>
            </details>
            <details>
              <summary>Settings</summary>
              <p>
                Open <strong>Settings</strong> from the app menu — everything
                syncs across your devices. Defaults for new plans, the time and
                duration step (1, 2, 5, or 15 minutes), how long Undo stays on
                screen, how many hours before a forgotten run ends itself,
                hidden calendars, appearance, and export or import of your
                plans and block library.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Set new blocks to 15-minute steps and
                switch to dark appearance.
              </p>
            </details>
            <details>
              <summary>Layout</summary>
              <p>
                On a computer, drag the divider between the sidebar and the
                calendar. On a phone, drag the bar between the plan and the
                calendar to give one side more room.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Widen the sidebar when long block
                names are hard to scan.
              </p>
            </details>
          </div>
        </div>
        </HelpPlanDemoProvider>
      </div>
    </div>
  )
}
