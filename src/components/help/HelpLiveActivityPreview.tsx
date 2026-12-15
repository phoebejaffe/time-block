/** A small web illustration of the native Lock Screen Live Activity. */
export function HelpLiveActivityPreview() {
  return (
    <div
      className="help-live-preview"
      role="img"
      aria-label="Example Time Block Lock Screen Live Activity with an upcoming alarm marker"
    >
      <div className="help-live-preview-head">
        <span className="help-live-preview-dot" aria-hidden="true" />
        <span>Time Block</span>
        <span className="help-live-preview-label">Example Live Activity</span>
      </div>
      <div className="help-live-preview-main">
        <div className="help-live-preview-copy">
          <span className="help-live-preview-plan">Get ready for the bus</span>
          <strong>Get dressed</strong>
          <span>Now · 12 min left</span>
          <span className="help-live-preview-next">
            Up next&nbsp; 12:05 PM&nbsp; Pack my bag
          </span>
        </div>
        <div
          className="help-live-preview-ring"
          role="img"
          aria-label="12 minutes left"
        >
          12
        </div>
      </div>
      <div className="help-live-preview-track" aria-hidden="true">
        <span />
      </div>
      <div className="help-live-preview-legend">
        <span aria-hidden="true" />
        Upcoming alarm
      </div>
    </div>
  )
}
