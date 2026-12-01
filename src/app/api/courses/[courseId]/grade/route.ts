import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseSavedSetup, withFinalExamCategory } from "@/lib/grade-setup";
import { type WeightedGradeResult } from "@/lib/weighted-grade";
import {
  buildCategoryBreakdown,
  calculateCourseGrade,
  gradeProgress,
  type CategoryBreakdown,
} from "@/lib/grade-engine";
import { readFinalExamAssignmentId, solveFinalExam, type FinalExamResult } from "@/lib/final-exam-solver";
import { assignmentShares, type AssignmentShare } from "@/lib/grade-share";
import { letterForGrade, letterGrade, letterTier, type LetterTier } from "@/lib/letter-grade";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ courseId: string }> };

type GradeResponse = {
  course: {
    id: string;
    name: string;
    courseCode: string | null;
    term: string | null;
  };
  setupConfirmed: boolean;
  // Who confirmed the setup: "student", "canvas" (the professor's Canvas
  // weights), or "syllabus" (read from the syllabus on Canvas). Null without one.
  setupSource: "student" | "canvas" | "syllabus" | null;
  engine: "weighted" | "points";
  letter: string | null;
  letterTier: LetterTier | null;
  grade: WeightedGradeResult;
  progress: {
    earned: number;
    graded: number;
    best: number;
    bestLetter: string | null;
    bestLetterTier: LetterTier | null;
  } | null;
  breakdown: CategoryBreakdown[];
  finalExam: FinalExamResult;
  shares: AssignmentShare[];
};

function setupSourceOf(source: string | undefined): GradeResponse["setupSource"] {
  if (source === undefined) {
    return null;
  }
  return source === "canvas" || source === "syllabus" ? source : "student";
}

export async function GET(request: Request, context: RouteContext): Promise<NextResponse<GradeResponse | { error: string }>> {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const { courseId } = await context.params;
  const course = await prisma.course.findFirst({
    where: { id: courseId, userId: user.id, isCurrent: true },
    select: {
      id: true,
      name: true,
      courseCode: true,
      term: true,
      gradeSetup: {
        select: {
          categories: true,
          assignmentMappings: true,
          finalExamWeight: true,
          cutoffs: true,
          classDetails: true,
          unsupportedRules: true,
          confirmedAt: true,
          source: true,
        },
      },
      assignments: {
        select: {
          id: true,
          pointsPossible: true,
          grade: { select: { score: true } },
        },
        orderBy: [{ title: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!course) {
    return NextResponse.json({ error: "Current course not found." }, { status: 404 });
  }

  const savedSetup = parseSavedSetup(course.gradeSetup);
  // Normalize before choosing the engine so a final exam weight parked outside the
  // categories grades as its own category instead of inside the final's mapped one.
  // The solver and the shares read the same normalized setup, so they agree with
  // the grade instead of treating the counted final as not counted.
  const setup = savedSetup ? withFinalExamCategory(savedSetup) : null;
  const assignments = course.assignments.map((assignment) => ({
    id: assignment.id,
    pointsPossible: assignment.pointsPossible,
    grade: assignment.grade,
  }));

  // The headline grade is the average on graded work, the same number Canvas
  // shows; what's earned out of the whole course comes alongside in progress.
  const { choice, grade } = calculateCourseGrade(setup, assignments);
  // Only an unsupported grade has nothing to break down: the engine gave up
  // on the course as a whole, so per-category figures would be misleading.
  const breakdown =
    choice.engine === "weighted" && grade.status !== "unsupported"
      ? buildCategoryBreakdown(choice.setup, assignments)
      : [];

  // A weighted class also reports what's earned out of the whole course (work
  // not graded yet counting as 0), how much is graded, and the best grade
  // still possible, so the average is read in context.
  const progress =
    choice.engine === "weighted" && grade.status === "calculated"
      ? gradeProgress(choice.setup, assignments)
      : null;
  const cutoffs = setup?.cutoffs ?? {};
  const letter = letterForGrade(grade, cutoffs);
  const bestLetter = progress ? letterGrade(progress.best, cutoffs) : null;

  // The cutoffs and the picked final both come from the saved setup, so a
  // points course with a confirmed setup can still get final exam planning.
  const finalExam = solveFinalExam({
    choice,
    assignments,
    finalAssignmentId: readFinalExamAssignmentId(setup),
    cutoffs: setup?.cutoffs ?? {},
    finalExamWeight: setup?.finalExamWeight ?? 0,
    unsupportedRules: setup?.unsupportedRules ?? [],
  });

  return NextResponse.json({
    course: {
      id: course.id,
      name: course.name,
      courseCode: course.courseCode,
      term: course.term,
    },
    setupConfirmed: course.gradeSetup !== null,
    setupSource: setupSourceOf(course.gradeSetup?.source),
    engine: choice.engine,
    // The saved setup's cutoffs are the one source of letters, even for a points
    // course, so the label always matches what the grade setup confirmed.
    letter,
    // Where the letter sits in this class's scale, so clients color it alike.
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
    breakdown,
    finalExam,
    shares: assignmentShares(setup, assignments),
  });
}
