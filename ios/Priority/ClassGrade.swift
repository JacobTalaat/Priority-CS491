import Foundation
import SwiftUI

// GET /api/canvas/courses
struct ClassListResponse: Decodable, Equatable {
    struct Course: Decodable, Equatable, Identifiable {
        let id: String
        let name: String
        let courseCode: String?
        let term: String?
    }

    let connected: Bool
    let courses: [Course]

    static func parse(_ data: Data) -> ClassListResponse? {
        try? JSONDecoder().decode(ClassListResponse.self, from: data)
    }
}

// GET /api/courses/{id}/grade, the parts the app shows.
struct ClassGradeResponse: Equatable {
    struct Course: Decodable, Equatable {
        let id: String
        let name: String
        let courseCode: String?
        let term: String?
    }

    struct Category: Decodable, Equatable {
        let category: String
        let weight: Double
        let percentage: Double?
        let pointsEarned: Double
        let pointsPossible: Double
        let gradedCount: Int
        let ungradedCount: Int
        // A bonus on top of the 100; missing on ordinary categories and older servers.
        let extraCredit: Bool?
    }

    let course: Course
    let setupConfirmed: Bool
    // "student", "canvas", or "syllabus"; missing on an older server.
    let setupSource: String?
    let engine: String
    // Weighted classes only: the average grade in context. earned is what's
    // earned out of the whole course (work not graded yet at 0), graded the
    // share of the course graded so far (0-100), best the grade if everything
    // left gets full marks. Missing on points classes and older servers.
    struct Progress: Decodable, Equatable {
        let earned: Double
        let graded: Double
        let best: Double
        let bestLetter: String?
        var bestLetterTier: String? = nil
    }

    let letter: String?
    // "top", "good", "fair" or "low": where the letter sits in the class's
    // scale, for its color. Missing on older servers.
    var letterTier: String? = nil
    let grade: ClassGrade
    var progress: Progress? = nil
    let breakdown: [Category]
    // Missing on an older server. A value this version can't read stays
    // .unavailable, so the rest of the class still loads.
    let finalExam: FinalExam

    // The finalExam object from the grade route. Statuses and letter results
    // match src/lib/final-exam-solver.ts.
    enum FinalExam: Equatable {
        case noFinal
        case notGradable
        case alreadyGraded
        case notCounted
        case unsupported
        case solved(results: [Letter], otherWorkPending: Bool)
        case unavailable

        enum Letter: Equatable {
            case needed(letter: String, score: Double, percent: Double)
            case secured(letter: String)
            case outOfReach(letter: String, best: Double)
            case unknown(letter: String)

            var letter: String {
                switch self {
                case .needed(let letter, _, _),
                     .secured(let letter),
                     .outOfReach(let letter, _),
                     .unknown(let letter):
                    return letter
                }
            }
        }
    }

    static func parse(_ data: Data) -> ClassGradeResponse? {
        try? JSONDecoder().decode(ClassGradeResponse.self, from: data)
    }
}

// A score, percent, or best this large (or not finite) is not a grade figure.
// Rejecting it here keeps the class on screen instead of trapping later.
private func isUsableFinalNumber(_ value: Double) -> Bool {
    value.isFinite && abs(value) <= 1_000_000
}

// A finalExam that isn't the object we know (unknown status, unknown result,
// a missing field, or some other shape) must not fail the whole class.
private struct LossyFinalExam: Decodable {
    let exam: ClassGradeResponse.FinalExam

    init(from decoder: Decoder) throws {
        exam = (try? ClassGradeResponse.FinalExam(from: decoder)) ?? .unavailable
    }
}

extension ClassGradeResponse: Decodable {
    private enum Key: String, CodingKey {
        case course, setupConfirmed, setupSource, engine, letter, letterTier, grade, progress, breakdown, finalExam
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        course = try container.decode(Course.self, forKey: .course)
        setupConfirmed = try container.decode(Bool.self, forKey: .setupConfirmed)
        setupSource = try container.decodeIfPresent(String.self, forKey: .setupSource)
        engine = try container.decode(String.self, forKey: .engine)
        letter = try container.decodeIfPresent(String.self, forKey: .letter)
        letterTier = try container.decodeIfPresent(String.self, forKey: .letterTier)
        grade = try container.decode(ClassGrade.self, forKey: .grade)
        progress = try container.decodeIfPresent(Progress.self, forKey: .progress)
        breakdown = try container.decode([Category].self, forKey: .breakdown)
        finalExam = try container.decodeIfPresent(LossyFinalExam.self, forKey: .finalExam)?.exam ?? .unavailable
    }
}

