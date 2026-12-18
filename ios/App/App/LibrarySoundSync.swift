import Foundation

/// Validation and reconciliation rules for alarm sounds installed in
/// ~/Library/Sounds. Kept separate from the Capacitor call/networking layer
/// so malformed-payload and path-safety behavior is directly testable.
struct DesiredLibrarySound: Decodable, Equatable {
    var name: String
    var url: String
}

enum LibrarySoundSync {
    /// System sound lookup expects a bare filename. Reject empty values and
    /// any path-shaped input before touching Library/Sounds or the bundle.
    static func isValidSoundFileName(_ soundFile: String?) -> Bool {
        guard let soundFile,
              !soundFile.isEmpty
        else { return false }
        return soundFile == (soundFile as NSString).lastPathComponent
    }

    /// Decode the desired install set. A malformed payload is nil rather than
    /// an empty set so callers cannot accidentally prune every custom sound.
    static func desiredSounds(fromJSON json: String) -> [DesiredLibrarySound]? {
        guard let decoded = try? JSONDecoder().decode(
            [DesiredLibrarySound].self, from: Data(json.utf8))
        else { return nil }
        return decoded.filter {
            isValidSoundFileName($0.name) && URL(string: $0.url) != nil
        }
    }

    /// Decode the registered-sound keep list. Like the desired set, malformed
    /// input must reject rather than narrowing the prune set to nothing.
    static func keepNames(fromJSON json: String) -> Set<String>? {
        guard let decoded = try? JSONDecoder().decode(
            [String].self, from: Data(json.utf8))
        else { return nil }
        return Set(decoded.filter { isValidSoundFileName($0) })
    }

    static func fallbackKeepNames(
        for desired: [DesiredLibrarySound]
    ) -> Set<String> {
        Set(desired.map(\.name))
    }

    /// Only Time Block's custom-* namespace is prunable; bundled/spike or
    /// otherwise user/system files in Library/Sounds are left untouched.
    static func customFilesToPrune(
        existing: [String], keep: Set<String>
    ) -> [String] {
        existing.filter { $0.hasPrefix("custom-") && !keep.contains($0) }
    }
}
