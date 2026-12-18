import { useEffect } from 'react'

type LandingPageProps = {
  onSignIn: () => void
  signInBusy?: boolean
}

const FEATURES = [
  {
    title: 'Know whether everything fits before you start',
    body: 'Choose Ends at 5:30, and Time Block arranges the blocks backward. You can see when to start — and what won’t fit — before the day begins. Use Starts when the beginning is fixed.',
  },
  {
    title: 'See how long everything really takes',
    body: 'Blocks take their actual duration on the same time grid as your Google Calendar events, so a 90-minute block is easy to compare with the time you have. Drag the whole plan to a new time when the day changes.',
  },
  {
    title: 'Adjust the plan when you run late',
    body: 'Start the plan to see whether you are on time, early, or late. If something takes longer, tap “I’m delayed” to shift later blocks. Shorten one to catch up, or keep going with the new end time in view.',
  },
  {
    title: 'Put the finished plan on Google Calendar',
    body: 'Add the blocks as real calendar events in one step, so they work with your usual reminders. When the plan changes, use Update instead of recreating every event.',
  },
]

const DETAILS = [
  {
    title: 'Build a block library',
    body: 'Save a block once — such as “Morning routine” — then add it to any plan without retyping its name, duration, alarms, or notes.',
  },
  {
    title: 'Return a plan to its usual version',
    body: 'Save a plan as a default checkpoint. After changing it for one day, restore the default instead of undoing each edit by hand.',
  },
  {
    title: 'Hold time without creating events',
    body: 'Mark a block empty to reserve lunch or travel time in the plan without adding it to Google Calendar. Disable a block when it does not apply today; it stays in the list for next time.',
  },
  {
    title: 'Keep occasional plans out of the way',
    body: 'Archive plans such as “exam week” when you do not need them on Home. Bring back a fresh copy whenever they are relevant again.',
  },
  {
    title: 'Share a plan without invite emails',
    body: 'Add a partner or support person as a guest on the Google Calendar events. Time Block does not send invitation emails.',
  },
  {
    title: 'Forgotten runs close on their own',
    body: 'If you forget to end a run, Time Block closes it after the interval you choose in Settings — two hours after the last block by default.',
  },
  {
    title: 'Keep a backup of your plans',
    body: 'Download your Home plans, archived plans, and block library as JSON files, then import them again when needed.',
  },
  {
    title: 'Tune editing and Undo',
    body: 'Choose 1, 2, 5, or 15-minute steps for time controls, and decide how long Undo stays available after quick or major changes.',
  },
  {
    title: 'Keep instructions with the event',
    body: 'Write notes on a block; when the plan is added to Google Calendar, they become the event description.',
  },
]

