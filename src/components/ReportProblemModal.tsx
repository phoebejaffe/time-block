import { useEffect, useMemo, useState } from 'react'
import { readDiagnostics } from '../lib/appDiagnostics'
import {
  buildYouTrackReportUrl,
  uploadDiagnosticReport,
} from '../lib/problemReports'

type PrepareState =
  | { status: 'editing' }
  | { status: 'uploading' }
  | { status: 'ready'; reportId?: string }
  | { status: 'error' }

export function ReportProblemModal({
  signedIn,
  onClose,
  onShowNotice,
}: {
  signedIn: boolean
  onClose: () => void
  onShowNotice?: (text: string) => void
}) {
  const [includeDiagnostics, setIncludeDiagnostics] = useState(signedIn)
  const [state, setState] = useState<PrepareState>({ status: 'editing' })
  const reportId = state.status === 'ready' ? state.reportId : undefined
  const reportUrl = useMemo(
    () => buildYouTrackReportUrl(reportId),
    [reportId],
  )
  const noDiagnosticsUrl = useMemo(() => buildYouTrackReportUrl(), [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  async function prepareReport() {
    if (!includeDiagnostics) {
      setState({ status: 'ready' })
      return
    }
    setState({ status: 'uploading' })
    try {
      const log = await readDiagnostics()
      const result = await uploadDiagnosticReport(log)
      setState({ status: 'ready', reportId: result.reportId })
    } catch {
      setState({ status: 'error' })
    }
  }

  async function copyReportId() {
    if (!reportId) return
    try {
      await navigator.clipboard.writeText(reportId)
      onShowNotice?.('Diagnostics ID copied.')
    } catch {
      onShowNotice?.('Could not copy the diagnostics ID.')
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
          {state.status === 'ready' ? (
            <>
              {reportId ? (
                <p>
                  Diagnostics are ready. Open the report form to describe the
                  problem and add screenshots or videos.
                </p>
              ) : (
                <p>
                  Open the report form to describe the problem and add
                  screenshots or videos.
                </p>
              )}
              {reportId && (
                <div className="report-problem-id-row">
                  <div>
                    <div className="muted report-problem-id-label">
                      Diagnostics ID
                    </div>
                    <code>{reportId}</code>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void copyReportId()}
                  >
                    Copy
                  </button>
                </div>
              )}
              <p className="muted">
                The form opens in a new tab. Keep the diagnostics ID in the
                description so support can find the matching private log.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={onClose}
                >
                  Close
                </button>
                {reportUrl && (
                  <a
                    className="btn btn-primary report-problem-open"
                    href={reportUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open report form
                  </a>
                )}
              </div>
            </>
          ) : (
            <>
              <p>
                Report a bug in the private support tracker. You can attach
                screenshots or videos in the form.
              </p>
              <label className="checkbox-row report-problem-checkbox">
                <input
                  type="checkbox"
                  checked={includeDiagnostics && signedIn}
                  disabled={!signedIn || state.status === 'uploading'}
                  onChange={(event) =>
                    setIncludeDiagnostics(event.target.checked)
                  }
                />
                <span>Include diagnostics from this device</span>
              </label>
              <p className="muted">
                Diagnostics contain the recent local alarm/sync log and basic
                device details. They are stored privately, linked to the
                ticket only by a diagnostics ID, and automatically deleted
                after seven days.
              </p>
              {!signedIn && (
                <p className="muted">
                  Sign in before reporting to include diagnostics. You can
                  still open the form without them.
                </p>
              )}
              {state.status === 'error' && (
                <p className="report-problem-error" role="alert">
                  Diagnostics could not be uploaded. You can try again or open
                  the form without them.
                </p>
              )}
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={onClose}
                >
                  Cancel
                </button>
                {state.status === 'error' && noDiagnosticsUrl && (
                  <a
                    className="btn btn-ghost report-problem-open"
                    href={noDiagnosticsUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open without diagnostics
                  </a>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={state.status === 'uploading'}
                  onClick={() => void prepareReport()}
                >
                  {state.status === 'uploading'
                    ? 'Attaching…'
                    : state.status === 'error'
                      ? 'Try again'
                      : 'Continue'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
