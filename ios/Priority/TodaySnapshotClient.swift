import Foundation
import WidgetKit

// What Today and sign-out share, so a test can see writes and clears without
// a real App Group container.
@MainActor
protocol TodaySnapshotStoring: AnyObject {
    func save(_ snapshot: TodaySnapshot)
    func clear()
}

@MainActor
final class LiveTodaySnapshots: TodaySnapshotStoring {
    private let store: TodaySnapshotStore

    init(store: TodaySnapshotStore = .live()) {
        self.store = store
    }

    func save(_ snapshot: TodaySnapshot) {
        store.write(snapshot)
    }

    func clear() {
        store.clear()
    }
}

extension TodaySnapshotStore {
    static func live() -> TodaySnapshotStore {
        .inAppGroup {
            WidgetCenter.shared.reloadTimelines(ofKind: TodaySnapshot.kind)
        }
    }
}

extension TodaySnapshot {
    // Built from the rows actually on screen. The due words are the ones shown
    // then; dueAt is kept so the widget can stop showing them once that instant
    // passes, when the row was not already overdue.
    static func fromList(_ items: [TodayItem], generatedAt: String, now: Date) -> TodaySnapshot {
        TodaySnapshot(
            version: currentVersion,
            generatedAt: generatedAt,
            day: newYorkDay(for: now),
            openCount: items.count,
            item: items.first.map { item in
                Item(
                    title: item.title,
                    course: item.courseName,
                    due: TodayFormat.dueLabel(item.dueAt, overdue: item.overdue, now: now),
                    share: TodayFormat.shareLabel(item.share),
                    letter: TodayFormat.boundaryTag(item.boundary),
                    dueAt: item.dueAt
                )
            }
        )
    }
}
