import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { E2eHarness } from './e2eHarness'
import { PrototypeLab } from './components/lab/PrototypeLab'
import { seedTheme, seedFontScale } from './lib/theme'
import { seedPlatform } from './lib/platform'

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

const labMode = new URLSearchParams(window.location.search).has('lab')

const root = createRoot(document.getElementById('root')!)
root.render(
  <StrictMode>
    {import.meta.env.VITE_E2E === 'true' ? (
      <E2eHarness />
    ) : labMode ? (
      <PrototypeLab />
    ) : (
      <App />
    )}
  </StrictMode>,
)
