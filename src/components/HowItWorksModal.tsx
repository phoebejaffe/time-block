import { useEffect } from 'react'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { MiniPlannerDemo } from './help/MiniPlannerDemo'
import { LibraryPickerDemo } from './help/LibraryPickerDemo'
import { CalendarStackDemo } from './help/CalendarStackDemo'
import { RunDemo } from './help/RunDemo'
import { PushDemo } from './help/PushDemo'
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
        <div className="modal-body help-modal-body">
          <p>
            Time Block is for brains that can&apos;t feel time passing. You plan
            your day as a list of blocks, see the list as real lengths of time
            next to your actual calendar, and run the plan when the day arrives.
            Every miniature below is a working demo — poke at them.
          </p>

          <HelpSection
            title="Build your list"
            copy={
              <>
                <p>
                  A plan is a list of blocks — each one something you&apos;re
                  going to do, and how long it takes. If you have to be out the
                  door by 8:15, anchor the list with <strong>Ends</strong> and
                  everything packs backward from the deadline — you&apos;ll know
                  at a glance whether it all fits. Anchor with{' '}
                  <strong>Starts</strong> to work forward from a time instead.
                </p>
                <p>
                  Scrub the anchor time by pressing and dragging on it. Tap a
                  block to edit its title or length, and drag a block to
                  reorder.
                </p>
              </>
            }
            demo={<MiniPlannerDemo />}
          />

          <HelpSection
            title="Skip the typing with library blocks"
            flip
            copy={
              <>
                <p>
                  Anything you do often — a commute, laundry, the gym — can
                  live in your block library instead of being retyped every
                  day. Tap <strong>Library block</strong>, pick as many as you
                  want, and they drop into the list in the order you picked
                  them, times already worked out.
                </p>
                <p>
                  Save a block from its ··· menu while planning, or organize
                  the library into categories from the app menu.
                </p>
              </>
            }
            demo={<LibraryPickerDemo />}
          />

          <HelpSection
            title="See time as space"
            copy={
              <>
                <p>
                  Your blocks render as real lengths on the day grid, right
                  next to your actual Google Calendar events. &ldquo;I need 55
                  minutes&rdquo; stops being a number you can&apos;t feel and
                  becomes a length you can hold up against the 8:32 bus.
                </p>
                <p>
                  Drag any block in the stack to slide the whole plan earlier
                  or later on the day.
                </p>
              </>
            }
            demo={<CalendarStackDemo />}
          />

          <HelpSection
            title="Run it"
            flip
            copy={
              <>
                <p>
                  When it&apos;s time, <strong>Start plan</strong> opens a
                  focused view of just this one list. Check blocks off as you
                  finish them and keep an eye on the ending line up top.
                </p>
                <p>
                  Running behind? <strong>I&apos;m delayed</strong> measures how
                  far you&apos;ve slipped, inserts it as a delay block, and
                  shifts everything after it — then trim a later block if you
                  want to catch back up. If you&apos;re signed in on another
                  device, you can pick up the same run there.
                </p>
              </>
            }
            demo={<RunDemo />}
          />

          <HelpSection
            title="Push it to Google Calendar"
            copy={
              <>
                <p>
                  <strong>Add to calendar</strong> writes the blocks as real
                  events on your Google calendar, so they ride along with your
                  usual reminders and notifications.
                </p>
                <p>
                  Change the plan afterward and a grey calendar icon marks what
                  drifted — <strong>Update calendar</strong> syncs it again.
                  Blocks with a green check match what&apos;s on Google.
                </p>
              </>
            }
            demo={<PushDemo />}
          />

          <div className="help-appendix">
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
            </details>
            <details>
              <summary>Save as default</summary>
              <p>
                Once a list is right, <strong>Save as default</strong> in the
                plan ··· menu snapshots it. After a day of one-off changes,{' '}
                <strong>Revert</strong> puts the default back. Once you have
                one, the menu label becomes <strong>Update default</strong>.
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
            </details>
            <details>
              <summary>Sharing plans with guests</summary>
              <p>
                When you Add or Update, you can pick several calendars at once
                and tap <strong>+ Invite users</strong> on a calendar row to
                attach guests — no invitation email is ever sent. People you
                invite often can live in Saved users in Settings.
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
            </details>
            <details>
              <summary>Layout</summary>
              <p>
                On a computer, drag the divider between the sidebar and the
                calendar. On a phone, drag the bar between the plan and the
                calendar to give one side more room.
              </p>
            </details>
          </div>
        </div>
      </div>
    </div>
  )
}
