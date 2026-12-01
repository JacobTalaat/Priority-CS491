import { calculateCourseGrade, type GradeEngineChoice } from "@/lib/grade-engine";
import { isExtraCredit, type GradeSetupPayload } from "@/lib/grade-setup";
import { countsTowardGrade, letterCutoff } from "@/lib/final-exam-solver";
import { cutoffReached } from "@/lib/letter-grade";
import type { CourseGradeAssignment } from "@/lib/course-grade-context";
import type { GradeAssignment, WeightedGradeResult } from "@/lib/weighted-grade";

export type RemainingWorkLetterResult =
  | { letter: string; status: "needed"; percent: number }
  | { letter: string; status: "secured" }
  | { letter: string; status: "out-of-reach"; best: number }
  | { letter: string; status: "unknown" };

export type RemainingWorkUnsupportedReason = "unsupported-rule" | "unassigned-weight";

export type RemainingWorkResult =
  | {
      status: "solved";
      results: RemainingWorkLetterResult[];
      // How many real ungraded assignments the average applies to; when exactly
      // one is left, singleTitle names it so a count is never shown for one.
      count: number;
      singleTitle: string | null;
      // Regular weighted categories whose weight no counted assignment
      // carries yet, in setup order. Nothing is counted there — work can be
      // posted but mapped nowhere — so the average is counted there too, on a
      // stand-in the engines never see otherwise.
      missingCategories: string[];
    }
  | { status: "no-remaining" }
  | { status: "no-cutoffs" }
  | { status: "unsupported"; reason: RemainingWorkUnsupportedReason }
  | { status: "no-answer" };

export type RemainingWorkInput = {
  choice: GradeEngineChoice;
  assignments: readonly CourseGradeAssignment[];
  cutoffs: Record<string, number>;
  // The saved setup's weight held outside the categories after normalizing.
  // No engine reads it, so it belongs to no assignment and no average can
  // account for it.
  finalExamWeight: number;
  // The saved setup's rules no engine can apply. The engine choice for a
  // points course carries no setup at all, so these ride along explicitly.
  unsupportedRules: string[];
};

// Bisection stops once lo and hi are this close, a thousandth of a percentage
// point, so the shown tenth never hides a real gap.
const PERCENT_PRECISION = 0.00001;

// The sample the monotonicity check walks: five points from 0 to 1.
const MONOTONIC_SAMPLE = [0, 0.25, 0.5, 0.75, 1];

// Floating-point sums drift, so "did not decrease" allows a hair of noise.
const MONOTONIC_TOLERANCE = 1e-9;

