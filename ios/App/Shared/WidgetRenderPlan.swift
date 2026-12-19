import Foundation

/// Display decisions shared by the home-screen widget and the Live Activity.
/// Pure Foundation over the snapshot's baked block times so the rules are
/// testable without WidgetKit/SwiftUI; the view layer only chooses which
/// system text primitive renders the outcome.
enum WidgetRenderPlan {
    /// Which countdown a compact slot (island trailing, small-family overlay)
    /// should display.
    enum CompactCountdownTarget: Equatable {
        /// Blocks an hour or longer count down in narrow hour/minute
        /// components since seconds-precision timers can't fit.
        case narrowComponents(endAt: Date)
        /// Seconds-precision `.timer` text counting to the current block's
        /// end or — between blocks — the next block's start.
        case timer(date: Date)
    }

    /// The compact-countdown rule: a current block of an hour or longer uses
    /// the narrow component format; any other current block counts down to
    /// its end in seconds precision, and a gap between blocks counts down to
    /// the next start. Nothing renders once the plan has no current/next.
    static func compactCountdownTarget(
        current: WidgetSnapshot.Block?,
        next: WidgetSnapshot.Block?
    ) -> CompactCountdownTarget? {
        if let current,
           current.endAt.timeIntervalSince(current.startAt) >= 3600 {
            return .narrowComponents(endAt: current.endAt)
        }
        if let date = current?.endAt ?? next?.startAt {
            return .timer(date: date)
        }
        return nil
    }

    /// "Plan started at 9:00 AM and ended at 5:00 PM" — the completed-plan
    /// copy shown once no current/next block remains. Nil without a valid
    /// whole-plan span (mirrors `PlanTimeline.planInterval`'s empty input).
    static func planSummary(interval: ClosedRange<Date>?) -> String? {
        guard let interval else { return nil }
        let start = interval.lowerBound.formatted(date: .omitted, time: .shortened)
        let end = interval.upperBound.formatted(date: .omitted, time: .shortened)
        return "Plan started at \(start) and ended at \(end)"
    }

    /// Materialized WidgetKit timeline: one entry per boundary inside the
    /// horizon plus the date the widget should wake again.
    struct Timeline: Equatable {
        var entryDates: [Date]
        var reloadAfter: Date
    }

    /// Entry/reload dates for one `getTimeline` pass. Entries cover every
    /// boundary up to the horizon; the wake-up is the next boundary after
    /// `now` *unbounded by the horizon* — a plan whose next boundary is days
    /// out still gets a correct reload instead of a premature horizon wake.
    static func timeline(
        boundaries: Set<Date>, now: Date, horizon: Date
    ) -> Timeline {
        Timeline(
            entryDates: boundaries.filter { $0 <= horizon }.sorted(),
            reloadAfter: boundaries.filter { $0 > now }.min() ?? horizon)
    }
}
