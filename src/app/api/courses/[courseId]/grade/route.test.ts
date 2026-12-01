import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockVerifyAccessToken, mockUserFindUnique, mockCourseFindFirst } = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindFirst: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique },
    course: { findFirst: mockCourseFindFirst },
  },
}));

import { GET, dynamic } from "./route";

const EXPECTED_SELECT = {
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
};

function request(withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/courses/course-1/grade", { headers });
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

function courseRow(overrides: { gradeSetup?: unknown; assignments?: unknown } = {}) {
  return {
    id: "course-1",
    name: "Algorithms",
    courseCode: "CS-341",
    term: "Fall 2026",
    gradeSetup: "gradeSetup" in overrides ? overrides.gradeSetup : setupRow,
    assignments: "assignments" in overrides ? overrides.assignments : [],
  };
}

const weightedAssignments = [
  { id: "hw-1", pointsPossible: 50, grade: { score: 45 } },
  { id: "hw-2", pointsPossible: 50, grade: { score: 36 } },
  { id: "exam-1", pointsPossible: 150, grade: { score: 120 } },
];

describe("GET /api/courses/[courseId]/grade", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
    mockCourseFindFirst.mockReset().mockResolvedValue(courseRow({ assignments: weightedAssignments }));
  });

  it("returns the overall weighted percentage and the per-category breakdown", async () => {
    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Homework: 81/100 = 81%, Exams: 120/150 = 80%, overall (81*40 + 80*60)/100 = 80.4.
    // Shares: hw-1 and hw-2 split Homework's 40 evenly; exam-1 carries all of Exams' 60.
    expect(body).toEqual({
      course: { id: "course-1", name: "Algorithms", courseCode: "CS-341", term: "Fall 2026" },
      setupConfirmed: true,
      setupSource: "student",
      engine: "weighted",
      letter: "B",
      letterTier: "good",
      grade: { status: "calculated", percentage: 80.4 },
      progress: { earned: 80.4, graded: 100, best: 80.4, bestLetter: "B", bestLetterTier: "good" },
      breakdown: [
        { category: "Homework", weight: 40, percentage: 81, pointsEarned: 81, pointsPossible: 100, gradedCount: 2, ungradedCount: 0 },
        { category: "Exams", weight: 60, percentage: 80, pointsEarned: 120, pointsPossible: 150, gradedCount: 1, ungradedCount: 0 },
      ],
      finalExam: { status: "no-final" },
      remainingWork: { status: "no-remaining" },
      shares: [
        { assignmentId: "hw-1", share: 20, category: "Homework" },
        { assignmentId: "hw-2", share: 20, category: "Homework" },
        { assignmentId: "exam-1", share: 60, category: "Exams" },
      ],
    });
  });

  it("carries the letter the saved cutoffs give the calculated grade, an exact boundary included", async () => {
    // Homework: 90%, Exams: 90%, overall 90 — exactly the A cutoff.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 45 } },
          { id: "hw-2", pointsPossible: 50, grade: { score: 45 } },
          { id: "exam-1", pointsPossible: 150, grade: { score: 135 } },
        ],
      }),
    );

    const body = await (await GET(request(), context)).json();

    expect(body.grade).toEqual({ status: "calculated", percentage: 90 });
    expect(body.letter).toBe("A");
  });

  it("reports no letter when the grade cannot be calculated or no comparable cutoff is met", async () => {
    // A setup with no cutoff at all can still grade, but carries no letter with it.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({ gradeSetup: null, assignments: [{ id: "hw-1", pointsPossible: 10, grade: { score: 9 } }] }),
    );
    let body = await (await GET(request(), context)).json();
    expect(body.grade).toEqual({ status: "calculated", percentage: 90 });
    expect(body.letter).toBeNull();

    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: null },
          { id: "exam-1", pointsPossible: 150, grade: { score: null } },
        ],
      }),
    );
    body = await (await GET(request(), context)).json();
    expect(body.grade).toEqual({ status: "insufficient-data" });
    expect(body.letter).toBeNull();
  });

  it("loads the course, its setup, and its graded assignments in one query", async () => {
    await GET(request(), context);

    expect(mockCourseFindFirst).toHaveBeenCalledTimes(1);
    expect(mockCourseFindFirst).toHaveBeenCalledWith({
      where: { id: "course-1", userId: "user-1", isCurrent: true },
      select: EXPECTED_SELECT,
    });
  });

  it("returns a percentage with an empty breakdown for a points-based course with no setup", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: null,
        assignments: [
          { id: "hw-1", pointsPossible: 10, grade: { score: 9 } },
          { id: "proj-1", pointsPossible: 30, grade: { score: 21 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      course: { id: "course-1", name: "Algorithms", courseCode: "CS-341", term: "Fall 2026" },
      setupConfirmed: false,
      setupSource: null,
      engine: "points",
      letter: null,
      letterTier: null,
      grade: { status: "calculated", percentage: 75 },
      progress: null,
      breakdown: [],
      finalExam: { status: "no-final" },
      remainingWork: { status: "no-remaining" },
      shares: [
        { assignmentId: "hw-1", share: 25, category: null },
        { assignmentId: "proj-1", share: 75, category: null },
      ],
    });
  });

  it("grades a course with extra credit above 100 instead of refusing it", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 45 } },
          { id: "exam-1", pointsPossible: 100, grade: { score: 110 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Homework: 90%, Exams: 110%, overall (90*40 + 110*60)/100 = 102.
    expect(body.grade).toEqual({ status: "calculated", percentage: 102 });
    expect(body.engine).toBe("weighted");
    expect(body.breakdown).toEqual([
      { category: "Homework", weight: 40, percentage: 90, pointsEarned: 45, pointsPossible: 50, gradedCount: 1, ungradedCount: 0 },
      { category: "Exams", weight: 60, percentage: 110, pointsEarned: 110, pointsPossible: 100, gradedCount: 1, ungradedCount: 0 },
    ]);
  });

  it("returns insufficient-data, with an all-null breakdown, when nothing is graded yet", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: null },
          { id: "exam-1", pointsPossible: 150, grade: { score: null } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      course: { id: "course-1", name: "Algorithms", courseCode: "CS-341", term: "Fall 2026" },
      setupConfirmed: true,
      setupSource: "student",
      engine: "weighted",
      letter: null,
      letterTier: null,
      grade: { status: "insufficient-data" },
      progress: null,
      breakdown: [
        { category: "Homework", weight: 40, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
        { category: "Exams", weight: 60, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
      ],
      finalExam: { status: "no-final" },
      // Nothing is graded yet, but the average on what's left is still
      // answerable: the exams sit at 0% before anything is graded and a
      // perfect average reaches 100.
      remainingWork: {
        status: "solved",
        results: [
          { letter: "A", status: "needed", percent: 90 },
          { letter: "B", status: "needed", percent: 80 },
        ],
        count: 2,
        singleTitle: null,
        missingCategories: [],
      },
      // hw-2 is mapped but has no assignment row, so hw-1 carries all of Homework's 40.
      shares: [
        { assignmentId: "hw-1", share: 40, category: "Homework" },
        { assignmentId: "exam-1", share: 60, category: "Exams" },
      ],
    });
  });

  it("keeps a category with nothing graded distinct from a category that scored zero", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        assignments: [
          { id: "hw-1", pointsPossible: 50, grade: { score: 0 } },
          { id: "exam-1", pointsPossible: 150, grade: { score: null } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.grade).toEqual({ status: "calculated", percentage: 0 });
    expect(body.breakdown).toEqual([
      { category: "Homework", weight: 40, percentage: 0, pointsEarned: 0, pointsPossible: 50, gradedCount: 1, ungradedCount: 0 },
      { category: "Exams", weight: 60, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
    ]);
  });

  it("refuses a points-based course whose saved setup carries an unsupported rule", async () => {
    // No category has weight, so the points engine is chosen; the stored "drop the lowest
    // quiz" rule must still stop a confident number, because the points engine never sees
    // the setup.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Quizzes", weight: 0 }],
          assignmentMappings: [{ assignmentId: "hw-1", category: "Quizzes" }],
          finalExamWeight: 100,
          unsupportedRules: ["Lowest quiz dropped"],
        },
        assignments: [{ id: "hw-1", pointsPossible: 10, grade: { score: 9 } }],
      }),
    );

    const body = await (await GET(request(), context)).json();

    expect(body.engine).toBe("points");
    expect(body.grade).toEqual({ status: "unsupported", reason: "unsupported-rule" });
    // The rule would be invisible to the points math, so even a paper share is
    // refused; the category label survives.
    expect(body.shares).toEqual([{ assignmentId: "hw-1", share: null, category: "Quizzes" }]);
    // The remaining-work average is refused the same way, no number included.
    expect(body.remainingWork).toEqual({ status: "unsupported", reason: "unsupported-rule" });
  });

  it("reports null shares for a weighted course whose setup carries a rule", async () => {
    // "Drop the lowest quiz" reshuffles every slice the weighted math reports,
    // so the confident "worth 20% of your grade" figure must go stale too.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: { ...setupRow, unsupportedRules: ["The lowest quiz score is dropped."] },
        assignments: weightedAssignments,
      }),
    );

    const body = await (await GET(request(), context)).json();

    expect(body.grade).toEqual({ status: "unsupported", reason: "unsupported-rule" });
    expect(body.remainingWork).toEqual({ status: "unsupported", reason: "unsupported-rule" });
    expect(body.shares).toEqual([
      { assignmentId: "hw-1", share: null, category: "Homework" },
      { assignmentId: "hw-2", share: null, category: "Homework" },
      { assignmentId: "exam-1", share: null, category: "Exams" },
    ]);
  });

  it("refuses the final exam question too when the setup carries an unsupported rule", async () => {
    // The grade itself is already refused; the final exam box must not sneak a
    // confident "needed" score out the other door.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Quizzes", weight: 0 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Quizzes" },
            { assignmentId: "hw-2", category: "Quizzes" },
          ],
          finalExamWeight: 100,
          cutoffs: { A: 90 },
          classDetails: { finalExamAssignmentId: "hw-2" },
          unsupportedRules: ["Lowest quiz dropped"],
        },
        assignments: [
          { id: "hw-1", pointsPossible: 10, grade: { score: 9 } },
          { id: "hw-2", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const body = await (await GET(request(), context)).json();

    expect(body.engine).toBe("weighted");
    expect(body.grade).toEqual({ status: "unsupported", reason: "unsupported-rule" });
    expect(body.finalExam).toEqual({ status: "unsupported" });
  });

  it("grades a picked final as its own category instead of inside its mapped one", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          classDetails: { finalExamAssignmentId: "final-1" },
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 70 } },
          { id: "final-1", pointsPossible: 100, grade: { score: 100 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Homework: 70/100 = 70% at 70, for the final exam weight of 30, and the final earns 100%:
    // the syllabus's 70/30 split reads (70*0.7 + 30*1.0) = 79, not 50.
    expect(body.engine).toBe("weighted");
    expect(body.grade).toEqual({ status: "calculated", percentage: 79 });
    expect(body.breakdown).toEqual([
      { category: "Homework", weight: 70, percentage: 70, pointsEarned: 70, pointsPossible: 100, gradedCount: 1, ungradedCount: 0 },
      { category: "Final exam", weight: 30, percentage: 100, pointsEarned: 100, pointsPossible: 100, gradedCount: 1, ungradedCount: 0 },
    ]);
  });

  it("grades homework only while the picked final is still ungraded", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          classDetails: { finalExamAssignmentId: "final-1" },
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 70 } },
          { id: "final-1", pointsPossible: 100, grade: { score: null } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Only homework is graded, so its 70% is the grade: the ungraded final never acts like
    // a zero there. Progress says 49 of 100 points are earned so far (70% of homework's 70)
    // and full marks on the final would finish at 79.
    expect(body.grade).toEqual({ status: "calculated", percentage: 70 });
    expect(body.progress).toEqual({ earned: 49, graded: 70, best: 79, bestLetter: null, bestLetterTier: null });
    expect(body.letter).toBeNull();
    expect(body.breakdown).toEqual([
      { category: "Homework", weight: 70, percentage: 70, pointsEarned: 70, pointsPossible: 100, gradedCount: 1, ungradedCount: 0 },
      { category: "Final exam", weight: 30, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
    ]);
  });

  it("grades a setup whose only positive weight was the final exam weight as weighted", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Homework", weight: 0 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 100,
          classDetails: { finalExamAssignmentId: "final-1" },
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: null } },
          { id: "final-1", pointsPossible: 100, grade: { score: 90 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Folding the 100 into a Final exam category gives the setup a usable weight, so the
    // weighted engine runs and the final's own score is the grade.
    expect(body.engine).toBe("weighted");
    expect(body.grade).toEqual({ status: "calculated", percentage: 90 });
    expect(body.breakdown).toEqual([
      { category: "Homework", weight: 0, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
      { category: "Final exam", weight: 100, percentage: 90, pointsEarned: 90, pointsPossible: 100, gradedCount: 1, ungradedCount: 0 },
    ]);
  });

  it("grades with the points engine when the saved setup has no usable category weights", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: { ...setupRow, categories: [{ name: "Homework", weight: 0 }], finalExamWeight: 100 },
        assignments: [
          { id: "hw-1", pointsPossible: 10, grade: { score: 9 } },
          { id: "hw-2", pointsPossible: 30, grade: { score: 21 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      course: { id: "course-1", name: "Algorithms", courseCode: "CS-341", term: "Fall 2026" },
      setupConfirmed: true,
      setupSource: "student",
      engine: "points",
      letter: null,
      letterTier: null,
      grade: { status: "calculated", percentage: 75 },
      progress: null,
      breakdown: [],
      finalExam: { status: "no-final" },
      remainingWork: { status: "no-remaining" },
      shares: [
        { assignmentId: "hw-1", share: 25, category: null },
        { assignmentId: "hw-2", share: 75, category: null },
      ],
    });
  });

  it("adds what the final exam is worth for each letter when the setup picked one", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [
            { name: "Homework", weight: 40 },
            { name: "Final Exam", weight: 60 },
          ],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Final Exam" },
          ],
          finalExamWeight: 0,
          cutoffs: { A: 90 },
          classDetails: { finalExamAssignmentId: "final-1" },
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 80 } },
          { id: "final-1", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.finalExam).toEqual({
      status: "solved",
      // Homework: 80%, Final Exam: 60% weight, so an A needs 32 + 0.6x >= 90,
      // that is 96.67 points of the 100-point final, rounded up.
      results: [{ letter: "A", status: "needed", score: 96.67, percent: 96.7 }],
      otherWorkPending: false,
    });
  });

  it("does not solve for a final whose weight is held outside the categories", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [{ name: "Homework", weight: 40 }],
          assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
          finalExamWeight: 60,
          cutoffs: { A: 90, B: 80 },
          classDetails: { finalExamAssignmentId: "final-1" },
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 80 } },
          { id: "final-1", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(body.finalExam).toEqual({ status: "final-not-counted" });
    // The final's 60 points of weight are assigned to no assignment after
    // normalizing, so an average on the rest would be invented too.
    expect(body.remainingWork).toEqual({ status: "unsupported", reason: "unassigned-weight" });
  });

  it("solves for a final whose weight is folded into its own category", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          cutoffs: { A: 90, B: 80 },
          classDetails: { finalExamAssignmentId: "final-1" },
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 90 } },
          { id: "final-1", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Homework: 90% at 70. A perfect final reaches 93, so an A needs
    // 63 + 0.3x >= 90, that is 90 of the 100 points; a B needs 56.67.
    expect(body.finalExam).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", score: 90, percent: 90 },
        { letter: "B", status: "needed", score: 56.67, percent: 56.7 },
      ],
      otherWorkPending: false,
    });
    // The normalized setup feeds the shares too: the final carries the 30 the
    // syllabus gave it, instead of every share collapsing to null.
    expect(body.shares).toEqual([
      { assignmentId: "hw-1", share: 70, category: "Homework" },
      { assignmentId: "final-1", share: 30, category: "Final exam" },
    ]);
  });

  it("reports an already graded final whose weight is folded into its own category", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          cutoffs: { A: 90, B: 80 },
          classDetails: { finalExamAssignmentId: "final-1" },
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", pointsPossible: 100, grade: { score: 70 } },
          { id: "final-1", pointsPossible: 100, grade: { score: 85 } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.finalExam).toEqual({ status: "already-graded" });
  });

  it("prices the average needed on everything left for each letter, D included", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [
            { name: "Homework", weight: 40 },
            { name: "Exams", weight: 60 },
          ],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "exam-1", category: "Exams" },
            { assignmentId: "exam-2", category: "Exams" },
          ],
          finalExamWeight: 0,
          cutoffs: { A: 91, B: 82, D: 64 },
          classDetails: {},
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", title: "Homework 1", pointsPossible: 50, grade: { score: 45 } },
          { id: "exam-1", title: "Midterm 1", pointsPossible: 100, grade: null },
          { id: "exam-2", title: "Midterm 2", pointsPossible: 100, grade: { score: null, excused: false } },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // Homework sits at 90% (worth 40% of the course), and the two ungraded
    // exams carry the other 60%, so the grade is 36 + 60p: an A=91 needs a
    // 91.7% average on what's left, a B=82 76.7%, and a D=64 46.7%.
    expect(body.remainingWork).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 91.7 },
        { letter: "B", status: "needed", percent: 76.7 },
        { letter: "D", status: "needed", percent: 46.7 },
      ],
      count: 2,
      singleTitle: null,
      missingCategories: [],
    });
  });

  it("counts a category with no posted work in the remaining-work average as a synthetic stand-in", async () => {
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          categories: [
            { name: "Homework", weight: 60 },
            { name: "Final", weight: 40 },
          ],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: { A: 90, B: 30 },
          classDetails: {},
          confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
        },
        assignments: [
          { id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 100 } },
          { id: "hw-2", title: "Homework 2", pointsPossible: 100, grade: null },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    // The engines renormalize over graded categories, so without a stand-in
    // the final's 40% of weight would silently vanish and the answer would be
    // 80% for an A. The honest grade is 30 + 70p: an A needs 85.8%.
    expect(body.remainingWork).toEqual({
      status: "solved",
      results: [
        { letter: "A", status: "needed", percent: 85.8 },
        { letter: "B", status: "secured" },
      ],
      count: 1,
      singleTitle: "Homework 2",
      missingCategories: ["Final"],
    });
  });

  it("refuses the remaining-work average when a confirmed setup holds a weight no assignment owns", async () => {
    // No category carries weight, so the points engine still grades the
    // course — but the 100 points of weight parked in finalExamWeight with no
    // final picked belong to no assignment, and no average can account for
    // them, so the remaining-work question is refused without a number.
    mockCourseFindFirst.mockResolvedValue(
      courseRow({
        gradeSetup: {
          ...setupRow,
          categories: [{ name: "Homework", weight: 0 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "quiz-1", category: "Homework" },
          ],
          finalExamWeight: 100,
          cutoffs: { B: 62, D: 45 },
        },
        assignments: [
          { id: "hw-1", title: "Homework 1", pointsPossible: 30, grade: { score: 15 } },
          { id: "quiz-1", title: "Quiz 1", pointsPossible: 20, grade: null },
        ],
      }),
    );

    const response = await GET(request(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.engine).toBe("points");
    expect(body.grade).toEqual({ status: "calculated", percentage: 50 });
    expect(body.remainingWork).toEqual({ status: "unsupported", reason: "unassigned-weight" });
  });

  it("does not return another user's or a non-current course", async () => {
    mockCourseFindFirst.mockResolvedValue(null);
    const response = await GET(request(), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Current course not found." });
  });

  it("requires an app session", async () => {
    const response = await GET(request(false), context);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockCourseFindFirst).not.toHaveBeenCalled();
  });

  it("opts out of caching", () => {
    expect(dynamic).toBe("force-dynamic");
  });
});