// Answers "what average do I need on the work I have left to finish with a
// letter?" by asking the real grade engine hypothetical questions instead of
// re-deriving its math, the way final-exam-solver.ts does, so the two can
// never disagree: an average fed back into the engine reaches the cutoff,
// under the same comparison the letter scale uses.
//
// The remaining work is every assignment with no finite score, not excused,
// with gradable points, counted by countsTowardGrade, and not extra credit —
// extra credit is optional and sits on top of the grade, so it is left
// ungraded and out of the question entirely. One fraction p of every
// remaining assignment's points possible stands for "the same average on
// everything left", and the solver bisects p per letter cutoff.
//
// A weighted category whose weight no counted assignment carries yet is
// answered with a synthetic 100-point assignment scored at the same average
// (see remainingWorkCourse), because the engines would otherwise silently
// renormalize that weight away and every answer would be invented.
//
// Assumption: only assignments already posted in Canvas are known, and work
// not posted yet inside a category that has posted work can't be counted, so
// the answer can move when Canvas gains assignments the setup has not seen.
export function solveRemainingWork({
  choice,
  assignments,
  cutoffs,
  finalExamWeight,
  unsupportedRules,
}: RemainingWorkInput): RemainingWorkResult {
  // A rule the syllabus states but no engine can apply makes every grade the
  // engines could report provisional, in a points course exactly as much as a
  // weighted one: the points engine never sees the setup, so the refusal has
  // to happen here, before any confident average is invented.
  if (unsupportedRules.length > 0 || (choice.engine === "weighted" && choice.setup.unsupportedRules.length > 0)) {
    return { status: "unsupported", reason: "unsupported-rule" };
  }
  // After normalizing, a weight still held outside the categories belongs to
  // no assignment: the engine never sees it, so the remaining work would be
  // graded against a course that is missing part of its weight, and every
  // average would be invented.
  if (finalExamWeight > 0) {
    return { status: "unsupported", reason: "unassigned-weight" };
  }

  const course = buildRemainingWorkCourse(choice, assignments);
  if (course.remaining.length === 0 && course.missingCategories.length === 0) {
    return { status: "no-remaining" };
  }

  const targets = (["A", "B", "C", "D"] as const)
    .map((family) => letterCutoff(cutoffs, family))
    .filter((target): target is { letter: string; cutoff: number } => target !== null);
  if (targets.length === 0) {
    return { status: "no-cutoffs" };
  }

  const gradeAt = (fraction: number): WeightedGradeResult =>
    calculateCourseGrade(course.setup, course.at(fraction)).grade;

  // The engine is asked at both ends first, and any refusal is a refusal for
  // the whole question: a stored grade below zero, a result that is not a
  // usable number, or nothing graded enough all mean there is no number to
  // stand behind, so none is invented.
  const atZero = gradeAt(0);
  const atOne = gradeAt(1);
  if (atZero.status !== "calculated" || atOne.status !== "calculated") {
    return { status: "no-answer" };
  }

  // Bisection needs the grade only to rise as the average does. That has held
  // in every engine so far, but it is checked, not assumed: a sample walk from
  // 0 to 1 that ever dips makes the middle of the range untrustworthy, so the
  // letters that would need bisection come back unknown rather than invented.
  let monotonic = true;
  let previous: number | null = null;
  for (const fraction of MONOTONIC_SAMPLE) {
    const grade = gradeAt(fraction);
    const percentage = grade.status === "calculated" ? grade.percentage : null;
    if (percentage === null || (previous !== null && percentage < previous - MONOTONIC_TOLERANCE)) {
      monotonic = false;
      break;
    }
    previous = percentage;
  }

  const reaches = (fraction: number, cutoff: number): boolean => {
    const grade = gradeAt(fraction);
    return grade.status === "calculated" && cutoffReached(grade.percentage, cutoff);
  };

  const results: RemainingWorkLetterResult[] = [];
  for (const { letter, cutoff } of targets) {
    // Scoring 0 on everything left keeps the letter: nothing that remains can
    // take it away, and extra credit could only add to it.
    if (cutoffReached(atZero.percentage, cutoff)) {
      results.push({ letter, status: "secured" });
      continue;
    }
    // A perfect average on everything left still misses the cutoff, and the
    // best it brings the grade to is the whole answer.
    if (!cutoffReached(atOne.percentage, cutoff)) {
      results.push({ letter, status: "out-of-reach", best: atOne.percentage });
      continue;
    }
    if (!monotonic) {
      results.push({ letter, status: "unknown" });
      continue;
    }

    let lo = 0;
    let hi = 1;
    while (hi - lo > PERCENT_PRECISION) {
      const mid = (lo + hi) / 2;
      if (reaches(mid, cutoff)) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    // Both figures round up so the student never under-shoots: aiming at
    // exactly the reported average still reaches the cutoff, by the same
    // comparison the letter scale uses. Rounding up can overshoot an exact
    // threshold by a tenth, so step back while the lower figure still
    // reaches; and no answer may exceed a perfect average.
    let tenths = Math.min(Math.ceil(hi * 1000), 1000);
    while (tenths > 0 && reaches((tenths - 1) / 1000, cutoff)) {
      tenths -= 1;
    }
    results.push({ letter, status: "needed", percent: tenths / 10 });
  }

  const only = course.remaining.length === 1 ? course.remaining[0] : null;
  const singleTitle = only && typeof only.title === "string" && only.title.length > 0 ? only.title : null;
  return {
    status: "solved",
    results,
    count: course.remaining.length,
    singleTitle,
    missingCategories: course.missingCategories,
  };
}

// A synthetic assignment's id: never a real assignment's, and named after its
// category so a reader of the in-memory course can tell where it came from.
function syntheticId(categoryName: string): string {
  return `remaining-work-synthetic:${categoryName}`;
}

// The course the solver actually grades, in memory only: the real remaining
// assignments, the regular weighted categories whose weight no counted
// assignment carries yet (each answered with one synthetic 100-point
// assignment scored at the same average, mapped into its category in a copied
// setup), and the hypothetical builder. Exported so tests can feed a reported
// average back through the very same engine call the solver makes. Nothing is
// saved and the real grade, finalExam, shares, and what-if never see it.
export type RemainingWorkCourse = {
  setup: GradeSetupPayload | null;
  // The real assignments that still count as remaining work.
  remaining: CourseGradeAssignment[];
  // The names, in setup order, of the categories the synthetics stand in for.
  missingCategories: string[];
  // The in-memory course at one average: every remaining assignment and
  // synthetic category scored at that share of its points, everything else
  // untouched.
  at: (fraction: number) => GradeAssignment[];
};

export function buildRemainingWorkCourse(
  choice: GradeEngineChoice,
  assignments: readonly CourseGradeAssignment[],
): RemainingWorkCourse {
  const setup = choice.engine === "weighted" ? choice.setup : null;
  const remaining = assignments.filter((assignment) => countsAsRemaining(choice, setup, assignment));
  const assignmentsById = new Map(assignments.map((assignment) => [assignment.id, assignment]));
  const missingCategories = setup
    ? setup.categories
        .filter((category) => isMissingCategory(setup, assignmentsById, category))
        .map((category) => category.name)
    : [];

  const remainingById = new Map(remaining.map((assignment) => [assignment.id, assignment]));
  const synthetics = missingCategories.map((name) => ({
    id: syntheticId(name),
    pointsPossible: 100,
  }));

  // A scored zero-point assignment mapped into a missing category is pure
  // bonus the engines would divide by the synthetic's invented 100 points, so
  // its score is left out of the in-memory course: the missing weight is
  // answered at the same average alone. A bonus in a category that has
  // counted work is untouched — the engine counts it exactly as it does today.
  const bonusIdsInMissing = new Set(
    setup
      ? setup.assignmentMappings
          .filter((mapping) => {
            if (!missingCategories.includes(mapping.category)) {
              return false;
            }
            const points = assignmentsById.get(mapping.assignmentId)?.pointsPossible;
            return !(typeof points === "number" && Number.isFinite(points) && points > 0);
          })
          .map((mapping) => mapping.assignmentId)
      : [],
  );

  // A copy of the setup that maps each synthetic into its category, so the
  // engines weigh the missing work exactly once at its category's weight.
  const gradingSetup: GradeSetupPayload | null = setup
    ? {
        ...setup,
        assignmentMappings: [
          ...setup.assignmentMappings,
          ...missingCategories.map((name) => ({ assignmentId: syntheticId(name), category: name })),
        ],
      }
    : null;

  return {
    setup: gradingSetup,
    remaining,
    missingCategories,
    at: (fraction: number) => [
      ...assignments.map((assignment) => {
        const counted = remainingById.get(assignment.id);
        if (counted) {
          return { ...assignment, grade: { ...assignment.grade, score: counted.pointsPossible * fraction } };
        }
        return bonusIdsInMissing.has(assignment.id) ? { ...assignment, grade: null } : assignment;
      }),
      ...synthetics.map((synthetic) => ({
        ...synthetic,
        grade: { score: synthetic.pointsPossible * fraction },
      })),
    ],
  };
}

// A regular weighted category whose weight no counted assignment carries
// yet: positive weight, not extra credit, and no mapped assignment with
// positive finite points — graded, ungraded, or excused. Work posted but
// mapped nowhere doesn't count a category. An excused-only
// category is not missing: its weight really drops, the way the engines
// already count it.
function isMissingCategory(
  setup: GradeSetupPayload,
  assignmentsById: Map<string, CourseGradeAssignment>,
  category: GradeSetupPayload["categories"][number],
): boolean {
  if (isExtraCredit(category) || !(Number.isFinite(category.weight) && category.weight > 0)) {
    return false;
  }
  return !setup.assignmentMappings.some((mapping) => {
    if (mapping.category !== category.name) {
      return false;
    }
    const assignment = assignmentsById.get(mapping.assignmentId);
    return Boolean(
      assignment && Number.isFinite(assignment.pointsPossible) && assignment.pointsPossible > 0,
    );
  });
}

// The remaining work: ungraded, not excused, gradable points, counted by the
// chosen engine, and not extra credit — a bonus on top of the grade is left
// ungraded and out of the question, and a points course sees no setup, so it
// has no extra credit to leave out.
function countsAsRemaining(
  choice: GradeEngineChoice,
  setup: GradeSetupPayload | null,
  assignment: CourseGradeAssignment,
): boolean {
  if (assignment.grade?.excused === true) {
    return false;
  }
  const score = assignment.grade?.score;
  if (typeof score === "number" && Number.isFinite(score)) {
    return false;
  }
  if (!Number.isFinite(assignment.pointsPossible) || assignment.pointsPossible <= 0) {
    return false;
  }
  if (!countsTowardGrade(choice, assignment)) {
    return false;
  }
  if (!setup) {
    return true;
  }
  const category = setup.categories.find((candidate) =>
    setup.assignmentMappings.some(
      (mapping) => mapping.assignmentId === assignment.id && mapping.category === candidate.name,
    ),
  );
  return category ? !isExtraCredit(category) : true;
}

function formatPercent(value: number): string {
  return String(Number(value.toFixed(1)));
}

// A best grade just under the cutoff must not print as the cutoff itself
// ("out of reach: brings you to 90%" for a 90 A), so it is cut, never rounded up.
function formatBest(value: number): string {
  return String(Math.floor(value * 10) / 10);
}

// Letter labels can start with a vowel sound ("A", "A-"), so the article
// that reads aloud correctly has to match.
function article(letter: string): string {
  return /^[AEIOUaeiou]/.test(letter) ? "An" : "A";
}

export function describeRemainingWorkResult(
  result: RemainingWorkResult | RemainingWorkLetterResult,
): string {
  switch (result.status) {
    case "no-remaining":
      return "Every assignment that counts toward your grade already has a grade, so there is nothing left to average.";
    case "no-cutoffs":
      return "No letter grades are set up for this class, so there is nothing to aim for yet.";
    case "unsupported":
      return result.reason === "unsupported-rule"
        ? "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet."
        : "Part of your grade's weight isn't assigned to any assignment in your grade setup yet, so an average on the rest can't be worked out.";
    case "no-answer":
      return "The grade math doesn't produce a usable number for this class, so there is no average to aim for.";
    case "solved":
      return result.results.map((entry) => describeRemainingWorkResult(entry)).join(" ");
    case "needed":
      return `You need to average ${formatPercent(result.percent)}% on the rest for ${article(result.letter).toLowerCase()} ${result.letter}.`;
    case "secured":
      return `You keep ${article(result.letter).toLowerCase()} ${result.letter} even with a 0 average on everything left so far.`;
    case "out-of-reach":
      return `${article(result.letter)} ${result.letter} is out of reach: a perfect average on the rest brings you to ${formatBest(result.best)}%.`;
    case "unknown":
      return `We can't tell yet what you would need to average for ${article(result.letter).toLowerCase()} ${result.letter}.`;
  }
}
