import { beforeEach, describe, expect, it, vi } from "vitest";
import { calculateCourseGrade } from "@/lib/grade-engine";
import { cutoffReached, letterGrade } from "@/lib/letter-grade";
import type { GradeAssignment, WeightedGradeResult } from "@/lib/weighted-grade";
import type { CourseGradeAssignment } from "@/lib/course-grade-context";
import type { GradeEngineChoice } from "./grade-engine";
import type { GradeSetupPayload } from "./grade-setup";
import {
  buildRemainingWorkCourse,
  describeRemainingWorkResult,
  solveRemainingWork,
  type RemainingWorkInput,
  type RemainingWorkResult,
} from "./remaining-work-solver";

// The solver asks the real engine through calculateCourseGrade, so tests can
// stand in for the engine exactly once: a non-monotonic answer is unreachable
// with the real engines, and the override is null everywhere else.
const engineOverride: {
  current: ((setup: GradeSetupPayload | null, assignments: readonly GradeAssignment[]) => WeightedGradeResult) | null;
} = { current: null };

vi.mock("@/lib/grade-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/grade-engine")>();
  return {
    ...actual,
    calculateCourseGrade: (setup: GradeSetupPayload | null, assignments: readonly GradeAssignment[]) => {
      const grade = engineOverride.current?.(setup, assignments);
      return grade ? { choice: actual.chooseGradeEngine(setup), grade } : actual.calculateCourseGrade(setup, assignments);
    },
  };
});

function makeSetup(
  categories: GradeSetupPayload["categories"],
  assignmentMappings: GradeSetupPayload["assignmentMappings"],
  overrides: Partial<GradeSetupPayload> = {},
): GradeSetupPayload {
  return {
    categories,
    assignmentMappings,
    finalExamWeight: 0,
    cutoffs: {},
    classDetails: {},
    unsupportedRules: [],
    ...overrides,
  };
}

function makeAssignment(
  id: string,
  title: string,
  pointsPossible: number,
  score: number | null = null,
  excused = false,
): CourseGradeAssignment {
  return { id, title, pointsPossible, grade: excused ? { score, excused } : score === null ? null : { score, excused } };
}

function solve(
  choice: GradeEngineChoice,
  assignments: CourseGradeAssignment[],
  cutoffs: Record<string, number>,
  finalExamWeight = 0,
  unsupportedRules: string[] = [],
) {
  return solveRemainingWork({
    choice,
    assignments,
    cutoffs,
    finalExamWeight,
    unsupportedRules,
  } satisfies RemainingWorkInput);
}

function needed(result: RemainingWorkResult, letter: string): number {
  if (result.status !== "solved") {
    throw new Error(`expected the remaining work solve to succeed, got ${result.status}`);
  }
  const entry = result.results.find((candidate) => candidate.letter === letter);
  if (!entry || entry.status !== "needed") {
    throw new Error(`expected a needed average for ${letter}, got ${JSON.stringify(entry)}`);
  }
  return entry.percent;
}

// Feeds an average back through the one real grade function the solver asks,
// over the very course the solver grades — synthetics included — so tests can
// check that a reported average truly reaches the cutoff.
function gradeAtAverage(
  choice: GradeEngineChoice,
  assignments: CourseGradeAssignment[],
  fraction: number,
): number | null {
  const course = buildRemainingWorkCourse(choice, assignments);
  const grade = calculateCourseGrade(course.setup, course.at(fraction)).grade;
  return grade.status === "calculated" ? grade.percentage : null;
}

// Homework: 90% on 50 points, worth 40%. Two 100-point exams left, worth 60%.
// The overall grade is 36 + 60p, so A=91 needs p = 91.7%, B=82 needs 76.7%,
// and D=64 needs 46.7%.
const weightedSetup = makeSetup(
  [
    { name: "Homework", weight: 40 },
    { name: "Exams", weight: 60 },
  ],
  [
    { assignmentId: "hw-1", category: "Homework" },
    { assignmentId: "exam-1", category: "Exams" },
    { assignmentId: "exam-2", category: "Exams" },
  ],
);
const weightedChoice: GradeEngineChoice = { engine: "weighted", setup: weightedSetup };
const weightedAssignments = [
  makeAssignment("hw-1", "Homework 1", 50, 45),
  makeAssignment("exam-1", "Midterm 1", 100),
  makeAssignment("exam-2", "Midterm 2", 100),
];

