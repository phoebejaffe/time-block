import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDiagnostics } from '../lib/appDiagnostics'
import { uploadDiagnosticReport } from '../lib/problemReports'
import { ReportProblemModal } from './ReportProblemModal'

vi.mock('../lib/appDiagnostics', () => ({
  readDiagnostics: vi.fn(),
}))

vi.mock('../lib/problemReports', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/problemReports')>()
  return {
    ...actual,
    uploadDiagnosticReport: vi.fn(),
  }
})

const env = import.meta.env as Record<string, string | undefined>
const originalFormUrl = env.VITE_YOUTRACK_FORM_URL

function renderModal(signedIn: boolean) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <ReportProblemModal
        signedIn={signedIn}
        onClose={() => {}}
        onShowNotice={() => {}}
      />,
    )
  })
  return {
    container,
    cleanup() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

function button(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === text,
  )
  expect(found, `button ${text}`).toBeTruthy()
  return found!
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('ReportProblemModal', () => {
  beforeEach(() => {
    env.VITE_YOUTRACK_FORM_URL = 'https://support.example.com/form/form-id'
    vi.mocked(readDiagnostics).mockReset().mockResolvedValue('diagnostic log')
    vi.mocked(uploadDiagnosticReport)
      .mockReset()
      .mockResolvedValue({
        reportId: 'report-123',
        expiresAt: new Date('2026-01-08T00:00:00Z'),
      })
  })

  afterEach(() => {
    if (originalFormUrl === undefined) delete env.VITE_YOUTRACK_FORM_URL
    else env.VITE_YOUTRACK_FORM_URL = originalFormUrl
  })

  it('uploads diagnostics and links the form with their report ID', async () => {
    const view = renderModal(true)
    try {
      await click(button(view.container, 'Continue'))

      expect(readDiagnostics).toHaveBeenCalledTimes(1)
      expect(uploadDiagnosticReport).toHaveBeenCalledWith('diagnostic log')
      expect(view.container.textContent).toContain('report-123')
      const link = view.container.querySelector<HTMLAnchorElement>(
        'a[href*="support.example.com"]',
      )
      expect(link).not.toBeNull()
      expect(new URL(link!.href).searchParams.get('description')).toContain(
        'Diagnostics ID: report-123',
      )
    } finally {
      view.cleanup()
    }
  })

  it('opens the form without uploading when the signed-out user continues', async () => {
    const view = renderModal(false)
    try {
      expect(view.container.textContent).toContain(
        'Sign in before reporting to include diagnostics',
      )
      await click(button(view.container, 'Continue'))

      expect(uploadDiagnosticReport).not.toHaveBeenCalled()
      const link = view.container.querySelector<HTMLAnchorElement>(
        'a[href*="support.example.com"]',
      )
      expect(link).not.toBeNull()
      const description = new URL(link!.href).searchParams.get('description')
      expect(description).toContain('What happened:')
      expect(description).not.toContain('Diagnostics ID:')
    } finally {
      view.cleanup()
    }
  })

  it('offers the form without diagnostics after an upload failure', async () => {
    vi.mocked(uploadDiagnosticReport).mockRejectedValueOnce(new Error('nope'))
    const view = renderModal(true)
    try {
      await click(button(view.container, 'Continue'))

      expect(view.container.textContent).toContain(
        'Diagnostics could not be uploaded',
      )
      const fallback = [...view.container.querySelectorAll('a')].find((link) =>
        link.textContent?.includes('Open without diagnostics'),
      )
      expect(fallback).toBeTruthy()
      expect(
        new URL(fallback!.href).searchParams.get('description'),
      ).not.toContain('Diagnostics ID:')
    } finally {
      view.cleanup()
    }
  })
})
