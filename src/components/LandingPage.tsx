import { useEffect } from 'react'

type LandingPageProps = {
  onSignIn: () => void
  signInBusy?: boolean
}

const FEATURES = [
  {
    title: 'Plan backward from when you have to leave',
    body: 'Most planners ask when you want to start. Time Block asks the question you actually have: when do you need to be out the door? Anchor a plan to Ends at 5:30 and the whole list packs backward — you see immediately whether it all fits. Or anchor Starts and work forward.',
  },
  {
    title: 'See time as space',
    body: 'Your blocks render as real lengths on a real time grid, next to your actual Google Calendar events. “90 minutes” stops being a number you can’t feel and becomes a length you can compare against the rest of the day.',
  },
  {
    title: 'A plan that survives running late',
    body: 'Start the run and get a live on-time / early / late readout. Running behind? “I’m delayed” inserts a delay block and shifts everything after it. Trim a later block to catch up, or let the end slide — the plan absorbs the day.',
  },
  {
    title: 'Push it to Google Calendar',
    body: 'The stack lands on your calendar as real events in one tap, so it rides along with your usual reminders and notifications. Change the plan, hit Update, and it stays in sync.',
  },
]

const DETAILS = [
  {
    title: 'Block library',
    body: 'Your morning routine shouldn’t be retyped every day. Save blocks once, drop them into any plan.',
  },
  {
    title: 'Saved defaults',
    body: 'Save a version of a plan as its default, then revert to it after a day that went sideways.',
  },
  {
    title: 'Empty and disabled blocks',
    body: 'Empty blocks hold space for lunch or a buffer without becoming fake events; disabled blocks sit out a day without leaving the list.',
  },
  {
    title: 'Archived plans',
    body: 'Park a plan like “exam week” off Home, then stamp a fresh copy back when it’s relevant again.',
  },
  {
    title: 'Guests without invite emails',
    body: 'Share a run with a partner or body double — no invitation email is ever sent.',
  },
  {
    title: 'Runs end themselves',
    body: 'Forgot to end a run? It closes on its own a few hours after your last block.',
  },
  {
    title: 'Export and import',
    body: 'Your plans and block library export to a file and import back — your data isn’t locked in.',
  },
  {
    title: 'Adjustable step and undo',
    body: 'Scrub times in 1, 2, 5, or 15-minute steps, and set how long Undo stays around for small and big actions.',
  },
  {
    title: 'Notes become event descriptions',
    body: 'Add a note to a block and it travels onto the Google Calendar event.',
  },
]

export function LandingPage({ onSignIn, signInBusy }: LandingPageProps) {
  useEffect(() => {
    const previous = document.title
    document.title = 'Time Block — time-blocking for ADHD brains'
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
              Time blocking for people who can&rsquo;t feel time.
            </h1>
            <p className="landing-sub">
              Time Block is for people with ADHD and time blindness. It
              stacks the things you have to do back from the moment you have
              to leave — so you get out the door on time. When you run late,
              the plan bends instead of breaking.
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
          <LandingMock />
        </section>

        <section className="landing-section">
          <h2 className="landing-h2">Who it&rsquo;s for</h2>
          <div className="landing-prose">
            <p>
              If you have ADHD or time blindness, &ldquo;an hour&rdquo;
              isn&rsquo;t something you can feel. Time Block exists for one
              job: getting you where you need to be, on time.
            </p>
            <p>
              So it assumes things a normal planner doesn&rsquo;t: that
              you&rsquo;ll underestimate how long things take, that
              distractions happen, that you&rsquo;ll run behind — and that
              the plan has to survive all of it instead of turning into
              fiction.
            </p>
          </div>
        </section>

        <section className="landing-section" id="how">
          <h2 className="landing-h2">How it works</h2>
          <p className="landing-section-sub">
            Four things do most of the work.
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
          <h2 className="landing-h2">The smaller details</h2>
          <p className="landing-section-sub">
            Everything else worth knowing.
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
            Sign in with Google to start — your plans, block library, and
            settings sync across devices.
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
        <span>Built for brains that can&rsquo;t feel time.</span>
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
        The plan is anchored to &ldquo;Ends 12:00&rdquo;, so the blocks pack
        back from it. The dashed block appeared when the morning ran late —
        the stack shifted and still ends on time.
      </figcaption>
    </figure>
  )
}
