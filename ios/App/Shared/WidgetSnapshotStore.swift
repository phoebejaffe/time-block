import Foundation

/// Shared App Group storage: the snapshot the widget/Live Activity render
/// from, plus a FIFO of actions enqueued by native surfaces (widget buttons,
/// Live Activity buttons) for the JS app to consume on foreground.
/// Add this file to BOTH the app target and the widget extension target.
enum WidgetSnapshotStore {
    /// Derived from the app bundle id — the extension's bundle id appends
    /// ".widget", which must be stripped so both targets share one group.
    static var appGroupId: String {
        let appBundleId = (Bundle.main.bundleIdentifier ?? "day.timeblock.app")
            .replacingOccurrences(of: ".widget", with: "")
        return "group.\(appBundleId).snapshot"
    }

    static var container: URL? {
        FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupId)
    }

    private static var snapshotURL: URL? {
        container?.appendingPathComponent("widget-snapshot.json")
    }

    private static var actionsURL: URL? {
        container?.appendingPathComponent("pending-actions.json")
    }

    private static var legacyDiagURL: URL? {
        container?.appendingPathComponent("diag.log")
    }

    private static var diagDirectoryURL: URL? {
        container?.appendingPathComponent("Library/Caches", isDirectory: true)
    }

    private static var diagURL: URL? {
        diagDirectoryURL?.appendingPathComponent("timeblock-diagnostics.log")
    }

    private static let diagLock = NSLock()

    /// devicectl may copy approved app-group subdirectories but not files at
    /// the container root. Move the original root-level log into Caches while
    /// preserving evidence recorded by versions before the move.
    private static func migrateLegacyDiagLocked() {
        guard let directory = diagDirectoryURL,
              let url = diagURL,
              let legacyURL = legacyDiagURL
        else { return }
        try? FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true)
        guard let legacyData = try? Data(contentsOf: legacyURL),
              !legacyData.isEmpty
        else { return }
        var data = legacyData
        if data.last != UInt8(ascii: "\n") {
            data.append(UInt8(ascii: "\n"))
        }
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: url, options: .atomic)
        }
        try? FileManager.default.removeItem(at: legacyURL)
    }

    // MARK: - Cross-process diagnostics
    //
    // The widget extension can't NSLog into the app's Xcode console — it
    // appends lines here instead, and the app's drain poll forwards them to
    // JS so they surface next to the app-side [TimeBlock] logs.

    private static let diagMaxBytes = 256 * 1_024
    private static let diagLineMaxChars = 4 * 1_024
    private static let diagRepeatSuppressSeconds: TimeInterval = 5 * 60
    private static let diagMaxRepeatEntries = 1_024
    private static let diagRepeatSampleChars = 160
    private static let diagAreaBudgets: [String: Int] = [
        "sync": 96 * 1_024,
        "alarm": 64 * 1_024,
        "la": 48 * 1_024,
        "other": 48 * 1_024,
    ]
    /// Newest rare LA lifecycle evidence reserved inside the LA area budget.
    private static let diagLaPriorityBudget = 12 * 1_024

    private struct DiagRepeatState {
        var lastLogged: TimeInterval
        var occurrenceCount = 1
        var suppressedCount = 0
        var firstSuppressed: TimeInterval?
        var lastSuppressed: TimeInterval?
    }

    private static var recentDiagLines = [String: DiagRepeatState]()
    private static var recentDiagOrder = [String]()

    private static func diagBody(_ line: String) -> Substring {
        guard let firstSpace = line.firstIndex(of: " ") else {
            return Substring(line)
        }
        let firstToken = line[..<firstSpace]
        guard firstToken.count >= 10,
              firstToken.prefix(4).allSatisfy(\.isNumber),
              firstToken.dropFirst(4).first == "-",
              firstToken.contains("T")
        else { return Substring(line) }
        return line[line.index(after: firstSpace)...]
    }

    private static func diagArea(_ line: String) -> String {
        let body = diagBody(line)
        let token = body.split(separator: " ", maxSplits: 1).first.map(String.init) ?? ""
        let lowerToken = token.lowercased()
        let lowerBody = body.lowercased()
        if lowerToken.hasPrefix("sync:") { return "sync" }
        if lowerToken.hasPrefix("alarm") { return "alarm" }
        if lowerToken.hasPrefix("la") ||
            lowerToken.hasPrefix("primed") ||
            lowerToken.hasPrefix("retire") ||
            lowerBody.hasPrefix("request ") {
            return "la"
        }
        return "other"
    }

    private static func protectedLaDiag(_ line: String) -> Bool {
        let body = diagBody(line).lowercased()
        return body.hasPrefix("la:start-failure") ||
            body.hasPrefix("la:apns-state") ||
            body.hasPrefix("la:start-circuit") ||
            body.hasPrefix("la:endpoint-config") ||
            body.hasPrefix("la:configure-fail") ||
            body.hasPrefix("la:retire-idle") ||
            body.hasPrefix("la:repeat-suppressed") ||
            body.hasPrefix("la:publish-begin") ||
            body.hasPrefix("la:publish-ok") ||
            body.hasPrefix("la:publish-fail") ||
            body.hasPrefix("la:publish-deadtoken") ||
            body.hasPrefix("la:end-") ||
            body.hasPrefix("primed activity") ||
            body.hasPrefix("request ") ||
            body.hasPrefix("retire stray activity") ||
            body.contains(" zombie reaped") ||
            body.contains(" native publish") ||
            body.contains(" native end publish") ||
            body.contains(" locally ended after account publish")
    }

    private static func repeatExemptDiag(_ line: String) -> Bool {
        line.hasPrefix("sync:calendar-auto-sync-write-") ||
            line.hasPrefix("sync:calendar-auto-sync-manual-")
    }

    private static func repeatEligibleDiag(_ line: String) -> Bool {
        line.hasPrefix("alarm:") ||
            line.hasPrefix("alarm-sync") ||
            line.hasPrefix("alarm-reuse") ||
            line.hasPrefix("la:") ||
            line.hasPrefix("LA ") ||
            line.hasPrefix("primed ") ||
            line.hasPrefix("request ") ||
            line.hasPrefix("sync:calendar-auto-sync-instance-skip") ||
            line.hasPrefix("sync:calendar-auto-sync-evaluate-no-writes")
    }

    private static func diagIso(_ timestamp: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: timestamp))
    }

    private static func diagJsonString(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value),
              let encoded = String(data: data, encoding: .utf8)
        else { return "\"\"" }
        return encoded
    }

    private static func repeatSummaryDiagLine(
        _ line: String, state: DiagRepeatState
    ) -> String {
        let first = state.firstSuppressed.map { diagJsonString(diagIso($0)) } ?? "null"
        let last = state.lastSuppressed.map { diagJsonString(diagIso($0)) } ?? "null"
        let sample = diagJsonString(String(line.prefix(diagRepeatSampleChars)))
        return "\(diagArea(line)):repeat-suppressed {\"firstSuppressedAt\":\(first),\"lastSuppressedAt\":\(last),\"occurrences\":\(state.occurrenceCount),\"sample\":\(sample),\"suppressed\":\(state.suppressedCount)}"
    }

    private static func consumeRepeatSummariesLocked(
        now: TimeInterval, force: Bool
    ) -> [String] {
        var summaries: [String] = []
        for line in recentDiagLines.keys.sorted() {
            guard var state = recentDiagLines[line],
                  state.suppressedCount > 0,
                  force || now - state.lastLogged >= diagRepeatSuppressSeconds
            else { continue }
            summaries.append(repeatSummaryDiagLine(line, state: state))
            state.occurrenceCount = 0
            state.suppressedCount = 0
            state.firstSuppressed = nil
            state.lastSuppressed = nil
            recentDiagLines[line] = state
        }
        return summaries
    }

    private static func repeatDecisionDiagLocked(
        _ line: String, now: TimeInterval
    ) -> (suppress: Bool, summaries: [String]) {
        let summaries = consumeRepeatSummariesLocked(now: now, force: false)
        if repeatExemptDiag(line) || !repeatEligibleDiag(line) {
            return (false, summaries)
        }
        if var state = recentDiagLines[line],
           now - state.lastLogged < diagRepeatSuppressSeconds {
            state.occurrenceCount += 1
            state.suppressedCount += 1
            if state.firstSuppressed == nil { state.firstSuppressed = now }
            state.lastSuppressed = now
            recentDiagLines[line] = state
            recentDiagOrder.removeAll { $0 == line }
            recentDiagOrder.append(line)
            return (true, summaries)
        }
        recentDiagLines[line] = DiagRepeatState(lastLogged: now)
        recentDiagOrder.removeAll { $0 == line }
        recentDiagOrder.append(line)
        while recentDiagOrder.count > diagMaxRepeatEntries {
            let oldest = recentDiagOrder.removeFirst()
            recentDiagLines.removeValue(forKey: oldest)
        }
        return (false, summaries)
    }

    private static func cappedDiagLine(_ line: String) -> String {
        guard line.count > diagLineMaxChars else { return line }
        return String(line.prefix(diagLineMaxChars - 12)) + "…[truncated]"
    }

    private static func trimDiagText(_ text: String) -> String {
        var lines = text
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { cappedDiagLine(String($0)) }
        if lines.isEmpty { return "" }
        var used = ["sync": 0, "alarm": 0, "la": 0, "other": 0]
        var keep = [Bool](repeating: false, count: lines.count)
        var total = 0
        var laPriorityUsed = 0
        var index = lines.count - 1

        // Rare lifecycle evidence is more valuable than routine LA noise.
        // Give it a small reserve inside the LA area before routine lines
        // compete for the rest of that area's budget.
        while index >= 0 {
            let line = lines[index]
            let size = line.utf8.count + 1
            if diagArea(line) == "la",
               protectedLaDiag(line),
               laPriorityUsed + size <= diagLaPriorityBudget,
               used["la", default: 0] + size <= diagAreaBudgets["la", default: 0] {
                laPriorityUsed += size
                used["la", default: 0] += size
                total += size
                keep[index] = true
            }
            if index == 0 { break }
            index -= 1
        }

        index = lines.count - 1
        while index >= 0 {
            if !keep[index] {
                let line = lines[index]
                let area = diagArea(line)
                let size = line.utf8.count + 1
                if used[area, default: 0] + size <= diagAreaBudgets[area, default: 0] {
                    used[area, default: 0] += size
                    total += size
                    keep[index] = true
                }
            }
            if index == 0 { break }
            index -= 1
        }
        index = lines.count - 1
        while index >= 0 && total < diagMaxBytes {
            if !keep[index] {
                let size = lines[index].utf8.count + 1
                if total + size <= diagMaxBytes {
                    total += size
                    keep[index] = true
                }
            }
            if index == 0 { break }
            index -= 1
        }
        lines = lines.indices.compactMap { keep[$0] ? lines[$0] : nil }
        return lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n"
    }

    private static func appendDiagEntriesLocked(
        _ lines: [String], to url: URL, now: Date
    ) {
        guard !lines.isEmpty else { return }
        let stamp = ISO8601DateFormatter().string(from: now)
        let entry = lines.map { "\(stamp) \($0)\n" }.joined()
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(Data(entry.utf8))
            try? handle.close()
        } else {
            try? entry.write(to: url, atomically: true, encoding: .utf8)
        }
        // Keep enough history to reconstruct an overnight incident while
        // preventing one noisy area from evicting rarer calendar-sync evidence.
        if let size = try? FileManager.default
            .attributesOfItem(atPath: url.path)[.size] as? Int,
           size > diagMaxBytes,
           let data = try? Data(contentsOf: url),
           let text = String(data: data, encoding: .utf8) {
            let trimmed = trimDiagText(text)
            try? trimmed.write(to: url, atomically: true, encoding: .utf8)
        }
    }

    static func diag(_ line: String) {
        guard let url = diagURL else { return }
        diagLock.lock()
        defer { diagLock.unlock() }
        migrateLegacyDiagLocked()
        let now = Date()
        let cappedLine = cappedDiagLine(line)
        let decision = repeatDecisionDiagLocked(
            cappedLine, now: now.timeIntervalSince1970)
        var lines = decision.summaries
        if !decision.suppress { lines.append(cappedLine) }
        appendDiagEntriesLocked(lines, to: url, now: now)
    }

    static func readDiag() -> String {
        guard let url = diagURL else { return "" }
        diagLock.lock()
        defer { diagLock.unlock() }
        migrateLegacyDiagLocked()
        let now = Date()
        let summaries = consumeRepeatSummariesLocked(
            now: now.timeIntervalSince1970, force: true)
        appendDiagEntriesLocked(summaries, to: url, now: now)
        guard let data = try? Data(contentsOf: url) else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    static func clearDiag() {
        guard let url = diagURL else { return }
        diagLock.lock()
        defer { diagLock.unlock() }
        recentDiagLines.removeAll()
        recentDiagOrder.removeAll()
        try? FileManager.default.removeItem(at: url)
    }

    /// Compatibility shim for older app builds; new diagnostics use readDiag
    /// so history survives instead of being consumed by the console poller.
    static func drainDiag() -> [String] {
        let text = readDiag()
        clearDiag()
        return text.split(separator: "\n").map(String.init)
    }

    static func clearDeletionState() throws {
        guard container != nil else {
            throw NSError(
                domain: "WidgetSnapshotStore",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "App Group container unavailable"])
        }
        diagLock.lock()
        defer { diagLock.unlock() }

        var failures: [String] = []
        for (label, url) in [
            ("snapshot", snapshotURL),
            ("actions", actionsURL),
            ("diagnostics", diagURL),
            ("legacy-diagnostics", legacyDiagURL),
        ] {
            guard let url, FileManager.default.fileExists(atPath: url.path) else {
                continue
            }
            do {
                try FileManager.default.removeItem(at: url)
            } catch {
                failures.append(label)
            }
        }
        if !failures.isEmpty {
            throw NSError(
                domain: "WidgetSnapshotStore",
                code: 3,
                userInfo: [NSLocalizedDescriptionKey:
                    "Could not clear App Group state: \(failures.joined(separator: ","))"])
        }
    }

    static func writeSnapshot(_ json: String) throws {
        guard let url = snapshotURL else {
            throw NSError(
                domain: "WidgetSnapshotStore", code: 1,
                userInfo: [NSLocalizedDescriptionKey:
                    "App Group container unavailable — group.day.timeblock.app.snapshot"])
        }
        if json.isEmpty {
            try? FileManager.default.removeItem(at: url)
        } else {
            try json.write(to: url, atomically: true, encoding: .utf8)
        }
    }

    static func readSnapshot() -> WidgetSnapshot? {
        guard let url = snapshotURL,
              let data = try? Data(contentsOf: url) else { return nil }
        let snapshot = try? JSONDecoder.timeBlock.decode(WidgetSnapshot.self, from: data)
        // Unknown schema versions are treated as absent rather than crash.
        guard snapshot?.version == 1 else { return nil }
        return snapshot
    }

    // MARK: - Pending actions FIFO

    static func enqueueAction(_ action: PendingAction) {
        // Stamp the enqueue time so JS can drop taps that sat in the queue
        // past their usefulness (app killed/suspended before the drain).
        var stamped = action
        if stamped.enqueuedAt == nil { stamped.enqueuedAt = Date() }
        var actions = pendingActions()
        actions.append(stamped)
        writeActions(actions)
    }

    static func pendingActions() -> [PendingAction] {
        guard let url = actionsURL,
              let data = try? Data(contentsOf: url),
              let actions = try? JSONDecoder.timeBlock.decode([PendingAction].self, from: data)
        else { return [] }
        return actions
    }

    /// Read all queued actions and clear the queue.
    static func drainPendingActions() -> [[String: Any]] {
        let actions = pendingActions()
        writeActions([])
        return actions.map { $0.jsObject }
    }

    private static func writeActions(_ actions: [PendingAction]) {
        guard let url = actionsURL else { return }
        if actions.isEmpty {
            try? FileManager.default.removeItem(at: url)
        } else if let data = try? JSONEncoder.timeBlock.encode(actions) {
            try? data.write(to: url, options: .atomic)
        }
    }

    /// Optimistic local mutation so native surfaces re-render before the JS
    /// app drains the pending action and repushes authoritative state.
    static func markDone(groupId: String, taskId: String) {
        guard var snapshot = readSnapshot(),
              let gi = snapshot.groups.firstIndex(where: { $0.id == groupId }),
              let bi = snapshot.groups[gi].blocks.firstIndex(where: { $0.id == taskId })
        else { return }
        snapshot.groups[gi].blocks[bi].done = true
        guard let data = try? JSONEncoder.timeBlock.encode(snapshot),
              let json = String(data: data, encoding: .utf8)
        else { return }
        try? writeSnapshot(json)
    }
}

