import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockVerifyAccessToken, mockUserFindUnique, mockCourseFindFirst } = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindFirst: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

// Only course.findFirst exists on the mock: any write the stateless route
// attempted would throw, failing the test.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique },
    course: { findFirst: mockCourseFindFirst },
  },
}));

import { POST, dynamic } from "./route";

function request(body: unknown, withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/courses/course-1/grade/what-if", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function authUserRow() {
  return { id: "user-1", email: "student@example.com" };
}

const context = { params: Promise.resolve({ courseId: "course-1" }) };

const setupRow = {
  categories: [
    { name: "Homework", weight: 40 },
    { name: "Exams", weight: 60 },
  ],
  assignmentMappings: [
    { assignmentId: "hw-1", category: "Homework" },
    { assignmentId: "hw-2", category: "Homework" },
    { assignmentId: "exam-1", category: "Exams" },
  ],
  finalExamWeight: 0,
  cutoffs: { A: 90, B: 80 },
  classDetails: { section: "002" },
  confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
  source: "student",
};

const assignments = [
  { id: "hw-1", pointsPossible: 50, grade: { score: 45, excused: false } },
  { id: "hw-2", pointsPossible: 50, grade: null },
  { id: "exam-1", pointsPossible: 150, grade: { score: 120, excused: false } },
];

function courseRow(overrides: { gradeSetup?: unknown; assignments?: unknown } = {}) {
  return {
    id: "course-1",
    name: "Algorithms",
    courseCode: "CS-341",
    term: "Fall 2026",
    gradeSetup: "gradeSetup" in overrides ? overrides.gradeSetup : setupRow,
    assignments: "assignments" in overrides ? overrides.assignments : assignments,
  };
}

