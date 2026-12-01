import { isExtraCredit, type GradeSetupPayload } from "@/lib/grade-setup";
import { calculatePointsGrade } from "@/lib/points-grade";
import {
  calculateWeightedGrade,
  type GradeBasis,
  roundPercentage,
  type GradeAssignment,
  type WeightedGradeResult,
} from "@/lib/weighted-grade";

export type GradeEngineChoice =
  | { engine: "weighted"; setup: GradeSetupPayload }
  | { engine: "points"; setup: null };

export type CategoryBreakdown = {
  category: string;
  weight: number;
  percentage: number | null;
  pointsEarned: number;
  pointsPossible: number;
  gradedCount: number;
  ungradedCount: number;
  // A bonus on top of the 100; only present when true.
  extraCredit?: true;
};

// A weighted grade needs at least one category with a real weight; a setup
// whose weights are all zero or unusable can only fall back to points.
export function hasUsableCategoryWeights(setup: GradeSetupPayload): boolean {
  return setup.categories.some(
    (category) => !isExtraCredit(category) && Number.isFinite(category.weight) && category.weight > 0,
  );
}

// No confirmed setup, or one whose categories carry no usable weight, means
// the weighted math is impossible, so the points engine is the only one left.
export function chooseGradeEngine(setup: GradeSetupPayload | null): GradeEngineChoice {
  if (setup && hasUsableCategoryWeights(setup)) {
    return { engine: "weighted", setup };
  }
  return { engine: "points", setup: null };
}

// The one place a course's grade is computed. A rule the syllabus states but no
// engine can apply (drop lowest, curve, late penalty) is in the saved setup,
// not in the scores, so it is checked here, before choosing an engine: the
// points engine never sees the setup, and a points-based course with a dropped
// quiz must not get a confident number any more than a weighted one.
export function calculateCourseGrade(
  setup: GradeSetupPayload | null,
  assignments: readonly GradeAssignment[],
  basis: GradeBasis = "graded",
): { choice: GradeEngineChoice; grade: WeightedGradeResult } {
  const choice = chooseGradeEngine(setup);
  if (setup && setup.unsupportedRules.length > 0) {
    return { choice, grade: { status: "unsupported", reason: "unsupported-rule" } };
  }
  const grade =
    choice.engine === "weighted"
      ? calculateWeightedGrade(choice.setup, assignments, basis)
      : calculatePointsGrade(assignments);
  return { choice, grade };
}

// The accumulation mirrors calculateWeightedGrade guard for guard so that the
// per-category figures compose back into the overall percentage it returns.
// percentage is null when a category has nothing graded yet; 0 means graded
// and exactly zero points, which are different facts to a student.
export function buildCategoryBreakdown(
  setup: GradeSetupPayload,
  assignments: readonly GradeAssignment[],
): CategoryBreakdown[] {
  const assignmentsById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  return setup.categories.map((category) => {
    let pointsEarned = 0;
    let pointsPossible = 0;
    let gradedCount = 0;
    let ungradedCount = 0;

    for (const mapping of setup.assignmentMappings) {
      if (mapping.category !== category.name) {
        continue;
      }
      const assignment = assignmentsById.get(mapping.assignmentId);
      if (!assignment) {
        continue;
      }
      const score = assignment.grade?.score;
      if (typeof score !== "number" || !Number.isFinite(score)) {
        ungradedCount += 1;
        continue;
      }
      if (score < 0) {
        continue;
      }
      // Canvas rules, matching calculateWeightedGrade: a score above points
      // possible counts as-is; a positive score on a 0-point assignment is
      // pure bonus, so it lands in pointsEarned while the percentage stays
      // null when no graded work carries points.
      if (!Number.isFinite(assignment.pointsPossible) || assignment.pointsPossible <= 0) {
        if (score > 0) {
          gradedCount += 1;
          pointsEarned += score;
        }
        continue;
      }
      gradedCount += 1;
      pointsEarned += score;
      pointsPossible += assignment.pointsPossible;
    }

    return {
      category: category.name,
      weight: category.weight,
      percentage: pointsPossible > 0 ? roundPercentage((pointsEarned / pointsPossible) * 100) : null,
      pointsEarned,
      pointsPossible,
      gradedCount,
      ungradedCount,
      ...(isExtraCredit(category) ? { extraCredit: true as const } : {}),
    };
  });
}

// How far through a weighted course the student is, for reading the earned
// grade in context: earned (out of 100, ungraded work at 0), the share of the
// course graded so far, the average on that graded work, and the best grade
// still possible if everything left is full marks. Extra credit not yet earned
// is left out of the best case, since it's optional. Null when either grade
// can't be calculated.
export type GradeProgress = {
  earned: number;
  graded: number;
  average: number;
  best: number;
};

export function gradeProgress(
  setup: GradeSetupPayload,
  assignments: readonly GradeAssignment[],
): GradeProgress | null {
  const earned = calculateWeightedGrade(setup, assignments, "earned");
  const average = calculateWeightedGrade(setup, assignments, "graded");
  if (earned.status !== "calculated" || average.status !== "calculated") {
    return null;
  }
  const usable = (weight: number) => Number.isFinite(weight) && weight > 0;
  const courseWeight =
    setup.categories.reduce(
      (sum, category) => (!isExtraCredit(category) && usable(category.weight) ? sum + category.weight : sum),
      0,
    ) + (usable(setup.finalExamWeight) ? setup.finalExamWeight : 0);
  const gradedWeight = buildCategoryBreakdown(setup, assignments).reduce(
    (sum, row) => (row.extraCredit !== true && row.percentage !== null && usable(row.weight) ? sum + row.weight : sum),
    0,
  );
  if (courseWeight <= 0) {
    return null;
  }
  const graded = Math.min(100, (gradedWeight / courseWeight) * 100);
  return {
    earned: earned.percentage,
    graded: roundPercentage(graded),
    average: average.percentage,
    best: roundPercentage(earned.percentage + (100 - graded)),
  };
}