extension ClassGradeResponse.FinalExam: Decodable {
    private enum Key: String, CodingKey {
        case status, results, otherWorkPending, letter, score, percent, best
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        let status = try container.decode(String.self, forKey: .status)
        switch status {
        case "no-final":
            self = .noFinal
        case "final-not-gradable":
            self = .notGradable
        case "already-graded":
            self = .alreadyGraded
        case "final-not-counted":
            self = .notCounted
        case "unsupported":
            self = .unsupported
        case "solved":
            let otherWorkPending = try container.decode(Bool.self, forKey: .otherWorkPending)
            var rows = try container.nestedUnkeyedContainer(forKey: .results)
            var results: [Letter] = []
            while !rows.isAtEnd {
                let row = try rows.nestedContainer(keyedBy: Key.self)
                let letter = try row.decode(String.self, forKey: .letter)
                let kind = try row.decode(String.self, forKey: .status)
                switch kind {
                case "needed":
                    let score = try row.decode(Double.self, forKey: .score)
                    let percent = try row.decode(Double.self, forKey: .percent)
                    guard isUsableFinalNumber(score), isUsableFinalNumber(percent) else {
                        throw DecodingError.dataCorruptedError(forKey: .percent, in: row, debugDescription: "Final exam number is not usable")
                    }
                    results.append(.needed(letter: letter, score: score, percent: percent))
                case "secured":
                    results.append(.secured(letter: letter))
                case "out-of-reach":
                    let best = try row.decode(Double.self, forKey: .best)
                    guard isUsableFinalNumber(best) else {
                        throw DecodingError.dataCorruptedError(forKey: .best, in: row, debugDescription: "Final exam number is not usable")
                    }
                    results.append(.outOfReach(letter: letter, best: best))
                case "unknown":
                    results.append(.unknown(letter: letter))
                default:
                    throw DecodingError.dataCorruptedError(forKey: .status, in: row, debugDescription: "Unknown final exam result")
                }
            }
            self = .solved(results: results, otherWorkPending: otherWorkPending)
        default:
            throw DecodingError.dataCorruptedError(forKey: .status, in: container, debugDescription: "Unknown final exam status")
        }
    }
}

enum ClassGrade: Decodable, Equatable {
    case calculated(Double)
    case insufficientData
    case unsupported(reason: String?)

    private enum Keys: String, CodingKey { case status, percentage, reason }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let status = try container.decode(String.self, forKey: .status)
        switch status {
        case "calculated":
            self = .calculated(try container.decode(Double.self, forKey: .percentage))
        case "insufficient-data":
            self = .insufficientData
        case "unsupported":
            self = .unsupported(reason: try container.decodeIfPresent(String.self, forKey: .reason))
        default:
            throw DecodingError.dataCorruptedError(forKey: .status, in: container, debugDescription: "Unknown grade status")
        }
    }
}

// The same wording the website builds in src/lib/class-page.ts.
enum ClassFormat {
    private static func number(_ value: Double, maxDigits: Int) -> String {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.numberStyle = .decimal
        formatter.roundingMode = .halfUp
        formatter.maximumFractionDigits = maxDigits
        return formatter.string(from: NSNumber(value: value)) ?? "\(value)"
    }

    // The website's letter colors: green, accent, amber, red by tier.
    static func letterColor(_ tier: String?) -> Color {
        switch tier {
        case "top": return Theme.success
        case "good": return Color.accentColor
        case "fair": return Theme.warning
        case "low": return Theme.danger
        default: return Theme.foreground
        }
    }

    static func percent(_ value: Double) -> String {
        "\(number(value, maxDigits: 1))%"
    }

    // The website's wording for a category's weight on the class screen.
    static func weightLabel(_ category: ClassGradeResponse.Category) -> String {
        category.extraCredit == true
            ? "Up to +\(percent(category.weight)) extra credit"
            : "\(percent(category.weight)) of grade"
    }

    private static func points(_ value: Double) -> String {
        number(value, maxDigits: 2)
    }

    static func subtitle(code: String?, term: String?) -> String {
        let parts = [code, term].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? "Imported from Canvas" : parts.joined(separator: " · ")
    }

    // Under a weighted grade: whose weights these are, as the website says it.
    static func weightedNote(source: String?) -> String {
        switch source {
        case "syllabus":
            return "Weights read from your Canvas syllabus. Check they match."
        case "canvas":
            return "Weighted by your professor's Canvas weights."
        default:
            return "Weighted by the grade setup you confirmed."
        }
    }