export function LandingPage({ onSignIn, signInBusy }: LandingPageProps) {
  useEffect(() => {
    const previous = document.title
    document.title = 'Time Block — be on time, even when hours are hard to judge'
    return () => {
      document.title = previous
    }
  }, [])

  return (
    <div className="landing">
      <header className="landing-nav">
        <span className="landing-brand">
          <img src="./favicon.svg" alt="" width="26" height="26" />
          <span>Time Block</span>
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={signInBusy}
          onClick={onSignIn}
        >
          Sign in
        </button>
      </header>

      <main className="landing-main">
        <section className="landing-hero">
          <div className="landing-hero-copy">
            <h1 className="landing-h1">
              Be on time, even when hours are hard to judge.
            </h1>
            <p className="landing-sub">
              Build a timed plan around when you need to leave or finish. See
              it beside your real Google Calendar, follow it live, and adjust
              when the day runs late. Built for ADHD and time blindness.
            </p>
            <div className="landing-cta-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={signInBusy}
                onClick={onSignIn}
              >
                Sign in with Google
              </button>
              <a className="btn btn-ghost" href="#how">
                See how it works
              </a>
            </div>
            <p className="landing-cta-note">
              Works with Google Calendar · syncs across devices
            </p>
          </div>
          <LandingMock />
        </section>

        <section className="landing-section">
          <h2 className="landing-h2">Who it&rsquo;s for</h2>
          <div className="landing-prose">
            <p>
              If &ldquo;an hour&rdquo; is hard to judge, keeping the whole
              day in your head is unreliable. Time Block gives you a plan you
              can see, follow, and adjust instead.
            </p>
            <p>
              The app expects real days: tasks can take longer than planned,
              distractions happen, and sometimes you start late. When that
              happens, you can update the plan and keep going instead of
              starting over.
            </p>
          </div>
        </section>

        <section className="landing-section" id="how">
          <h2 className="landing-h2">How it works</h2>
          <p className="landing-section-sub">
            Plan the day, follow it live, and keep Google Calendar up to date.
          </p>
          <div className="landing-features">
            {FEATURES.map((feature) => (
              <div className="landing-feature" key={feature.title}>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="landing-section">
          <h2 className="landing-h2">Details that make plans easier to keep</h2>
          <p className="landing-section-sub">
            Small features that remove repetitive work and catch common mistakes.
          </p>
          <div className="landing-details-grid">
            {DETAILS.map((detail) => (
              <div className="landing-detail" key={detail.title}>
                <h3>{detail.title}</h3>
                <p>{detail.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="landing-cta">
          <p>
            Sign in with Google to build your first plan. Your plans, block
            library, and settings sync across devices.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={signInBusy}
            onClick={onSignIn}
          >
            Sign in with Google
          </button>
        </section>
      </main>

      <footer className="landing-footer">
        <span>Time Block</span>
        <span>Built for ADHD and time blindness.</span>
        <a href="./privacy.html">Privacy</a>
        <a href="./terms.html">Terms</a>
      </footer>
    </div>
  )
}

function LandingMock() {
  const hours = [
    { label: '8a', top: 0 },
    { label: '9a', top: 64 },
    { label: '10a', top: 128 },
    { label: '11a', top: 192 },
    { label: '12p', top: 256 },
  ]
  return (
    <figure className="landing-mock">
      <div className="landing-mock-body" aria-hidden="true">
        <div className="landing-mock-plan">
          <div className="landing-mock-plan-name">Morning plan</div>
          <div className="landing-mock-plan-anchor">
            <span>Ends</span>
            <span>12:00</span>
          </div>
          <div className="landing-mock-task">
            <span>Morning routine</span>
            <span>45m</span>
          </div>
          <div className="landing-mock-task">
            <span>Deep work</span>
            <span>1h 30m</span>
          </div>
          <div className="landing-mock-task is-delay">
            <span>Delayed</span>
            <span>+30m</span>
          </div>
          <div className="landing-mock-task">
            <span>Errands + lunch prep</span>
            <span>45m</span>
          </div>
        </div>
        <div className="landing-mock-grid">
          {hours.map((hour) => (
            <div
              className="landing-mock-hour"
              style={{ top: hour.top }}
              key={hour.label}
            >
              <span>{hour.label}</span>
              <i />
            </div>
          ))}

          <div className="landing-mock-block" style={{ top: 32, height: 48 }}>
            <small>8:30 – 9:15</small>
            <strong>Morning routine</strong>
          </div>
          <div className="landing-mock-block" style={{ top: 80, height: 96 }}>
            <small>9:15 – 10:45</small>
            <strong>Deep work</strong>
          </div>
          <div
            className="landing-mock-block is-delay"
            style={{ top: 176, height: 32 }}
          >
            <strong>Delayed +30m</strong>
          </div>
          <div className="landing-mock-block" style={{ top: 208, height: 48 }}>
            <small>11:15 – 12:00</small>
            <strong>Errands + lunch prep</strong>
          </div>
          <div
            className="landing-mock-block is-event"
            style={{ top: 272, height: 48 }}
          >
            <small>12:15 – 1:00</small>
            <strong>Lunch with Sam</strong>
          </div>

          <div className="landing-mock-now" style={{ top: 181 }}>
            <span>now</span>
          </div>
        </div>
      </div>
      <figcaption className="landing-mock-caption">
        This plan is anchored to &ldquo;Ends 12:00&rdquo;, so the blocks are
        placed backward from noon. The dashed block marks 30 minutes lost to
        a delay, making the effect on the rest of the day visible.
      </figcaption>
    </figure>
  )
}
