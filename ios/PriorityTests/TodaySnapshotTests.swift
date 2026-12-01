import XCTest
@testable import Priority

@MainActor
final class SnapshotStoreFake: TodaySnapshotStoring {
    var saved: [TodaySnapshot] = []
    var clears = 0

    func save(_ snapshot: TodaySnapshot) { saved.append(snapshot) }
    func clear() { clears += 1 }
}

final class TodaySnapshotTests: XCTestCase {
    private func date(_ iso: String) -> Date {
        TodayFormat.parseDate(iso)!
    }

    private func item(
        dueAt: String = "2026-11-17T04:59:00.000Z",
        overdue: Bool = false,
        share: Double? = 12.4,
        boundary: TodayItem.Boundary? = .init(letter: "A-", direction: "at-risk")
    ) -> TodayItem {
        TodayItem(
            assignmentId: "secret-id",
            courseName: "CS 490",
            title: "Homework",
            htmlUrl: "https://njit.instructure.com/courses/1/assignments/2",
            dueAt: dueAt,
            overdue: overdue,
            share: share,
            reason: "Due tonight and worth 12% of your grade.",
            boundary: boundary
        )
    }

    func testEncodeDecodeKeepsOnlyTheDisplayedFields() throws {
        let now = date("2026-11-16T15:00:00Z")
        let snapshot = TodaySnapshot.fromList(
            [item(), item(share: nil, boundary: nil)],
            generatedAt: "2026-11-16T15:00:00.000Z",
            now: now
        )
        XCTAssertEqual(snapshot.version, TodaySnapshot.currentVersion)
        XCTAssertEqual(snapshot.generatedAt, "2026-11-16T15:00:00.000Z")
        XCTAssertEqual(snapshot.day, "2026-11-16")
        XCTAssertEqual(snapshot.openCount, 2)
        XCTAssertEqual(snapshot.item?.title, "Homework")
        XCTAssertEqual(snapshot.item?.course, "CS 490")
        XCTAssertEqual(snapshot.item?.due, "Due today, 11:59 PM")
        XCTAssertEqual(snapshot.item?.share, "12%")
        XCTAssertEqual(snapshot.item?.letter, "A- at risk")
        XCTAssertEqual(snapshot.item?.dueAt, "2026-11-17T04:59:00.000Z")
        XCTAssertEqual(TodaySnapshot.currentVersion, 1)

        let data = try snapshot.encoded()
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(text.contains("secret-id"))
        XCTAssertFalse(text.contains("htmlUrl"))
        XCTAssertFalse(text.contains("reason"))
        XCTAssertEqual(TodaySnapshot.decode(data), snapshot)

        let overdue = TodaySnapshot.fromList(
            [item(dueAt: "2026-11-11T04:59:00.000Z", overdue: true, share: nil, boundary: nil)],
            generatedAt: "g",
            now: now
        )
        XCTAssertEqual(overdue.item?.due, "Overdue, was due Tue, Nov 10")
        XCTAssertNil(overdue.item?.share)
        XCTAssertNil(overdue.item?.letter)
        XCTAssertEqual(overdue.item?.dueAt, "2026-11-11T04:59:00.000Z")
        XCTAssertEqual(TodaySnapshot.decode(try overdue.encoded()), overdue)
    }

    // A file from before dueAt existed still decodes at version 1. A non-string
    // dueAt is dropped instead of rejecting the snapshot.
    func testDueAtDecodesLenientlyWithoutAVersionBump() {
        let now = date("2026-11-16T15:00:00Z")
        let old = #"{"version":1,"generatedAt":"g","day":"2026-11-16","openCount":1,"item":{"title":"Homework","course":"CS 490","due":"Due today, 11:59 PM"}}"#
        let decoded = TodaySnapshot.decode(Data(old.utf8))
        XCTAssertEqual(decoded?.version, 1)
        XCTAssertNil(decoded?.item?.dueAt)
        XCTAssertEqual(decoded?.display(at: now), .assignment(decoded!.item!))

        let messy = #"{"version":1,"generatedAt":"g","day":"2026-11-16","openCount":1,"item":{"title":"Homework","course":"CS 490","due":"Due today","dueAt":1}}"#
        let dropped = TodaySnapshot.decode(Data(messy.utf8))
        XCTAssertEqual(dropped?.item?.title, "Homework")
        XCTAssertNil(dropped?.item?.dueAt)
        XCTAssertEqual(dropped?.display(at: now), .assignment(dropped!.item!))

        let blank = #"{"version":1,"generatedAt":"g","day":"2026-11-16","openCount":1,"item":{"title":"Homework","course":"CS 490","due":"No due date","dueAt":"not a date"}}"#
        let unparsed = TodaySnapshot.decode(Data(blank.utf8))
        XCTAssertEqual(unparsed?.item?.dueAt, "not a date")
        XCTAssertEqual(unparsed?.display(at: now), .assignment(unparsed!.item!))
    }

