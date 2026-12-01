import SwiftUI
import WidgetKit

struct TodayWidgetEntry: TimelineEntry {
    let date: Date
    let content: TodayWidgetContent
}

struct TodayWidgetProvider: TimelineProvider {
    var store = TodaySnapshotStore.inAppGroup()
    var now: () -> Date = { Date() }

    func placeholder(in context: Context) -> TodayWidgetEntry {
        TodayWidgetEntry(date: now(), content: .needsUpdate)
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayWidgetEntry) -> Void) {
        let date = now()
        completion(TodayWidgetEntry(date: date, content: store.content(now: date)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayWidgetEntry>) -> Void) {
        let date = now()
        let snapshot = store.read()
        let moments = TodaySnapshot.entryDates(from: date, snapshot: snapshot)
        let entries = moments.map { moment in
            TodayWidgetEntry(date: moment, content: snapshot?.display(at: moment) ?? .needsUpdate)
        }
        completion(Timeline(entries: entries, policy: .after(moments.last ?? date)))
    }
}

struct TodayWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var entry: TodayWidgetEntry

    private var accessory: Bool { family == .accessoryRectangular }
    private var ink: Color { accessory ? .primary : Theme.foreground }
    private var muted: Color { accessory ? .secondary : Theme.secondary }

    // Same accent as the app's AccentColor asset. The widget target does not
    // ship that catalog, so the two values live here.
    private var accent: Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 127 / 255, green: 178 / 255, blue: 164 / 255, alpha: 1)
                : UIColor(red: 47 / 255, green: 111 / 255, blue: 96 / 255, alpha: 1)
        })
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .widgetURL(TodaySnapshot.openTodayURL)
    }

    @ViewBuilder
    private var content: some View {
        switch entry.content {
        case .assignment(let item):
            assignment(item)
        case .caughtUp:
            status(
                TodaySnapshot.caughtUpTitle,
                systemImage: "checkmark.circle",
                detail: "There are no open items right now."
            )
        case .needsUpdate:
            status(TodaySnapshot.updatePrompt, systemImage: "arrow.clockwise")
        }
    }

    private func status(_ title: String, systemImage: String, detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: systemImage)
                .font(accessory ? .body : .title3)
                .foregroundStyle(muted)
            Text(title)
                .font(accessory ? .headline : .subheadline.weight(.semibold))
                .foregroundStyle(ink)
                .lineLimit(accessory ? 2 : 3)
                .minimumScaleFactor(0.8)
            if let detail, !accessory {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(muted)
                    .lineLimit(3)
            }
        }
    }

    @ViewBuilder
    private func assignment(_ item: TodaySnapshot.Item) -> some View {
        if family == .systemMedium {
            medium(item)
        } else if accessory {
            rectangular(item)
        } else {
            small(item)
        }
    }

    private func small(_ item: TodaySnapshot.Item) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(item.course)
                .font(.caption2)
                .foregroundStyle(muted)
                .lineLimit(1)
                .privacySensitive()
            title(item.title, lines: 2)
            due(item)
            letter(item)
            shareLine(item)
        }
    }

    private func medium(_ item: TodaySnapshot.Item) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                title(item.title, lines: 2)
                Text(item.course)
                    .font(.subheadline)
                    .foregroundStyle(muted)
                    .lineLimit(1)
                    .privacySensitive()
                due(item)
                letter(item)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let share = item.share {
                VStack(alignment: .trailing, spacing: 0) {
                    Text(share)
                        .font(.subheadline.monospacedDigit().weight(.semibold))
                        .foregroundStyle(ink)
                    Text("of grade")
                        .font(.caption2)
                        .foregroundStyle(muted)
                }
                .privacySensitive()
            }
        }
    }

    private func rectangular(_ item: TodaySnapshot.Item) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            title(item.title, lines: 1)
            Text(rectangularDetail(item))
                .font(.caption)
                .foregroundStyle(muted)
                .lineLimit(2)
                .privacySensitive()
            if item.share != nil || item.letter != nil {
                HStack(spacing: 6) {
                    letter(item)
                    shareLine(item)
                }
            }
        }
    }

    private func rectangularDetail(_ item: TodaySnapshot.Item) -> String {
        "\(item.course) · \(item.due)"
    }

    private func title(_ text: String, lines: Int) -> some View {
        Text(text)
            .font(accessory ? .headline : .subheadline.weight(.semibold))
            .foregroundStyle(ink)
            .lineLimit(lines)
            .privacySensitive()
    }

    private func due(_ item: TodaySnapshot.Item) -> some View {
        Text(item.due)
            .font(accessory ? .caption : .caption2)
            .foregroundStyle(item.isOverdue ? danger : muted)
            .lineLimit(2)
            .privacySensitive()
    }

    @ViewBuilder
    private func letter(_ item: TodaySnapshot.Item) -> some View {
        if let letter = item.letter {
            Text(letter)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(item.letterIsAtRisk ? danger : (accessory ? muted : accent))
                .lineLimit(1)
                .privacySensitive()
        }
    }

    @ViewBuilder
    private func shareLine(_ item: TodaySnapshot.Item) -> some View {
        if let share = item.share {
            (Text(share).fontWeight(.semibold) + Text(" of grade"))
                .font(.caption2)
                .foregroundStyle(muted)
                .lineLimit(1)
                .privacySensitive()
        }
    }

    private var danger: Color { accessory ? .primary : Theme.danger }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: TodaySnapshot.kind, provider: TodayWidgetProvider()) { entry in
            TodayWidgetView(entry: entry)
                .containerBackground(for: .widget) { Theme.background }
        }
        .configurationDisplayName("Today")
        .description("The first item on your Today list.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

@main
struct PriorityWidgetBundle: WidgetBundle {
    var body: some Widget {
        TodayWidget()
    }
}
