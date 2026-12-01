import { describe, expect, it } from "vitest";
import { calculateCourseGrade } from "@/lib/grade-engine";
import type { CourseGradeAssignment } from "@/lib/course-grade-context";
import type { GradeSetupPayload } from "@/lib/grade-setup";
import { computeWhatIfGrade, describeWhatIfRefusal, type WhatIfInput } from "./grade-what-if";

function makeSetup(
  categories: GradeSetupPayload["categories"],
  assignmentMappings: GradeSetupPayload["assignmentMappings"],
  overrides: Partial<GradeSetupPayload> = {},
): GradeSetupPayload {
  return {
    categories,
    assignmentMappings,
    finalExamWeight: 0,
    cutoffs: { A: 90, B: 80, C: 70 },
    classDetails: {},
    unsupportedRules: [],
    ...overrides,
  };
}

function makeAssignment(id: string, pointsPossible: number, score: number | null = null, excused = false): CourseGradeAssignment {
  return { id, title: id, pointsPossible, grade: { score, excused } };
}

function compute(
  setup: GradeSetupPayload | null,
  assignments: CourseGradeAssignment[],
  assignmentId: string,
  score: number,
): ReturnType<typeof computeWhatIfGrade> {
  const target = assignments.find((assignment) => assignment.id === assignmentId);
  if (!target) {
    throw new Error(`assignment ${assignmentId} is not in the course`);
  }
  return computeWhatIfGrade({
    setup,
    assignments,
    target,
    score,
    cutoffs: setup?.cutoffs ?? {},
  } satisfies WhatIfInput);
}

// Homework carries 40 at 50 points per assignment, Exams 60 at 150.
const setup = makeSetup(
  [
    { name: "Homework", weight: 40 },
    { name: "Exams", weight: 60 },
  ],
  [
    { assignmentId: "hw-1", category: "Homework" },
    { assignmentId: "hw-2", category: "Homework" },
    { assignmentId: "exam-1", category: "Exams" },
  ],
);

const weightedAssignments = [
  makeAssignment("hw-1", 50, 45),
  makeAssignment("hw-2", 50, null),
  makeAssignment("exam-1", 150, 120),
];

const weightedAssignmentsWithPending = [
  ...weightedAssignments,
  makeAssignment("exam-2", 100, null),
];