    func testUnknownVersionOrUnreadableDataNeedsAnUpdate() throws {
        let now = date("2026-11-16T15:00:00Z")
        var snapshot = TodaySnapshot.fromList([item()], generatedAt: "g", now: now)
        snapshot.version = 2
        XCTAssertEqual(snapshot.display(at: now), .needsUpdate)
        XCTAssertNil(TodaySnapshot.decode(Data("not json".utf8)))

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        var reloads = 0
        let store = TodaySnapshotStore(directory: { directory }, reloadTimelines: { reloads += 1 })
        store.write(snapshot)
        XCTAssertEqual(store.content(now: now), .needsUpdate)
        XCTAssertEqual(reloads, 1)
        try Data("not json".utf8).write(to: directory.appendingPathComponent(TodaySnapshot.fileName))
        XCTAssertNil(store.read())
        XCTAssertEqual(store.content(now: now), .needsUpdate)
        store.clear()
        XCTAssertNil(store.read())
        XCTAssertEqual(reloads, 2)
    }

    // The saved words stay until the deadline. At that instant a row that was
    // not already overdue is replaced, including across the spring-forward hour
    // for a deadline that is still ahead. The next campus midnight also drops it.
    func testDueLabelStaysUntilTheDeadline() {
        let morning = date("2026-11-16T15:00:00Z")
        let evening = date("2026-11-17T03:30:00Z")
        let snapshot = TodaySnapshot.fromList([item()], generatedAt: "g", now: morning)
        XCTAssertEqual(snapshot.item?.due, "Due today, 11:59 PM")
        guard case .assignment(let shown) = snapshot.display(at: evening) else {
            return XCTFail("before the deadline the row should still be showing")
        }
        XCTAssertEqual(shown.due, "Due today, 11:59 PM")
        XCTAssertEqual(snapshot.display(at: date("2026-11-17T04:59:00.000Z")), .needsUpdate)
        XCTAssertEqual(snapshot.display(at: date("2026-11-17T15:00:00Z")), .needsUpdate)

        let overdue = TodaySnapshot.fromList(
            [item(dueAt: "2026-11-11T04:59:00.000Z", overdue: true, share: nil, boundary: nil)],
            generatedAt: "g",
            now: morning
        )
        XCTAssertEqual(overdue.display(at: date("2026-11-16T20:00:00Z")), .assignment(overdue.item!))

        let beforeJump = date("2026-03-08T06:30:00Z")
        let afterJump = date("2026-03-08T07:30:00Z")
        let sprung = TodaySnapshot.fromList([item()], generatedAt: "g", now: beforeJump)
        XCTAssertEqual(sprung.day, TodaySnapshot.newYorkDay(for: afterJump))
        XCTAssertEqual(sprung.display(at: afterJump), .assignment(sprung.item!))
        XCTAssertEqual(sprung.display(at: TodaySnapshot.nextNewYorkMidnight(after: beforeJump)), .needsUpdate)
    }

