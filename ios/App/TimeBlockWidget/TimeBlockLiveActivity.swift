import ActivityKit
import SwiftUI
import WidgetKit

/// "1h 5m"-style countdown format. Live-updating text in a Live Activity
/// must use a system/Foundation format style — a custom one fails to decode
/// in the render server and the text silently redacts.
extension FormatStyle where Self == Date.ComponentsFormatStyle {
    static var hoursMinutesNarrow: Date.ComponentsFormatStyle {
        .components(style: .narrow, fields: [.hour, .minute])
    }
}

private typealias LAContext = ActivityViewContext<TimeBlockActivityAttributes>

private func currentBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt <= now && $0.endAt > now && !$0.done }
}

private func nextBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt > now && !$0.done }
}


private func upcomingBlocks(_ state: TimeBlockActivityAttributes.ContentState)
    -> [WidgetSnapshot.Block]
{
    let now = Date()
    return Array(state.group.blocks.filter { $0.startAt > now && !$0.done }.prefix(2))
}

private func previousBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    guard let current = currentBlock(state),
          let index = state.group.blocks.firstIndex(where: { $0.id == current.id }),
          index > 0
    else { return nil }
    return state.group.blocks[index - 1]
}

/// Whole-plan span (first block start → last block end) for the bottom
/// progress bar.
private func planInterval(_ state: TimeBlockActivityAttributes.ContentState)
    -> ClosedRange<Date>?
{
    guard let start = state.group.blocks.first?.startAt,
          let end = state.group.blocks.last?.endAt, start < end
    else { return nil }
    return start...end
}

private func planSummary(_ state: TimeBlockActivityAttributes.ContentState) -> String? {
    guard let interval = planInterval(state) else { return nil }
    let start = interval.lowerBound.formatted(date: .omitted, time: .shortened)
    let end = interval.upperBound.formatted(date: .omitted, time: .shortened)
    return "Plan started at \(start) and ended at \(end)"
}

private func accent(_ context: LAContext) -> Color {
    Color(hex: context.attributes.groupColor) ?? .green
}

/// Compact countdown content shared by the island's trailing slot and the
/// small-family overlay: blocks an hour or longer count down in narrow
/// hour/minute components since seconds-precision timers can't fit.
@ViewBuilder
private func compactCountdown(_ state: TimeBlockActivityAttributes.ContentState)
    -> some View
{
    if let current = currentBlock(state),
       current.endAt.timeIntervalSince(current.startAt) >= 3600 {
        Text(.dateRange(endingAt: current.endAt), format: .hoursMinutesNarrow)
    } else if let date = currentBlock(state)?.endAt
        ?? nextBlock(state)?.startAt {
        Text(date, style: .timer)
    }
}

/// Mini-agenda row for a non-current block: "11:35 AM  Out the door".
/// The fixed-width time column keeps block titles aligned.
private struct AgendaRow: View {
    let title: String
    let time: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(time)
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(width: 56, alignment: .leading)
                .lineLimit(1)
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

private struct PlanBarSegment: Identifiable {
    enum FillState {
        /// Entirely in the past — static full fill, never animates.
        case elapsed
        /// Contains now — the one live `ProgressView` in the bar.
        case current
        /// Entirely in the future — static empty fill, never animates.
        case upcoming
    }

    let id: String
    let interval: ClosedRange<Date>
    let widthFraction: CGFloat
    let compressed: Bool
    let isLast: Bool
    let fillState: FillState
    /// The block's own color, falling back to the group accent.
    let color: Color
    /// Muted variant painted under the unfilled track so upcoming blocks
    /// still read as their color instead of uniform track grey.
    let trackColor: Color
}

/// Muted variant of a block color for the unfilled bar track: mostly the
/// dark backing grey with enough hue to tell segments apart.
private func mutedTrackColor(_ hex: String) -> Color {
    var raw = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.hasPrefix("#") { raw.removeFirst() }
    guard raw.count == 6, let value = UInt32(raw, radix: 16) else {
        return Color(white: 0.18)
    }
    let base = 0.18, mix = 0.5
    func channel(_ shift: UInt32) -> Double {
        Double((value >> shift) & 0xff) / 255 * mix + base * (1 - mix)
    }
    return Color(red: channel(16), green: channel(8), blue: channel(0))
}

/// Zigzag compression mark, drawn as a dark interruption with a light center.
private struct CompressionBreakShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.width * 0.75, y: 0))
        path.addLine(to: CGPoint(x: rect.width * 0.25, y: rect.height * 0.34))
        path.addLine(to: CGPoint(x: rect.width * 0.75, y: rect.height * 0.67))
        path.addLine(to: CGPoint(x: rect.width * 0.25, y: rect.height))
        return path
    }
}

