import { useEffect, useState } from 'react'
import { isAnyMenuOpen } from '../lib/menuDismiss'
import { CalendarStackDemo } from './help/CalendarStackDemo'
import { HelpLiveActivityPreview } from './help/HelpLiveActivityPreview'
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

function HelpDetails({
  title,
  children,
  demo,
}: {
  title: string
  children: React.ReactNode
  demo?: React.ReactNode
}) {
  const [open, setOpen] = useState(false)

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      <div className="help-detail-content">
        {children}
        {open && demo}
      </div>
    </details>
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
            A plan is a list of blocks — activities or time you want to reserve,
            each with a duration. Choose when the first block starts or the last
            one ends; Time Block schedules the rest back-to-back. Try each demo.
          </p>

          <HelpSection
            title="Build a plan from blocks"
            copy={
              <>
                <p>
                  Add saved blocks from your library, or create a block from
                  scratch. The library may be empty at first; save blocks
                  there to reuse them later. Arrange blocks in the order you
                  want, then adjust their durations, details, or colors.
                </p>
              </>
            }
            demo={<HelpBlockGroupDemo kind="build" />}
          />

          <HelpSection
            title="Fit your plan around your calendar"
            copy={
              <p>
                See your blocks beside events from Google Calendar. Drag the
                plan on the calendar to find a time that fits.
              </p>
            }
            demo={<CalendarStackDemo />}
          />

          <HelpSection
            title="Follow your plan as you go"
            flip
            copy={
              <p>
                Start a plan to follow one block at a time. Check blocks off as
                you finish. If you fall behind, tap I&rsquo;m delayed to add
                time before the current block and move the remaining blocks
                later.
              </p>
            }
            demo={<RunDemo />}
          />

          <HelpSection
            title="Add your plan to Google Calendar"
            copy={
              <p>
                Choose a calendar and tap Add to create events from your plan.
                Turn on Keep calendar up to date with this plan to apply later
                block edits automatically, or use Update to apply them yourself.
                In Settings › Calendars, Auto-sync on by default prechecks that
                choice when you first add a plan.
              </p>
            }
            demo={<HelpBlockGroupDemo kind="push" />}
          />

          <div className="help-appendix">
            <h3 className="help-appendix-title">More to explore</h3>
            <HelpDetails
              title="Repeat a plan or pin it to a date"
              demo={<HelpBlockGroupDemo kind="advanced" scenario="pinned" />}
            >
              <p>
                A plan&rsquo;s time is reusable: it can appear at that time
                when you view another day. Tap the date beside the start or end
                time to pin the plan to one date; tap × to make it reusable
                again. Starting a run pins it to that occurrence, so an
                overnight plan stays on the day it began even if you stop and
                restart after midnight.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Keep a bedtime routine reusable, then
                pin its next occurrence to Saturday.
              </p>
            </HelpDetails>
            <HelpDetails
              title="Empty and disabled blocks"
              demo={<HelpBlockGroupDemo kind="advanced" scenario="spacers" />}
            >
              <p>
                Use an empty block to reserve time for lunch or a buffer
                without creating a Google Calendar event. Disable a block to
                cross it out and remove it from the schedule while keeping it
                in your plan. It stays disabled until you enable it again.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Leave 30 minutes for lunch without
                making a calendar event, or disable laundry until you need it
                again.
              </p>
            </HelpDetails>
            <HelpDetails
              title="Save as default"
              demo={<HelpBlockGroupDemo kind="advanced" scenario="checkpoint" />}
            >
              <p>
                Save the current blocks and schedule as this plan&rsquo;s usual
                version. If you make one-off changes later, choose{' '}
                <strong>Revert</strong> to restore it. Choose{' '}
                <strong>Update default</strong> to save a revised version.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Save your usual morning routine,
                change it for tomorrow, then choose <strong>Revert</strong>.
              </p>
            </HelpDetails>
            <HelpDetails
              title="Organizing the block library"
              demo={<HelpBlockGroupDemo kind="advanced" scenario="library" />}
            >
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
            </HelpDetails>
            <HelpDetails title="Archived plans">
              <p>
                Archive hides a plan from your main list without deleting it.
                On a touch screen, swipe left on a collapsed plan and tap{' '}
                <strong>Archive</strong>. Open <strong>Archived plans</strong>{' '}
                from the app menu or the bottom of the plan list, then choose{' '}
                <strong>Duplicate plan</strong> to bring a fresh copy back.
                Swipe left on an archived plan to delete it.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Archive an exam-week plan, then
                duplicate it when finals return.
              </p>
            </HelpDetails>
            <HelpDetails title="Sharing plans with guests">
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
            </HelpDetails>
            <HelpDetails
              title="Getting around the calendar"
              demo={<CalendarStackDemo />}
            >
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
            </HelpDetails>
            <HelpDetails title="Settings">
              <p>
                Open <strong>Settings</strong> from the app menu to change
                defaults for new plans, time and duration steps, Undo windows,
                run auto-end, and calendar visibility. These preferences sync
                across your devices; appearance is set separately on each
                device. You can also export or import your plans and block
                library.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Set new blocks to 15-minute steps and
                switch to dark appearance.
              </p>
            </HelpDetails>
            <HelpDetails
              title="Alarms and Lock Screen preview"
              demo={
                <div className="help-iphone-examples">
                  <HelpBlockGroupDemo kind="advanced" scenario="iphone" />
                  <HelpLiveActivityPreview />
                </div>
              }
            >
              <p>
                Your plans and block library sync between iPhone, iPad, and
                web. Add a cue to a block for its start, halfway point, or
                end; the device or browser that starts the plan owns its
                alarms. On iPhone or iPad, Time Block schedules alarms there
                and asks for permission before alarms can move or first arm;
                you can move alarms to the iPhone or iPad you have open from
                the run's alarm list. On web, alarms ring while that browser
                stays open, and hidden-tab notifications are best-effort.
                Starting a run in one place does not trigger alarms anywhere
                else.
              </p>
              <p>
                In Settings › App, turn on{' '}
                <strong>Show Live Activity while a plan runs</strong> to keep
                the current block, countdown, next steps, and alarm marks on
                your Lock Screen.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Set “Time to leave” for the end of
                Get dressed, then start that plan on your iPhone.
              </p>
            </HelpDetails>
            <HelpDetails title="Layout">
              <p>
                On a computer, drag the divider between the sidebar and the
                calendar. On a phone, drag the bar between the plan and the
                calendar to give one side more room.
              </p>
              <p className="help-example">
                <strong>Example:</strong> Widen the sidebar when long block
                names are hard to scan.
              </p>
            </HelpDetails>
          </div>
        </div>
        </HelpPlanDemoProvider>
      </div>
    </div>
  )
}
