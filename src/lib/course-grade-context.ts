import { prisma } from "@/lib/prisma";
import { parseSavedSetup, withFinalExamCategory, type GradeSetupPayload } from "@/lib/grade-setup";

export type CourseGradeSetupSource = "student" | "canvas" | "syllabus" | null;

// The grade row the grade pages need: the score the engines read, plus the
// excused flag the what-if tool refuses on, and the title the remaining-work
// answer names when one assignment is all that is left.
export type CourseGradeAssignment = {
  id: string;
  title: string;
  pointsPossible: number;
  grade: { score: number | null; excused: boolean } | null;
};

export type CourseGradeContext = {
  course: {
    id: string;
    name: string;
    courseCode: string | null;
    term: string | null;
  };
  setupConfirmed: boolean;
  // Who confirmed the setup: "student", "canvas" (the professor's Canvas
  // weights), or "syllabus" (read from the syllabus on Canvas). Null without one.
  setupSource: CourseGradeSetupSource;
  // The saved setup with a picked final's weight folded into its own category,
  // so every consumer grades the way the grade route does.
  setup: GradeSetupPayload | null;
  assignments: CourseGradeAssignment[];
};

function setupSourceOf(source: string | undefined): CourseGradeSetupSource {
  if (source === undefined) {
    return null;
  }
  return source === "canvas" || source === "syllabus" ? source : "student";
}

// The one loader for a course's grade pages: the same ownership check
// (userId and isCurrent), the same select, and the same normalization for the
// grade route and the what-if route, so the two can never disagree.
export async function loadCourseGradeContext(
  userId: string,
  courseId: string
): Promise<CourseGradeContext | null> {
  const course = await prisma.course.findFirst({
    where: { id: courseId, userId, isCurrent: true },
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
          title: true,
          pointsPossible: true,
          grade: { select: { score: true, excused: true } },
        },
        orderBy: [{ title: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!course) {
    return null;
  }

  const savedSetup = parseSavedSetup(course.gradeSetup);
  // Normalize before choosing the engine so a final exam weight parked outside the
  // categories grades as its own category instead of inside the final's mapped one.
  // The solver and the shares read the same normalized setup, so they agree with
  // the grade instead of treating the counted final as not counted.
  const setup = savedSetup ? withFinalExamCategory(savedSetup) : null;

  return {
    course: {
      id: course.id,
      name: course.name,
      courseCode: course.courseCode,
      term: course.term,
    },
    setupConfirmed: course.gradeSetup !== null,
    setupSource: setupSourceOf(course.gradeSetup?.source),
    setup,
    assignments: course.assignments.map((assignment) => ({
      id: assignment.id,
      title: assignment.title,
      pointsPossible: assignment.pointsPossible,
      grade: assignment.grade,
    })),
  };
}
