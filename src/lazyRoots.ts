import { lazy } from 'react'

// ?lab stays out of the entry bundle via a lazy chunk — anyone who knows the
// param can open it on web. The iOS build (VITE_LAB=off, see ios:sync) folds
// this to null so no lab chunk is emitted at all.
export const PrototypeLab =
  import.meta.env.VITE_LAB === 'off'
    ? null
    : lazy(() =>
        import('./components/lab/PrototypeLab').then((m) => ({
          default: m.PrototypeLab,
        })),
      )

// Same for the Playwright harness — only ever rendered in VITE_E2E builds.
export const E2eHarness = lazy(() =>
  import('./e2eHarness').then((m) => ({ default: m.E2eHarness })),
)