    func testTimelineAddsTheDeadlineBeforeMidnightWithoutDuplicates() {
        let now = date("2026-11-16T15:00:00Z")
        let due = date("2026-11-17T04:59:00.000Z")
        let midnight = date("2026-11-17T05:00:00Z")
        let snapshot = TodaySnapshot.fromList([item()], generatedAt: "g", now: now)
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: snapshot), [now, due, midnight])
        XCTAssertEqual(TodaySnapshot.entryDates(from: due, snapshot: snapshot), [due, midnight])

        var atMidnight = snapshot
        atMidnight.item?.dueAt = "2026-11-17T05:00:00Z"
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: atMidnight), [now, midnight])

        var alreadyDue = snapshot
        alreadyDue.item?.dueAt = "2026-11-16T15:00:00Z"
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: alreadyDue), [now, midnight])

        var overdue = snapshot
        overdue.item?.due = "Overdue, was due Tue, Nov 10"
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: overdue), [now, midnight])

        let later = TodaySnapshot.fromList(
            [item(dueAt: "2026-11-18T15:00:00Z")],
            generatedAt: "g",
            now: now
        )
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: later), [now, midnight])
        XCTAssertEqual(TodaySnapshot.entryDates(from: now, snapshot: nil), [now, midnight])
    }

    func testEmptyListIsCaughtUpOnlyOnTheDayItWasWritten() {
        let now = date("2026-11-16T15:00:00Z")
        let snapshot = TodaySnapshot.fromList([], generatedAt: "g", now: now)
        XCTAssertEqual(snapshot.openCount, 0)
        XCTAssertNil(snapshot.item)
        XCTAssertEqual(snapshot.display(at: date("2026-11-17T03:30:00Z")), .caughtUp)
        XCTAssertEqual(snapshot.display(at: date("2026-11-17T05:00:00Z")), .needsUpdate)
    }

    // 2026-03-08 is the spring-forward Sunday; 2026-11-01 is the fall-back
    // Sunday, whose 1:30 AM hour happens twice. Both 1:30s are the same day.
    func testNewYorkDayAndMidnightAcrossDST() {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime]
        let rows: [(String, String, String)] = [
            ("2026-03-08T04:30:00Z", "2026-03-07", "2026-03-08T05:00:00Z"),
            ("2026-03-08T06:30:00Z", "2026-03-08", "2026-03-09T04:00:00Z"),
            ("2026-03-08T07:30:00Z", "2026-03-08", "2026-03-09T04:00:00Z"),
            ("2026-11-01T03:30:00Z", "2026-10-31", "2026-11-01T04:00:00Z"),
            ("2026-11-01T05:30:00Z", "2026-11-01", "2026-11-02T05:00:00Z"),
            ("2026-11-01T06:30:00Z", "2026-11-01", "2026-11-02T05:00:00Z"),
            ("2026-11-16T15:00:00Z", "2026-11-16", "2026-11-17T05:00:00Z"),
        ]
        for (iso, day, midnight) in rows {
            let moment = date(iso)
            XCTAssertEqual(TodaySnapshot.newYorkDay(for: moment), day, iso)
            XCTAssertEqual(fmt.string(from: TodaySnapshot.nextNewYorkMidnight(after: moment)), midnight, iso)
        }
    }

    func testMissingAppGroupDoesNothing() {
        var reloads = 0
        var removed = 0
        var writes = 0
        let store = TodaySnapshotStore(
            directory: { nil },
            reloadTimelines: { reloads += 1 },
            removeItem: { _ in removed += 1 },
            writeBytes: { _, _ in writes += 1 }
        )
        let snapshot = TodaySnapshot.fromList([], generatedAt: "g", now: date("2026-11-16T15:00:00Z"))
        store.write(snapshot)
        store.clear()
        XCTAssertEqual(reloads, 0)
        XCTAssertEqual(removed, 0)
        XCTAssertEqual(writes, 0)
        XCTAssertNil(store.read())
        XCTAssertEqual(store.content(now: date("2026-11-16T15:00:00Z")), .needsUpdate)
    }

    func testClearOverwritesWhenDeleteFails() {
        var reloads = 0
        var removed = 0
        var written: [Data] = []
        let store = TodaySnapshotStore(
            directory: { URL(fileURLWithPath: "/tmp/priority-snapshot") },
            reloadTimelines: { reloads += 1 },
            removeItem: { _ in
                removed += 1
                throw CocoaError(.fileWriteNoPermission)
            },
            writeBytes: { _, data in written.append(data) }
        )
        store.clear()
        XCTAssertEqual(removed, 1)
        XCTAssertEqual(written, [Data()])
        XCTAssertNil(TodaySnapshot.decode(written[0]))
        XCTAssertEqual(reloads, 1)
    }

    func testClearReloadsWhenDeleteAndOverwriteFail() {
        var reloads = 0
        var removed = 0
        var writes = 0
        let store = TodaySnapshotStore(
            directory: { URL(fileURLWithPath: "/tmp/priority-snapshot") },
            reloadTimelines: { reloads += 1 },
            removeItem: { _ in
                removed += 1
                throw CocoaError(.fileWriteNoPermission)
            },
            writeBytes: { _, _ in
                writes += 1
                throw CocoaError(.fileWriteUnknown)
            }
        )
        store.clear()
        XCTAssertEqual(removed, 1)
        XCTAssertEqual(writes, 1)
        XCTAssertEqual(reloads, 1)
    }

    func testWriteUsesCompleteProtectionUntilFirstUnlock() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodaySnapshotStore(directory: { directory })
        store.write(TodaySnapshot.fromList([item()], generatedAt: "g", now: date("2026-11-16T15:00:00Z")))
        let url = directory.appendingPathComponent(TodaySnapshot.fileName)
        let values = try url.resourceValues(forKeys: [.fileProtectionKey])
        XCTAssertEqual(values.fileProtection, .completeUntilFirstUserAuthentication)
    }
}
