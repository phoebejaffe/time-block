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

/// Render model shared by the Live Activity and the home-screen widget —
/// the resolved group plus owner-side run alarms, narrowed to plain data
/// so both surfaces draw the same card.
struct PlanSurface {
    var groupName: String
    var groupColor: String
    var group: WidgetSnapshot.Group
    var upcomingAlarms: [WidgetSnapshotAlarm]?
    var isStale = false
}

/// Live Activities can resolve their container material and content
/// environment independently on current iOS versions. The lock-screen card
/// therefore derives every appearance-dependent color from this one value
/// rather than letting the background and foreground drift apart.
private func planUsesDarkAppearance(
    colorScheme: ColorScheme,
    isLuminanceReduced: Bool
) -> Bool {
    colorScheme == .dark || isLuminanceReduced
}

private func planCardBackgroundColor(dark: Bool) -> Color {
    dark ? Color.black.opacity(0.75) : Color.white.opacity(0.82)
}

private func surface(for context: LAContext) -> PlanSurface {
    PlanSurface(
        groupName: context.attributes.groupName,
        groupColor: context.attributes.groupColor,
        group: context.state.group,
        upcomingAlarms: context.state.upcomingAlarms,
        isStale: context.isStale)
}

func currentBlock(_ surface: PlanSurface)
    -> WidgetSnapshot.Block?
{
    PlanTimeline.currentBlock(in: surface.group.blocks, at: Date())
}

func nextBlock(_ surface: PlanSurface)
    -> WidgetSnapshot.Block?
{
    PlanTimeline.nextBlock(in: surface.group.blocks, at: Date())
}


func upcomingBlocks(_ surface: PlanSurface)
    -> [WidgetSnapshot.Block]
{
    PlanTimeline.upcomingBlocks(in: surface.group.blocks, at: Date())
}

func previousBlock(_ surface: PlanSurface)
    -> WidgetSnapshot.Block?
{
    PlanTimeline.previousBlock(in: surface.group.blocks, at: Date())
}

/// Whole-plan span (first block start → last block end) for the bottom
/// progress bar.
func planInterval(_ surface: PlanSurface)
    -> ClosedRange<Date>?
{
    PlanTimeline.planInterval(in: surface.group.blocks)
}

func planSummary(_ surface: PlanSurface) -> String? {
    WidgetRenderPlan.planSummary(interval: planInterval(surface))
}

func accent(_ surface: PlanSurface) -> Color {
    Color(hex: surface.groupColor) ?? .green
}

/// Compact countdown content shared by the island's trailing slot and the
/// small-family overlay: blocks an hour or longer count down in narrow
/// hour/minute components since seconds-precision timers can't fit.
@ViewBuilder
private func compactCountdown(_ surface: PlanSurface)
    -> some View
{
    if let target = WidgetRenderPlan.compactCountdownTarget(
        current: currentBlock(surface), next: nextBlock(surface)) {
        switch target {
        case .narrowComponents(let endAt):
            Text(.dateRange(endingAt: endAt), format: .hoursMinutesNarrow)
        case .timer(let date):
            Text(date, style: .timer)
        }
    }
}

