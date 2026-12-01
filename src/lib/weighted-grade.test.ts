import { describe, expect, it } from "vitest";
import { parseGradeSetup, type GradeSetupPayload } from "@/lib/grade-setup";
import { calculateWeightedGrade, type GradeAssignment } from "./weighted-grade";

function makeSetup(
  categories: GradeSetupPayload["categories"],
  assignmentMappings: GradeSetupPayload["assignmentMappings"],
  finalExamWeight = 0,
  unsupportedRules: string[] = [],
): GradeSetupPayload {
  return { categories, assignmentMappings, finalExamWeight, cutoffs: {}, classDetails: {}, unsupportedRules };
}

function makeAssignment(id: string, pointsPossible: number, score: number | null = null): GradeAssignment {
  return { id, pointsPossible, grade: score === null ? null : { score } };
}

describe("calculateWeightedGrade", () => {
  it("calculates one graded category while other assigned categories are ungraded", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
      20,
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 8), makeAssignment("exam", 100)])).toEqual({
      status: "calculated",
      percentage: 80,
    });
  });

  it("combines graded categories using unequal weights", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 20 }, { name: "Exams", weight: 60 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 100, 100), makeAssignment("exam", 100, 50)])).toEqual({
      status: "calculated",
      percentage: 62.5,
    });
  });

  it("includes a zero score when all categories are graded", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 50 }, { name: "Exams", weight: 50 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 0), makeAssignment("exam", 10, 10)])).toEqual({
      status: "calculated",
      percentage: 50,
    });
  });

  it("returns insufficient data when no assignments are graded", () => {
    const setup = makeSetup([{ name: "Homework", weight: 80 }], [{ assignmentId: "homework", category: "Homework" }], 20);

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10)])).toEqual({ status: "insufficient-data" });
  });

  it("excludes an ungraded zero point assignment such as a calendar feed placeholder", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 0), makeAssignment("exam", 10, 6)])).toEqual({
      status: "calculated",
      percentage: 60,
    });
  });

  it("excludes a zero point assignment scored zero", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 0, 0), makeAssignment("exam", 10, 6)])).toEqual({
      status: "calculated",
      percentage: 60,
    });
  });

  it("adds a zero point assignment's positive score as pure bonus", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    // The bonus has no points possible, so Homework contributes nothing and
    // Exams fills the whole weight at 60%.
    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 0, 8), makeAssignment("exam", 10, 6)])).toEqual({
      status: "calculated",
      percentage: 60,
    });
  });

  it("returns insufficient data when the only graded work is bonus on zero point assignments", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 0, 8)])).toEqual({ status: "insufficient-data" });
  });

  it("returns unsupported for a negative score rather than flooring it at zero", () => {
    const setup = makeSetup([{ name: "Homework", weight: 100 }], [{ assignmentId: "homework", category: "Homework" }]);

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 100, -50)])).toEqual({
      status: "unsupported",
      reason: "negative-score",
    });
  });

  it("returns unsupported when category totals overflow to a non-finite result", () => {
    const setup = makeSetup([{ name: "Homework", weight: 100 }], [
      { assignmentId: "a", category: "Homework" },
      { assignmentId: "b", category: "Homework" },
    ]);

    expect(
      calculateWeightedGrade(setup, [
        makeAssignment("a", Number.MAX_VALUE, Number.MAX_VALUE),
        makeAssignment("b", Number.MAX_VALUE, Number.MAX_VALUE),
      ]),
    ).toEqual({ status: "unsupported", reason: "non-finite-result" });
  });

  it("rounds away floating point drift so cutoff comparisons are stable", () => {
    const setup = makeSetup([{ name: "Homework", weight: 100 }], [
      { assignmentId: "a", category: "Homework" },
      { assignmentId: "b", category: "Homework" },
    ]);

    expect(calculateWeightedGrade(setup, [makeAssignment("a", 10, 10), makeAssignment("b", 90, 45)])).toEqual({
      status: "calculated",
      percentage: 55,
    });
  });

  it("ignores a mapping for an assignment that does not exist", () => {
    const setup = makeSetup([{ name: "Homework", weight: 80 }], [{ assignmentId: "missing", category: "Homework" }], 20);

    expect(calculateWeightedGrade(setup, [])).toEqual({ status: "insufficient-data" });
  });

  it("ignores a mapping for a category that does not exist", () => {
    const setup = makeSetup([{ name: "Homework", weight: 80 }], [{ assignmentId: "homework", category: " homework " }], 20);

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 10)])).toEqual({ status: "insufficient-data" });
  });

  it("counts a score above points possible as-is so a class can grade above 100", () => {
    const setup = makeSetup([{ name: "Homework", weight: 80 }], [{ assignmentId: "homework", category: "Homework" }], 20);

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 11)])).toEqual({
      status: "calculated",
      percentage: 110,
    });
  });

  it("lets a 105% category lift the class grade above 100", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 50 }, { name: "Exams", weight: 50 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 20, 21), makeAssignment("exam", 10, 10)])).toEqual({
      status: "calculated",
      percentage: 102.5,
    });
  });

  it("adds bonus points on top of graded work so the category exceeds 100", () => {
    const setup = makeSetup([{ name: "Homework", weight: 100 }], [
      { assignmentId: "hw-1", category: "Homework" },
      { assignmentId: "bonus", category: "Homework" },
    ]);

    expect(calculateWeightedGrade(setup, [makeAssignment("hw-1", 10, 10), makeAssignment("bonus", 0, 5)])).toEqual({
      status: "calculated",
      percentage: 150,
    });
  });

  it("refuses with unsupported-rule for a saved drop rule instead of computing a grade", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 100 }],
      [{ assignmentId: "homework", category: "Homework" }],
      0,
      ["drop the lowest score"],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 10)])).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("refuses with unsupported-rule for a curve rule", () => {
    const setup = makeSetup(
      [{ name: "Exams", weight: 100 }],
      [{ assignmentId: "exam", category: "Exams" }],
      0,
      ["scaled to the class average"],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("exam", 100, 72)])).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("refuses with unsupported-rule for extra credit stated as a rule", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 100 }],
      [{ assignmentId: "homework", category: "Homework" }],
      0,
      ["bonus points may be offered"],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 9)])).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("refuses with unsupported-rule for a late penalty rule", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 100 }],
      [{ assignmentId: "homework", category: "Homework" }],
      0,
      ["10% per day late"],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 10)])).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("refuses with unsupported-rule even for a rule it does not recognise", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 100 }],
      [{ assignmentId: "homework", category: "Homework" }],
      0,
      ["grades are reweighted by mood at the end of term"],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 10)])).toEqual({
      status: "unsupported",
      reason: "unsupported-rule",
    });
  });

  it("computes the same number as before when no unsupported rules are saved", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 40 }, { name: "Exams", weight: 40 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
      20,
      [],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 8), makeAssignment("exam", 100)])).toEqual({
      status: "calculated",
      percentage: 80,
    });
  });

  it("does not include a graded zero-weight category", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 0 }, { name: "Exams", weight: 80 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 0), makeAssignment("exam", 10, 9)])).toEqual({
      status: "calculated",
      percentage: 90,
    });
  });

  it("does not include the final exam weight", () => {
    const setup = makeSetup([{ name: "Homework", weight: 80 }], [{ assignmentId: "homework", category: "Homework" }], 20);

    expect(calculateWeightedGrade(setup, [makeAssignment("homework", 10, 10)])).toEqual({
      status: "calculated",
      percentage: 100,
    });
  });

  it("returns only finite non-negative percentages", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 50 }, { name: "Exams", weight: 50 }],
      [{ assignmentId: "homework", category: "Homework" }, { assignmentId: "exam", category: "Exams" }],
    );
    const results = [
      calculateWeightedGrade(setup, [makeAssignment("homework", 10, 5), makeAssignment("exam", 10, 8)]),
      calculateWeightedGrade(setup, [makeAssignment("homework", 10, -5), makeAssignment("exam", 10, 8)]),
      calculateWeightedGrade(setup, [makeAssignment("homework", 10, 12), makeAssignment("exam", 10, 8)]),
    ];

    for (const result of results) {
      if (result.status === "calculated") {
        expect(Number.isFinite(result.percentage)).toBe(true);
        expect(result.percentage).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("stored setup to engine handoff", () => {
  it("computes a grade from a CourseGradeSetup row shaped the way Prisma returns it", () => {
    const storedRow = {
      categories: [
        { name: "Homework", weight: 30 },
        { name: "Midterm", weight: 30 },
      ],
      assignmentMappings: [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "midterm", category: "Midterm" },
      ],
      finalExamWeight: 40,
      cutoffs: { A: 90, B: 80 },
      classDetails: { room: "GITC 1400", credits: 3 },
      unsupportedRules: [],
    };

    const parsed = parseGradeSetup(storedRow);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }

    const result = calculateWeightedGrade(
      { ...parsed.data, unsupportedRules: parsed.data.unsupportedRules ?? [] },
      [
        { id: "hw-1", pointsPossible: 20, grade: { score: 18 } },
        { id: "hw-2", pointsPossible: 30, grade: { score: 24 } },
        { id: "midterm", pointsPossible: 100, grade: { score: 72 } },
        { id: "final", pointsPossible: 200, grade: null },
      ],
    );

    expect(result).toEqual({ status: "calculated", percentage: 78 });
  });

  it("refuses a stored row that carries unsupported rules from the syllabus reader", () => {
    const storedRow = {
      categories: [{ name: "Homework", weight: 60 }],
      assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
      finalExamWeight: 40,
      cutoffs: {},
      classDetails: {},
      unsupportedRules: ["the lowest quiz score is dropped"],
    };

    const parsed = parseGradeSetup(storedRow);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }

    expect(
      calculateWeightedGrade(
        { ...parsed.data, unsupportedRules: parsed.data.unsupportedRules ?? [] },
        [{ id: "hw-1", pointsPossible: 20, grade: { score: 20 } }],
      ),
    ).toEqual({ status: "unsupported", reason: "unsupported-rule" });
  });

  it("a malformed stored setup is rejected by the parser, never reaching the engine", () => {
    const parsed = parseGradeSetup({
      categories: [{ name: "Homework", weight: 30 }],
      assignmentMappings: [],
      finalExamWeight: 30,
      cutoffs: {},
      classDetails: {},
    });

    expect(parsed.ok).toBe(false);
  });

  it("reads a manually saved grade exactly the way it reads an imported one", () => {
    const setup = makeSetup(
      [{ name: "Homework", weight: 60 }],
      [{ assignmentId: "homework", category: "Homework" }],
      40,
    );
    // isManual marks who wrote the row; the engine reads only the score
    const manuallyTyped = {
      id: "homework",
      pointsPossible: 20,
      grade: { score: 18, isManual: true },
    };

    expect(calculateWeightedGrade(setup, [manuallyTyped])).toEqual({
      status: "calculated",
      percentage: 90,
    });
  });

  it("adds extra credit on top of the 100 instead of scaling it in", () => {
    const setup = makeSetup(
      [
        { name: "Homework", weight: 40 },
        { name: "Exams", weight: 60 },
        { name: "In-class activities", weight: 5, extraCredit: true },
      ],
      [
        { assignmentId: "hw", category: "Homework" },
        { assignmentId: "exam", category: "Exams" },
        { assignmentId: "activity", category: "In-class activities" },
      ],
    );
    // 100% homework, 90% exams = 94, plus full extra credit 5 = 99.
    expect(
      calculateWeightedGrade(setup, [makeAssignment("hw", 10, 10), makeAssignment("exam", 100, 90), makeAssignment("activity", 10, 10)]),
    ).toEqual({ status: "calculated", percentage: 99 });
    // Half the extra credit adds half its weight.
    expect(
      calculateWeightedGrade(setup, [makeAssignment("hw", 10, 10), makeAssignment("exam", 100, 90), makeAssignment("activity", 10, 5)]),
    ).toEqual({ status: "calculated", percentage: 96.5 });
  });

  it("lets a grade pass 100 with extra credit", () => {
    const setup = makeSetup(
      [{ name: "Work", weight: 100 }, { name: "Bonus", weight: 5, extraCredit: true }],
      [{ assignmentId: "w", category: "Work" }, { assignmentId: "b", category: "Bonus" }],
    );
    expect(calculateWeightedGrade(setup, [makeAssignment("w", 10, 10), makeAssignment("b", 1, 1)])).toEqual({
      status: "calculated",
      percentage: 105,
    });
  });

  it("is no grade when only extra credit is graded", () => {
    const setup = makeSetup(
      [{ name: "Work", weight: 100 }, { name: "Bonus", weight: 5, extraCredit: true }],
      [{ assignmentId: "w", category: "Work" }, { assignmentId: "b", category: "Bonus" }],
    );
    expect(calculateWeightedGrade(setup, [makeAssignment("w", 10), makeAssignment("b", 1, 1)])).toEqual({
      status: "insufficient-data",
    });
  });
});

