import { prisma } from "@/lib/prisma";
import { nyDayOf, nyDayShift, nyDayStart } from "@/lib/ny-day";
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

// What the finals strip grades with: the same normalized shape as
// CourseGradeContext, keyed by the course whose term is ending instead of one
// course asked for by id.
export type FinalsGradeContext = {
  course: {
    id: string;
    name: string;
    termEndsAt: Date;
  };
  setupConfirmed: boolean;
  setupSource: CourseGradeSetupSource;
  setup: GradeSetupPayload | null;
  assignments: CourseGradeAssignment[];
};

function setupSourceOf(source: string | null | undefined): CourseGradeSetupSource {
  if (source === undefined || source === null) {
    return null;
  }
  return source === "canvas" || source === "syllabus" ? source : "student";
}

// The grade data both loaders select: the saved setup and the assignments with
// the grades the engines read, so course summaries, grade pages and the finals
// strip can never load different facts about a course.
const GRADE_SELECT = {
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
    // Literal sort orders so the shared object still satisfies Prisma's
    // argument types without freezing the array readonly.
    orderBy: [{ title: "asc" as const }, { id: "asc" as const }],
  },
};

// A loaded setup row is whatever the database held, re-validated by
// parseSavedSetup; `source` rides beside it and says who confirmed it.
type LoadedGradeSetupRow = (Parameters<typeof parseSavedSetup>[0] & { source?: string | null }) | null;

// The one normalization for a loaded course row, shared by both loaders: the
// saved setup is re-validated, then a final exam weight parked outside the
// categories is folded into its own category before any engine is chosen, so
// the solvers and the shares read the same normalized setup and agree with
// the grade instead of treating the counted final as not counted.
function normalizeGradeData(row: {
  gradeSetup: LoadedGradeSetupRow;
  assignments: CourseGradeAssignment[];
}) {
  const savedSetup = parseSavedSetup(row.gradeSetup);
  return {
    setupConfirmed: row.gradeSetup !== null,
    setupSource: setupSourceOf(row.gradeSetup?.source),
    setup: savedSetup ? withFinalExamCategory(savedSetup) : null,
    assignments: row.assignments,
  };
}

export function normalizeCourseGradeContext(
  course: CourseGradeContext["course"],
  row: { gradeSetup: LoadedGradeSetupRow; assignments: CourseGradeAssignment[] },
): CourseGradeContext {
  return {
    course,
    ...normalizeGradeData(row),
  };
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
      ...GRADE_SELECT,
    },
  });
  if (!course) {
    return null;
  }

  return normalizeCourseGradeContext(
    {
      id: course.id,
      name: course.name,
      courseCode: course.courseCode,
      term: course.term,
    },
    course,
  );
}

export type CurrentCourseGradeContext = Omit<CourseGradeContext, "course"> & {
  course: CourseGradeContext["course"] & { termEndsAt: Date | null };
};

export async function loadCurrentCourseGradeContexts(userId: string): Promise<CurrentCourseGradeContext[]> {
  const courses = await prisma.course.findMany({
    where: { userId, isCurrent: true },
    select: {
      id: true,
      name: true,
      courseCode: true,
      term: true,
      termEndsAt: true,
      ...GRADE_SELECT,
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  return courses.map((course) => {
    const context = normalizeCourseGradeContext(
      {
        id: course.id,
        name: course.name,
        courseCode: course.courseCode,
        term: course.term,
      },
      course,
    );
    return {
      ...context,
      course: { ...context.course, termEndsAt: course.termEndsAt },
    };
  });
}

// The finals strip's window: every course whose term ends on a New York
// calendar day from today through `days` ahead, inclusive. The boundaries are
// New York midnights, so a term ending any time today counts even after that
// moment has passed, and neither daylight-saving changeover can move a
// boundary an hour off.
export function finalsTermWindow(now: Date, days = 14): { start: Date; end: Date } {
  const today = nyDayOf(now);
  return {
    start: nyDayStart(today),
    end: nyDayStart(nyDayShift(today, days + 1)),
  };
}

// One query for every course in the finals window, with the same ownership
// check (userId and isCurrent), the same select, and the same normalization
// the grade route's loader uses, so the strip grades exactly the way the
// class page does. Rows come back sorted by term end, then name — the order
// the strip shows them in.
export async function loadFinalsGradeContexts(userId: string, now: Date): Promise<FinalsGradeContext[]> {
  const { start, end } = finalsTermWindow(now);
  const courses = await prisma.course.findMany({
    where: { userId, isCurrent: true, termEndsAt: { gte: start, lt: end } },
    select: {
      id: true,
      name: true,
      termEndsAt: true,
      ...GRADE_SELECT,
    },
    orderBy: [{ termEndsAt: "asc" }, { name: "asc" }],
  });

  return courses.flatMap((course) => {
    // The where clause only matches courses with a term end; the guard keeps
    // the type honest without inventing a date.
    if (!course.termEndsAt) {
      return [];
    }
    return [
      {
        course: {
          id: course.id,
          name: course.name,
          termEndsAt: course.termEndsAt,
        },
        ...normalizeGradeData(course),
      },
    ];
  });
}
