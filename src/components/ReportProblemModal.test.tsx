import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readDiagnostics } from '../lib/appDiagnostics'
import {
  fileProblemReportTicket,
  ProblemReportError,
  submitProblemReport,
} from '../lib/problemReports'
import { ReportProblemModal } from './ReportProblemModal'

vi.mock('../lib/appDiagnostics', () => ({
  readDiagnostics: vi.fn(),
}))

vi.mock('../lib/problemReports', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/problemReports')>()
  return {
    ...actual,
    submitProblemReport: vi.fn(),
    fileProblemReportTicket: vi.fn(),
  }
})

vi.mock('../lib/firebase', () => ({
  getFirebaseAuth: () => ({ currentUser: { email: 'user@example.com' } }),
}))

function renderModal(signedIn: boolean) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <ReportProblemModal signedIn={signedIn} onClose={() => {}} />,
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

function summaryInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    '.report-problem-form input',
  )
  expect(input).toBeTruthy()
  return input!
}

async function typeSummary(container: HTMLElement, text: string) {
  const input = summaryInput(container)
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!
  await act(async () => {
    setter.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ReportProblemModal', () => {
  beforeEach(() => {
    vi.mocked(readDiagnostics).mockReset().mockResolvedValue('diagnostic log')
    vi.mocked(submitProblemReport)
      .mockReset()
      .mockResolvedValue({ reportId: 'report-123', ticketId: 'TB-1' })
    vi.mocked(fileProblemReportTicket).mockReset().mockResolvedValue('TB-1')
  })

  it('submits summary, description, and diagnostics consent', async () => {
    const view = renderModal(true)
    try {
      expect(button(view.container, 'Send report').disabled).toBe(true)
      await typeSummary(view.container, 'alarm silent')
      await click(button(view.container, 'Send report'))

      expect(submitProblemReport).toHaveBeenCalledTimes(1)
      const input = vi.mocked(submitProblemReport).mock.calls[0][0]
      expect(input.summary).toBe('alarm silent')
      expect(input.includeDiagnostics).toBe(true)
      expect(input.diagnosticsLog).toBe('diagnostic log')
      expect(view.container.textContent).toContain('Report sent')
      expect(view.container.textContent).toContain(
        "we'll reply to your account email",
      )
      expect(view.container.textContent).not.toContain('user@example.com')
    } finally {
      view.cleanup()
    }
  })

  it('passes no diagnostics when consent is unchecked', async () => {
    const view = renderModal(true)
    try {
      const checkbox = view.container.querySelector<HTMLInputElement>(
        '.report-problem-checkbox input',
      )!
      await click(checkbox)
      await typeSummary(view.container, 'alarm silent')
      await click(button(view.container, 'Send report'))

      const input = vi.mocked(submitProblemReport).mock.calls[0][0]
      expect(input.includeDiagnostics).toBe(false)
      expect(readDiagnostics).not.toHaveBeenCalled()
    } finally {
      view.cleanup()
    }
  })

  it('shows the signed-out gate without a form', () => {
    const view = renderModal(false)
    try {
      expect(view.container.textContent).toContain('Sign in to report')
      expect(
        view.container.querySelector('.report-problem-form'),
      ).toBeNull()
    } finally {
      view.cleanup()
    }
  })

  it('offers a ticket-only retry when filing fails after upload', async () => {
    const error = new ProblemReportError('ticket-failed', 'ticket', 'x')
    error.reportId = 'report-123'
    vi.mocked(submitProblemReport).mockRejectedValueOnce(error)
    const view = renderModal(true)
    try {
      await typeSummary(view.container, 'alarm silent')
      await click(button(view.container, 'Send report'))
      expect(view.container.textContent).toContain('will not be duplicated')

      await click(button(view.container, 'Try again'))
      expect(fileProblemReportTicket).toHaveBeenCalledWith('report-123')
      expect(view.container.textContent).toContain('Report sent')
    } finally {
      view.cleanup()
    }
  })

  it('retries the full submission for upload-stage failures', async () => {
    vi.mocked(submitProblemReport)
      .mockRejectedValueOnce(
        new ProblemReportError('upload-failed', 'report', 'x'),
      )
      .mockResolvedValueOnce({ reportId: 'r2', ticketId: 'TB-2' })
    const view = renderModal(true)
    try {
      await typeSummary(view.container, 'alarm silent')
      await click(button(view.container, 'Send report'))
      expect(view.container.textContent).toContain('could not be uploaded')

      await click(button(view.container, 'Send report'))
      expect(submitProblemReport).toHaveBeenCalledTimes(2)
      expect(view.container.textContent).toContain('Report sent')
    } finally {
      view.cleanup()
    }
  })
})