describe("calculateWeightedGrade on the earned basis", () => {
  const setup = {
    categories: [
      { name: "Midterm 1", weight: 28 },
      { name: "Midterm 2", weight: 36 },
      { name: "Final", weight: 36 },
    ],
    assignmentMappings: [
      { assignmentId: "m1", category: "Midterm 1" },
      { assignmentId: "m2", category: "Midterm 2" },
      { assignmentId: "final", category: "Final" },
    ],
    finalExamWeight: 0,
    cutoffs: {},
    classDetails: {},
    unsupportedRules: [],
  };
  const graded = [
    { id: "m1", pointsPossible: 100, grade: { score: 50 } },
    { id: "m2", pointsPossible: 100, grade: { score: 37 } },
    { id: "final", pointsPossible: 100, grade: null },
  ];

  it("counts what isn't graded yet as 0 of its weight", () => {
    expect(calculateWeightedGrade(setup, graded, "earned")).toEqual({ status: "calculated", percentage: 27.32 });
  });

  it("keeps the graded-only average as the default", () => {
    expect(calculateWeightedGrade(setup, graded)).toEqual({ status: "calculated", percentage: 42.6875 });
  });

  it("matches the average once everything is graded", () => {
    const done = [...graded.slice(0, 2), { id: "final", pointsPossible: 100, grade: { score: 80 } }];
    expect(calculateWeightedGrade(setup, done, "earned")).toEqual(calculateWeightedGrade(setup, done));
  });

  it("counts a separate final exam weight as not earned yet", () => {
    const withFinal = { ...setup, categories: setup.categories.slice(0, 2).map((c) => ({ ...c, weight: c.weight === 28 ? 34 : 36 })), finalExamWeight: 30 };
    // 50% of 34 + 37% of 36 = 30.32 out of 100.
    expect(calculateWeightedGrade(withFinal, graded, "earned")).toEqual({ status: "calculated", percentage: 30.32 });
  });

  it("adds extra credit on top of what's earned", () => {
    const withBonus = {
      ...setup,
      categories: [...setup.categories, { name: "Bonus", weight: 5, extraCredit: true as const }],
      assignmentMappings: [...setup.assignmentMappings, { assignmentId: "b", category: "Bonus" }],
    };
    const rows = [...graded, { id: "b", pointsPossible: 10, grade: { score: 10 } }];
    expect(calculateWeightedGrade(withBonus, rows, "earned")).toEqual({ status: "calculated", percentage: 32.32 });
  });
});
