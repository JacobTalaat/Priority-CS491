import SwiftUI

// One class: its grade, what the final would take, the breakdown by category,
// and a link to the website, where weights are edited.
struct ClassDetailView: View {
    let link: ClassLink
    @ObservedObject var auth: AuthModel
    @StateObject private var model: ClassDetailModel

    init(link: ClassLink, auth: AuthModel) {
        self.link = link
        self.auth = auth
        _model = StateObject(wrappedValue: ClassDetailModel(courseId: link.courseId, api: auth))
    }

    var body: some View {
        List {
            if let notice = model.notice {
                NoticeText(text: notice)
                    .listRowBackground(Theme.surface)
            }
            if case .ready(let data) = model.phase {
                summary(data)
                breakdown(data)
                finalExam(data)
                if ClassFormat.showsWebsiteEdit(data.finalExam),
                   let url = ClassFormat.editURL(website: auth.websiteURL, courseId: link.courseId) {
                    Section {
                        Link(destination: url) {
                            Label("Edit on the website", systemImage: "arrow.up.right.square")
                        }
                    } footer: {
                        Text("Weights, categories and class details are edited on the Priority website.")
                            .foregroundStyle(Theme.secondary)
                    }
                    .listRowBackground(Theme.surface)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await Task { await model.load() }.value }
        .overlay { overlay }
        .task { await model.load() }
    }

    private var title: String {
        if case .ready(let data) = model.phase { return data.course.name }
        return link.name ?? "Class"
    }

    @ViewBuilder
    private var overlay: some View {
        switch model.phase {
        case .loading:
            ProgressView("Loading this class…")
                .foregroundStyle(Theme.secondary)
        case .problem(let problem):
            ProblemView(problem: problem) { await model.load() }
        case .ready:
            EmptyView()
        }
    }

    private func summary(_ data: ClassGradeResponse) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(ClassFormat.subtitle(code: data.course.courseCode, term: data.course.term))
                    .font(.subheadline)
                    .foregroundStyle(Theme.secondary)
                switch data.grade {
                case .calculated(let percentage):
                    let progress = ClassFormat.progressLines(data.progress)
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(ClassFormat.percent(percentage))
                            .font(.largeTitle.weight(.bold).monospacedDigit())
                            .foregroundStyle(Theme.foreground)
                        if let letter = data.letter {
                            Text(letter)
                                .font(.title2.weight(.semibold))
                                .foregroundStyle(ClassFormat.letterColor(data.letterTier))
                        }
                    }
                    if let progress {
                        ProgressView(value: progress.graded, total: 100)
                            .tint(Color.accentColor)
                            .accessibilityLabel("Course graded so far")
                        Text(progress.earnedLine)
                            .font(.subheadline)
                            .foregroundStyle(Theme.foreground)
                        Text(progress.gradedLine)
                            .font(.footnote)
                            .foregroundStyle(Theme.secondary)
                        Text(progress.bestLine)
                            .font(.subheadline)
                            .foregroundStyle(Theme.foreground)
                    }
                    Text(data.engine == "weighted"
                         ? ClassFormat.weightedNote(source: data.setupSource)
                         : "Based on total points, not weights.")
                        .font(.footnote)
                        .foregroundStyle(Theme.secondary)
                case .insufficientData:
                    headline("No grade yet", detail: ClassFormat.noGradeDetail)
                case .unsupported(let reason):
                    headline("Unsupported", detail: ClassFormat.unsupportedDetail(reason))
                }
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
        }
        .listRowBackground(Theme.surface)
    }

    @ViewBuilder
    private func headline(_ text: String, detail: String) -> some View {
        Text(text)
            .font(.title2.weight(.bold))
            .foregroundStyle(Theme.foreground)
        Text(detail)
            .font(.footnote)
            .foregroundStyle(Theme.secondary)
    }

    @ViewBuilder
    private func breakdown(_ data: ClassGradeResponse) -> some View {
        Section {
            if data.breakdown.isEmpty {
                Text(emptyBreakdown(data))
                    .font(.subheadline)
                    .foregroundStyle(Theme.secondary)
            }
            ForEach(Array(data.breakdown.enumerated()), id: \.offset) { _, category in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(category.category)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.foreground)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(ClassFormat.weightLabel(category))
                            .font(.subheadline.monospacedDigit())
                            .foregroundStyle(Theme.secondary)
                    }
                    Text(ClassFormat.categoryLine(category))
                        .font(.subheadline)
                        .foregroundStyle(Theme.secondary)
                }
                .padding(.vertical, 2)
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text("By category").foregroundStyle(Theme.secondary)
        }
        .listRowBackground(Theme.surface)
    }

    private func emptyBreakdown(_ data: ClassGradeResponse) -> String {
        if case .unsupported = data.grade { return "There's no breakdown while this class is unsupported." }
        return data.setupConfirmed
            ? "This class is graded on total points, so there are no categories."
            : "Confirm this class's weights on the website to see a breakdown."
    }

    // What the final would take. Sentences come from ClassFormat, the same ones
    // the website shows. Picking the final stays on the website's grade setup.
    @ViewBuilder
    private func finalExam(_ data: ClassGradeResponse) -> some View {
        Section {
            switch ClassFormat.finalExamSection(data.finalExam) {
            case .unavailable:
                Text(ClassFormat.finalExamUnavailable)
                    .font(.subheadline)
                    .foregroundStyle(Theme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            case .message(let text, let needsSetup):
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(Theme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if needsSetup {
                    gradeSetupPrompt
                }
            case .solved(let notice, let rows, let otherWorkPending):
                if let notice {
                    finalExamNotice(notice)
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    finalExamRow(row)
                }
                if otherWorkPending {
                    Text(ClassFormat.otherWorkPendingNote)
                        .font(.subheadline)
                        .foregroundStyle(Theme.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        } header: {
            Text("Final exam")
                .foregroundStyle(Theme.secondary)
                .accessibilityLabel("Final exam, what you need on the final")
        }
        .listRowBackground(Theme.surface)
    }

    private func finalExamRow(_ row: ClassFormat.FinalExamRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(row.letter)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(row.badge)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(Theme.secondary)
            }
            Text(row.sentence)
                .font(.subheadline)
                .foregroundStyle(Theme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func finalExamNotice(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.circle")
                .font(.subheadline)
                .foregroundStyle(Theme.warning)
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Theme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var gradeSetupPrompt: some View {
        if let url = ClassFormat.editURL(website: auth.websiteURL, courseId: link.courseId) {
            Link(destination: url) {
                Label(ClassFormat.openGradeSetup, systemImage: "arrow.up.right.square")
            }
            .accessibilityLabel(ClassFormat.openGradeSetup)
        } else {
            Text(ClassFormat.openGradeSetup)
                .font(.body)
                .foregroundStyle(Theme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