    // The lines under the grade while part of the course is still to be
    // graded, worded as the website words them. Nil once everything is graded.
    struct ProgressLines: Equatable {
        let graded: Double
        let earnedLine: String
        let gradedLine: String
        let bestLine: String
    }

    static func progressLines(_ progress: ClassGradeResponse.Progress?) -> ProgressLines? {
        guard let progress, progress.graded < 100 else {
            return nil
        }
        let best = "Best you can still finish with: \(percent(progress.best))"
        return ProgressLines(
            graded: progress.graded,
            earnedLine: "\(points(progress.earned)) of 100 points earned so far",
            gradedLine: "\(percent(progress.graded)) of the course graded so far",
            bestLine: progress.bestLetter.map { "\(best) (\($0))" } ?? best
        )
    }

    static func unsupportedDetail(_ reason: String?) -> String {
        switch reason {
        case "unsupported-rule":
            return "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet."
        case "negative-score":
            return "A grade below zero is stored for this class."
        case "non-finite-result":
            return "The grade math didn't produce a usable number."
        default:
            return "This class uses a grading rule Priority can't calculate."
        }
    }

    static let noGradeDetail = "Nothing in this class is graded enough to work out a grade."

    // "81% · 81 of 100 points · 2 graded, 1 to go"
    static func categoryLine(_ category: ClassGradeResponse.Category) -> String {
        let counts = category.ungradedCount > 0
            ? "\(category.gradedCount) graded, \(category.ungradedCount) to go"
            : "\(category.gradedCount) graded"
        guard let percentage = category.percentage else {
            if category.pointsEarned > 0 {
                return "\(points(category.pointsEarned)) bonus points · \(counts)"
            }
            return category.ungradedCount > 0
                ? "Nothing graded yet · \(category.ungradedCount) to go"
                : "No assignments in this category"
        }
        return "\(percent(percentage)) · \(points(category.pointsEarned)) of \(points(category.pointsPossible)) points · \(counts)"
    }

    // The website's page for changing this class's weights.
    static func editURL(website: URL?, courseId: String) -> URL? {
        guard let website, var components = URLComponents(url: website, resolvingAgainstBaseURL: false) else { return nil }
        components.path = "/weights"
        // Encode everything but letters, digits and -._~, so an id can't add a
        // second query item ("+" and "&" included).
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        guard let id = courseId.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        components.percentEncodedQuery = "course=\(id)"
        components.fragment = nil
        return components.url
    }

    // One row of "what you need on the final", worded by the same functions as
    // the website: describeFinalExamResult, finalExamRows and
    // finalExamOutOfReachNotice in src/lib/final-exam-solver.ts and src/lib/class-page.ts.
    struct FinalExamRow: Equatable {
        let letter: String
        let sentence: String
        let badge: String
    }

    enum FinalExamSection: Equatable {
        case unavailable
        // needsSetup is a no-final or a final the grade doesn't count yet.
        // The screen says to open Grade setup on the website.
        case message(text: String, needsSetup: Bool)
        case solved(notice: String?, rows: [FinalExamRow], otherWorkPending: Bool)
    }

    static let finalExamUnavailable = "What you need on the final isn't available."
    static let openGradeSetup = "Open Grade setup on the website."
    // The website's note uses a curly apostrophe, so this one does too.
    static let otherWorkPendingNote = "Other work in this class isn\u{2019}t graded yet, so these numbers can move as those grades come in."

    static func finalExamSection(_ exam: ClassGradeResponse.FinalExam) -> FinalExamSection {
        switch exam {
        case .unavailable:
            return .unavailable
        case .noFinal:
            return .message(
                text: "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
                needsSetup: true
            )
        case .notGradable:
            return .message(
                text: "The final exam has no points to grade against, so we can't tell what you would need.",
                needsSetup: false
            )
        case .alreadyGraded:
            return .message(
                text: "Your final exam is already graded, so there is nothing left to aim for on it.",
                needsSetup: false
            )
        case .notCounted:
            return .message(
                text: "Your final exam isn't counted in your grade setup yet. Give it its own category with its weight to see what you need on it.",
                needsSetup: true
            )
        case .unsupported:
            return .message(
                text: "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
                needsSetup: false
            )
        case .solved(let results, let otherWorkPending):
            guard !results.isEmpty else {
                return .message(
                    text: "No letter grades are set up for this class, so there is nothing to aim for yet.",
                    needsSetup: false
                )
            }
            return .solved(
                notice: outOfReachNotice(results, otherWorkPending: otherWorkPending),
                rows: results.map { row(for: $0, otherWorkPending: otherWorkPending) },
                otherWorkPending: otherWorkPending
            )
        }
    }

