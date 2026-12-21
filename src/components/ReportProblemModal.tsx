import { useEffect, useRef, useState } from 'react'
import { readDiagnostics } from '../lib/appDiagnostics'
import { getFirebaseAuth } from '../lib/firebase'
import {
  fileProblemReportTicket,
  ProblemReportError,
  PROBLEM_REPORT_MAX_ATTACHMENTS,
  PROBLEM_REPORT_MAX_ATTACHMENT_BYTES,
  submitProblemReport,
} from '../lib/problemReports'

type PrepareState =
  | { status: 'editing' }
  | { status: 'submitting'; progress: string }
  | { status: 'done' }
  | {
      status: 'error'
      message: string
      retryTicketOnly?: string
    }

function accountEmail(): string | null {
  try {
    return getFirebaseAuth().currentUser?.email ?? null
  } catch {
    return null
  }
}

function formatMB(bytes: number): string {
  return `${Math.max(0.1, Math.round((bytes / (1024 * 1024)) * 10) / 10)} MB`
}

export function ReportProblemModal({
  signedIn,
  onClose,
}: {
  signedIn: boolean
  onClose: () => void
}) {
  const [summary, setSummary] = useState('')
  const [description, setDescription] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [pickError, setPickError] = useState<string | null>(null)
  const [state, setState] = useState<PrepareState>({ status: 'editing' })
  const fileInputRef = useRef<HTMLInputElement>(null)
  const email = accountEmail()
  const submitting = state.status === 'submitting'

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  function addFiles(selected: FileList | null) {
    if (!selected) return
    const accepted: File[] = []
    const rejected: string[] = []
    for (const file of Array.from(selected)) {
      const typeOk =
        file.type.startsWith('image/') || file.type.startsWith('video/')
      if (!typeOk) {
        rejected.push(`${file.name} (not an image or video)`)
      } else if (file.size > PROBLEM_REPORT_MAX_ATTACHMENT_BYTES) {
        rejected.push(`${file.name} (over 64 MB)`)
      } else {
        accepted.push(file)
      }
    }
    const next = [...files, ...accepted].slice(0, PROBLEM_REPORT_MAX_ATTACHMENTS)
    const droppedCount = files.length + accepted.length - next.length
    if (droppedCount > 0) {
      rejected.push(`only up to ${PROBLEM_REPORT_MAX_ATTACHMENTS} files`)
    }
    setFiles(next)
    setPickError(
      rejected.length > 0 ? `Skipped ${rejected.join(', ')}.` : null,
    )
  }

  async function submit() {
    setState({ status: 'submitting', progress: 'Preparing…' })
    try {
      const diagnosticsLog = includeDiagnostics
        ? await readDiagnostics()
        : undefined
      await submitProblemReport({
        summary,
        description,
        includeDiagnostics,
        diagnosticsLog,
        attachments: files,
        onProgress: (stage, detail) => {
          const progress =
            stage === 'attachments'
              ? `Uploading file ${detail ?? ''}…`
              : 'Sending report…'
          setState({ status: 'submitting', progress })
        },
      })
      setState({ status: 'done' })
    } catch (error) {
      const reportError =
        error instanceof ProblemReportError ? error : undefined
      const ticketStage = reportError?.stage === 'ticket'
      setState({
        status: 'error',
        retryTicketOnly:
          ticketStage && reportError?.reportId
            ? reportError.reportId
            : undefined,
        message: ticketStage
          ? 'Your report was saved, but filing the support ticket failed. Try again — the report will not be duplicated.'
          : reportError?.code === 'not-signed-in'
            ? 'Sign in before sending a report.'
            : 'The report could not be uploaded. Check your connection and try again.',
      })
    }
  }

  async function retryTicket(reportId: string) {
    setState({ status: 'submitting', progress: 'Sending report…' })
    try {
      await fileProblemReportTicket(reportId)
      setState({ status: 'done' })
    } catch {
      setState({
        status: 'error',
        retryTicketOnly: reportId,
        message:
          'Your report was saved, but filing the support ticket failed. Try again — the report will not be duplicated.',
      })
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog report-problem-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Report a problem"
      >
        <div className="modal-header">
          <h2>Report a problem</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body report-problem-body">
          {state.status === 'done' ? (
            <>
              <p className="report-problem-success" role="status">
                Report sent — thank you!
              </p>
              <p className="muted">
                {email
                  ? `If we need more detail, we'll reply to ${email}.`
                  : "If we need more detail, we'll reply to your account email."}
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onClose}
                >
                  Done
                </button>
              </div>
            </>
          ) : !signedIn ? (
            <>
              <p>
                Sign in to report a problem from the app. Diagnostics and
                attachments are tied to your account so they stay private.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onClose}
                >
                  Close
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                Describe the problem and attach screenshots or a screen
                recording. Everything you send is private and deletes
                automatically after 7 days.
              </p>
              <form
                className="modal-form report-problem-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!submitting && summary.trim()) void submit()
                }}
              >
                <label>
                  <span>Summary</span>
                  <input
                    value={summary}
                    onChange={(event) => setSummary(event.target.value)}
                    placeholder="The alarm didn't fire during my run"
                    disabled={submitting}
                    maxLength={200}
                  />
                </label>
                <label>
                  <span>Details (optional)</span>
                  <textarea
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="What happened? What did you expect instead?"
                    rows={4}
                    disabled={submitting}
                    maxLength={4000}
                  />
                </label>
                <div className="report-problem-attachments">
                  <div className="report-problem-attachments-header">
                    <span>Screenshots or videos (optional)</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={
                        submitting ||
                        files.length >= PROBLEM_REPORT_MAX_ATTACHMENTS
                      }
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Add file
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    hidden
                    onChange={(event) => {
                      addFiles(event.target.files)
                      event.target.value = ''
                    }}
                  />
                  {files.length > 0 && (
                    <ul className="report-problem-file-list">
                      {files.map((file, index) => (
                        <li key={`${file.name}-${index}`}>
                          <span className="report-problem-file-name">
                            {file.name || 'attachment'}
                          </span>
                          <span className="muted">{formatMB(file.size)}</span>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={`Remove ${file.name || 'attachment'}`}
                            disabled={submitting}
                            onClick={() =>
                              setFiles(files.filter((_, i) => i !== index))
                            }
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {pickError && (
                    <p className="report-problem-error" role="alert">
                      {pickError}
                    </p>
                  )}
                </div>
                <label className="checkbox-row report-problem-checkbox">
                  <input
                    type="checkbox"
                    checked={includeDiagnostics}
                    disabled={submitting}
                    onChange={(event) =>
                      setIncludeDiagnostics(event.target.checked)
                    }
                  />
                  <span>Include diagnostics from this device</span>
                </label>
                <p className="muted">
                  Diagnostics are the recent alarm and sync log plus basic
                  device details. They help us reproduce timing bugs and are
                  never shared publicly.
                </p>
                {state.status === 'error' && (
                  <p className="report-problem-error" role="alert">
                    {state.message}
                  </p>
                )}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={submitting}
                    onClick={onClose}
                  >
                    Cancel
                  </button>
                  {state.status === 'error' && state.retryTicketOnly ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void retryTicket(state.retryTicketOnly!)}
                    >
                      Try again
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={submitting || !summary.trim()}
                    >
                      {submitting ? state.progress : 'Send report'}
                    </button>
                  )}
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
