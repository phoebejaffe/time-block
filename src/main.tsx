import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { E2eHarness, PrototypeLab } from './lazyRoots'
import { seedTheme, seedFontScale } from './lib/theme'
import { isIOS, seedPlatform } from './lib/platform'

seedTheme()
seedFontScale()
seedPlatform()

// Drop the cache-bust param from "Reload app" so it doesn't linger in the URL.
const bootUrl = new URL(window.location.href)
if (bootUrl.searchParams.has('_reload')) {
  bootUrl.searchParams.delete('_reload')
  const cleaned =
    bootUrl.pathname +
    (bootUrl.searchParams.toString() ? `?${bootUrl.searchParams}` : '') +
    bootUrl.hash
  window.history.replaceState(null, '', cleaned || './')
}

const labMode =
  !isIOS() && new URLSearchParams(window.location.search).has('lab')

const content =
  import.meta.env.VITE_E2E === 'true' ? (
    <E2eHarness />
  ) : labMode && PrototypeLab ? (
    <PrototypeLab />
  ) : (
    <App />
  )

const root = createRoot(document.getElementById('root')!)
root.render(
  <StrictMode>
    <Suspense
      fallback={
        <div className="empty-state">
          <span className="spinner" aria-hidden />
        </div>
      }
    >
      {content}
    </Suspense>
  </StrictMode>,
)
