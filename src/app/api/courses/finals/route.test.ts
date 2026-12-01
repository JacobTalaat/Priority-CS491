import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockVerifyAccessToken, mockUserFindUnique, mockCourseFindMany } = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindMany: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique },
    course: { findMany: mockCourseFindMany },
  },
}));

import { GET, dynamic } from "./route";

// 3 pm in New York on a winter (EST) day, so the window boundaries are plain
// 05:00 UTC midnights.
const NOW = new Date("2026-12-01T20:00:00.000Z");
const WINDOW_START = "2026-12-01T05:00:00.000Z";
const WINDOW_END = "2026-12-16T05:00:00.000Z";

function request(withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/courses/finals", { headers });
}

const finalSetupRow = {
  categories: [
    { name: "Homework", weight: 40 },
    { name: "Exams", weight: 60 },
  ],
  assignmentMappings: [
    { assignmentId: "hw-1", category: "Homework" },
    { assignmentId: "final-1", category: "Exams" },
  ],
  finalExamWeight: 0,
  cutoffs: { A: 90, B: 80 },
  classDetails: { finalExamAssignmentId: "final-1" },
  confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
  source: "student",
};

function finalsCourseRow(overrides: {
  id?: string;
  name?: string;
  termEndsAt?: Date;
  gradeSetup?: unknown;
  assignments?: unknown;
} = {}) {
  return {
    id: overrides.id ?? "course-1",
    name: overrides.name ?? "Algorithms",
    termEndsAt: overrides.termEndsAt ?? new Date("2026-12-18T05:00:00.000Z"),
    gradeSetup: "gradeSetup" in overrides ? overrides.gradeSetup : finalSetupRow,
    assignments: "assignments" in overrides ? overrides.assignments : [],
  };
}

// Homework sits at 80% (worth 40% of the course) with the final worth the
// other 60%, so an A needs 96.67 of the final's 100 points and a B exactly 80.
const solvedAssignments = [
  { id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 80, excused: false } },
  { id: "final-1", title: "Final exam", pointsPossible: 100, grade: { score: null, excused: false } },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockVerifyAccessToken.mockReset().mockResolvedValue({
    authUserId: "auth-user-1",
    email: "student@example.com",
  });
  mockUserFindUnique.mockReset().mockResolvedValue({ id: "user-1", email: "student@example.com" });
  mockCourseFindMany.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/courses/finals", () => {
  it("requires an app session", async () => {
    const response = await GET(request(false));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockCourseFindMany).not.toHaveBeenCalled();
  });

  it("answers every course in the term window from one query", async () => {
    mockCourseFindMany.mockResolvedValue([finalsCourseRow({ assignments: solvedAssignments })]);
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(mockCourseFindMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        isCurrent: true,
        termEndsAt: { gte: new Date(WINDOW_START), lt: new Date(WINDOW_END) },
      },
      select: expect.objectContaining({ id: true, name: true, termEndsAt: true }),
      orderBy: [{ termEndsAt: "asc" }, { name: "asc" }],
    });
    // Homework 80% at 40 with the final at 60: an A needs 96.7% of the final,
    // a B exactly 80%.
    expect(body.finals).toEqual([
      {
        courseId: "course-1",
        name: "Algorithms",
        termEndsAt: "2026-12-18T05:00:00.000Z",
        finalExam: {
          status: "solved",
          results: [
            { letter: "A", status: "needed", score: 96.67, percent: 96.7 },
            { letter: "B", status: "needed", score: 80, percent: 80 },
          ],
          otherWorkPending: false,
        },
        missingCategories: [],
      },
    ]);
  });

  it("solves each returned course with its own setup, in the loader's order", async () => {
    mockCourseFindMany.mockResolvedValue([
      finalsCourseRow({
        id: "course-1",
        name: "Algorithms",
        assignments: solvedAssignments,
      }),
      // No final picked: the solver's no-final sentence is the row's answer.
      finalsCourseRow({
        id: "course-2",
        name: "Databases",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [{ assignmentId: "hw-2", category: "Homework" }],
          finalExamWeight: 0,
          cutoffs: { A: 90 },
          classDetails: {},
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
          source: "student",
        },
        assignments: [{ id: "hw-2", title: "Homework 1", pointsPossible: 100, grade: { score: 95, excused: false } }],
      }),
      // The final's weight lives outside the categories, so it is not counted.
      finalsCourseRow({
        id: "course-3",
        name: "Networks",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 40 }],
          assignmentMappings: [{ assignmentId: "hw-3", category: "Homework" }],
          finalExamWeight: 60,
          cutoffs: { A: 90 },
          classDetails: { finalExamAssignmentId: "final-3" },
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
          source: "student",
        },
        assignments: [
          { id: "hw-3", title: "Homework 1", pointsPossible: 100, grade: { score: 90, excused: false } },
          { id: "final-3", title: "Final exam", pointsPossible: 100, grade: { score: null, excused: false } },
        ],
      }),
    ]);
    const body = await (await GET(request())).json();

    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(body.finals.map((row: { courseId: string }) => row.courseId)).toEqual(["course-1", "course-2", "course-3"]);
    expect(body.finals[0].finalExam.results).toEqual([
      { letter: "A", status: "needed", score: 96.67, percent: 96.7 },
      { letter: "B", status: "needed", score: 80, percent: 80 },
    ]);
    expect(body.finals[1].finalExam).toEqual({ status: "no-final" });
    expect(body.finals[2].finalExam).toEqual({ status: "final-not-counted" });
  });

  it("reports an already graded final and an unsupported setup with the solver's refusals", async () => {
    mockCourseFindMany.mockResolvedValue([
      finalsCourseRow({
        id: "course-1",
        assignments: [
          { id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 80, excused: false } },
          { id: "final-1", title: "Final exam", pointsPossible: 100, grade: { score: 88, excused: false } },
        ],
      }),
      finalsCourseRow({
        id: "course-2",
        name: "Networks",
        gradeSetup: { ...finalSetupRow, unsupportedRules: ["The lowest quiz score is dropped."] },
        assignments: solvedAssignments,
      }),
    ]);
    const body = await (await GET(request())).json();

    expect(body.finals[0].finalExam).toEqual({ status: "already-graded" });
    expect(body.finals[1].finalExam).toEqual({ status: "unsupported" });
  });

  it("carries the weighted categories with no posted work so the strip can flag them", async () => {
    mockCourseFindMany.mockResolvedValue([
      finalsCourseRow({
        gradeSetup: {
          categories: [
            { name: "Homework", weight: 60 },
            { name: "Final", weight: 40 },
          ],
          assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
          finalExamWeight: 0,
          cutoffs: { A: 90, B: 80 },
          classDetails: {},
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
          source: "student",
        },
        assignments: [{ id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 90, excused: false } }],
      }),
    ]);
    const body = await (await GET(request())).json();

    expect(body.finals[0].missingCategories).toEqual(["Final"]);
  });

  it("opts out of caching", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});
