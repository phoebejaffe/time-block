import { useEffect } from 'react'
import { LandingDemo } from './LandingDemo'

type LandingPageProps = {
  onSignIn: () => void
  signInBusy?: boolean
}

const FEATURES = [
  {
    title: 'Know what fits before you start',
    body: 'Choose Ends at 5:30 and Time Block helps you back plan. You’ll see when to start and what won’t fit. Use Starts when the beginning is fixed.',
  },
  {
    title: 'Plan beside your real calendar',
    body: 'See your blocks alongside other events in your Google Calendar, and add them to your calendar when you’re done planning.',
  },
  {
    title: 'Adjust the plan when you run late',
    body: 'Start the plan to see whether you’re on time. If something takes longer, tap “I’m delayed” to shift later blocks. Shorten a later block to catch up, or accept the new end time.',
  },
]

const DETAILS = [
  {
    title: 'Reuse blocks',
    body: 'Save blocks like “Wake up” or “Get dressed” once, then reuse their duration, alarms, and notes in any plan.',
  },
  {
    title: 'Restore your usual plan',
    body: 'Save a plan as a default, then restore it after making one-off changes.',
  },
  {
    title: 'Hold time without creating events',
    body: 'Use empty blocks for buffers or meals. Disable blocks that don’t apply today without removing them from the plan.',
  },
  {
    title: 'Keep occasional plans out of the way',
    body: 'Archive plans like “Exam week” until you need a fresh copy again.',
  },
  {
    title: 'Share calendar events',
    body: 'Add a partner or support person as a guest when the plan goes on Google Calendar.',
  },
  {
    title: 'Forgotten runs close on their own',
    body: 'If you forget to end a run, Time Block closes it after your chosen interval.',
  },
  {
    title: 'Back up your plans',
    body: 'Export and import Home plans, archived plans, and your block library as JSON files.',
  },
  {
    title: 'Tune editing and Undo',
    body: 'Choose time steps of 1, 2, 5, or 15 minutes and set how long Undo stays available.',
  },
  {
    title: 'Keep instructions with the event',
    body: 'Block notes become Google Calendar event descriptions.',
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
              Built specifically for ADHD and time blindness.
            </h1>
            <div className="landing-hero-intro">
              <p className="landing-sub">
                Build a timed plan around when you need to leave or finish.
                Time Block runs your plan with you and helps you adjust when
                things take longer than expected.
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
                Free · works with Google Calendar
              </p>
            </div>
          </div>
          <LandingDemo />
        </section>

        <section className="landing-section" id="how">
          <h2 className="landing-h2">How it works</h2>
          <p className="landing-section-sub">
            Back plan, run it, and adjust as the day changes.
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
          <h2 className="landing-h2">Useful details</h2>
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
            Sign in with Google to start. Your plans sync across devices.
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
        <span>Be on time, even when hours are hard to judge.</span>
        <a href="./privacy.html">Privacy</a>
        <a href="./terms.html">Terms</a>
      </footer>
    </div>
  )
}
