import { describe, expect, it } from "vitest";
import { buildCategoryBreakdown, chooseGradeEngine, gradeProgress, hasUsableCategoryWeights } from "./grade-engine";
import type { GradeSetupPayload } from "./grade-setup";
import { calculateWeightedGrade, type GradeAssignment } from "./weighted-grade";

function setupPayload(overrides: Partial<GradeSetupPayload> = {}): GradeSetupPayload {
  return {
    categories: [{ name: "Homework", weight: 100 }],
    assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
    finalExamWeight: 0,
    cutoffs: { A: 90 },
    classDetails: { section: "002" },
    unsupportedRules: [],
    ...overrides,
  };
}

function assignment(id: string, pointsPossible: number, score: number | null): GradeAssignment {
  return { id, pointsPossible, grade: score === null ? null : { score } };
}

describe("hasUsableCategoryWeights", () => {
  it("is true when at least one category carries a positive weight", () => {
    expect(hasUsableCategoryWeights(setupPayload())).toBe(true);
  });

  it("is false when every weight is zero or unusable", () => {
    expect(
      hasUsableCategoryWeights(setupPayload({ categories: [{ name: "Homework", weight: 0 }] })),
    ).toBe(false);
  });
});

describe("chooseGradeEngine", () => {
  it("chooses weighted for a setup with usable category weights", () => {
    const setup = setupPayload();
    expect(chooseGradeEngine(setup)).toEqual({ engine: "weighted", setup });
  });

  it("chooses points when there is no confirmed setup", () => {
    expect(chooseGradeEngine(null)).toEqual({ engine: "points", setup: null });
  });

  it("chooses points when the confirmed setup has no usable category weights", () => {
    expect(
      chooseGradeEngine(setupPayload({ categories: [{ name: "Homework", weight: 0 }] })),
    ).toEqual({ engine: "points", setup: null });
  });
});

describe("buildCategoryBreakdown", () => {
  it("sums each category's graded work and composes back to the weighted overall", () => {
    const setup = setupPayload({
      categories: [
        { name: "Homework", weight: 40 },
        { name: "Exams", weight: 60 },
      ],
      assignmentMappings: [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "hw-2", category: "Homework" },
        { assignmentId: "exam-1", category: "Exams" },
      ],
    });
    const assignments = [
      assignment("hw-1", 50, 45),
      assignment("hw-2", 50, 36),
      assignment("exam-1", 150, 120),
    ];

    const breakdown = buildCategoryBreakdown(setup, assignments);

    expect(breakdown).toEqual([
      { category: "Homework", weight: 40, percentage: 81, pointsEarned: 81, pointsPossible: 100, gradedCount: 2, ungradedCount: 0 },
      { category: "Exams", weight: 60, percentage: 80, pointsEarned: 120, pointsPossible: 150, gradedCount: 1, ungradedCount: 0 },
    ]);

    // The overall weighted engine percentage must equal the same numbers
    // weighted through the category weights.
    const usable = breakdown.filter((entry) => entry.weight > 0 && entry.pointsPossible > 0);
    const overall =
      usable.reduce((total, entry) => total + (entry.pointsEarned / entry.pointsPossible) * 100 * entry.weight, 0) /
      usable.reduce((total, entry) => total + entry.weight, 0);
    expect(overall).toBe(80.4);
  });

  it("marks a category with nothing graded as null, not zero", () => {
    const setup = setupPayload({
      categories: [
        { name: "Homework", weight: 50 },
        { name: "Labs", weight: 50 },
      ],
      assignmentMappings: [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "lab-1", category: "Labs" },
      ],
    });
    const assignments = [
      assignment("hw-1", 10, 0),
      assignment("lab-1", 10, null),
    ];

    const breakdown = buildCategoryBreakdown(setup, assignments);

    expect(breakdown).toEqual([
      { category: "Homework", weight: 50, percentage: 0, pointsEarned: 0, pointsPossible: 10, gradedCount: 1, ungradedCount: 0 },
      { category: "Labs", weight: 50, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
    ]);
  });

  it("lets a category grade above 100 from a score above points possible", () => {
    const setup = setupPayload();
    const assignments = [assignment("hw-1", 20, 21)];

    const breakdown = buildCategoryBreakdown(setup, assignments);
    expect(breakdown).toEqual([
      { category: "Homework", weight: 100, percentage: 105, pointsEarned: 21, pointsPossible: 20, gradedCount: 1, ungradedCount: 0 },
    ]);

    // The breakdown still composes back into the weighted engine's number.
    const weighted = calculateWeightedGrade(setup, assignments);
    expect(weighted).toEqual({ status: "calculated", percentage: 105 });
    const usable = breakdown.filter((entry) => entry.weight > 0 && entry.pointsPossible > 0);
    const overall =
      usable.reduce((total, entry) => total + (entry.pointsEarned / entry.pointsPossible) * 100 * entry.weight, 0) /
      usable.reduce((total, entry) => total + entry.weight, 0);
    expect(overall).toBe(105);
  });

  it("shows bonus points in pointsEarned while a category with no possible points stays null", () => {
    const setup = setupPayload({
      categories: [
        { name: "Homework", weight: 50 },
        { name: "Labs", weight: 50 },
      ],
      assignmentMappings: [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "bonus", category: "Labs" },
      ],
    });
    const assignments = [
      assignment("hw-1", 10, 6),
      assignment("bonus", 0, 5),
    ];

    const breakdown = buildCategoryBreakdown(setup, assignments);
    expect(breakdown).toEqual([
      { category: "Homework", weight: 50, percentage: 60, pointsEarned: 6, pointsPossible: 10, gradedCount: 1, ungradedCount: 0 },
      { category: "Labs", weight: 50, percentage: null, pointsEarned: 5, pointsPossible: 0, gradedCount: 1, ungradedCount: 0 },
    ]);

    // The weighted engine fills the whole weight with Homework, matching the
    // composition over the categories that carry points.
    const weighted = calculateWeightedGrade(setup, assignments);
    expect(weighted).toEqual({ status: "calculated", percentage: 60 });
  });
});