describe("solveRemainingWork", () => {
  beforeEach(() => {
    engineOverride.current = null;
  });

  it("solves a weighted course for every letter family the cutoffs define, D included", () => {
    const result = solve(weightedChoice, weightedAssignments, { A: 91, B: 82, D: 64 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 91.7 },
        { letter: "B", status: "needed", percent: 76.7 },
        { letter: "D", status: "needed", percent: 46.7 },
      ],
      count: 2,
      singleTitle: null,
      missingCategories: [],
    });
  });

  it("answers under the lowest cutoff in a family when the plain letter is not set", () => {
    const result = solve(weightedChoice, weightedAssignments, { "A-": 91, "B+": 87, "B-": 82 });

    expect(result.status === "solved" && result.results.map((entry) => entry.letter)).toEqual(["A-", "B-"]);
    expect(needed(result, "B-")).toBe(76.7);
  });

  it("answers for a category whose work is not in Canvas yet with a synthetic stand-in", () => {
    // Homework 60: hw-1 graded 100/100, hw-2 ungraded 100. Final 40 with
    // nothing mapped. The honest grade is 60*(100+100p)/200 + 40p = 30 + 70p,
    // so A=90 needs p = 60/70 = 85.8% — not the 80% the engines' silent
    // renormalization over graded categories would suggest.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Final", weight: 40 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
      ],
    );
    const choice: GradeEngineChoice = { engine: "weighted", setup };
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 100), makeAssignment("hw-2", "Homework 2", 100)];

    const result = solve(choice, assignments, { A: 90, B: 30 });
    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 85.8 },
        { letter: "B", status: "secured" },
      ],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: ["Final"],
    });
    // With a cutoff of 50 the letter is not secured: a 0 average gives 30,
    // and the needed average is 20/70 of the way there.
    expect(needed(solve(choice, assignments, { B: 50 }), "B")).toBe(28.6);
  });

  it("counts a category with no mapped work, like participation, at the same average", () => {
    // Homework 90 (hw-1 graded 45/50, hw-2 ungraded 50) plus Participation 10
    // with nothing mapped: the honest grade is 0.9*(45+50p) + 10p =
    // 40.5 + 55p, so B=80 needs 71.9%.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 90 },
        { name: "Participation", weight: 10 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 50, 45), makeAssignment("hw-2", "Homework 2", 50)];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 80 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 71.9 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: ["Participation"],
    });
  });

  it("stands in for two missing categories, named in setup order", () => {
    // Homework 40 (hw-1 graded 100/100, hw-2 ungraded 100), Final 30 and Labs
    // 30 with nothing mapped: the grade is 20 + 80p, so B=80 needs 75%.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 40 },
        { name: "Final", weight: 30 },
        { name: "Labs", weight: 30 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 100), makeAssignment("hw-2", "Homework 2", 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 80 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 75 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: ["Final", "Labs"],
    });
  });

  it("does not stand in for a category whose gradable work is all excused", () => {
    // Homework 60: hw-1 graded 50/100, hw-2 ungraded 100. Exams 40: the only
    // mapped exam is excused, so its weight really drops and no synthetic is
    // added. The grade is 25 + 50p, so B=30 needs 10%, not the 37.5% a
    // wrongly counted final weight would demand.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Exams", weight: 40 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 100, 50),
      makeAssignment("hw-2", "Homework 2", 100),
      makeAssignment("exam-1", "Final", 100, null, true),
    ];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 30 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 10 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: [],
    });
  });

  it("never stands in for an extra credit category, even an empty one", () => {
    // Homework 100 (hw-1 graded 50/100, hw-2 ungraded 100) plus Bonus 5 extra
    // credit with nothing mapped: the grade is 25 + 50p and a perfect finish
    // is 100, never 105, so B=70 needs 90%, not the 88.2% a wrongly counted
    // bonus weight would demand.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 100 },
        { name: "Bonus", weight: 5, extraCredit: true },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 50), makeAssignment("hw-2", "Homework 2", 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 70 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 90 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: [],
    });
  });

  it("keeps scored extra credit in the grade while leaving it out of the count", () => {
    // Homework 95 (hw-1 graded 50/100, hw-2 ungraded 100) plus Bonus 5 with
    // bonus-1 at 5 of 10 (50%): the grade is 25 + 50p + 2.5 = 27.5 + 50p, so
    // B=70 needs 85%, not the 90% the bonus's absence would demand.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 95 },
        { name: "Bonus", weight: 5, extraCredit: true },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "bonus-1", category: "Bonus" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 100, 50),
      makeAssignment("hw-2", "Homework 2", 100),
      makeAssignment("bonus-1", "Bonus challenge", 10, 5),
    ];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 70 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 85 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: [],
    });
  });

  it("leaves a scored zero-point bonus out of a missing category instead of dividing it by the stand-in", () => {
    // Homework 60: hw-1 graded 100/100, hw-2 ungraded 100. Final 40 whose only
    // mapped assignment is 10 points scored on 0 possible — pure bonus. Left
    // in, the engines would divide the bonus by the synthetic's invented 100
    // points and inflate the category by 10 (Need 80). Left out, the grade is
    // 30 + 70p and the conservative answer stands: A=90 needs 85.8%.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Final", weight: 40 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "bonus-1", category: "Final" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 100, 100),
      makeAssignment("hw-2", "Homework 2", 100),
      makeAssignment("bonus-1", "Bonus points", 0, 10),
    ];
    const result = solve({ engine: "weighted", setup }, assignments, { A: 90 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "A", status: "needed", percent: 85.8 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: ["Final"],
    });
  });

  it("keeps a scored zero-point bonus in a category that has posted work", () => {
    // Homework 100: hw-1 graded 50/100, hw-2 ungraded 100, and bonus-1 worth
    // 5 points on 0 possible. The category has counted work, so no synthetic
    // is added and the bonus is counted exactly as the engine counts it: the
    // grade is (55+100p)/2 = 27.5 + 50p, so B=70 needs 85%, not the 90% a
    // dropped bonus would demand.
    const setup = makeSetup(
      [{ name: "Homework", weight: 100 }],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "bonus-1", category: "Homework" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 100, 50),
      makeAssignment("hw-2", "Homework 2", 100),
      makeAssignment("bonus-1", "Bonus points", 0, 5),
    ];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 70 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 85 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: [],
    });
  });

  it("solves with the synthetic categories alone when no real assignment is left", () => {
    // Homework 60 fully graded (hw-1 100/100) plus Final 40 with nothing
    // mapped: the grade is 60 + 40p, so A=90 needs 75% and B=60 is secured at
    // p = 0 — and the status is solved, with a count of 0.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Final", weight: 40 },
      ],
      [{ assignmentId: "hw-1", category: "Homework" }],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { A: 90, B: 60 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 75 },
        { letter: "B", status: "secured" },
      ],
      count: 0,
      singleTitle: null,
      missingCategories: ["Final"],
    });
  });

  it("solves with synthetics alone when nothing at all is posted in Canvas", () => {
    // Homework 60 and Final 40, neither with any mapped assignment and no
    // assignments imported: the grade is p*100, so A=90 needs 90%, and the
    // status is solved with a count of 0.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Final", weight: 40 },
      ],
      [],
    );
    const result = solve({ engine: "weighted", setup }, [], { A: 90 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "A", status: "needed", percent: 90 }],
      count: 0,
      singleTitle: null,
      missingCategories: ["Homework", "Final"],
    });
  });

  it("adds no synthetic work for a points course", () => {
    // A points course sees no setup, so nothing is synthetic: the ungraded
    // quiz is the only remaining work and the grade is (27+20p)/50*100 =
    // 54 + 40p, so B=62 needs 20%.
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 30, 27),
      makeAssignment("zero-1", "Zero-point survey", 0),
      makeAssignment("quiz-1", "Quiz 1", 20),
    ];
    const result = solve({ engine: "points", setup: null }, assignments, { B: 62 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 20 }],
      count: 1,
      singleTitle: "Quiz 1",
      missingCategories: [],
    });
  });

  it("solves a points-based course with a confirmed setup but no usable weights", () => {
    // 15 of 30 points earned; one 20-point quiz left. The grade is
    // (15 + 20p)/50 * 100 = 30 + 40p, so A=90 can never happen (70 is the
    // ceiling), B=70 needs the whole quiz, and C=60 needs 75%.
    const assignments = [makeAssignment("hw-1", "Homework 1", 30, 15), makeAssignment("quiz-1", "Quiz 1", 20)];
    const result = solve({ engine: "points", setup: null }, assignments, { A: 90, B: 70, C: 60 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "out-of-reach", best: 70 },
        { letter: "B", status: "needed", percent: 100 },
        { letter: "C", status: "needed", percent: 75 },
      ],
      count: 1,
      singleTitle: "Quiz 1",
      missingCategories: [],
    });
  });

  it("rounds a needed average up so aiming at it exactly can never miss", () => {
    // Homework: 80%. The overall grade is 32 + 60p. The B needs exactly 80:
    // rounding the bisection window up must not overshoot the exact threshold.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 40 },
        { name: "Exams", weight: 60 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 80), makeAssignment("exam-1", "Final", 100)];
    const result = { engine: "weighted", setup } as GradeEngineChoice;

    expect(needed(solve(result, assignments, { B: 80 }), "B")).toBe(80);
  });

  it("feeds every reported average back through the engine: the cutoff is reached, 0.2 points less is not", () => {
    // A spread of shapes rather than one case: weighted with one and several
    // assignments left, a weighted course with a missing category, a points
    // course, an A- family, and a D.
    const scenarios: { name: string; choice: GradeEngineChoice; assignments: CourseGradeAssignment[]; cutoffs: Record<string, number> }[] = [
      { name: "weighted, two left", choice: weightedChoice, assignments: weightedAssignments, cutoffs: { A: 91, B: 82, D: 64 } },
      {
        name: "weighted, one left",
        choice: {
          engine: "weighted",
          setup: makeSetup(
            [
              { name: "Homework", weight: 50 },
              { name: "Final Exam", weight: 50 },
            ],
            [
              { assignmentId: "hw-1", category: "Homework" },
              { assignmentId: "final-1", category: "Final Exam" },
            ],
          ),
        },
        assignments: [makeAssignment("hw-1", "Homework 1", 100, 80), makeAssignment("final-1", "Final", 100)],
        cutoffs: { A: 90, B: 80 },
      },
      {
        name: "weighted, missing category",
        choice: {
          engine: "weighted",
          setup: makeSetup(
            [
              { name: "Homework", weight: 60 },
              { name: "Final", weight: 40 },
            ],
            [
              { assignmentId: "hw-1", category: "Homework" },
              { assignmentId: "hw-2", category: "Homework" },
            ],
          ),
        },
        assignments: [makeAssignment("hw-1", "Homework 1", 100, 100), makeAssignment("hw-2", "Homework 2", 100)],
        cutoffs: { A: 90, B: 50 },
      },
      {
        name: "points course",
        choice: { engine: "points", setup: null },
        assignments: [makeAssignment("hw-1", "Homework 1", 30, 15), makeAssignment("quiz-1", "Quiz 1", 20)],
        cutoffs: { B: 62, D: 45 },
      },
    ];

    for (const scenario of scenarios) {
      const result = solve(scenario.choice, scenario.assignments, scenario.cutoffs);
      expect(result.status).toBe("solved");
      if (result.status !== "solved") {
        continue;
      }
      let neededCount = 0;
      for (const entry of result.results) {
        if (entry.status !== "needed") {
          continue;
        }
        neededCount += 1;
        const cutoff = scenario.cutoffs[entry.letter];
        const at = gradeAtAverage(scenario.choice, scenario.assignments, entry.percent / 100);
        expect(at).not.toBeNull();
        expect(cutoffReached(at as number, cutoff)).toBe(true);
        // A student aiming at the reported average must see a letter, by the
        // same comparison the letter scale uses.
        expect(letterGrade(at as number, scenario.cutoffs)).not.toBeNull();
        const below = gradeAtAverage(scenario.choice, scenario.assignments, (entry.percent - 0.2) / 100);
        expect(cutoffReached(below as number, cutoff)).toBe(false);
        expect(entry.percent).toBeLessThanOrEqual(100);
      }
      expect(neededCount).toBeGreaterThan(0);
    }
  });

  it("reports a letter even a 0 average still reaches as secured", () => {
    // Homework: 100% at 60% of the course. The overall grade is 60 + 40p, so
    // C=50 is met before anything is left and A=90 needs 75%.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 60 },
        { name: "Exams", weight: 40 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 100), makeAssignment("exam-1", "Final", 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { A: 90, C: 50 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 75 },
        { letter: "C", status: "secured" },
      ],
      count: 1,
      singleTitle: "Final",
      missingCategories: [],
    });
  });

  it("reports an out-of-reach letter with the grade a perfect average brings", () => {
    // Homework: 50% at 50%; a perfect average on the rest tops out at 75, so
    // an A=90 can never happen and B=70 needs exactly 90%.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 50 },
        { name: "Exams", weight: 50 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 50), makeAssignment("exam-1", "Final", 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { A: 90, B: 70 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "out-of-reach", best: 75 },
        { letter: "B", status: "needed", percent: 90 },
      ],
      count: 1,
      singleTitle: "Final",
      missingCategories: [],
    });
  });

  it("never reports an out-of-reach best at or above the cutoff", () => {
    // Homework 79.92% at 50% plus a perfect average at 50% is 89.96%: an A at
    // 90 is out of reach, and the best must not round up to 90.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 50 },
        { name: "Exams", weight: 50 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    );
    const assignments = [makeAssignment("hw-1", "Homework 1", 100, 79.92), makeAssignment("exam-1", "Final", 100)];
    const result = solve({ engine: "weighted", setup }, assignments, { A: 90 });

    expect(describeRemainingWorkResult(result)).toBe(
      "An A is out of reach: a perfect average on the rest brings you to 89.9%.",
    );
  });

  it("leaves extra credit ungraded and out of the count", () => {
    // Homework 95% of the grade plus a 5% bonus category: the bonus
    // assignment stays ungraded, so the average applies to Homework only
    // (the grade is 25 + 50p) and a perfect finish is 100, never 105.
    const setup = makeSetup(
      [
        { name: "Homework", weight: 95 },
        { name: "Bonus", weight: 5, extraCredit: true },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "bonus-1", category: "Bonus" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 100, 50),
      makeAssignment("hw-2", "Homework 2", 100),
      makeAssignment("bonus-1", "Bonus challenge", 10),
    ];
    const result = solve({ engine: "weighted", setup }, assignments, { B: 70 });

    expect(result).toEqual({
      status: "solved",
      results: [{ letter: "B", status: "needed", percent: 90 }],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: [],
    });
  });

  it("counts overdue ungraded work the same as any other remaining work", () => {
    const assignments = [...weightedAssignments, makeAssignment("overdue-1", "Overdue essay", 50)];
    const setup = makeSetup(
      [
        { name: "Homework", weight: 30 },
        { name: "Exams", weight: 60 },
        { name: "Essays", weight: 10 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
        { assignmentId: "exam-2", category: "Exams" },
        { assignmentId: "overdue-1", category: "Essays" },
      ],
    );
    const result = solve({ engine: "weighted", setup }, assignments, { B: 82 });

    expect(result.status === "solved" && result.count).toBe(3);
  });

  it("reports no-remaining when every counted assignment already has a grade", () => {
    expect(
      solve(weightedChoice, weightedAssignments.map((assignment) => makeAssignment(assignment.id, assignment.title, assignment.pointsPossible, 90)), {
        A: 90,
      }),
    ).toEqual({ status: "no-remaining" });
  });

  it("never counts an excused assignment as remaining", () => {
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 50, 45),
      makeAssignment("exam-1", "Midterm 1", 100),
      makeAssignment("exam-2", "Midterm 2", 100, null, true),
    ];
    const result = solve(weightedChoice, assignments, { B: 82 });

    expect(result.status === "solved" && result.count).toBe(1);
    expect(result.status === "solved" && result.singleTitle).toBe("Midterm 1");
  });

  it("reports no-remaining when the only ungraded work carries no gradable points", () => {
    const assignments = [
      makeAssignment("hw-1", "Homework 1", 50, 45),
      makeAssignment("exam-1", "Midterm 1", 100, 90),
      makeAssignment("survey-1", "Survey", 0),
    ];
    expect(solve(weightedChoice, assignments, { A: 90 })).toEqual({ status: "no-remaining" });
  });

  it("reports no-cutoffs when the setup defines no letter in any family", () => {
    expect(solve(weightedChoice, weightedAssignments, {})).toEqual({ status: "no-cutoffs" });
    expect(solve(weightedChoice, weightedAssignments, { F: 50 })).toEqual({ status: "no-cutoffs" });
  });

  it("reports unsupported for a points-based course whose setup carries a rule", () => {
    expect(
      solve({ engine: "points", setup: null }, weightedAssignments, { A: 90 }, 0, ["The lowest quiz score is dropped."]),
    ).toEqual({ status: "unsupported", reason: "unsupported-rule" });
  });

  it("reports unsupported for a weighted course whose setup carries a rule", () => {
    const setupWithRule = { ...weightedSetup, unsupportedRules: ["Late penalty of 10%"] };
    expect(solve({ engine: "weighted", setup: setupWithRule }, weightedAssignments, { A: 90 })).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("reports unsupported when a weight is still held outside the categories", () => {
    // The 30 points of weight parked in finalExamWeight belong to no
    // assignment, so the engine grades a course that is missing part of its
    // weight and every average would be invented.
    expect(solve(weightedChoice, weightedAssignments, { A: 90 }, 30)).toEqual({
      status: "unsupported",
      reason: "unassigned-weight",
    });
  });

  it("reports no-answer when the engine refuses with a stored grade below zero", () => {
    const assignments = [makeAssignment("hw-1", "Homework 1", 50, -5), makeAssignment("exam-1", "Final", 100)];
    expect(solve(weightedChoice, assignments, { A: 90 })).toEqual({ status: "no-answer" });
  });

  it("reports unknown when the grade does not rise with the average, without inventing a bisection answer", () => {
    // The engine's answers dip in the middle of the 0-to-1 walk, so no needed
    // average can be bisected; letters answered by the ends alone survive.
    engineOverride.current = (_setup, assignments) => {
      const remaining = assignments.find((assignment) => assignment.id === "exam-1");
      const fraction = remaining && remaining.grade && remaining.grade.score !== null ? remaining.grade.score / remaining.pointsPossible : 0;
      const percentages: Record<string, number> = { "0": 70, "0.25": 72, "0.5": 65, "0.75": 68, "1": 82 };
      const key = [0, 0.25, 0.5, 0.75, 1].find((step) => Math.abs(step - fraction) < 1e-9);
      return {
        status: "calculated",
        percentage: key === undefined ? 70 : percentages[String(key)],
      };
    };
    const result = solve(weightedChoice, weightedAssignments, { A: 90, B: 80, C: 60 });

    expect(result).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "out-of-reach", best: 82 },
        { letter: "B", status: "unknown" },
        { letter: "C", status: "secured" },
      ],
      count: 2,
      singleTitle: null,
      missingCategories: [],
    });
  });
});

