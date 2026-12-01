import XCTest
@testable import Priority

// Answers by "METHOD path"; a list is used in order and its last answer repeats.
@MainActor
final class APIFake: APIRequesting {
    var answers: [String: [APIResponse]] = [:]
    private(set) var calls: [String] = []
    private(set) var bodies: [[String: Any]] = []
    var holdPatch = false
    private var gate: CheckedContinuation<Void, Never>?

    func request(_ method: String, _ segments: [String], json: Data?, headers: [String: String]) async -> APIResponse {
        let key = "\(method) \(segments.joined(separator: "/"))"
        calls.append(key)
        if let json, let body = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] { bodies.append(body) }
        if method == "PATCH", holdPatch { await withCheckedContinuation { gate = $0 } }
        guard var list = answers[key], let next = list.first else { return .offline }
        if list.count > 1 {
            list.removeFirst()
            answers[key] = list
        }
        return next
    }

    func release() {
        holdPatch = false
        gate?.resume()
        gate = nil
    }

    func set(_ key: String, _ json: String...) {
        answers[key] = json.map { .ok(Data($0.utf8)) }
    }
}

func gradeJSON(
    id: String = "c1", grade: String, letter: String = "null", confirmed: Bool = true,
    engine: String = "weighted", breakdown: String = "[]", source: String = #""student""#,
    progress: String = "null", finalExam: String = #"{"status":"no-final"}"#
) -> String {
    """
    {"course":{"id":"\(id)","name":"Algorithms","courseCode":"CS 341","term":"Fall 2026"},
     "setupConfirmed":\(confirmed),"setupSource":\(source),"engine":"\(engine)","letter":\(letter),"grade":\(grade),
     "breakdown":\(breakdown),"progress":\(progress),"finalExam":\(finalExam),"shares":[]}
    """
}

private let listKey = "GET api/canvas/courses"
private let twoClasses = """
    {"connected":true,"courses":[
     {"id":"c1","name":"Algorithms","courseCode":"CS 341","term":"Fall 2026","termEndsAt":null},
     {"id":"c2","name":"Seminar","courseCode":null,"term":null,"termEndsAt":null}]}
    """

