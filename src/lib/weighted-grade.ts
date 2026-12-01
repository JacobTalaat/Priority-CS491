import { isExtraCredit, type GradeSetupPayload } from "@/lib/grade-setup";

export type GradeAssignment = { id: string; pointsPossible: number; grade: { score: number | null } | null };

export type UnsupportedReason = "unsupported-rule" | "negative-score" | "non-finite-result";

export type WeightedGradeResult =
  | { status: "calculated"; percentage: number }
  | { status: "insufficient-data" }
  | { status: "unsupported"; reason: UnsupportedReason };

const PERCENTAGE_DECIMAL_PLACES = 10;

export function roundPercentage(value: number): number {
  const factor = 10 ** PERCENTAGE_DECIMAL_PLACES;
  return Math.round(value * factor) / factor;
}

// "earned": what the student has earned out of the whole course, with work not
// graded yet counting as 0 of its weight. This is the grade the student sees.
// "graded": the average over only what's been graded, the pace they're on.
// Projections (the final-exam solver, letter-cutoff flags) use this one, since
// an ungraded midterm shouldn't make an A look out of reach.
export type GradeBasis = "earned" | "graded";

export function calculateWeightedGrade(
  setup: GradeSetupPayload,
  assignments: readonly GradeAssignment[],
  basis: GradeBasis = "graded",
): WeightedGradeResult {
  // Rules like drops or late penalties live in the syllabus, not the scores, so refuse
  // before computing anything rather than producing a confident wrong number.
  if (setup.unsupportedRules.length > 0) {
    return { status: "unsupported", reason: "unsupported-rule" };
  }

  const assignmentsById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  const categoriesByName = new Map(setup.categories.map((category) => [category.name, category]));
  const totalsByCategory = new Map<string, { earned: number; possible: number }>();

  for (const mapping of setup.assignmentMappings) {
    const assignment = assignmentsById.get(mapping.assignmentId);
    if (!assignment || !categoriesByName.has(mapping.category)) {
      continue;
    }
    const score = assignment.grade?.score;
    if (typeof score !== "number" || !Number.isFinite(score)) {
      continue;
    }
    if (score < 0) {
      return { status: "unsupported", reason: "negative-score" };
    }
    // Canvas rules: a score above points possible counts as-is, so extra
    // credit can lift a category above 100; a positive score on a 0-point
    // assignment is pure bonus that adds to earned only.
    if (!Number.isFinite(assignment.pointsPossible) || assignment.pointsPossible <= 0) {
      if (score > 0) {
        const totals = totalsByCategory.get(mapping.category) ?? { earned: 0, possible: 0 };
        totals.earned += score;
        totalsByCategory.set(mapping.category, totals);
      }
      continue;
    }

    const totals = totalsByCategory.get(mapping.category) ?? { earned: 0, possible: 0 };
    totals.earned += score;
    totals.possible += assignment.pointsPossible;
    totalsByCategory.set(mapping.category, totals);
  }

  let weightedPercentage = 0;
  let totalWeight = 0;
  let bonus = 0;

  for (const [name, totals] of totalsByCategory) {
    const category = categoriesByName.get(name);
    if (!category || totals.possible <= 0 || category.weight <= 0) {
      continue;
    }
    const categoryPercentage = (totals.earned / totals.possible) * 100;
    if (isExtraCredit(category)) {
      // Added on top, not scaled with the graded categories: full marks in a
      // 5% extra credit category add 5 points to the grade, half marks 2.5.
      bonus += (categoryPercentage / 100) * category.weight;
      continue;
    }
    weightedPercentage += categoryPercentage * category.weight;
    totalWeight += category.weight;
  }

  // Extra credit alone is no grade: there is nothing for it to sit on top of.
  if (totalWeight === 0) {
    return { status: "insufficient-data" };
  }

  // On the "earned" basis a category with nothing graded yet (a final still to
  // come) counts as 0 of its weight until it is. So 50% on a 28% midterm and
  // 37% on a 36% midterm is 27.32%; the "graded" average is 27.32 / 64 = 42.7%.
  const courseWeight =
    setup.categories.reduce(
      (sum, category) =>
        !isExtraCredit(category) && Number.isFinite(category.weight) && category.weight > 0
          ? sum + category.weight
          : sum,
      0,
    ) + (Number.isFinite(setup.finalExamWeight) && setup.finalExamWeight > 0 ? setup.finalExamWeight : 0);
  const denominator = basis === "earned" ? Math.max(courseWeight, totalWeight) : totalWeight;
  const percentage = weightedPercentage / denominator + bonus;
  if (!Number.isFinite(percentage)) {
    return { status: "unsupported", reason: "non-finite-result" };
  }
  return { status: "calculated", percentage: roundPercentage(percentage) };
}
