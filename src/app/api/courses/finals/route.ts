import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { loadFinalsGradeContexts } from "@/lib/course-grade-context";
import { calculateCourseGrade } from "@/lib/grade-engine";
import { readFinalExamAssignmentId, solveFinalExam, type FinalExamResult } from "@/lib/final-exam-solver";
import { buildRemainingWorkCourse } from "@/lib/remaining-work-solver";

export const dynamic = "force-dynamic";

// One row of GET /api/courses/finals, in term-end-then-name order.
export type FinalsRow = {
  courseId: string;
  name: string;
  termEndsAt: string;
  finalExam: FinalExamResult;
  // Regular weighted categories whose weight no assignment with points is
  // mapped into yet, so any figure can move.
  missingCategories: string[];
};

export type FinalsResponse = { finals: FinalsRow[] };

// What the student needs on each class's final while the term is ending, one
// row per current course whose term ends in the next two New York weeks. The
// same solvers answer as the class page's grade route, on the same normalized
// setup, so the strip can never show a number the class page wouldn't.
export async function GET(request: Request): Promise<NextResponse<FinalsResponse | { error: string }>> {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const contexts = await loadFinalsGradeContexts(user.id, new Date());
  const finals = contexts.map(({ course, setup, assignments }) => {
    const { choice } = calculateCourseGrade(setup, assignments);
    const finalExam = solveFinalExam({
      choice,
      assignments,
      finalAssignmentId: readFinalExamAssignmentId(setup),
      cutoffs: setup?.cutoffs ?? {},
      finalExamWeight: setup?.finalExamWeight ?? 0,
      unsupportedRules: setup?.unsupportedRules ?? [],
    });
    // The same missing categories the remaining-work tool reports: a weighted
    // category with no assignment with points mapped into it leaves the math
    // on it unmeasured, so any figure can move.
    const missingCategories = buildRemainingWorkCourse(choice, assignments).missingCategories;
    return {
      courseId: course.id,
      name: course.name,
      termEndsAt: course.termEndsAt.toISOString(),
      finalExam,
      missingCategories,
    };
  });

  return NextResponse.json({ finals });
}