describe("describeRemainingWorkResult", () => {
  it("speaks plainly for every letter status", () => {
    expect(describeRemainingWorkResult({ letter: "B", status: "needed", percent: 76.7 })).toBe(
      "You need to average 76.7% on the rest for a B.",
    );
    expect(describeRemainingWorkResult({ letter: "B", status: "secured" })).toBe(
      "You keep a B even with a 0 average on everything left so far.",
    );
    expect(describeRemainingWorkResult({ letter: "A", status: "out-of-reach", best: 87.2 })).toBe(
      "An A is out of reach: a perfect average on the rest brings you to 87.2%.",
    );
    expect(describeRemainingWorkResult({ letter: "A", status: "unknown" })).toBe(
      "We can't tell yet what you would need to average for an A.",
    );
  });

  it("drops a trailing decimal from whole percentages", () => {
    expect(describeRemainingWorkResult({ letter: "C", status: "needed", percent: 48 })).toBe(
      "You need to average 48% on the rest for a C.",
    );
  });

  it("speaks plainly for the course-level statuses", () => {
    expect(describeRemainingWorkResult({ status: "no-remaining" })).toBe(
      "Every assignment that counts toward your grade already has a grade, so there is nothing left to average.",
    );
    expect(describeRemainingWorkResult({ status: "no-cutoffs" })).toBe(
      "No letter grades are set up for this class, so there is nothing to aim for yet.",
    );
    expect(describeRemainingWorkResult({ status: "unsupported", reason: "unsupported-rule" })).toBe(
      "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
    );
    expect(describeRemainingWorkResult({ status: "unsupported", reason: "unassigned-weight" })).toBe(
      "Part of your grade's weight isn't assigned to any assignment in your grade setup yet, so an average on the rest can't be worked out.",
    );
    expect(describeRemainingWorkResult({ status: "no-answer" })).toBe(
      "The grade math doesn't produce a usable number for this class, so there is no average to aim for.",
    );
  });

  it("explains every letter in one breath for a solved course", () => {
    expect(
      describeRemainingWorkResult({
        status: "solved",
        results: [
          { letter: "A", status: "out-of-reach", best: 87.2 },
          { letter: "B", status: "needed", percent: 76.7 },
        ],
        count: 2,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toBe(
      "An A is out of reach: a perfect average on the rest brings you to 87.2%. You need to average 76.7% on the rest for a B.",
    );
  });
});