@MainActor
final class ClassesModelTests: XCTestCase {
    func testEachClassShowsItsGradeOrUnsupported() async {
        let api = APIFake()
        api.set(listKey, twoClasses)
        api.set("GET api/courses/c1/grade", gradeJSON(grade: #"{"status":"calculated","percentage":91.26}"#, letter: #""A-""#))
        api.set("GET api/courses/c2/grade", gradeJSON(id: "c2", grade: #"{"status":"unsupported","reason":"unsupported-rule"}"#))
        let model = ClassesModel(api: api)
        await model.load()
        guard case .ready(let courses) = model.phase else { return XCTFail("not ready") }
        XCTAssertEqual(courses.map(\.id), ["c1", "c2"])
        XCTAssertEqual(model.grades["c1"], .calculated(percentage: 91.26, letter: "A-", weightsConfirmed: true))
        XCTAssertEqual(model.grades["c2"], .unsupported)
    }

    func testLetterTierRidesAlongToTheCard() async {
        let api = APIFake()
        api.set(listKey, twoClasses)
        api.set("GET api/courses/c1/grade", #"""
            {"course":{"id":"c1","name":"Algorithms","courseCode":"CS 341","term":"Fall 2026"},
             "setupConfirmed":true,"setupSource":"student","engine":"weighted","letter":"C","letterTier":"fair",
             "grade":{"status":"calculated","percentage":72},"progress":null,"breakdown":[],
             "finalExam":{"status":"no-final"},"shares":[]}
            """#)
        api.set("GET api/courses/c2/grade", gradeJSON(id: "c2", grade: #"{"status":"insufficient-data"}"#))
        let model = ClassesModel(api: api)
        await model.load()
        XCTAssertEqual(model.grades["c1"], .calculated(percentage: 72, letter: "C", weightsConfirmed: true, letterTier: "fair"))
    }

    func testAClassStillBeingGradedShowsTheAverageWithWhatsEarned() async {
        let api = APIFake()
        api.set(listKey, twoClasses)
        api.set("GET api/courses/c1/grade", gradeJSON(
            grade: #"{"status":"calculated","percentage":42.6875}"#, letter: #""F""#,
            progress: #"{"earned":27.32,"graded":64,"best":63.32,"bestLetter":"D"}"#))
        api.set("GET api/courses/c2/grade", gradeJSON(
            id: "c2", grade: #"{"status":"calculated","percentage":88}"#, letter: #""B+""#,
            progress: #"{"earned":88,"graded":100,"best":88,"bestLetter":"B+"}"#))
        let model = ClassesModel(api: api)
        await model.load()
        XCTAssertEqual(model.grades["c1"], .inProgress(percentage: 42.6875, letter: "F", earned: 27.32))
        XCTAssertEqual(model.grades["c2"], .calculated(percentage: 88, letter: "B+", weightsConfirmed: true))
    }

    func testOneFailedGradeOnlyMarksItsOwnRow() async {
        let api = APIFake()
        api.set(listKey, twoClasses)
        api.set("GET api/courses/c1/grade", gradeJSON(grade: #"{"status":"insufficient-data"}"#))
        api.answers["GET api/courses/c2/grade"] = [.failed(status: 500, message: nil)]
        let model = ClassesModel(api: api)
        await model.load()
        XCTAssertEqual(model.grades, ["c1": .noGrade, "c2": .unavailable])
    }

    func testCanvasNotConnected() async {
        let api = APIFake()
        api.set(listKey, #"{"connected":false,"courses":[]}"#)
        let model = ClassesModel(api: api)
        await model.load()
        XCTAssertEqual(model.phase, .notConnected)
    }

    func testOfflineFillsTheScreenFirstThenOnlyNotices() async {
        let api = APIFake()
        let model = ClassesModel(api: api)
        await model.load()
        guard case .problem(let problem) = model.phase else { return XCTFail("no problem") }
        XCTAssertTrue(problem.offline)

        api.set(listKey, #"{"connected":true,"courses":[]}"#)
        await model.load()
        XCTAssertEqual(model.phase, .ready([]))

        api.answers[listKey] = [.offline]
        await model.load()
        XCTAssertEqual(model.phase, .ready([]))
        XCTAssertEqual(model.notice, TodayMessages.offline)
    }

    func testGradesOfDroppedClassesAreForgotten() async {
        let api = APIFake()
        api.set(listKey, twoClasses, #"{"connected":true,"courses":[{"id":"c1","name":"Algorithms","courseCode":null,"term":null}]}"#)
        api.set("GET api/courses/c1/grade", gradeJSON(grade: #"{"status":"insufficient-data"}"#))
        api.set("GET api/courses/c2/grade", gradeJSON(id: "c2", grade: #"{"status":"insufficient-data"}"#))
        let model = ClassesModel(api: api)
        await model.load()
        await model.load()
        XCTAssertEqual(Set(model.grades.keys), ["c1"])
    }
}

@MainActor
final class ClassDetailModelTests: XCTestCase {
    private let key = "GET api/courses/c1/grade"

    func testLoadsTheBreakdown() async {
        let api = APIFake()
        api.set(key, gradeJSON(
            grade: #"{"status":"calculated","percentage":90}"#,
            breakdown: #"[{"category":"Homework","weight":40,"percentage":90,"pointsEarned":18,"pointsPossible":20,"gradedCount":1,"ungradedCount":0}]"#
        ))
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        guard case .ready(let data) = model.phase else { return XCTFail("not ready") }
        XCTAssertEqual(data.breakdown.map(\.category), ["Homework"])
        XCTAssertEqual(ClassFormat.categoryLine(data.breakdown[0]), "90% · 18 of 20 points · 1 graded")
    }

    func testAClassThatIsGoneSaysSoEvenAfterLoading() async {
        let api = APIFake()
        api.answers[key] = [
            .ok(Data(gradeJSON(grade: #"{"status":"insufficient-data"}"#).utf8)),
            .failed(status: 404, message: "Current course not found."),
        ]
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        await model.load()
        XCTAssertEqual(model.phase, .problem(ClassDetailModel.notFound))
    }

    func testFailedReloadKeepsTheClassOnScreen() async {
        let api = APIFake()
        api.answers[key] = [.ok(Data(gradeJSON(grade: #"{"status":"insufficient-data"}"#).utf8)), .offline]
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        await model.load()
        guard case .ready = model.phase else { return XCTFail("class was dropped") }
        XCTAssertEqual(model.notice, TodayMessages.offline)
    }

    func testUnreadableAnswerIsAProblem() async {
        let api = APIFake()
        api.set(key, gradeJSON(grade: #"{"status":"something-new"}"#))
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        XCTAssertEqual(model.phase, .problem(ScreenProblem(title: ClassDetailModel.loadFailedTitle, message: ScreenProblem.serverTrouble)))
    }

    func testABrokenFinalExamKeepsTheClass() async {
        let api = APIFake()
        api.set(key, gradeJSON(
            grade: #"{"status":"calculated","percentage":80}"#,
            letter: #""B""#,
            breakdown: #"[{"category":"Homework","weight":40,"percentage":80,"pointsEarned":80,"pointsPossible":100,"gradedCount":1,"ungradedCount":0}]"#,
            finalExam: #"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"later"}]}"#
        ))
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        guard case .ready(let data) = model.phase else { return XCTFail("class was dropped") }
        XCTAssertEqual(data.course.name, "Algorithms")
        XCTAssertEqual(data.grade, .calculated(80))
        XCTAssertEqual(data.breakdown.map(\.category), ["Homework"])
        XCTAssertEqual(data.finalExam, .unavailable)
        XCTAssertEqual(ClassFormat.finalExamSection(data.finalExam), .unavailable)
    }
}

final class ClassFormatTests: XCTestCase {
    private func category(
        percentage: Double?, earned: Double = 0, possible: Double = 0, graded: Int = 0, ungraded: Int = 0
    ) -> ClassGradeResponse.Category {
        .init(category: "Homework", weight: 40, percentage: percentage, pointsEarned: earned,
              pointsPossible: possible, gradedCount: graded, ungradedCount: ungraded, extraCredit: nil)
    }

    // The sentences in progressSummary in src/lib/class-page.ts.
    func testProgressLines() {
        let progress = ClassGradeResponse.Progress(earned: 27.32, graded: 64, best: 63.32, bestLetter: "D")
        XCTAssertEqual(ClassFormat.progressLines(progress), .init(
            graded: 64,
            earnedLine: "27.32 of 100 points earned so far",
            gradedLine: "64% of the course graded so far",
            bestLine: "Best you can still finish with: 63.3% (D)"))
        let noScale = ClassGradeResponse.Progress(earned: 45, graded: 50, best: 95, bestLetter: nil)
        XCTAssertEqual(ClassFormat.progressLines(noScale)?.bestLine, "Best you can still finish with: 95%")
        XCTAssertNil(ClassFormat.progressLines(.init(earned: 88, graded: 100, best: 88, bestLetter: "B")))
        XCTAssertNil(ClassFormat.progressLines(nil))
    }

    // The sentences in src/lib/class-page.ts.
    func testCategoryLines() {
        XCTAssertEqual(ClassFormat.categoryLine(category(percentage: 81, earned: 81, possible: 100, graded: 2, ungraded: 1)),
                       "81% · 81 of 100 points · 2 graded, 1 to go")
        XCTAssertEqual(ClassFormat.categoryLine(category(percentage: nil, ungraded: 1)), "Nothing graded yet · 1 to go")
        XCTAssertEqual(ClassFormat.categoryLine(category(percentage: nil)), "No assignments in this category")
        XCTAssertEqual(ClassFormat.categoryLine(category(percentage: nil, earned: 2.5, graded: 1)), "2.5 bonus points · 1 graded")
    }

    @MainActor func testSyllabusWeightsAskToBeChecked() async {
        let api = APIFake()
        api.set("GET api/courses/c1/grade", gradeJSON(grade: #"{"status":"calculated","percentage":90}"#, source: #""syllabus""#))
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        guard case .ready(let data) = model.phase else { return XCTFail("not ready") }
        XCTAssertEqual(ClassFormat.weightedNote(source: data.setupSource),
                       "Weights read from your Canvas syllabus. Check they match.")
    }

    @MainActor func testOlderServerWithoutASourceStillLoads() async {
        let api = APIFake()
        api.set("GET api/courses/c1/grade", """
            {"course":{"id":"c1","name":"Algorithms","courseCode":null,"term":null},
             "setupConfirmed":true,"engine":"weighted","letter":null,"grade":{"status":"calculated","percentage":90},
             "breakdown":[],"finalExam":{"status":"no-final"},"shares":[]}
            """)
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        guard case .ready(let data) = model.phase else { return XCTFail("not ready") }
        XCTAssertNil(data.setupSource)
        XCTAssertEqual(ClassFormat.weightedNote(source: nil), "Weighted by the grade setup you confirmed.")
        XCTAssertEqual(ClassFormat.weightedNote(source: "canvas"), "Weighted by your professor's Canvas weights.")
    }

    @MainActor func testExtraCreditCategoryReadsAsABonus() async {
        let api = APIFake()
        api.set("GET api/courses/c1/grade", gradeJSON(
            grade: #"{"status":"calculated","percentage":103}"#,
            breakdown: #"[{"category":"Work","weight":100,"percentage":100,"pointsEarned":10,"pointsPossible":10,"gradedCount":1,"ungradedCount":0},{"category":"Bonus","weight":5,"percentage":60,"pointsEarned":3,"pointsPossible":5,"gradedCount":1,"ungradedCount":0,"extraCredit":true}]"#
        ))
        let model = ClassDetailModel(courseId: "c1", api: api)
        await model.load()
        guard case .ready(let data) = model.phase else { return XCTFail("not ready") }
        XCTAssertEqual(data.breakdown.map(ClassFormat.weightLabel), ["100% of grade", "Up to +5% extra credit"])
        XCTAssertEqual(data.grade, .calculated(103))
    }

    func testPercentKeepsAtMostOneDecimal() {
        XCTAssertEqual(ClassFormat.percent(90), "90%")
        XCTAssertEqual(ClassFormat.percent(91.26), "91.3%")
        XCTAssertEqual(ClassFormat.percent(0), "0%")
    }

    func testEditLinkOpensThatClassOnTheWebsite() {
        let site = URL(string: "http://localhost:3000")!
        XCTAssertEqual(ClassFormat.editURL(website: site, courseId: "c1")?.absoluteString, "http://localhost:3000/weights?course=c1")
        XCTAssertEqual(ClassFormat.editURL(website: site, courseId: "a&b=c+d")?.absoluteString,
                       "http://localhost:3000/weights?course=a%26b%3Dc%2Bd")
        XCTAssertNil(ClassFormat.editURL(website: nil, courseId: "c1"))
    }

    // The sentences in describeFinalExamResult, finalExamRows and
    // finalExamOutOfReachNotice (src/lib/final-exam-solver.ts, src/lib/class-page.ts).
    func testFinalExamWordingMatchesTheWebsite() {
        let rows = section(#"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"needed","score":78.5,"percent":78.5},{"letter":"B","status":"secured"},{"letter":"C","status":"unknown"},{"letter":"A+","status":"out-of-reach","best":87.2}]}"#)
        guard case .solved(let notice, let lines, let pending) = rows else { return XCTFail("not solved") }
        XCTAssertNil(notice)
        XCTAssertFalse(pending)
        XCTAssertEqual(lines.map(\.letter), ["A", "B", "C", "A+"])
        XCTAssertEqual(lines.map(\.sentence), [
            "You need 78.5% on the final for an A.",
            "You have a B secured even with a 0 on the final.",
            "We can't tell yet what you would need on the final for a C.",
            "An A+ is out of reach: a perfect final brings you to 87.2%.",
        ])
        XCTAssertEqual(lines.map(\.badge), ["Need 78.5%", "Secured", "Can't tell yet", "Out of reach"])

        XCTAssertEqual(
            section(#"{"status":"solved","otherWorkPending":false,"results":[{"letter":"C","status":"needed","score":48.01,"percent":48}]}"#),
            .solved(notice: nil, rows: [.init(
                letter: "C", sentence: "You need 48% on the final for a C.", badge: "Need 48%"
            )], otherWorkPending: false)
        )
        XCTAssertEqual(
            section(#"{"status":"solved","otherWorkPending":true,"results":[{"letter":"C","status":"secured"}]}"#),
            .solved(notice: nil, rows: [.init(
                letter: "C",
                sentence: "You have a C secured even with a 0 on the final if your other grades stay where they are.",
                badge: "Secured"
            )], otherWorkPending: true)
        )
        XCTAssertEqual(ClassFormat.otherWorkPendingNote, "Other work in this class isn\u{2019}t graded yet, so these numbers can move as those grades come in.")

        let held = " if your other grades stay where they are"
        XCTAssertEqual(
            section(#"{"status":"solved","otherWorkPending":true,"results":[{"letter":"A","status":"out-of-reach","best":87.36},{"letter":"B","status":"needed","score":64,"percent":64},{"letter":"C","status":"secured"}]}"#),
            .solved(
                notice: "An A is out of reach\(held): a perfect final brings you to 87.3%. You need 64% on the final for a B\(held).",
                rows: [
                    .init(letter: "A", sentence: "An A is out of reach\(held): a perfect final brings you to 87.3%.", badge: "Out of reach"),
                    .init(letter: "B", sentence: "You need 64% on the final for a B\(held).", badge: "Need 64%"),
                    .init(letter: "C", sentence: "You have a C secured even with a 0 on the final\(held).", badge: "Secured"),
                ],
                otherWorkPending: true
            )
        )
        XCTAssertEqual(
            section(#"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A-","status":"out-of-reach","best":85}]}"#),
            .solved(
                notice: "An A- is out of reach: a perfect final brings you to 85%.",
                rows: [.init(letter: "A-", sentence: "An A- is out of reach: a perfect final brings you to 85%.", badge: "Out of reach")],
                otherWorkPending: false
            )
        )
        XCTAssertEqual(
            section(#"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"out-of-reach","best":89.96}]}"#),
            .solved(
                notice: "An A is out of reach: a perfect final brings you to 89.9%.",
                rows: [.init(letter: "A", sentence: "An A is out of reach: a perfect final brings you to 89.9%.", badge: "Out of reach")],
                otherWorkPending: false
            )
        )

        assertMessage(
            #"{"status":"no-final"}"#,
            "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
            needsSetup: true
        )
        assertMessage(
            #"{"status":"final-not-gradable"}"#,
            "The final exam has no points to grade against, so we can't tell what you would need.",
            needsSetup: false
        )
        assertMessage(
            #"{"status":"already-graded"}"#,
            "Your final exam is already graded, so there is nothing left to aim for on it.",
            needsSetup: false
        )
        assertMessage(
            #"{"status":"final-not-counted"}"#,
            "Your final exam isn't counted in your grade setup yet. Give it its own category with its weight to see what you need on it.",
            needsSetup: true
        )
        assertMessage(
            #"{"status":"unsupported"}"#,
            "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
            needsSetup: false
        )
        assertMessage(
            #"{"status":"solved","results":[],"otherWorkPending":false}"#,
            "No letter grades are set up for this class, so there is nothing to aim for yet.",
            needsSetup: false
        )
        XCTAssertEqual(ClassFormat.openGradeSetup, "Open Grade setup on the website.")
        XCTAssertEqual(ClassFormat.finalExamUnavailable, "What you need on the final isn't available.")
    }

    func testEveryFinalExamResultKindDecodes() {
        let parsed = parseFinal(#"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"needed","score":96.67,"percent":96.7},{"letter":"B","status":"secured"},{"letter":"C","status":"out-of-reach","best":69.2},{"letter":"D","status":"unknown"}]}"#)
        XCTAssertEqual(parsed?.finalExam, .solved(results: [
            .needed(letter: "A", score: 96.67, percent: 96.7),
            .secured(letter: "B"),
            .outOfReach(letter: "C", best: 69.2),
            .unknown(letter: "D"),
        ], otherWorkPending: false))
        XCTAssertEqual(parsed?.grade, .calculated(80))
        XCTAssertEqual(parseFinal(#"{"status":"no-final"}"#)?.finalExam, .noFinal)
        XCTAssertEqual(parseFinal(#"{"status":"final-not-gradable"}"#)?.finalExam, .notGradable)
        XCTAssertEqual(parseFinal(#"{"status":"already-graded"}"#)?.finalExam, .alreadyGraded)
        XCTAssertEqual(parseFinal(#"{"status":"final-not-counted"}"#)?.finalExam, .notCounted)
        XCTAssertEqual(parseFinal(#"{"status":"unsupported"}"#)?.finalExam, .unsupported)
    }

    // Number(value.toFixed(1)) on the exact binary value. Ties go up, so 71.25 is 71.3,
    // while 71.35's binary value is closer to 71.3. 99.95 is 100, matching node.
    func testNeededPercentMatchesJavaScriptToFixed() {
        let rows: [(Double, String)] = [
            (71.25, "71.3"),
            (71.35, "71.3"),
            (71.45, "71.5"),
            (71.05, "71"),
            (0.05, "0.1"),
            (71.75, "71.8"),
            (100, "100"),
            (99.95, "100"),
        ]
        for (value, text) in rows {
            let shown = ClassFormat.finalExamSection(.solved(
                results: [.needed(letter: "B", score: 1, percent: value)],
                otherWorkPending: false
            ))
            guard case .solved(_, let lines, _) = shown else { return XCTFail("not solved for \(value)") }
            XCTAssertEqual(lines.first?.sentence, "You need \(text)% on the final for a B.", "\(value)")
            XCTAssertEqual(lines.first?.badge, "Need \(ClassFormat.percent(value))", "\(value)")
        }
    }

    // Number(value.toFixed(1)) from node, for 20 values. Includes x.x5 ties and -0.04.
    func testOneDecimalTableMatchesNode() {
        let table: [(Double, String)] = [
            (-0.04, "0"),
            (0, "0"),
            (0.05, "0.1"),
            (0.15, "0.1"),
            (1.05, "1.1"),
            (1.25, "1.3"),
            (8.05, "8.1"),
            (12.5, "12.5"),
            (48, "48"),
            (63.4, "63.4"),
            (71.05, "71"),
            (71.25, "71.3"),
            (71.35, "71.3"),
            (71.45, "71.5"),
            (71.75, "71.8"),
            (78.51, "78.5"),
            (87.2, "87.2"),
            (99.95, "100"),
            (100, "100"),
            (130, "130"),
        ]
        for (value, text) in table {
            let shown = ClassFormat.finalExamSection(.solved(
                results: [.needed(letter: "B", score: 1, percent: value)],
                otherWorkPending: false
            ))
            guard case .solved(_, let lines, _) = shown else { return XCTFail("not solved for \(value)") }
            XCTAssertEqual(lines.first?.sentence, "You need \(text)% on the final for a B.", "\(value)")
        }
    }

    // Math.floor(value * 10) / 10, toward -infinity, including negatives.
    func testBestGradeFloorsLikeJavaScript() {
        let rows: [(Double, String)] = [
            (71.25, "71.2"),
            (87.36, "87.3"),
            (89.96, "89.9"),
            (-1.25, "-1.3"),
            (-0.05, "-0.1"),
            (-71.25, "-71.3"),
            (-1.2, "-1.2"),
        ]
        for (value, text) in rows {
            let shown = ClassFormat.finalExamSection(.solved(
                results: [.outOfReach(letter: "B", best: value)],
                otherWorkPending: false
            ))
            guard case .solved(_, let lines, _) = shown else { return XCTFail("not solved for \(value)") }
            XCTAssertEqual(lines.first?.sentence, "A B is out of reach: a perfect final brings you to \(text)%.", "\(value)")
        }
    }

    func testHugeFinalExamNumbersLeaveTheClassAndDoNotCrash() {
        let payloads = [
            #"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"needed","score":10,"percent":1e18}]}"#,
            #"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"out-of-reach","best":1e18}]}"#,
            #"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"out-of-reach","best":-1e18}]}"#,
            #"{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"needed","score":1e300,"percent":50}]}"#,
        ]
        for payload in payloads {
            guard let parsed = parseFinal(payload) else { return XCTFail("class payload was rejected: \(payload)") }
            XCTAssertEqual(parsed.course.name, "Algorithms", payload)
            XCTAssertEqual(parsed.grade, .calculated(80), payload)
            XCTAssertEqual(parsed.finalExam, .unavailable, payload)
            XCTAssertEqual(ClassFormat.finalExamSection(parsed.finalExam), .unavailable, payload)
        }
        // A finite value that never reaches the decoder still has to print.
        let huge = ClassFormat.finalExamSection(.solved(
            results: [
                .needed(letter: "A", score: 1, percent: 1e18),
                .outOfReach(letter: "B", best: 1e18),
                .outOfReach(letter: "C", best: -1e18),
            ],
            otherWorkPending: false
        ))
        guard case .solved(_, let lines, _) = huge else { return XCTFail("huge values trapped") }
        XCTAssertEqual(lines.count, 3)
    }

    func testGradeSetupReplacesTheDuplicateWebsiteLink() {
        XCTAssertFalse(ClassFormat.showsWebsiteEdit(.noFinal))
        XCTAssertFalse(ClassFormat.showsWebsiteEdit(.notCounted))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.alreadyGraded))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.notGradable))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.unsupported))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.unavailable))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.solved(results: [], otherWorkPending: false)))
        XCTAssertTrue(ClassFormat.showsWebsiteEdit(.solved(results: [.secured(letter: "A")], otherWorkPending: false)))
    }

    func testABadFinalExamLeavesTheRestOfTheClass() {
        let head = """
        {"course":{"id":"c1","name":"Algorithms","courseCode":"CS 341","term":"Fall 2026"},\
        "setupConfirmed":true,"engine":"weighted","letter":"B","grade":{"status":"calculated","percentage":80},\
        "breakdown":[{"category":"Homework","weight":100,"percentage":80,"pointsEarned":80,"pointsPossible":100,"gradedCount":1,"ungradedCount":0}]
        """
        let tails = [
            "",
            #","finalExam":null"#,
            #","finalExam":"nope""#,
            #","finalExam":[]"#,
            #","finalExam":{"status":"brand-new"}"#,
            #","finalExam":{"status":"solved","otherWorkPending":false,"results":[{"letter":"B","status":"imaginary"}]}"#,
            #","finalExam":{"status":"solved","results":[{"letter":"B","status":"secured"}]}"#,
            #","finalExam":{"status":"solved","otherWorkPending":false,"results":[{"letter":"A","status":"needed","percent":90}]}"#,
            #","finalExam":{"status":"solved","otherWorkPending":false,"results":[{"status":"secured"}]}"#,
            #","finalExam":{"status":"solved","otherWorkPending":"yes","results":[]}"#,
            #","finalExam":{"status":"needed","letter":"A","score":1,"percent":1}"#,
        ]
        for tail in tails {
            guard let parsed = ClassGradeResponse.parse(Data((head + tail + "}").utf8)) else {
                return XCTFail("class payload was rejected: \(tail)")
            }
            XCTAssertEqual(parsed.course.name, "Algorithms", tail)
            XCTAssertEqual(parsed.grade, .calculated(80), tail)
            XCTAssertEqual(parsed.breakdown.first?.category, "Homework", tail)
            XCTAssertEqual(parsed.finalExam, .unavailable, tail)
            XCTAssertEqual(ClassFormat.finalExamSection(parsed.finalExam), .unavailable, tail)
        }
    }

    private func parseFinal(_ finalExam: String) -> ClassGradeResponse? {
        ClassGradeResponse.parse(Data(gradeJSON(
            grade: #"{"status":"calculated","percentage":80}"#, letter: #""B""#, finalExam: finalExam
        ).utf8))
    }

    private func section(_ finalExam: String) -> ClassFormat.FinalExamSection {
        guard let exam = parseFinal(finalExam)?.finalExam else {
            XCTFail("final exam did not decode")
            return .unavailable
        }
        return ClassFormat.finalExamSection(exam)
    }

    private func assertMessage(
        _ finalExam: String, _ text: String, needsSetup: Bool, file: StaticString = #filePath, line: UInt = #line
    ) {
        guard case .message(let got, let setup) = section(finalExam) else {
            return XCTFail("expected a message", file: file, line: line)
        }
        XCTAssertEqual(got, text, file: file, line: line)
        XCTAssertEqual(setup, needsSetup, file: file, line: line)
    }
}