struct PendingAction: Codable {
    var type: String // "done" | "delay" | "delay5" | "openRun" (widget/LA/alarm FIFO; "skip" arrives via notification events)
    var groupId: String
    var taskId: String?
    var alarmFireAt: String?
    var enqueuedAt: Date?

    var jsObject: [String: Any] {
        var obj: [String: Any] = ["type": type, "groupId": groupId]
        if let taskId { obj["taskId"] = taskId }
        if let alarmFireAt { obj["alarmFireAt"] = alarmFireAt }
        if let enqueuedAt {
            obj["enqueuedAt"] = ISO8601DateFormatter().string(from: enqueuedAt)
        }
        return obj
    }
}

// MARK: - Snapshot contract v1 (mirror of src/lib/widgetSnapshot.ts)

/// Owner-device run alarm carried in the snapshot and in the Live
/// Activity's `upcomingAlarms` — identical wire shape in both payloads.
struct WidgetSnapshotAlarm: Codable, Hashable {
    /// Render identity in legacy payloads.
    var key: String?
    /// Owning block id in legacy payloads. Current renderers only need the
    /// fire instant and use containment when this is absent.
    var taskId: String?
    var fireAt: Date
    /// Present only in legacy payloads; alarm ticks render without it.
    var blockTitle: String?
}

