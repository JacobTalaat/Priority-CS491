import {
  buildCategoryBreakdown,
  calculateCourseGrade,
  gradeProgress,
  type CategoryBreakdown,
} from "@/lib/grade-engine";
import { assignmentShares, type AssignmentShare } from "@/lib/grade-share";
import { readFinalExamAssignmentId, solveFinalExam, type FinalExamResult } from "@/lib/final-exam-solver";
import { letterForGrade, letterGrade, letterTier, type LetterTier } from "@/lib/letter-grade";
import { solveRemainingWork, type RemainingWorkResult } from "@/lib/remaining-work-solver";
import type { CourseGradeContext, CourseGradeSetupSource } from "@/lib/course-grade-context";
import type { WeightedGradeResult } from "@/lib/weighted-grade";

export type CourseGradeData = {
  setupConfirmed: boolean;
  setupSource: CourseGradeSetupSource;
  engine: "weighted" | "points";
  letter: string | null;
  letterTier?: LetterTier | null;
  grade: WeightedGradeResult;
  progress?: {
    earned: number;
    graded: number;
    best: number;
    bestLetter: string | null;
    bestLetterTier?: LetterTier | null;
  } | null;
  breakdown: CategoryBreakdown[];
  finalExam: FinalExamResult;
  remainingWork: RemainingWorkResult;
  shares: AssignmentShare[];
};

export type CourseGradeSummary = Pick<
  CourseGradeData,
  "setupConfirmed" | "setupSource" | "engine" | "letter" | "letterTier" | "grade" | "progress"
>;

type GradeContextData = Pick<CourseGradeContext, "setupConfirmed" | "setupSource" | "setup" | "assignments">;

function calculateCourseGradeCore(context: GradeContextData) {
  const { setup, assignments } = context;
  const { choice, grade } = calculateCourseGrade(setup, assignments);
  const progress =
    choice.engine === "weighted" && grade.status === "calculated"
      ? gradeProgress(choice.setup, assignments)
      : null;
  const cutoffs = setup?.cutoffs ?? {};
  const letter = letterForGrade(grade, cutoffs);
  const bestLetter = progress ? letterGrade(progress.best, cutoffs) : null;
  const summary: CourseGradeSummary = {
    setupConfirmed: context.setupConfirmed,
    setupSource: context.setupSource,
    engine: choice.engine,
    letter,
    letterTier: letterTier(letter, cutoffs),
    grade,
    progress: progress
      ? {
          earned: progress.earned,
          graded: progress.graded,
          best: progress.best,
          bestLetter,
          bestLetterTier: letterTier(bestLetter, cutoffs),
        }
      : null,
  };
  return { choice, cutoffs, summary };
}

export function calculateCourseGradeSummary(context: GradeContextData): CourseGradeSummary {
  return calculateCourseGradeCore(context).summary;
}

export function calculateCourseGradeData(context: GradeContextData): CourseGradeData {
  const { choice, cutoffs, summary } = calculateCourseGradeCore(context);
  const { setup, assignments } = context;
  const breakdown =
    choice.engine === "weighted" && summary.grade.status !== "unsupported"
      ? buildCategoryBreakdown(choice.setup, assignments)
      : [];
  const finalExam = solveFinalExam({
    choice,
    assignments,
    finalAssignmentId: readFinalExamAssignmentId(setup),
    cutoffs,
    finalExamWeight: setup?.finalExamWeight ?? 0,
    unsupportedRules: setup?.unsupportedRules ?? [],
  });
  const remainingWork = solveRemainingWork({
    choice,
    assignments,
    cutoffs,
    finalExamWeight: setup?.finalExamWeight ?? 0,
    unsupportedRules: setup?.unsupportedRules ?? [],
  });

  return {
    ...summary,
    breakdown,
    finalExam,
    remainingWork,
    shares: assignmentShares(setup, assignments),
  };
}