private struct CompressionBreakMark: View {
    var body: some View {
        ZStack {
            CompressionBreakShape()
                .stroke(
                    Color.black.opacity(0.95),
                    style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
            CompressionBreakShape()
                .stroke(
                    Color.white.opacity(0.7),
                    style: StrokeStyle(lineWidth: 1.2, lineCap: .round, lineJoin: .round))
        }
        .frame(width: 8, height: 11)
    }
}

/// A red mark on the plan bar where a run alarm fires; `width` is the
/// spacer's share of the bar's total visual width — the distance from the
/// previous tick, so an HStack of them lands each mark on its position.
private struct PlanBarAlarmTick: Identifiable {
    let id: String
    let width: CGFloat
    let fired: Bool
}

/// Whole-plan progress bar with tick marks at each block boundary. Blocks
/// longer than 45 minutes are allotted a fixed 45-minute visual duration and
/// carry a compression mark, so an overnight block cannot dominate the bar.
private struct PlanBar: View {
    let state: TimeBlockActivityAttributes.ContentState
    let accent: Color
    private let barHeight: CGFloat = 5

    /// The bar avoids `.position()` entirely: Live Activities render
    /// out-of-process from an archived view tree, and geometry-positioned
    /// overlays can silently drop on device while linear layout survives.
    /// Ticks and compression marks are therefore edge/center overlays inside
    /// each segment's own frame.
    var body: some View {
        let segments = segmentLayouts(state)
        if !segments.isEmpty {
            GeometryReader { geo in
                ZStack {
                    // Opaque backing: the stock tracks are translucent and the
                    // activity background is translucent over the wallpaper, so
                    // without a solid surface behind the bar the track
                    // composits unpredictably — sometimes into invisibility.
                    // Each segment's share carries the block's muted color so
                    // unreached stretches stay identifiable.
                    HStack(spacing: 0) {
                        ForEach(segments) { segment in
                            segment.trackColor
                                .frame(
                                    width: geo.size.width * segment.widthFraction,
                                    // slightly shorter than the stock fill so it
                                    // doesn't peek out above/below it
                                    height: barHeight - 1.5)
                        }
                    }
                    .clipShape(Capsule())
                    HStack(spacing: 0) {
                        ForEach(segments) { segment in
                            fill(for: segment)
                                .frame(
                                    width: geo.size.width * segment.widthFraction,
                                    height: barHeight)
                        }
                    }
                    .clipShape(Capsule())
                    HStack(spacing: 0) {
                        ForEach(segments) { segment in
                            Color.clear
                                .frame(
                                    width: geo.size.width * segment.widthFraction,
                                    height: barHeight)
                                .overlay(alignment: .trailing) {
                                    if !segment.isLast {
                                        Rectangle()
                                            .fill(.black.opacity(0.85))
                                            .frame(width: 1.5, height: 9)
                                    }
                                }
                                .overlay {
                                    if segment.compressed {
                                        CompressionBreakMark()
                                    }
                                }
                        }
                    }
                    // Alarm ticks use the same construct as the boundary
                    // ticks above — an HStack of clear spacers with the mark
                    // overlaid on each trailing edge, widths being deltas
                    // between consecutive tick positions. Stacking spacers in
                    // a ZStack instead anchors every mark at the layer's
                    // center in the archived render tree.
                    HStack(spacing: 0) {
                        ForEach(alarmTicks(state, segments: segments)) { tick in
                            Color.clear
                                .frame(
                                    width: geo.size.width * tick.width,
                                    height: barHeight)
                                .overlay(alignment: .trailing) {
                                    Rectangle()
                                        .fill(tick.fired ? Color.red.opacity(0.5) : Color.red)
                                        .frame(width: 1.5, height: 10)
                                }
                        }
                        Spacer(minLength: 0)
                    }
                    // "Now" marker — same spacer-and-overlay construct as the
                    // ticks. It doesn't animate between re-renders; the APNs
                    // seam updates at each block boundary keep it honest.
                    if let nowFraction = nowBarFraction(state) {
                        let dotSize: CGFloat = 9
                        HStack(spacing: 0) {
                            Color.clear
                                .frame(
                                    width: max(
                                        0, geo.size.width * nowFraction - dotSize / 2),
                                    height: barHeight)
                            Circle()
                                .fill(accent)
                                .overlay(Circle().stroke(.white, lineWidth: 1.2))
                                .frame(width: dotSize, height: dotSize)
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
            .frame(height: 10)
            .offset(y: 2)
        }
    }

    /// Tick widths (deltas between consecutive positions) for every alarm
    /// whose fire time lands inside a block interval — including past fire
    /// times, which render dimmed. Alarms outside the whole plan span have
    /// no markable position.
    private func alarmTicks(
        _ state: TimeBlockActivityAttributes.ContentState,
        segments: [PlanBarSegment],
    ) -> [PlanBarAlarmTick] {
        let now = Date()
        var positioned: [(fraction: CGFloat, id: String, fired: Bool)] = []
        var offset: CGFloat = 0
        for segment in segments {
            let width = segment.widthFraction
            let duration = segment.interval.upperBound
                .timeIntervalSince(segment.interval.lowerBound)
            if duration > 0 {
                for alarm in state.upcomingAlarms ?? [] {
                    let t = alarm.fireAt
                    let inside = t >= segment.interval.lowerBound
                        && (t < segment.interval.upperBound
                            || (segment.isLast && t == segment.interval.upperBound))
                    guard inside else { continue }
                    let frac = CGFloat(
                        t.timeIntervalSince(segment.interval.lowerBound) / duration)
                    positioned.append((
                        fraction: offset + width * frac,
                        id: alarm.key,
                        fired: t <= now))
                }
            }
            offset += width
        }
        positioned.sort { $0.fraction < $1.fraction }
        var cursor: CGFloat = 0
        return positioned.map { tick in
            let width = max(0, tick.fraction - cursor)
            cursor = tick.fraction
            return PlanBarAlarmTick(id: tick.id, width: width, fired: tick.fired)
        }
    }

    /// Only the block containing now gets a live system `ProgressView`;
    /// elapsed blocks are statically full and upcoming blocks statically
    /// empty. Correctness across seams comes from the activity replacement
    /// every other element already depends on — and a 30-block plan costs
    /// one live element instead of thirty. Every segment uses the stock
    /// linear style (value 1/0 or timerInterval) so the system draws one
    /// uniform track gray across the whole bar. The stock style is also
    /// required for animation: a custom `ProgressViewStyle` is not a
    /// system primitive, so the render server evaluates it once at archive
    /// time and the fill freezes — it can never animate in a Live Activity.
    @ViewBuilder
    private func fill(for segment: PlanBarSegment) -> some View {
        switch segment.fillState {
        case .elapsed:
            ProgressView(value: 1)
                .tint(segment.color)
        case .current:
            ProgressView(timerInterval: segment.interval, countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .tint(segment.color)
        case .upcoming:
            ProgressView(value: 0)
                .tint(segment.color)
        }
    }

    /// `now` as a fraction along the bar's compressed visual scale — elapsed
    /// blocks count their full (possibly squashed) width, the block holding
    /// `now` contributes its elapsed share scaled by its compression. Nil
    /// when `now` falls outside the plan's block span.
    private func nowBarFraction(_ state: TimeBlockActivityAttributes.ContentState)
        -> CGFloat?
    {
        let blocks = state.group.blocks.filter { $0.endAt > $0.startAt }
        let total = blocks.reduce(0) { $0 + visualDuration(of: $1) }
        guard total > 0 else { return nil }
        let now = Date()
        var elapsed: TimeInterval = 0
        for block in blocks {
            let duration = block.endAt.timeIntervalSince(block.startAt)
            if now >= block.endAt {
                elapsed += visualDuration(of: block)
            } else if now > block.startAt {
                elapsed += now.timeIntervalSince(block.startAt) / duration
                    * visualDuration(of: block)
                return CGFloat(elapsed / total)
            } else {
                break
            }
        }
        // Past the last block's end, before the first's start, or inside a
        // gap — outside the bar's span either way.
        return nil
    }

    private func visualDuration(of block: WidgetSnapshot.Block) -> TimeInterval {
        let duration = block.endAt.timeIntervalSince(block.startAt)
        return duration > 45 * 60 ? 45 * 60 : duration
    }

    private func segmentLayouts(_ state: TimeBlockActivityAttributes.ContentState)
        -> [PlanBarSegment]
    {
        let blocks = state.group.blocks.filter { $0.endAt > $0.startAt }
        let total = blocks.reduce(0) { $0 + visualDuration(of: $1) }
        guard total > 0 else { return [] }
        let now = Date()
        return blocks.enumerated().map { index, block in
            let fillState: PlanBarSegment.FillState
            if now >= block.endAt {
                fillState = .elapsed
            } else if now < block.startAt {
                fillState = .upcoming
            } else {
                fillState = .current
            }
            return PlanBarSegment(
                id: block.id,
                interval: block.startAt...block.endAt,
                widthFraction: CGFloat(visualDuration(of: block) / total),
                compressed: block.endAt.timeIntervalSince(block.startAt) > 45 * 60,
                isLast: index == blocks.count - 1,
                fillState: fillState,
                color: Color(hex: block.color ?? state.group.color) ?? accent,
                trackColor: mutedTrackColor(block.color ?? state.group.color))
        }
    }
}

/// Clock-style fill of the current block's elapsed time. `ProgressView(timerInterval:)`
/// is the only Live Activity primitive that animates on its own — that's what
/// drives the rotational fill. Between blocks the ring stays empty and the
/// optional text counts down to the next block's start.
private struct BlockRing: View {
    let context: LAContext
    let diameter: CGFloat
    let showsTimer: Bool

    var body: some View {
        let now = Date()
        let tickLength = max(3, diameter * 0.12)
        let tickWidth = max(1.5, diameter * 0.03)
        return Group {
            if let current = currentBlock(context.state) {
                ZStack {
                    ProgressView(
                        timerInterval: current.startAt...current.endAt,
                        countsDown: false
                    ) {
                        EmptyView()
                    } currentValueLabel: {
                        EmptyView()
                    }
                    .progressViewStyle(.circular)
                    .tint(Color(hex: current.color ?? context.attributes.groupColor)
                        ?? accent(context))
                    // Radial red ticks for alarms firing inside this block —
                    // angle matches the ring's elapsed sweep (0° at top).
                    ForEach(ringAlarms(current, context.state), id: \.key) { alarm in
                        ZStack {
                            Rectangle()
                                .fill(alarm.fireAt <= now
                                    ? Color.red.opacity(0.5)
                                    : Color.red)
                                .frame(width: tickWidth, height: tickLength)
                                .offset(y: -(diameter / 2 - tickLength / 2))
                        }
                        .frame(width: diameter, height: diameter)
                        .rotationEffect(.radians(ringAngle(alarm, in: current)))
                    }
                    if showsTimer {
                        // timerInterval text clamps at 0:00 — unlike .timer, it never
                        // counts UP past the boundary when the view can't re-render.
                        pieTimer(current.startAt...current.endAt)
                    }
                }
                .frame(width: diameter, height: diameter)
            } else if let next = nextBlock(context.state) {
                ZStack {
                    Circle().stroke(
                        Color.secondary.opacity(0.35),
                        lineWidth: max(2, diameter / 15))
                    if showsTimer {
                        pieTimer(Date()...next.startAt)
                    }
                }
                .frame(width: diameter, height: diameter)
            }
        }
    }

    /// Alarms firing inside the current block — the only ones that have a
    /// position on the ring.
    private func ringAlarms(
        _ block: WidgetSnapshot.Block,
        _ state: TimeBlockActivityAttributes.ContentState,
    ) -> [TimeBlockActivityAttributes.UpcomingAlarm] {
        (state.upcomingAlarms ?? []).filter {
            $0.fireAt >= block.startAt && $0.fireAt < block.endAt
        }
    }

    /// Radians clockwise from 12 o'clock, matching the circular
    /// ProgressView's elapsed sweep.
    private func ringAngle(
        _ alarm: TimeBlockActivityAttributes.UpcomingAlarm,
        in block: WidgetSnapshot.Block,
    ) -> Double {
        let duration = block.endAt.timeIntervalSince(block.startAt)
        guard duration > 0 else { return 0 }
        return 2 * .pi * alarm.fireAt.timeIntervalSince(block.startAt) / duration
    }

    private func pieTimer(_ interval: ClosedRange<Date>) -> some View {
        Text(timerInterval: interval)
            .font(.callout.monospacedDigit().weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .shadow(color: .black.opacity(0.7), radius: 2)
    }
}

/// Lock-screen-sized ring, nudged right to balance the agenda column.
private struct BlockPie: View {
    let context: LAContext

    var body: some View {
        BlockRing(context: context, diameter: 74, showsTimer: true)
            .offset(x: 2)
    }
}

private struct IslandBlockRow: View {
    let marker: String
    let title: String
    let prominent: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(marker)
                .font(.caption2.monospacedDigit().weight(.bold))
                .foregroundStyle(prominent ? .primary : .secondary)
                .frame(width: 50, alignment: .leading)
                .lineLimit(1)
            Text(title)
                .font(prominent ? .subheadline.weight(.semibold) : .caption.weight(.medium))
                .foregroundStyle(prominent ? .primary : .secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

/// Current and next blocks for the expanded island's left column.
private struct IslandBlockRows: View {
    let state: TimeBlockActivityAttributes.ContentState

    var body: some View {
        let current = currentBlock(state)
        let upcoming = upcomingBlocks(state)
        VStack(alignment: .leading, spacing: 4) {
            if let current {
                IslandBlockRow(marker: "NOW", title: current.title, prominent: true)
            }
            ForEach(upcoming, id: \.id) { block in
                IslandBlockRow(
                    marker: block.startAt.formatted(date: .omitted, time: .shortened),
                    title: block.title,
                    prominent: false)
            }
            if current == nil && upcoming.isEmpty, let summary = planSummary(state) {
                Text(summary)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
        }
    }
}

/// Small-family presentation (macOS menu bar, Apple Watch, CarPlay).
/// Those slots render the iPhone compact leading/trailing pieces side by
/// side by default and clip both, so instead the countdown overlays the
/// ring as one compact unit — the count may overlap the ring a little.
private struct SmallFamilyView: View {
    let context: LAContext

    var body: some View {
        ZStack {
            BlockRing(context: context, diameter: 22, showsTimer: false)
            compactCountdown(context.state)
                .font(.caption2.monospacedDigit().weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .shadow(color: .black.opacity(0.7), radius: 2)
        }
    }
}

/// Lock screen in most presentations; the compact overlay in small-family
/// contexts. The iPhone's own Dynamic Island never uses this branch — its
/// compact presentation keeps the separate leading/trailing pieces.
private struct ActivityContent: View {
    let context: LAContext
    @Environment(\.activityFamily) private var activityFamily

    var body: some View {
        if activityFamily == .small {
            SmallFamilyView(context: context)
        } else {
            LockScreenView(context: context)
        }
    }
}

private struct LockScreenView: View {
    let context: LAContext

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Circle()
                            .fill(accent(context))
                            .frame(width: 8, height: 8)
                        Text(context.attributes.groupName)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        Spacer()
                        if context.isStale {
                            Text("Out of date")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let previous = previousBlock(context.state) {
                        AgendaRow(
                            title: previous.title,
                            time: previous.startAt.formatted(
                                date: .omitted, time: .shortened))
                    }
                    if let current = currentBlock(context.state) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(current.startAt.formatted(date: .omitted, time: .shortened))
                                .font(.caption.monospacedDigit())
                                .frame(width: 56, alignment: .leading)
                                .lineLimit(1)
                            Text(current.title).font(.title3).lineLimit(1)
                            Spacer()
                        }
                    } else if let next = nextBlock(context.state) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text("Plan starts in")
                                .font(.title3).lineLimit(1)
                            Text(timerInterval: Date()...next.startAt)
                                .font(.title3.monospacedDigit())
                            Spacer()
                        }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(upcomingBlocks(context.state), id: \.id) { block in
                            AgendaRow(
                                title: block.title,
                                time: block.startAt.formatted(
                                    date: .omitted, time: .shortened))
                        }
                    }
                    if currentBlock(context.state) == nil
                        && upcomingBlocks(context.state).isEmpty,
                       let summary = planSummary(context.state) {
                        Text(summary)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                Spacer()
                BlockPie(context: context)
            }
            PlanBar(state: context.state, accent: accent(context))
        }
        .padding(14)
        .activityBackgroundTint(.black.opacity(0.75))
    }
}

/// Execution Live Activity. Content state carries the whole baked group, so
/// the current block and the countdown come from `Date()` vs. block times —
/// the app only pushes an update when the schedule itself changes.
struct TimeBlockLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimeBlockActivityAttributes.self) { context in
            ActivityContent(context: context)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.attributes.groupName)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .padding(.top, 1)
                }
                DynamicIslandExpandedRegion(.bottom, priority: 1) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .center, spacing: 12) {
                            IslandBlockRows(state: context.state)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .offset(y: -6)
                            BlockRing(context: context, diameter: 64, showsTimer: true)
                                .offset(y: -8)
                        }
                        PlanBar(state: context.state, accent: accent(context))
                            .padding(.horizontal, 2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                if currentBlock(context.state) != nil || nextBlock(context.state) != nil {
                    BlockRing(context: context, diameter: 22, showsTimer: false)
                } else {
                    Image(systemName: "timer")
                }
            } compactTrailing: {
                compactCountdown(context.state)
                    .font(.caption2.monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.65)
                    .frame(width: 34, alignment: .trailing)
            } minimal: {
                Image(systemName: "timer")
            }
            .contentMargins([.leading, .trailing], 22, for: .expanded)
        }
        .supplementalActivityFamilies([.small])
    }
}
