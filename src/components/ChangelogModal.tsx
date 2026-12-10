import { useEffect, useMemo } from 'react'
import { CHANGELOG_ENTRIES, groupChangelogEntries } from '../lib/changelog'

type ChangelogModalProps = {
  onClose: () => void
}

export function ChangelogModal({ onClose }: ChangelogModalProps) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const sections = useMemo(() => groupChangelogEntries(CHANGELOG_ENTRIES), [])

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal-dialog modal-dialog-wide changelog-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="changelog-title"
      >
        <div className="modal-header">
          <h2 id="changelog-title">What&apos;s new</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="modal-body changelog-modal-body">
          {sections.length === 0 && (
            <p className="changelog-empty">No changes yet.</p>
          )}
          {sections.map((section) => (
            <section className="changelog-section" key={section.heading}>
              <h3 className="changelog-heading">{section.heading}</h3>
              {section.features.map((entry, index) => (
                <div className="changelog-feature" key={index}>
                  {entry.title && (
                    <p className="changelog-feature-title">{entry.title}</p>
                  )}
                  <p className="changelog-feature-text">{entry.text}</p>
                </div>
              ))}
              {section.minors.length > 0 && (
                <>
                  <h4 className="changelog-subheading">
                    Smaller improvements
                  </h4>
                  <ul className="changelog-list changelog-small">
                    {section.minors.map((entry, index) => (
                      <li key={index}>{entry.text}</li>
                    ))}
                  </ul>
                </>
              )}
              {section.fixes.length > 0 && (
                <>
                  <h4 className="changelog-subheading">Fixed</h4>
                  <ul className="changelog-list changelog-small">
                    {section.fixes.map((entry, index) => (
                      <li key={index}>{entry.text}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