describe("POST /api/courses/[courseId]/grade/what-if", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
    mockCourseFindFirst.mockReset().mockResolvedValue(courseRow());
  });

  it("answers with the percentage and letter the hypothetical score would give", async () => {
    const response = await POST(request({ assignmentId: "hw-2", score: 50 }), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // With hw-2 at 50: Homework 95/100 = 95%, Exams 80% → (95*40 + 80*60)/100 = 86.
    expect(body).toEqual({
      percentage: 86,
      letter: "B",
      letterTier: "good",
      otherWorkPending: false,
    });
  });

  it("answers when nothing is graded yet, the current grade notwithstanding", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-2", pointsPossible: 50, grade: null },
          { id: "exam-1", pointsPossible: 150, grade: { score: null, excused: false } },
        ],
      }),
    );

    const body = await (await POST(request({ assignmentId: "hw-2", score: 45 }), context)).json();

    expect(body).toEqual({
      percentage: 90,
      letter: "A",
      letterTier: "top",
      otherWorkPending: true,
    });
  });

  it("reports when other counted work is still ungraded", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          assignmentMappings: [...setupRow.assignmentMappings, { assignmentId: "exam-2", category: "Exams" }],
        },
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 45, excused: false } },
          { id: "hw-2", pointsPossible: 50, grade: null },
          { id: "exam-1", pointsPossible: 150, grade: { score: 120, excused: false } },
          { id: "exam-2", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const body = await (await POST(request({ assignmentId: "hw-2", score: 50 }), context)).json();
    expect(body.otherWorkPending).toBe(true);
  });

  it("only ever reads the course: one findFirst with the grade route's ownership checks", async () => {
    await POST(request({ assignmentId: "hw-2", score: 50 }), context);

    expect(mockCourseFindFirst).toHaveBeenCalledTimes(1);
    expect(mockCourseFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-1", userId: "user-1", isCurrent: true },
      }),
    );
  });

  it("requires an app session", async () => {
    const response = await POST(request({ assignmentId: "hw-2", score: 50 }, false), context);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockCourseFindFirst).not.toHaveBeenCalled();
  });

  it("returns 404 for a course that is not the student's current one", async () => {
    mockCourseFindFirst.mockResolvedValue(null);
    const response = await POST(request({ assignmentId: "hw-2", score: 50 }), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Current course not found." });
  });

  it("returns 404 for an assignment that is not in that course", async () => {
    const response = await POST(request({ assignmentId: "elsewhere-1", score: 10 }), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Assignment not found in this course." });
  });

  it("rejects a malformed body", async () => {
    const response = await POST(request("{not json"), context);
    expect(response.status).toBe(400);

    for (const body of [{}, { assignmentId: "", score: 5 }, { assignmentId: "hw-2" }, { assignmentId: "hw-2", score: "50" }, { assignmentId: "hw-2", score: Number.NaN }]) {
      const parsed = await POST(request(body), context);
      expect(parsed.status).toBe(400);
    }
  });

  it("rejects a score outside 0 to pointsPossible", async () => {
    let response = await POST(request({ assignmentId: "hw-2", score: -1 }), context);
    expect(response.status).toBe(400);
    response = await POST(request({ assignmentId: "hw-2", score: 50.5 }), context);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Enter a score from 0 to 50." });

    // The exact top of the range is allowed.
    response = await POST(request({ assignmentId: "hw-2", score: 50 }), context);
    expect(response.status).toBe(200);
  });

  it("refuses an already graded assignment with a reason and no number", async () => {
    const response = await POST(request({ assignmentId: "hw-1", score: 50 }), context);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.reason).toBe("already-graded");
    expect(body.error).toContain("already graded");
    expect(body.percentage).toBeUndefined();
  });

  it("refuses an excused assignment", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-2", pointsPossible: 50, grade: { score: null, excused: true } },
          { id: "exam-1", pointsPossible: 150, grade: { score: 120, excused: false } },
        ],
      }),
    );

    const response = await POST(request({ assignmentId: "hw-2", score: 40 }), context);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.reason).toBe("excused");
    expect(body.error).toContain("excused");
    expect(body.percentage).toBeUndefined();
  });

  it("refuses an assignment the grade engine would ignore", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "exam-1", category: "Exams" },
          ],
        },
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 45, excused: false } },
          { id: "extra-1", pointsPossible: 20, grade: null },
        ],
      }),
    );

    const response = await POST(request({ assignmentId: "extra-1", score: 15 }), context);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.reason).toBe("not-counted");
    expect(body.percentage).toBeUndefined();
  });

  it("refuses an assignment with no gradable points, whatever the score", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 45, excused: false } },
          { id: "note-1", pointsPossible: 0, grade: null },
          { id: "glitch-1", pointsPossible: Number.NaN, grade: null },
        ],
      }),
    );

    for (const assignmentId of ["note-1", "glitch-1"]) {
      for (const score of [0, -5, 3]) {
        const response = await POST(request({ assignmentId, score }), context);
        expect(response.status).toBe(409);
        const body = await response.json();
        expect(body.reason).toBe("not-gradable");
        expect(body.error).toContain("no points to grade against");
        expect(body.percentage).toBeUndefined();
      }
    }
  });

  it("refuses a what-if when the setup carries an unsupported rule, points course included", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: { ...setupRow, unsupportedRules: ["The lowest quiz score is dropped."] },
      }),
    );
    let response = await POST(request({ assignmentId: "hw-2", score: 40 }), context);
    expect(response.status).toBe(409);
    let body = await response.json();
    expect(body.reason).toBe("unsupported-rule");
    expect(body.percentage).toBeUndefined();

    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Quizzes", weight: 0 }],
          assignmentMappings: [{ assignmentId: "hw-2", category: "Quizzes" }],
          finalExamWeight: 100,
          unsupportedRules: ["Lowest quiz dropped"],
        },
      }),
    );
    response = await POST(request({ assignmentId: "hw-2", score: 40 }), context);
    expect(response.status).toBe(409);
    body = await response.json();
    expect(body.reason).toBe("unsupported-rule");
  });

  it("opts out of caching", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});
