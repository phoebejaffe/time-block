import { useEffect, useState } from 'react'
import {
  clearDiagnostics,
  readDiagnostics,
} from '../lib/appDiagnostics'

export function AlarmDiagnostics({
  onShowNotice,
}: {
  onShowNotice?: (text: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  async function refresh() {
    setBusy(true)
    try {
      setText(await readDiagnostics())
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (expanded) void refresh()
  }, [expanded])

  async function copy() {
    const value = text || (await readDiagnostics())
    try {
      await navigator.clipboard.writeText(value)
      onShowNotice?.('Alarm diagnostics copied.')
    } catch {
      onShowNotice?.('Could not copy diagnostics.')
    }
  }

  async function clear() {
    if (!window.confirm('Clear the local alarm diagnostic log?')) return
    await clearDiagnostics()
    setText('')
    onShowNotice?.('Alarm diagnostics cleared.')
  }

  const lineCount = text ? text.trimEnd().split('\n').length : 0

  return (
    <div className={expanded ? 'alarm-diagnostics is-expanded' : 'alarm-diagnostics'}>
      <button
        type="button"
        className="auth-diagnostics-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="auth-diagnostics-title">Alarm diagnostics</span>
        <span className="auth-diagnostics-chevron" aria-hidden>
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded && (
        <div className="auth-diagnostics-body alarm-diagnostics-body">
          <p className="auth-diagnostics-hint muted">
            Local-only scheduling history. Alarms are delivered by iOS, so this
            records registration/reconciliation evidence rather than a proof
            that the system presented an alert.
          </p>
          <div className="alarm-diagnostics-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
              {busy ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!lineCount} onClick={() => void copy()}>
              Copy
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!lineCount} onClick={() => void clear()}>
              Clear
            </button>
          </div>
          {lineCount ? (
            <pre className="alarm-diagnostics-log">{text.trimEnd()}</pre>
          ) : (
            <p className="muted settings-section-empty">No diagnostics recorded yet.</p>
          )}
        </div>
      )}
    </div>
  )
}