/// Mini-agenda row for a non-current block: "11:35 AM  Out the door".
/// The fixed-width time column keeps block titles aligned.
struct AgendaRow: View {
    let title: String
    let time: String
    var timeWidth: CGFloat = 56
    var titleFont: Font = .subheadline

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(time)
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(width: timeWidth, alignment: .leading)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text(title)
                .font(titleFont)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

private struct PlanBarSegment: Identifiable {
    let id: String
    let interval: ClosedRange<Date>
    let widthFraction: CGFloat
    let compressed: Bool
    let isLast: Bool
    /// The block's own color, falling back to the group accent.
    let color: Color
    /// Muted variant painted under the unfilled track so upcoming blocks
    /// still read as their color instead of uniform track grey.
    let trackColor: Color
}

/// Fill colors for the plan bar. Dark cards lighten toward white until
/// luminance clears the target (or the mix floor) so fills read bright — a
/// thick flat fill of the raw color reads much duller than the ring's thin
/// arc of the same hue. On a light card the raw color already reads well,
/// and lightening would wash the fill out.
private func lightenedFillColor(_ hex: String, dark: Bool) -> Color? {
    if !dark { return Color(hex: hex) }
    var raw = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.hasPrefix("#") { raw.removeFirst() }
    guard raw.count == 6, let value = UInt32(raw, radix: 16) else { return nil }
    func channel(_ shift: UInt32) -> Double {
        Double((value >> shift) & 0xff) / 255
    }
    let r = channel(16), g = channel(8), b = channel(0)
    func linear(_ c: Double) -> Double {
        c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
    }
    var t = 1.0
    while t > 0.35,
          0.2126 * linear(r * t + (1 - t))
            + 0.7152 * linear(g * t + (1 - t))
            + 0.0722 * linear(b * t + (1 - t)) < 0.5
    {
        t -= 0.05
    }
    return Color(red: r * t + (1 - t), green: g * t + (1 - t), blue: b * t + (1 - t))
}

/// Muted variant of a block color for the unfilled bar track: mostly the
/// backing grey with enough hue to tell segments apart. The grey anchor
/// follows the card (dark in dark mode, light in light mode).
private func mutedTrackColor(_ hex: String, dark: Bool) -> Color {
    let base = dark ? 0.18 : 0.82
    var raw = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.hasPrefix("#") { raw.removeFirst() }
    guard raw.count == 6, let value = UInt32(raw, radix: 16) else {
        return Color(white: base)
    }
    let mix = 0.5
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
struct PlanBar: View {
    let surface: PlanSurface
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    private let barHeight: CGFloat = 5

    private var accentColor: Color { accent(surface) }
    private var usesDarkAppearance: Bool {
        planUsesDarkAppearance(
            colorScheme: colorScheme,
            isLuminanceReduced: isLuminanceReduced)
    }

    /// The bar avoids `.position()` entirely: Live Activities render
    /// out-of-process from an archived view tree, and geometry-positioned
    /// overlays can silently drop on device while linear layout survives.
    /// Ticks and compression marks are therefore edge/center overlays inside
    /// each segment's own frame.
    var body: some View {
        let segments = segmentLayouts(surface)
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
                        ForEach(alarmTicks(surface, segments: segments)) { tick in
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
        _ surface: PlanSurface,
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
                for (alarmIndex, alarm) in (surface.upcomingAlarms ?? []).enumerated() {
                    let t = alarm.fireAt
                    let inside = t >= segment.interval.lowerBound
                        && (t < segment.interval.upperBound
                            || (segment.isLast && t == segment.interval.upperBound))
                    guard inside else { continue }
                    let frac = CGFloat(
                        t.timeIntervalSince(segment.interval.lowerBound) / duration)
                    positioned.append((
                        fraction: offset + width * frac,
                        id: alarm.key
                            ?? "\(alarmIndex)-\(alarm.fireAt.timeIntervalSinceReferenceDate)",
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

    /// Every segment is the same `ProgressView(timerInterval:)` — a past
    /// interval clamps full, a future one clamps empty, the current one
    /// animates. Uniform view type per position is load-bearing: when the
    /// state changes at a seam, views that swap type crossfade as two
    /// mismatched rectangles instead of animating the fill; keeping them
    /// identical lets the system animate the fraction change in place.
    /// The style must stay stock — a custom `ProgressViewStyle` is not a
    /// system primitive, so the render server evaluates it once at archive
    /// time and the fill freezes.
    private func fill(for segment: PlanBarSegment) -> some View {
        ProgressView(timerInterval: segment.interval, countsDown: false) {
            EmptyView()
        } currentValueLabel: {
            EmptyView()
        }
        .tint(segment.color)
    }

    private func visualDuration(of block: WidgetSnapshot.Block) -> TimeInterval {
        let duration = block.endAt.timeIntervalSince(block.startAt)
        return duration > 45 * 60 ? 45 * 60 : duration
    }

    private func segmentLayouts(_ surface: PlanSurface)
        -> [PlanBarSegment]
    {
        let blocks = surface.group.blocks.filter { $0.endAt > $0.startAt }
        let total = blocks.reduce(0) { $0 + visualDuration(of: $1) }
        guard total > 0 else { return [] }
        return blocks.enumerated().map { index, block in
            PlanBarSegment(
                id: block.id,
                interval: block.startAt...block.endAt,
                widthFraction: CGFloat(visualDuration(of: block) / total),
                compressed: block.endAt.timeIntervalSince(block.startAt) > 45 * 60,
                isLast: index == blocks.count - 1,
                color: lightenedFillColor(block.color ?? surface.group.color, dark: usesDarkAppearance)
                    ?? accentColor,
                trackColor: mutedTrackColor(block.color ?? surface.group.color, dark: usesDarkAppearance))
        }
    }
}

/// Radial alarm ticks drawn directly into the ring's square. Live
/// Activities archive their view tree for an out-of-process renderer, where
/// rotated/offset overlay layers can silently drop; a plain Shape leaves no
/// positioning to layout. The exact block end is included — it is the ring's
/// full-turn position, where end-pinned alarms fire.
private struct RingAlarmTicksShape: Shape {
    let alarms: [WidgetSnapshotAlarm]
    let block: WidgetSnapshot.Block
    let fired: Bool
    let now: Date

    func path(in rect: CGRect) -> Path {
        let duration = block.endAt.timeIntervalSince(block.startAt)
        guard duration > 0 else { return Path() }
        let side = min(rect.width, rect.height)
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let radius = side / 2
        let tickLength = max(3, side * 0.12)
        let tickWidth = max(1.5, side * 0.03)
        var path = Path()
        for alarm in alarms {
            // Boundary fire times are ambiguous by position alone (one
            // block's end is the next block's start), so new payloads carry
            // the owning block id. Older payloads fall back to containment.
            guard alarm.taskId == nil || alarm.taskId == block.id else { continue }
            guard (alarm.fireAt <= now) == fired else { continue }
            let fraction = alarm.fireAt.timeIntervalSince(block.startAt) / duration
            guard fraction >= 0 && fraction <= 1 else { continue }
            let angle = CGFloat(2 * .pi * fraction)
            // Clockwise from 12 o'clock. `radial` points from the center
            // toward the tick; `tangent` gives the tick its width.
            let radial = CGVector(dx: sin(angle), dy: -cos(angle))
            let tangent = CGVector(dx: cos(angle), dy: sin(angle))
            let innerRadius = radius - tickLength
            let inner = CGPoint(
                x: center.x + radial.dx * innerRadius,
                y: center.y + radial.dy * innerRadius)
            let outer = CGPoint(
                x: center.x + radial.dx * radius,
                y: center.y + radial.dy * radius)
            let halfWidth = CGVector(
                dx: tangent.dx * tickWidth / 2,
                dy: tangent.dy * tickWidth / 2)
            path.move(to: CGPoint(x: inner.x - halfWidth.dx, y: inner.y - halfWidth.dy))
            path.addLine(to: CGPoint(x: outer.x - halfWidth.dx, y: outer.y - halfWidth.dy))
            path.addLine(to: CGPoint(x: outer.x + halfWidth.dx, y: outer.y + halfWidth.dy))
            path.addLine(to: CGPoint(x: inner.x + halfWidth.dx, y: inner.y + halfWidth.dy))
            path.closeSubpath()
        }
        return path
    }
}

/// Clock-style fill of the current block's elapsed time. `ProgressView(timerInterval:)`
/// is the only Live Activity primitive that animates on its own — that's what
/// drives the rotational fill. Between blocks the ring stays empty and the
/// optional text counts down to the next block's start.
struct BlockRing: View {
    let surface: PlanSurface
    let diameter: CGFloat
    let showsTimer: Bool
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced

    private var usesDarkAppearance: Bool {
        planUsesDarkAppearance(
            colorScheme: colorScheme,
            isLuminanceReduced: isLuminanceReduced)
    }

    var body: some View {
        let now = Date()
        return Group {
            if let current = currentBlock(surface) {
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
                    .tint(Color(hex: current.color ?? surface.groupColor)
                        ?? accent(surface))
                    RingAlarmTicksShape(
                        alarms: surface.upcomingAlarms ?? [],
                        block: current,
                        fired: false,
                        now: now)
                        .fill(Color.red)
                    RingAlarmTicksShape(
                        alarms: surface.upcomingAlarms ?? [],
                        block: current,
                        fired: true,
                        now: now)
                        .fill(Color.red.opacity(0.5))
                    if showsTimer {
                        // timerInterval text clamps at 0:00 — unlike .timer, it never
                        // counts UP past the boundary when the view can't re-render.
                        pieTimer(current.startAt...current.endAt)
                    }
                }
                .frame(width: diameter, height: diameter)
            } else if let next = nextBlock(surface) {
                ZStack {
                    Circle().stroke(
                        (usesDarkAppearance ? Color.white : Color.black).opacity(0.35),
                        lineWidth: max(2, diameter / 15))
                    if showsTimer {
                        pieTimer(Date()...next.startAt)
                    }
                }
                .frame(width: diameter, height: diameter)
            }
        }
    }

    private func pieTimer(_ interval: ClosedRange<Date>) -> some View {
        Text(timerInterval: interval)
            .font((diameter >= 60 ? Font.callout : Font.caption)
                .monospacedDigit().weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .shadow(
                color: usesDarkAppearance ? .black.opacity(0.7) : .white.opacity(0.85),
                radius: 2)
    }
}

/// Lock-screen-sized ring, nudged right to balance the agenda column.
struct BlockPie: View {
    let surface: PlanSurface
    var diameter: CGFloat = 74

    var body: some View {
        BlockRing(surface: surface, diameter: diameter, showsTimer: true)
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
    let surface: PlanSurface

    var body: some View {
        let current = currentBlock(surface)
        let upcoming = upcomingBlocks(surface)
        VStack(alignment: .leading, spacing: 4) {
            if let current {
                IslandBlockRow(marker: "NOW", title: current.title, prominent: true)
            }
            ForEach(upcoming.prefix(2), id: \.id) { block in
                IslandBlockRow(
                    marker: block.startAt.formatted(date: .omitted, time: .shortened),
                    title: block.title,
                    prominent: false)
            }
            if current == nil && upcoming.isEmpty, let summary = planSummary(surface) {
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
    let surface: PlanSurface

    var body: some View {
        ZStack {
            BlockRing(surface: surface, diameter: 22, showsTimer: false)
            compactCountdown(surface)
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
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced

    /// Journals one line per render pass. Update pushes force a re-render,
    /// so the diag timestamp on these lines is the device-side record of
    /// when seam pushes actually drew — the correlation evidence for alarm
    /// fire windows that sit on block boundaries.
    init(context: LAContext) {
        self.context = context
        let surf = surface(for: context)
        WidgetSnapshotStore.diag(
            AlarmDiagJournal.runRenderLine(
                groupId: context.state.group.id,
                currentBlockId: currentBlock(surf)?.id,
                isStale: context.isStale))
    }

    var body: some View {
        let usesDark = planUsesDarkAppearance(
            colorScheme: colorScheme,
            isLuminanceReduced: isLuminanceReduced)
        let foregroundColor: Color = usesDark ? .white : .black
        if activityFamily == .small {
            SmallFamilyView(surface: surface(for: context))
        } else {
            LockScreenView(surface: surface(for: context))
                .padding(14)
                // Hierarchical secondary styles derive from this explicit
                // primary color, keeping foreground and background paired in
                // the same render pass. The inner background preserves that
                // pair even when the outer system tint resolves incorrectly.
                .foregroundStyle(foregroundColor)
                .background(planCardBackgroundColor(dark: usesDark))
                .activityBackgroundTint(planCardBackgroundColor(dark: usesDark))
                .activitySystemActionForegroundColor(foregroundColor)
        }
    }
}

/// The plan card: group header, previous/current/upcoming agenda rows, the
/// clock ring, and the whole-plan progress bar. Drawn unmodified by the
/// Live Activity's lock-screen surface and (via `compact`) by the
/// home-screen widget.
struct LockScreenView: View {
    let surface: PlanSurface
    /// systemSmall home-widget variant: smaller ring, narrower time column,
    /// no previous row, one upcoming row.
    var compact = false

    private var timeColumn: CGFloat { compact ? 46 : 56 }
    private var upcomingLimit: Int { compact ? 1 : 2 }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 4 : 6) {
            HStack {
                VStack(alignment: .leading, spacing: compact ? 3 : 4) {
                    HStack {
                        Circle()
                            .fill(accent(surface))
                            .frame(width: 8, height: 8)
                        Text(surface.groupName)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        Spacer()
                        if surface.isStale {
                            Text("Out of date")
                                .font(.callout.weight(.bold))
                                .foregroundStyle(.orange)
                        }
                    }
                    if !compact, let previous = previousBlock(surface) {
                        AgendaRow(
                            title: previous.title,
                            time: previous.startAt.formatted(
                                date: .omitted, time: .shortened),
                            timeWidth: timeColumn)
                    }
                    if let current = currentBlock(surface) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(current.startAt.formatted(date: .omitted, time: .shortened))
                                .font(.caption.monospacedDigit())
                                .frame(width: timeColumn, alignment: .leading)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            Text(current.title)
                                .font(compact ? .headline : .title3)
                                .lineLimit(1)
                            Spacer()
                        }
                    } else if let next = nextBlock(surface) {
                        if compact {
                            VStack(alignment: .leading, spacing: 0) {
                                Text("Plan starts in")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(.secondary)
                                Text(timerInterval: Date()...next.startAt)
                                    .font(.headline.monospacedDigit())
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.7)
                            }
                        } else {
                            HStack(alignment: .firstTextBaseline, spacing: 4) {
                                Text("Plan starts in")
                                    .font(.title3).lineLimit(1)
                                Text(timerInterval: Date()...next.startAt)
                                    .font(.title3.monospacedDigit())
                                Spacer()
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(upcomingBlocks(surface).prefix(upcomingLimit), id: \.id) { block in
                            AgendaRow(
                                title: block.title,
                                time: block.startAt.formatted(
                                    date: .omitted, time: .shortened),
                                timeWidth: timeColumn)
                        }
                    }
                    if currentBlock(surface) == nil
                        && upcomingBlocks(surface).isEmpty,
                       let summary = planSummary(surface) {
                        Text(summary)
                            .font(compact ? .caption.weight(.semibold)
                                : .subheadline.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                Spacer()
                BlockPie(surface: surface, diameter: compact ? 48 : 74)
            }
            PlanBar(surface: surface)
        }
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
                            IslandBlockRows(surface: surface(for: context))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .offset(y: -6)
                            BlockRing(surface: surface(for: context), diameter: 64, showsTimer: true)
                                .offset(y: -8)
                        }
                        PlanBar(surface: surface(for: context))
                            .padding(.horizontal, 2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                if currentBlock(surface(for: context)) != nil
                    || nextBlock(surface(for: context)) != nil {
                    BlockRing(surface: surface(for: context), diameter: 22, showsTimer: false)
                } else {
                    Image(systemName: "timer")
                }
            } compactTrailing: {
                compactCountdown(surface(for: context))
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
