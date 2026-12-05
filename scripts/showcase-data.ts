export type ShowcaseAssignment = {
  canvasId: string;
  title: string;
  category: string;
  pointsPossible: number;
  score: number | null;
  dueAt: Date;
  gradedAt: Date | null;
};

export type ShowcaseCourse = {
  key: string;
  canvasId: string;
  name: string;
  courseCode: string;
  term: string;
  termEndsAt: Date;
  instructor: string;
  section: string;
  credits: number;
  categories: { name: string; weight: number }[];
  assignments: ShowcaseAssignment[];
};

type AssignmentTemplate = {
  key: string;
  title: string;
  category: string;
  pointsPossible: number;
  score: number | null;
  dueInDays: number;
};

type CourseTemplate = Omit<ShowcaseCourse, "canvasId" | "termEndsAt" | "assignments"> & {
  assignments: AssignmentTemplate[];
};

const COURSE_TEMPLATES: CourseTemplate[] = [
  {
    key: "cs101",
    name: "Introduction to Computer Science",
    courseCode: "CS 101",
    term: "Showcase term",
    instructor: "Dr. Avery Chen",
    section: "001",
    credits: 3,
    categories: [
      { name: "Exams", weight: 40 },
      { name: "Projects", weight: 35 },
      { name: "Homework", weight: 25 },
    ],
    assignments: [
      { key: "midterm-1", title: "Midterm 1", category: "Exams", pointsPossible: 100, score: 86, dueInDays: -14 },
      { key: "project-1", title: "Programming Project 1", category: "Projects", pointsPossible: 100, score: 92, dueInDays: -9 },
      { key: "homework-5", title: "Homework 5", category: "Homework", pointsPossible: 20, score: 18, dueInDays: -5 },
      { key: "lab-6", title: "Lab 6: Data Structures", category: "Homework", pointsPossible: 20, score: null, dueInDays: 1 },
      { key: "project-2", title: "Programming Project 2", category: "Projects", pointsPossible: 100, score: null, dueInDays: 3 },
    ],
  },
  {
    key: "math120",
    name: "Discrete Mathematics",
    courseCode: "MATH 120",
    term: "Showcase term",
    instructor: "Dr. Jordan Lee",
    section: "002",
    credits: 3,
    categories: [
      { name: "Exams", weight: 50 },
      { name: "Quizzes", weight: 25 },
      { name: "Homework", weight: 25 },
    ],
    assignments: [
      { key: "midterm", title: "Midterm", category: "Exams", pointsPossible: 100, score: 82, dueInDays: -12 },
      { key: "quiz-6", title: "Quiz 6", category: "Quizzes", pointsPossible: 10, score: 9, dueInDays: -6 },
      { key: "problem-set-5", title: "Problem Set 5", category: "Homework", pointsPossible: 50, score: 46, dueInDays: -4 },
      { key: "quiz-7", title: "Quiz 7: Graphs", category: "Quizzes", pointsPossible: 10, score: null, dueInDays: 2 },
      { key: "problem-set-6", title: "Problem Set 6", category: "Homework", pointsPossible: 50, score: null, dueInDays: 5 },
    ],
  },
  {
    key: "engl201",
    name: "College Writing II",
    courseCode: "ENGL 201",
    term: "Showcase term",
    instructor: "Prof. Morgan Rivera",
    section: "003",
    credits: 3,
    categories: [
      { name: "Essays", weight: 70 },
      { name: "Participation", weight: 30 },
    ],
    assignments: [
      { key: "essay-1", title: "Research Essay", category: "Essays", pointsPossible: 100, score: 88, dueInDays: -16 },
      { key: "discussion-4", title: "Discussion 4", category: "Participation", pointsPossible: 20, score: 18, dueInDays: -7 },
      { key: "draft-2", title: "Comparative Essay Draft", category: "Essays", pointsPossible: 100, score: null, dueInDays: 1 },
      { key: "peer-review-2", title: "Peer Review 2", category: "Participation", pointsPossible: 20, score: null, dueInDays: 4 },
    ],
  },
];

const NEW_YORK_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

function atNewYorkNoon(now: Date, dayOffset: number): Date {
  const parts = Object.fromEntries(
    NEW_YORK_DATE.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return new Date(Date.UTC(year, month - 1, day + dayOffset, 17));
}

export function createShowcaseData(now: Date): ShowcaseCourse[] {
  return COURSE_TEMPLATES.map((course) => ({
    ...course,
    canvasId: `priority-showcase-course:${course.key}`,
    termEndsAt: atNewYorkNoon(now, 90),
    assignments: course.assignments.map((assignment) => ({
      ...assignment,
      canvasId: `priority-showcase-assignment:${course.key}:${assignment.key}`,
      dueAt: atNewYorkNoon(now, assignment.dueInDays),
      gradedAt:
        assignment.score === null ? null : atNewYorkNoon(now, assignment.dueInDays + 1),
    })),
  }));
}