describe("gradeProgress", () => {
  const setup = {
    categories: [
      { name: "Midterm 1", weight: 28 },
      { name: "Midterm 2", weight: 36 },
      { name: "Final", weight: 36 },
      { name: "Bonus", weight: 5, extraCredit: true as const },
    ],
    assignmentMappings: [
      { assignmentId: "m1", category: "Midterm 1" },
      { assignmentId: "m2", category: "Midterm 2" },
      { assignmentId: "final", category: "Final" },
      { assignmentId: "b", category: "Bonus" },
    ],
    finalExamWeight: 0,
    cutoffs: {},
    classDetails: {},
    unsupportedRules: [],
  };
  const rows = [
    { id: "m1", pointsPossible: 100, grade: { score: 50 } },
    { id: "m2", pointsPossible: 100, grade: { score: 37 } },
    { id: "final", pointsPossible: 100, grade: null },
    { id: "b", pointsPossible: 10, grade: null },
  ];

  it("reports earned, graded share, average and the best still possible", () => {
    expect(gradeProgress(setup, rows)).toEqual({ earned: 27.32, graded: 64, average: 42.6875, best: 63.32 });
  });

  it("leaves ungraded extra credit out of the graded share and the best case", () => {
    const withBonus = [...rows.slice(0, 3), { id: "b", pointsPossible: 10, grade: { score: 10 } }];
    expect(gradeProgress(setup, withBonus)).toEqual({ earned: 32.32, graded: 64, average: 47.6875, best: 68.32 });
  });

  describe("a partly graded category", () => {
    // Homework 30% with 2 of 3 graded, Exam 70% graded.
    const partial = {
      categories: [
        { name: "Homework", weight: 30 },
        { name: "Exam", weight: 70 },
      ],
      assignmentMappings: [
        { assignmentId: "hw1", category: "Homework" },
        { assignmentId: "hw2", category: "Homework" },
        { assignmentId: "hw3", category: "Homework" },
        { assignmentId: "exam", category: "Exam" },
      ],
      finalExamWeight: 0,
      cutoffs: {},
      classDetails: {},
      unsupportedRules: [],
    };
    const scores = [
      { id: "hw1", pointsPossible: 10, grade: { score: 8 } },
      { id: "hw2", pointsPossible: 10, grade: { score: 10 } },
      { id: "hw3", pointsPossible: 10, grade: null },
      { id: "exam", pointsPossible: 100, grade: { score: 70 } },
    ];

    it("counts only the graded part of its weight, the ungraded homework as 0, and it in the best case", () => {
      // graded: 30 x 20/30 + 70 = 90, not 100.
      // earned: 30 x 18/30 + 70 x 0.7 = 18 + 49 = 67.
      // best: 67 + 30 x 10/30 = 77. average: (90% x 30 + 70% x 70) / 100 = 76.
      expect(gradeProgress(partial, scores)).toEqual({ earned: 67, graded: 90, average: 76, best: 77 });
    });

    it("reaches 100% graded, with earned, average and best equal, once the last one is graded", () => {
      const done = scores.map((row) => (row.id === "hw3" ? { ...row, grade: { score: 6 } } : row));
      // Homework 24 of 30 = 80%: 30 x 0.8 + 49 = 73.
      expect(gradeProgress(partial, done)).toEqual({ earned: 73, graded: 100, average: 73, best: 73 });
    });
  });

  it("is null when nothing regular is graded", () => {
    expect(gradeProgress(setup, rows.map((row) => ({ ...row, grade: null })))).toBeNull();
  });
});
