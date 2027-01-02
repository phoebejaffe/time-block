import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { E2eHarness, PrototypeLab } from './lazyRoots'
import { seedTheme, seedFontScale } from './lib/theme'
import { isIOS, seedPlatform } from './lib/platform'
import { TimeBlockBridge } from './lib/nativeBridge'
import {
  configureScreenshotDemo,
  isScreenshotDemoMode,
} from './lib/screenshotDemo'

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

type ScreenshotLaunchState = { step?: string; baseTime?: string }

function injectedScreenshotState(): ScreenshotLaunchState {
  const value = (
    window as unknown as {
      __TIMEBLOCK_SCREENSHOT_STATE__?: unknown
    }
  ).__TIMEBLOCK_SCREENSHOT_STATE__
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const state = value as Record<string, unknown>
  return {
    ...(typeof state.step === 'string' ? { step: state.step } : {}),
    ...(typeof state.baseTime === 'string' ? { baseTime: state.baseTime } : {}),
  }
}

async function nativeScreenshotState(): Promise<ScreenshotLaunchState | null> {
  return Promise.race([
    TimeBlockBridge.getScreenshotState().catch(() => null),
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 750)),
  ])
}

async function seedScreenshotDemoConfiguration(): Promise<void> {
  if (!isScreenshotDemoMode()) return
  const params = new URLSearchParams(window.location.search)
  const injected = injectedScreenshotState()
  let step = params.get('screenshotStep') ?? injected.step ?? null
  let baseTime = params.get('screenshotBase') ?? injected.baseTime ?? null
  if (isIOS() && (!step || !baseTime)) {
    const nativeState = await nativeScreenshotState()
    step ??= nativeState?.step ?? null
    baseTime ??= nativeState?.baseTime ?? null
  }
  configureScreenshotDemo({ step, baseTime })
}

async function boot(): Promise<void> {
  await seedScreenshotDemoConfiguration()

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
}

void boot()