    // The grade-setup link and "Edit on the website" open the same page, so the
    // edit link stays off while that prompt is on screen.
    static func showsWebsiteEdit(_ exam: ClassGradeResponse.FinalExam) -> Bool {
        if case .message(_, true) = finalExamSection(exam) { return false }
        return true
    }

    // Number(value.toFixed(1)). x.25 and x.75 are the exact ties (value * 4 is an
    // odd whole number). printf rounds those to even, so they go away from zero
    // instead. A trailing ".0" is dropped, and "-0" is just 0.
    private static func oneDecimal(_ value: Double) -> String {
        let shown = quarterTie(value)
            ? (value * 10).rounded(.toNearestOrAwayFromZero) / 10
            : value
        var text = String(format: "%.1f", shown)
        if text.hasSuffix(".0") { text.removeLast(2) }
        return text == "-0" ? "0" : text
    }

    private static func quarterTie(_ value: Double) -> Bool {
        let times4 = value * 4
        guard times4.isFinite, times4 == times4.rounded(.towardZero) else { return false }
        return abs(times4.truncatingRemainder(dividingBy: 2)) == 1
    }

    private static func solverPercent(_ value: Double) -> String {
        oneDecimal(value)
    }

    // Math.floor(value * 10) / 10, then the same one-decimal text.
    private static func solverBest(_ value: Double) -> String {
        oneDecimal((value * 10).rounded(.down) / 10)
    }

    // Letter labels can start with a vowel sound ("A", "A-").
    private static func article(_ letter: String) -> String {
        guard let first = letter.first, "AEIOUaeiou".contains(first) else { return "A" }
        return "An"
    }

    private static func condition(_ otherWorkPending: Bool) -> String {
        otherWorkPending ? " if your other grades stay where they are" : ""
    }

    private static func sentence(_ result: ClassGradeResponse.FinalExam.Letter, otherWorkPending: Bool) -> String {
        let hold = condition(otherWorkPending)
        switch result {
        case .needed(let letter, _, let share):
            return "You need \(solverPercent(share))% on the final for \(article(letter).lowercased()) \(letter)\(hold)."
        case .secured(let letter):
            return "You have \(article(letter).lowercased()) \(letter) secured even with a 0 on the final\(hold)."
        case .outOfReach(let letter, let best):
            return "\(article(letter)) \(letter) is out of reach\(hold): a perfect final brings you to \(solverBest(best))%."
        case .unknown(let letter):
            return "We can't tell yet what you would need on the final for \(article(letter).lowercased()) \(letter)."
        }
    }

    // finalExamBadge in src/lib/class-page.ts. "Need" uses the page's percent, which keeps the % sign.
    private static func badge(_ result: ClassGradeResponse.FinalExam.Letter) -> String {
        switch result {
        case .needed(_, _, let share):
            return "Need \(percent(share))"
        case .secured:
            return "Secured"
        case .outOfReach:
            return "Out of reach"
        case .unknown:
            return "Can't tell yet"
        }
    }

    private static func row(for result: ClassGradeResponse.FinalExam.Letter, otherWorkPending: Bool) -> FinalExamRow {
        FinalExamRow(
            letter: result.letter,
            sentence: sentence(result, otherWorkPending: otherWorkPending),
            badge: badge(result)
        )
    }

    // An A (or A-) that can't be reached, plus the first letter that still can.
    private static func outOfReachNotice(
        _ results: [ClassGradeResponse.FinalExam.Letter], otherWorkPending: Bool
    ) -> String? {
        guard let top = results.first(where: { $0.letter.hasPrefix("A") }), case .outOfReach = top else {
            return nil
        }
        let headline = sentence(top, otherWorkPending: otherWorkPending)
        guard let reachable = results.first(where: isReachable) else { return headline }
        return "\(headline) \(sentence(reachable, otherWorkPending: otherWorkPending))"
    }

    private static func isReachable(_ result: ClassGradeResponse.FinalExam.Letter) -> Bool {
        switch result {
        case .needed, .secured:
            return true
        case .outOfReach, .unknown:
            return false
        }
    }
}