describe("computeWhatIfGrade", () => {
  it("substitutes the hypothetical score and grades through the real engine", () => {
    // With hw-2 at 50: Homework 95/100 = 95%, Exams 80% → (95*40 + 80*60)/100 = 86.
    const result = compute(setup, weightedAssignments, "hw-2", 50);
    expect(result).toMatchObject({ status: "calculated", percentage: 86, letter: "B", letterTier: "good" });
  });

  it("never disagrees with the real grade for the same scores", () => {
    const result = compute(setup, weightedAssignments, "hw-2", 36);
    // The grade route's own baseline: hw-2 graded 36 gives 80.4 with a B.
    const real = calculateCourseGrade(setup, [
      makeAssignment("hw-1", 50, 45),
      makeAssignment("hw-2", 50, 36),
      makeAssignment("exam-1", 150, 120),
    ]);
    expect(real.grade).toEqual({ status: "calculated", percentage: 80.4 });
    expect(result).toMatchObject({ status: "calculated", percentage: 80.4, letter: "B" });
  });

  it("answers even when the current grade is not calculated yet", () => {
    const result = compute(setup, [makeAssignment("hw-2", 50, null)], "hw-2", 45);
    expect(result).toEqual({
      status: "calculated",
      percentage: 90,
      letter: "A",
      letterTier: "top",
      otherWorkPending: false,
    });
  });

  it("grades through the points engine when no setup is confirmed", () => {
    const assignments = [
      makeAssignment("hw-1", 10, 9),
      makeAssignment("proj-1", 30, null),
    ];
    const result = compute(null, assignments, "proj-1", 21);
    expect(result).toEqual({
      status: "calculated",
      percentage: 75,
      letter: null,
      letterTier: null,
      otherWorkPending: false,
    });
  });

  it("reports when other counted work is still ungraded", () => {
    const setupWithExam2 = makeSetup(setup.categories, [
      ...setup.assignmentMappings,
      { assignmentId: "exam-2", category: "Exams" },
    ]);
    const result = compute(setupWithExam2, weightedAssignmentsWithPending, "hw-2", 40);
    expect(result).toMatchObject({ status: "calculated", otherWorkPending: true });
  });

  it("leaves excused assignments out of the pending other work", () => {
    const setupWithExam2 = makeSetup(setup.categories, [
      ...setup.assignmentMappings,
      { assignmentId: "exam-2", category: "Exams" },
    ]);
    const excusedPending = [
      ...weightedAssignments,
      makeAssignment("exam-2", 100, null, true),
    ];
    const result = compute(setupWithExam2, excusedPending, "hw-2", 40);
    expect(result).toMatchObject({ status: "calculated", otherWorkPending: false });
  });

  it("refuses an assignment that is already graded, never overriding the real score", () => {
    expect(compute(setup, weightedAssignments, "hw-1", 50)).toEqual({
      status: "refused",
      reason: "already-graded",
    });
  });

  it("refuses an excused assignment", () => {
    const assignments = [
      makeAssignment("hw-1", 50, 45),
      makeAssignment("hw-2", 50, null, true),
      makeAssignment("exam-1", 150, 120),
    ];
    expect(compute(setup, assignments, "hw-2", 40)).toEqual({ status: "refused", reason: "excused" });
  });

  it("refuses an assignment the weighted engine would ignore", () => {
    const unmapped = makeSetup(
      setup.categories,
      [{ assignmentId: "hw-1", category: "Homework" }],
    );
    const assignments = [
      makeAssignment("hw-1", 50, 45),
      makeAssignment("extra-1", 20, null),
    ];
    expect(compute(unmapped, assignments, "extra-1", 15)).toEqual({
      status: "refused",
      reason: "not-counted",
    });
  });

  it("refuses an assignment mapped to a category that carries no weight", () => {
    const zeroWeight = makeSetup(
      [
        { name: "Homework", weight: 100 },
        { name: "Quizzes", weight: 0 },
      ],
      [
        { assignmentId: "hw-1", category: "Homework" },
        { assignmentId: "quiz-1", category: "Quizzes" },
      ],
    );
    const assignments = [
      makeAssignment("hw-1", 50, 45),
      makeAssignment("quiz-1", 20, null),
    ];
    expect(compute(zeroWeight, assignments, "quiz-1", 15)).toEqual({
      status: "refused",
      reason: "not-counted",
    });
  });

  it("refuses an assignment with no gradable points", () => {
    const assignments = [
      makeAssignment("hw-1", 50, 45),
      makeAssignment("note-1", 0, null),
    ];
    expect(compute(setup, assignments, "note-1", 5)).toEqual({ status: "refused", reason: "not-gradable" });
    expect(compute(setup, assignments, "note-1", 0)).toEqual({ status: "refused", reason: "not-gradable" });
  });

  it("refuses a what-if when the setup carries an unsupported rule, weighted or points", () => {
    const ruled = makeSetup(setup.categories, setup.assignmentMappings, {
      unsupportedRules: ["The lowest quiz score is dropped."],
    });
    expect(compute(ruled, weightedAssignments, "hw-2", 40)).toEqual({
      status: "refused",
      reason: "unsupported-rule",
    });

    const pointsRuled = makeSetup([{ name: "Quizzes", weight: 0 }], [
      { assignmentId: "hw-1", category: "Quizzes" },
    ], { unsupportedRules: ["Lowest quiz dropped"] });
    const assignments = [makeAssignment("hw-1", 10, 9), makeAssignment("hw-2", 30, null)];
    expect(compute(pointsRuled, assignments, "hw-2", 20)).toEqual({
      status: "refused",
      reason: "unsupported-rule",
    });
  });

  it("refuses when a stored negative grade makes even the hypothetical grade unsupportable", () => {
    const assignments = [
      makeAssignment("hw-1", 50, -3),
      makeAssignment("hw-2", 50, null),
      makeAssignment("exam-1", 150, 120),
    ];
    expect(compute(setup, assignments, "hw-2", 40)).toEqual({
      status: "refused",
      reason: "negative-score",
    });
  });

  it("words each refusal with one shared sentence", () => {
    expect(describeWhatIfRefusal("already-graded")).toContain("already graded");
    expect(describeWhatIfRefusal("excused")).toContain("excused");
    expect(describeWhatIfRefusal("not-counted")).toContain("isn't counted toward your grade");
    expect(describeWhatIfRefusal("not-gradable")).toContain("no points to grade against");
    expect(describeWhatIfRefusal("unsupported-rule")).toContain("grading rule");
  });
});
