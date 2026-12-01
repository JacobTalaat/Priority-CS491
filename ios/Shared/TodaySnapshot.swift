import Foundation

// What the Today widget is allowed to show. The app writes one of these after
// every list it puts on screen; the widget only reads the file. No token, no
// keychain, no network.
struct TodaySnapshot: Codable, Equatable {
    static let currentVersion = 1
    static let appGroupID = "group.com.prioritycapstone.Priority"
    static let fileName = "today-snapshot.json"
    static let kind = "Today"
    // The path is /today, which the app's router already opens.
    static let openTodayURL = URL(string: "priority:///today")!
    static let updatePrompt = "Open Priority to update"
    static let caughtUpTitle = "You're all caught up!"

    // The first row's on-screen words, plus the raw due instant when the server
    // sent one. `dueAt` is optional so a snapshot written before it existed
    // still decodes. A value that is not a string is dropped rather than
    // failing the whole file.
    struct Item: Codable, Equatable {
        var title: String
        var course: String
        var due: String
        var share: String?
        var letter: String?
        var dueAt: String?

        var isOverdue: Bool { due.hasPrefix("Overdue") }
        var letterIsAtRisk: Bool { letter?.hasSuffix(" at risk") == true }
    }

    var version: Int
    var generatedAt: String
    var day: String
    var openCount: Int
    var item: Item?

    static let timeZone = TimeZone(identifier: "America/New_York")!

    static func calendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    // "yyyy-MM-dd" in campus time. The spring-forward and fall-back hours stay
    // on the same calendar day; only midnight starts a new one.
    static func newYorkDay(for date: Date) -> String {
        let parts = calendar().dateComponents([.year, .month, .day], from: date)
        let year = parts.year ?? 0
        let month = parts.month ?? 0
        let day = parts.day ?? 0
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    // The next campus midnight after `date`. The timeline also ends the row
    // there, because "today" and "tomorrow" belong to the day they were written.
    static func nextNewYorkMidnight(after date: Date) -> Date {
        let calendar = calendar()
        let start = calendar.startOfDay(for: date)
        return calendar.date(byAdding: .day, value: 1, to: start) ?? date.addingTimeInterval(24 * 60 * 60)
    }

    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    static func decode(_ data: Data) -> TodaySnapshot? {
        guard var object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        if var item = object["item"] as? [String: Any] {
            // A missing dueAt, null, or a non-string must not reject the file.
            if let raw = item["dueAt"], !(raw is String) {
                item.removeValue(forKey: "dueAt")
            }
            object["item"] = item
        }
        guard let cleaned = try? JSONSerialization.data(withJSONObject: object) else { return nil }
        return try? JSONDecoder().decode(TodaySnapshot.self, from: cleaned)
    }

    // Same two ISO forms as TodayFormat.parseDate, so a stored dueAt is the
    // instant the app saved. Anything else is treated as no deadline.
    static func parseISO(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = withFraction.date(from: value) { return parsed }
        return ISO8601DateFormatter().date(from: value)
    }

    // Unknown versions and other days are not shown. An empty list is caught
    // up. A row that was not already overdue leaves the widget once its
    // deadline passes, because "Due today, 3:00 PM" is no longer true after that.
    func display(at now: Date) -> TodayWidgetContent {
        guard version == Self.currentVersion else { return .needsUpdate }
        guard day == Self.newYorkDay(for: now) else { return .needsUpdate }
        if openCount == 0 { return .caughtUp }
        guard let item else { return .needsUpdate }
        if !item.isOverdue, let due = Self.parseISO(item.dueAt), now >= due {
            return .needsUpdate
        }
        return .assignment(item)
    }

    // `now`, then the deadline if it is still ahead and before campus midnight,
    // then midnight. Sorted, with equal instants kept once.
    static func entryDates(from now: Date, snapshot: TodaySnapshot?) -> [Date] {
        let midnight = nextNewYorkMidnight(after: now)
        var dates = [now]
        if let snapshot,
           case .assignment(let item) = snapshot.display(at: now),
           !item.isOverdue,
           let due = parseISO(item.dueAt),
           due > now,
           due < midnight {
            dates.append(due)
        }
        if midnight > now {
            dates.append(midnight)
        }
        var ordered: [Date] = []
        for date in dates.sorted() where ordered.last != date {
            ordered.append(date)
        }
        return ordered
    }
}

enum TodayWidgetContent: Equatable {
    case assignment(TodaySnapshot.Item)
    case caughtUp
    case needsUpdate
}

// Remembers the first container lookup, including a nil result.
private final class AppGroupDirectory: @unchecked Sendable {
    private let lock = NSLock()
    private var cached: URL??

    func url() -> URL? {
        lock.lock()
        defer { lock.unlock() }
        if let cached { return cached }
        let found = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: TodaySnapshot.appGroupID)
        cached = .some(found)
        return found
    }
}

// The App Group file. `directory` is nil when the group container is missing.
// Every call then does nothing: no file, no reload, no log.
struct TodaySnapshotStore {
    var directory: () -> URL?
    var reloadTimelines: () -> Void
    var removeItem: (URL) throws -> Void
    var writeBytes: (URL, Data) throws -> Void

    // Readable on a locked phone after the first unlock since boot, and replaced
    // as a whole so a reader never sees a half-written list.
    static let writingOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

    init(
        directory: @escaping () -> URL?,
        reloadTimelines: @escaping () -> Void = {},
        removeItem: @escaping (URL) throws -> Void = { try FileManager.default.removeItem(at: $0) },
        writeBytes: @escaping (URL, Data) throws -> Void = { url, data in
            try data.write(to: url, options: TodaySnapshotStore.writingOptions)
        }
    ) {
        self.directory = directory
        self.reloadTimelines = reloadTimelines
        self.removeItem = removeItem
        self.writeBytes = writeBytes
    }

    static func inAppGroup(reloadTimelines: @escaping () -> Void = {}) -> TodaySnapshotStore {
        // Ask once. A missing container would otherwise be looked up on every
        // list refresh.
        let lookup = AppGroupDirectory()
        return TodaySnapshotStore(directory: { lookup.url() }, reloadTimelines: reloadTimelines)
    }

    private func fileURL() -> URL? {
        directory()?.appendingPathComponent(TodaySnapshot.fileName, isDirectory: false)
    }

    func read() -> TodaySnapshot? {
        guard let url = fileURL(), let data = try? Data(contentsOf: url) else { return nil }
        return TodaySnapshot.decode(data)
    }

    func content(now: Date) -> TodayWidgetContent {
        guard let snapshot = read() else { return .needsUpdate }
        return snapshot.display(at: now)
    }

    func write(_ snapshot: TodaySnapshot) {
        guard let url = fileURL() else { return }
        do {
            try writeBytes(url, snapshot.encoded())
        } catch {
            return
        }
        reloadTimelines()
    }

    // The previous student's list has to be gone. If the delete fails, replace
    // the file with bytes that will not decode. The timeline reloads whenever
    // the container exists, including when both steps fail.
    func clear() {
        guard let url = fileURL() else { return }
        do {
            try removeItem(url)
        } catch {
            try? writeBytes(url, Data())
        }
        reloadTimelines()
    }
}
