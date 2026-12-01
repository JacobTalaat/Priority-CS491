import { isExtraCredit, type GradeSetupPayload } from "@/lib/grade-setup";
import { calculatePointsGrade } from "@/lib/points-grade";
import {
  calculateWeightedGrade,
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
): { choice: GradeEngineChoice; grade: WeightedGradeResult } {
  const choice = chooseGradeEngine(setup);
  if (setup && setup.unsupportedRules.length > 0) {
    return { choice, grade: { status: "unsupported", reason: "unsupported-rule" } };
  }
  const grade =
    choice.engine === "weighted"
      ? calculateWeightedGrade(choice.setup, assignments)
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

// How far through a weighted course the student is, to read the average in
// context. Each category is measured by points, so a category with 2 of 3
// homeworks graded counts as two thirds graded, not all or nothing:
// - earned: points earned out of the whole course, with every assignment not
//   graded yet (and any category with nothing posted) counting as 0.
// - graded: the share of the course's weight whose points are graded, 0-100.
// - average: the graded average, the same as the class grade.
// - best: earned plus full marks on everything not graded yet.
// Only assignments already posted in Canvas are known; work not posted yet
// can't be counted. Extra credit adds its earned bonus to earned and best, and
// is left out of graded. Null when the average can't be calculated.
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
  const average = calculateWeightedGrade(setup, assignments);
  if (average.status !== "calculated") {
    return null;
  }
  const usable = (weight: number) => Number.isFinite(weight) && weight > 0;
  const assignmentsById = new Map(assignments.map((assignment) => [assignment.id, assignment]));

  let courseWeight = usable(setup.finalExamWeight) ? setup.finalExamWeight : 0;
  // A final exam weight held outside the categories is still to come.
  let remaining = courseWeight;
  let earned = 0;
  let graded = 0;
  let bonus = 0;

  for (const category of setup.categories) {
    if (!usable(category.weight)) {
      continue;
    }
    let earnedPoints = 0;
    let gradedPossible = 0;
    let ungradedPossible = 0;
    for (const mapping of setup.assignmentMappings) {
      if (mapping.category !== category.name) {
        continue;
      }
      const assignment = assignmentsById.get(mapping.assignmentId);
      if (!assignment) {
        continue;
      }
      const possible =
        Number.isFinite(assignment.pointsPossible) && assignment.pointsPossible > 0 ? assignment.pointsPossible : 0;
      const score = assignment.grade?.score;
      if (typeof score !== "number" || !Number.isFinite(score)) {
        ungradedPossible += possible;
        continue;
      }
      // The same Canvas rules as the grade: a score above points possible
      // counts as-is, and a score on a 0-point assignment is pure bonus.
      earnedPoints += Math.max(score, 0);
      gradedPossible += possible;
    }

    if (isExtraCredit(category)) {
      // Optional and on top of the 100: what's earned counts, the rest isn't owed.
      if (gradedPossible > 0) {
        bonus += (earnedPoints / gradedPossible) * category.weight;
      }
      continue;
    }

    courseWeight += category.weight;
    const totalPossible = gradedPossible + ungradedPossible;
    if (totalPossible <= 0) {
      // Nothing with points posted yet: all of this weight is still to come.
      remaining += category.weight;
      continue;
    }
    earned += (earnedPoints / totalPossible) * category.weight;
    graded += (gradedPossible / totalPossible) * category.weight;
    remaining += (ungradedPossible / totalPossible) * category.weight;
  }

  if (courseWeight <= 0) {
    return null;
  }
  const scale = 100 / courseWeight;
  const earnedPercentage = earned * scale + bonus;
  return {
    earned: roundPercentage(earnedPercentage),
    graded: roundPercentage(Math.min(100, graded * scale)),
    average: average.percentage,
    best: roundPercentage(earnedPercentage + remaining * scale),
  };
}
