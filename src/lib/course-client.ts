import type { LetterTier } from "./letter-grade";
import { apiRequest } from "./api-client";
import { getToken } from "./session";
import type { FinalExamResult } from "./final-exam-solver";
import type { CourseGradeData } from "./course-grade-data";

// GET /api/courses/[courseId]
export type CourseDetailsResponse = {
  course: {
    id: string;
    name: string;
    courseCode: string | null;
    term: string | null;
    termEndsAt: string | null;
  };
  details: {
    instructor: string | null;
    section: string | null;
    credits: number | null;
    officeHours: string | null;
    latePolicy: string | null;
    contacts: string | null;
    confirmedAt: string | null;
  };
  grade?: CourseGradeData;
  assignments: {
    id: string;
    title: string;
    dueAt: string | null;
    hasDueDate: boolean;
    pointsPossible: number;
    htmlUrl: string | null;
    assignmentGroup: { name: string } | null;
    grade: { score: number | null; gradedAt: string | null } | null;
  }[];
};

// GET /api/courses/[courseId]/grade
export type CourseGradeResponse = CourseGradeData;

export function getCourseDetails(courseId: string) {
  return apiRequest<CourseDetailsResponse>(`/api/courses/${encodeURIComponent(courseId)}`, {
    token: getToken(),
  });
}

export function getCourseGrade(courseId: string) {
  return apiRequest<CourseGradeResponse>(`/api/courses/${encodeURIComponent(courseId)}/grade`, {
    token: getToken(),
  });
}

// POST /api/courses/[courseId]/grade/what-if
// A stateless hypothetical: a score for one ungraded assignment, answered with
// the grade that would result. Nothing is saved.
export type CourseWhatIfResponse = {
  percentage: number;
  letter: string | null;
  // Where letter sits in the class's scale, for its color.
  letterTier?: LetterTier | null;
  // True when other counted work has no grade yet; that work is left out of
  // the number, so the real grade can move as it comes in.
  otherWorkPending: boolean;
};

export function getCourseWhatIf(courseId: string, assignmentId: string, score: number) {
  return apiRequest<CourseWhatIfResponse>(`/api/courses/${encodeURIComponent(courseId)}/grade/what-if`, {
    method: "POST",
    body: { assignmentId, score },
    token: getToken(),
  });
}

// GET /api/courses/finals
// One row per current class whose term ends within the next two New York
// weeks, in term-end-then-name order. missingCategories names the weighted
// categories with no assignment with points mapped into them, so any figure
// can move.
export type FinalsRow = {
  courseId: string;
  name: string;
  termEndsAt: string;
  finalExam: FinalExamResult;
  missingCategories: string[];
};

export type FinalsResponse = { finals: FinalsRow[] };

export function getCourseFinals() {
  return apiRequest<FinalsResponse>("/api/courses/finals", { token: getToken() });
}