// Hashable: ActivityAttributes.ContentState requires it.
struct WidgetSnapshot: Codable, Hashable {
    var version: Int
    var generatedAt: Date
    /// Owner-device run alarms (absent on non-owning devices). Root-level —
    /// not on a group — so groups stay byte-identical to the ones embedded
    /// in Live Activity states.
    var upcomingAlarms: [WidgetSnapshotAlarm]?
    /// Passive-widget rollover series keyed by group id. Kept off the group
    /// so executing groups embedded in Live Activity states keep the original
    /// v1 group wire shape.
    var occurrences: [String: OccurrenceSeries]?
    /// The active execution run's immutable id — the zombie reaper's precise
    /// discriminator against the executionRunId in each Live Activity's
    /// content state. Optional so older snapshots still decode.
    var executionRunId: String?
    /// Every active execution run lineage. Additive optional v1 field; the
    /// scalar above remains the legacy mirror of the earliest run.
    var executionRuns: [ExecutionRun]?
    var groups: [Group]

    struct ExecutionRun: Codable, Hashable {
        var runId: String
        var groupId: String
    }

    struct Group: Codable, Hashable {
        var id: String
        var name: String
        var color: String
        var executing: Bool
        var blocks: [Block]
    }

    struct OccurrenceSeries: Codable, Hashable {
        /// First instant at which the group's top-level `blocks` stop being
        /// the inferred current occurrence.
        var currentExpiresAt: Date
        /// Ordered future occurrence instances, each selected when the prior
        /// occurrence expires.
        var futureOccurrences: [Occurrence]
    }

    struct Occurrence: Codable, Hashable {
        var expiresAt: Date
        var blocks: [Block]
    }

    struct Block: Codable, Hashable {
        var id: String
        var title: String
        var startAt: Date
        var endAt: Date
        var kind: String // "normal" | "empty" | "delay"
        var done: Bool
        /// Per-block color override (hex); nil = fall back to the group color.
        var color: String? = nil
    }
}

extension JSONDecoder {
    static let timeBlock: JSONDecoder = {
        let d = JSONDecoder()
        // JS toISOString() always emits millis ("...T18:30:00.000Z"), which
        // the plain .iso8601 strategy rejects — accept both forms.
        let withMillis = ISO8601DateFormatter()
        withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        d.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let s = try container.decode(String.self)
            guard let date = withMillis.date(from: s) ?? plain.date(from: s) else {
                throw DecodingError.dataCorruptedError(
                    in: container, debugDescription: "Invalid ISO-8601 date: \(s)")
            }
            return date
        }
        return d
    }()
}

extension JSONEncoder {
    static let timeBlock: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }()
}
