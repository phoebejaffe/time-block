import XCTest
@testable import App

final class LibrarySoundSyncTests: XCTestCase {
    func testSoundFileNamesMustBeBareFilenames() {
        XCTAssertTrue(LibrarySoundSync.isValidSoundFileName("custom-alert.caf"))
        XCTAssertTrue(LibrarySoundSync.isValidSoundFileName("timeblock-chime.caf"))

        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName(nil))
        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName(""))
        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName("folder/custom-alert.caf"))
        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName("../custom-alert.caf"))
        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName("/tmp/custom-alert.caf"))
        XCTAssertFalse(LibrarySoundSync.isValidSoundFileName("folder/../custom-alert.caf"))
    }

    func testDesiredPayloadDecodesAndFiltersInvalidEntries() {
        let json = """
        [
          {"name":"custom-one.caf","url":"https://example.com/one.caf"},
          {"name":"../custom-two.caf","url":"https://example.com/two.caf"},
          {"name":"custom-three.caf","url":""}
        ]
        """
        XCTAssertEqual(
            LibrarySoundSync.desiredSounds(fromJSON: json),
            [DesiredLibrarySound(name: "custom-one.caf", url: "https://example.com/one.caf")])
    }

    func testMalformedDesiredPayloadRejectsInsteadOfBecomingEmpty() {
        XCTAssertNil(LibrarySoundSync.desiredSounds(fromJSON: "not json"))
        XCTAssertNil(LibrarySoundSync.desiredSounds(fromJSON: #"{"name":"custom-one.caf"}"#))
        XCTAssertEqual(LibrarySoundSync.desiredSounds(fromJSON: "[]"), [])
    }

    func testKeepPayloadDecodesBareFilenamesAndRejectsMalformedJson() {
        XCTAssertEqual(
            LibrarySoundSync.keepNames(fromJSON: #"["custom-one.caf","../bad.caf",""]"#),
            ["custom-one.caf"])
        XCTAssertNil(LibrarySoundSync.keepNames(fromJSON: "not json"))
        XCTAssertEqual(LibrarySoundSync.keepNames(fromJSON: "[]"), [])
    }

    func testFallbackKeepNamesUseTheDesiredInstallSet() {
        XCTAssertEqual(
            LibrarySoundSync.fallbackKeepNames(for: [
                DesiredLibrarySound(name: "custom-one.caf", url: "https://example.com/one.caf"),
                DesiredLibrarySound(name: "custom-two.caf", url: "https://example.com/two.caf"),
            ]),
            ["custom-one.caf", "custom-two.caf"])
    }

    func testPruneOnlyUnwantedFilesInTheCustomNamespace() {
        XCTAssertEqual(
            LibrarySoundSync.customFilesToPrune(
                existing: [
                    "custom-stale.caf",
                    "custom-keep.caf",
                    "timeblock-spike-custom.caf",
                    "ordinary-user-file.caf",
                ],
                keep: ["custom-keep.caf"]),
            ["custom-stale.caf"])
    }
}
