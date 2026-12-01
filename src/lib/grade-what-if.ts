import { calculateCourseGrade, chooseGradeEngine } from "@/lib/grade-engine";
import { countsTowardGrade } from "@/lib/final-exam-solver";
import type { CourseGradeAssignment } from "@/lib/course-grade-context";
import type { GradeSetupPayload } from "@/lib/grade-setup";
import { letterForGrade, letterTier, type LetterTier } from "@/lib/letter-grade";

export type WhatIfRefusalReason =
  | "unsupported-rule"
  | "negative-score"
  | "non-finite-result"
  | "insufficient-data"
  | "excused"
  | "already-graded"
  | "not-counted"
  | "not-gradable";

export type WhatIfResult =
  | { status: "refused"; reason: WhatIfRefusalReason }
  | {
      status: "calculated";
      percentage: number;
      letter: string | null;
      letterTier: LetterTier | null;
      otherWorkPending: boolean;
    };

export type WhatIfInput = {
  setup: GradeSetupPayload | null;
  assignments: readonly CourseGradeAssignment[];
  // The assignment the student is trying a score on; the caller has already
  // checked it belongs to the course.
  target: CourseGradeAssignment;
  score: number;
  cutoffs: Record<string, number>;
};

// Answers "what grade would I have with this score on this assignment?" by
// feeding the hypothetical score into the same one grade function the real
// grade uses, the way final-exam-solver.ts does, so the two can never
// disagree. The current grade may be "not calculated yet" (nothing graded):
// the hypothetical is still answered, because the target's own score gives the
// engine something to grade.
//
// Assumption: every other ungraded assignment keeps counting the way the
// engine counts it today — ungraded work is left out of both earned and
// possible points, so the rest of the current average holds as-is. If more
// ungraded work is graded later, the real grade can land lower or higher than
// this prediction.
export function computeWhatIfGrade({ setup, assignments, target, score, cutoffs }: WhatIfInput): WhatIfResult {
  // A rule the syllabus states but no engine can apply makes every grade the
  // engines could report provisional, in a points course exactly as much as a
  // weighted one: the points engine never sees the setup, so the refusal has
  // to happen here, before any confident number is invented.
  if (setup && setup.unsupportedRules.length > 0) {
    return { status: "refused", reason: "unsupported-rule" };
  }
  if (target.grade?.excused === true) {
    return { status: "refused", reason: "excused" };
  }
  const currentScore = target.grade?.score;
  if (typeof currentScore === "number" && Number.isFinite(currentScore)) {
    // The real score exists, so the question is answered; a hypothetical
    // must never override it.
    return { status: "refused", reason: "already-graded" };
  }
  if (!Number.isFinite(target.pointsPossible) || target.pointsPossible <= 0) {
    return { status: "refused", reason: "not-gradable" };
  }
  // Bisection is not needed here, but the same rule holds: a what-if only
  // means something when the assignment's score moves the grade.
  const choice = chooseGradeEngine(setup);
  if (!countsTowardGrade(choice, target)) {
    return { status: "refused", reason: "not-counted" };
  }

  const hypothetical = assignments.map((assignment) =>
    assignment.id === target.id ? { ...assignment, grade: { score } } : assignment,
  );
  const grade = calculateCourseGrade(setup, hypothetical).grade;
  if (grade.status !== "calculated") {
    return {
      status: "refused",
      reason: grade.status === "unsupported" ? grade.reason : "insufficient-data",
    };
  }
  const letter = letterForGrade(grade, cutoffs);
  return {
    status: "calculated",
    percentage: grade.percentage,
    letter,
    letterTier: letterTier(letter, cutoffs),
    otherWorkPending: assignments.some(
      (assignment) =>
        assignment.id !== target.id &&
        !(typeof assignment.grade?.score === "number" && Number.isFinite(assignment.grade.score)) &&
        // An excused assignment is owed nothing, so it is never pending work.
        assignment.grade?.excused !== true &&
        countsTowardGrade(choice, assignment),
    ),
  };
}

const REFUSAL_REASONS: Record<WhatIfRefusalReason, string> = {
  "unsupported-rule":
    "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
  "negative-score": "A grade below zero is stored for this class, so a hypothetical grade can't be worked out.",
  "non-finite-result": "The grade math didn't produce a usable number, so a hypothetical grade can't be worked out.",
  "insufficient-data": "Nothing in this class is graded enough to work out a grade.",
  excused: "This assignment is excused, so it doesn't count toward the grade.",
  "already-graded": "This assignment is already graded, so there is nothing to try.",
  "not-counted": "This assignment isn't counted toward your grade, so a score on it wouldn't change anything.",
  "not-gradable": "This assignment has no points to grade against, so a score on it can't change your grade.",
};

// One wording per refusal, used by the API and any client, so the page and the
// route say exactly the same thing.
export function describeWhatIfRefusal(reason: WhatIfRefusalReason): string {
  return REFUSAL_REASONS[reason];
}
