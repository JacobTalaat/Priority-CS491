import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCourseFindMany, mockItemStateFindMany, mockSavedPlansFindMany } = vi.hoisted(() => ({
  mockCourseFindMany: vi.fn(),
  mockItemStateFindMany: vi.fn(),
  mockSavedPlansFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    course: { findMany: mockCourseFindMany },
    itemState: { findMany: mockItemStateFindMany },
    assignmentPlan: { findMany: mockSavedPlansFindMany },
  },
}));

import { loadOpenWork } from "./ranking-data";
import { planInputHash } from "./plan-cache";
import { reasonFor } from "./item-reason";
import { rankOpenWork, type OpenWorkItem, type RankedItem } from "./ranking";

// 12:30 PM EDT on Wednesday 2026-10-14.
const NOW = new Date("2026-10-14T16:30:00.000Z");

function assignment(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Work ${id}`,
    htmlUrl: null,
    dueAt: null,
    hasDueDate: false,
    pointsPossible: 50,
    grade: null,
    ...overrides,
  };
}

describe("loadOpenWork", () => {
  beforeEach(() => {
    mockCourseFindMany.mockReset().mockResolvedValue([]);
    mockItemStateFindMany.mockReset().mockResolvedValue([]);
    mockSavedPlansFindMany.mockReset().mockResolvedValue([]);
  });

  it("queries only the user's current courses", async () => {
    await loadOpenWork("user-1", NOW);

    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(mockCourseFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", isCurrent: true } }),
    );
  });

  it("ranks assignments of a weighted course by the shares the setup implies", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: {},
          classDetails: {},
        },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            htmlUrl: "https://canvas.example.edu/courses/1/assignments/hw-1",
            hasDueDate: true,
          }),
          assignment("hw-2", {
            title: "Quiz",
            dueAt: new Date("2026-10-14T18:00:00-04:00"),
            hasDueDate: true,
            grade: { score: 48 },
          }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // Homework splits evenly, and the graded quiz is dropped from the list.
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toEqual({
      assignmentId: "hw-1",
      courseId: "course-1",
      courseName: "Algorithms",
      title: "Problem set",
      htmlUrl: "https://canvas.example.edu/courses/1/assignments/hw-1",
      dueAt: new Date("2026-10-14T17:00:00-04:00"),
      share: 50,
      hours: null,
      planSteps: null,
      graded: false,
      dueDay: "2026-10-14",
      overdue: false,
      score: 50,
      boundary: null,
    });
  });

  it("breaks equal-share ties by title while no plans are saved", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-a", category: "Homework" },
            { assignmentId: "hw-z", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: {},
          classDetails: {},
        },
        assignments: [
          assignment("hw-a", {
            title: "Zebra",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("hw-z", {
            title: "Aardvark",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => [entry.title, entry.hours])).toEqual([
      ["Aardvark", null],
      ["Zebra", null],
    ]);
    expect(mockSavedPlansFindMany).toHaveBeenCalledTimes(1);
  });

  it("makes a saved plan's total the hours and lets it reorder equal-share ties", async () => {
    const course = {
      id: "course-1",
      name: "Algorithms",
      gradeSetup: {
        categories: [{ name: "Homework", weight: 100 }],
        assignmentMappings: [
          { assignmentId: "hw-a", category: "Homework" },
          { assignmentId: "hw-z", category: "Homework" },
        ],
        finalExamWeight: 0,
        cutoffs: {},
        classDetails: {},
      },
      assignments: [
        assignment("hw-a", {
          title: "Zebra",
          dueAt: new Date("2026-10-14T17:00:00-04:00"),
          hasDueDate: true,
        }),
        assignment("hw-z", {
          title: "Aardvark",
          dueAt: new Date("2026-10-14T17:00:00-04:00"),
          hasDueDate: true,
        }),
      ],
    };
    mockCourseFindMany.mockResolvedValue([course]);
    // 90 planned minutes = 1.5 hours. Half the grade on each item: the planned
    // one is slower to finish, so it must drop behind the unplanned twin.
    const planHash = planInputHash({
      title: "Aardvark",
      description: null,
      dueAt: new Date("2026-10-14T17:00:00-04:00"),
      hasDueDate: true,
      pointsPossible: 50,
      hoursAvailable: null,
    });
    mockSavedPlansFindMany.mockResolvedValue([
      {
        assignmentId: "hw-z",
        totalMinutes: 90,
        inputHash: planHash,
        steps: [
          { title: "Skim the brief", minutes: 20 },
          { title: "Draft the outline", minutes: 50 },
          { title: "Review and submit", minutes: 20 },
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => [entry.title, entry.hours, entry.score])).toEqual([
      ["Zebra", null, 50],
      ["Aardvark", 1.5, 50 / 1.5],
    ]);
    expect(ranked[0].planSteps).toBeNull();
    expect(ranked[1].planSteps).toEqual([
      { title: "Skim the brief", minutes: 20 },
      { title: "Draft the outline", minutes: 50 },
      { title: "Review and submit", minutes: 20 },
    ]);
    expect(mockSavedPlansFindMany).toHaveBeenCalledTimes(1);
    expect(mockSavedPlansFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { assignmentId: true, totalMinutes: true, inputHash: true, steps: true },
    });
  });

  it("ignores a plan whose hash no longer matches the assignment", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [
          assignment("hw-old", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
        ],
      },
    ]);
    // The plan row was made for a different description than Canvas now has,
    // so its hours are not this assignment's plan and must be ignored.
    mockSavedPlansFindMany.mockResolvedValue([
      {
        assignmentId: "hw-old",
        totalMinutes: 120,
        inputHash: planInputHash({
          title: "Problem set",
          description: "An older Canvas description",
          dueAt: new Date("2026-10-14T17:00:00-04:00"),
          hasDueDate: true,
          pointsPossible: 50,
          hoursAvailable: null,
        }),
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked[0]).toMatchObject({ assignmentId: "hw-old", hours: null, score: 100, planSteps: null });
  });

  it("keeps a matching plan's hours but carries no steps when the steps blob is broken", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [assignment("hw-1", { title: "Problem set" })],
      },
    ]);
    mockSavedPlansFindMany.mockResolvedValue([
      {
        assignmentId: "hw-1",
        totalMinutes: 120,
        inputHash: planInputHash({
          title: "Problem set",
          description: null,
          dueAt: null,
          hasDueDate: false,
          pointsPossible: 50,
          hoursAvailable: null,
        }),
        steps: [{ title: "Only one step", minutes: 120 }],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked[0]).toMatchObject({ hours: 2, planSteps: null });
  });

  it("logs and keeps ranking without hours when the plan query fails", async () => {
    const couldNotRank = vi.spyOn(console, "error").mockImplementation(() => {});
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [assignment("hw-1", { title: "Problem set" })],
      },
    ]);
    mockSavedPlansFindMany.mockRejectedValue(new Error("database down"));

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-1", hours: null, score: 100 });
    expect(couldNotRank).toHaveBeenCalledWith("ranking: saved plan hours unavailable");
    couldNotRank.mockRestore();
  });

  it("falls back to points shares when the saved setup does not validate", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: { categories: [] },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
            pointsPossible: 10,
          }),
          assignment("hw-2", { pointsPossible: 30 }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // 10 of 40 points = 25%.
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-1", share: 25, score: 25 });
  });

  it("treats an assignment with hasDueDate false as having no due date, even with a dueAt", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [
          assignment("undated", {
            title: "Paper",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: false,
          }),
          assignment("dated", {
            title: "Lab",
            dueAt: new Date("2026-10-14T18:00:00-04:00"),
            hasDueDate: true,
          }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => [entry.assignmentId, entry.dueDay, entry.dueAt])).toEqual([
      ["dated", "2026-10-14", new Date("2026-10-14T18:00:00-04:00")],
      ["undated", null, null],
    ]);
  });

  it("leaves out work the student already handed in, even before a grade lands", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [
          assignment("handed-in", {
            title: "Essay",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
            grade: { score: null, submittedAt: new Date("2026-10-13T22:00:00Z"), excused: false },
          }),
          assignment("open", {
            title: "Lab",
            dueAt: new Date("2026-10-14T18:00:00-04:00"),
            hasDueDate: true,
          }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => [entry.assignmentId, entry.dueAt, entry.graded])).toEqual([
      ["open", new Date("2026-10-14T18:00:00-04:00"), false],
    ]);
  });

  it("leaves out excused work", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [
          assignment("excused", {
            title: "Discussion post",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
            grade: { score: null, submittedAt: null, excused: true },
          }),
          assignment("open", {
            title: "Lab",
            dueAt: new Date("2026-10-14T18:00:00-04:00"),
            hasDueDate: true,
          }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["open"]);
  });

  it("selects the fields it needs to spot handed-in and excused grades", async () => {
    await loadOpenWork("user-1", NOW);

    const select = mockCourseFindMany.mock.calls[0][0].select;
    expect(select.assignments.select.grade.select).toEqual({
      score: true,
      submittedAt: true,
      excused: true,
    });
  });

  it("returns nothing and does not blow up when a course has no assignments", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: null,
        assignments: [],
      },
    ]);

    await expect(loadOpenWork("user-1", NOW)).resolves.toEqual([]);
  });

  it("flags open items at risk of dropping below a letter cutoff", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: { A: 90, F: 0 },
          classDetails: {},
        },
        assignments: [
          assignment("hw-1", { title: "Problem set" }),
          assignment("hw-2", { title: "Quiz", grade: { score: 45 } }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // 45 of 50 points = 90%, so the open work could drop the grade below an A.
    expect(ranked).toHaveLength(1);
    expect(ranked[0].boundary).toEqual({
      letter: "A",
      cutoff: 90,
      direction: "at-risk",
      distance: 0,
    });
  });

  it("gives no flags when the grade cannot be calculated", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
          finalExamWeight: 0,
          cutoffs: { A: 90 },
          classDetails: {},
        },
        assignments: [assignment("hw-1", { title: "Problem set" })],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // Nothing graded yet: the percentage is unknown, so no flag is honest.
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-1", boundary: null });
  });

  it("gives no flag to an item with zero share, even when the course would flag", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-done", category: "Homework" },
            { assignmentId: "hw-zero", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: { A: 99, F: 0 },
          classDetails: {},
        },
        assignments: [
          assignment("hw-done", { title: "Quiz", pointsPossible: 100, grade: { score: 100 } }),
          assignment("hw-zero", { title: "Attendance check", pointsPossible: 0 }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // The course sits at 100%, a point from losing the A- (99 cutoff), but a
    // zero-point item cannot move the grade either way.
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-zero", share: 0, boundary: null });
  });

  it("gives no flags while a final exam weight sits outside the categories", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
          ],
          finalExamWeight: 30,
          cutoffs: { A: 90 },
          classDetails: {},
        },
        assignments: [
          assignment("hw-1", { title: "Problem set" }),
          assignment("hw-2", { title: "Quiz", grade: { score: 45 } }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // 90% so far, but the final is 30% of the real grade and ungraded, so any
    // cutoff flag would be provisional.
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-1", boundary: null });
  });

  it("gives no flags to a points course with unsupported rules", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 0 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
          ],
          finalExamWeight: 100,
          cutoffs: { A: 90, F: 0 },
          classDetails: {},
          unsupportedRules: ["Lowest quiz dropped"],
        },
        assignments: [
          assignment("hw-1", { title: "Problem set" }),
          assignment("hw-2", { title: "Quiz", grade: { score: 45 } }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // The points engine grades 45/50 = 90%, right at the A cutoff, but the
    // rule the syllabus states makes the grade unsupported, so no flag — and
    // no confident share either: the rule would reshuffle the slices the
    // points math, which never sees the setup, reports.
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ assignmentId: "hw-1", share: null, boundary: null });
    // The reason line must not quote a grade share the setup takes away.
    expect(reasonFor(ranked[0], NOW)).not.toMatch(/percent/);
    expect(reasonFor(ranked[0], NOW)).toBe("No due date");
  });

  it("does not let an unsupported course's paper share outrank the same-day work it really should trail", async () => {
    // Two items due today: one in a healthy course whose real share is a third
    // of the grade, and one in a course where a paper share of 50 would come
    // out of weighted math that "drop the lowest quiz" invalidates. The
    // healthy item keeps its computed rank; the unsupported one never carries
    // a share that could race it to the top.
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
            { assignmentId: "hw-3", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: {},
          classDetails: {},
          unsupportedRules: [],
        },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            pointsPossible: 100,
            dueAt: new Date("2026-10-14T13:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("hw-2", { title: "Quiz", pointsPossible: 100, grade: { score: 80 } }),
          assignment("hw-3", { title: "Lab", pointsPossible: 100, grade: { score: 90 } }),
        ],
      },
      {
        id: "course-2",
        name: "Statistics",
        gradeSetup: {
          categories: [{ name: "Quizzes", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "stat-1", category: "Quizzes" },
            { assignmentId: "stat-2", category: "Quizzes" },
          ],
          finalExamWeight: 0,
          cutoffs: {},
          classDetails: {},
          unsupportedRules: ["The lowest quiz score is dropped."],
        },
        assignments: [
          assignment("stat-1", {
            title: "Quiz",
            pointsPossible: 100,
            dueAt: new Date("2026-10-15T00:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("stat-2", { title: "Prelab", pointsPossible: 100, grade: { score: 70 } }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["hw-1", "stat-1"]);
    expect(ranked[0]).toMatchObject({
      share: expect.closeTo(33.33, 2),
      score: expect.closeTo(33.33, 2),
    });
    // The unsupported item still appears, but with no share and no score a
    // "drop the lowest quiz" rule could have inflated.
    expect(ranked[1]).toMatchObject({ share: null, score: null, boundary: null });
  });

  it("gives a picked final its own share and flags from the folded setup", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
            { assignmentId: "hw-3", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          cutoffs: { "A-": 90 },
          classDetails: { finalExamAssignmentId: "final-1" },
        },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("hw-2", { title: "Quiz", pointsPossible: 40 }),
          assignment("hw-3", { title: "Lab", grade: { score: 45 } }),
          assignment("final-1", { title: "Final exam", pointsPossible: 100 }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // The fold moves the final into its own 30% category, so its share is 30
    // and the homework shares (25 + 20 here, plus the skipped 25 on the graded
    // lab) sum to the category's 70, instead of all being null before folding.
    const byId = new Map(ranked.map((entry) => [entry.assignmentId, entry]));
    expect(byId.get("final-1")?.share).toBe(30);
    expect(byId.get("hw-1")?.share).toBe(25);
    expect(byId.get("hw-2")?.share).toBe(20);
    // 45 of 50 points = 90% in the only graded category, which the fold leaves
    // as the homework 70% slice: the flag comes from the folded grade.
    expect(byId.get("hw-1")?.boundary).toEqual({
      letter: "A-",
      cutoff: 90,
      direction: "at-risk",
      distance: 0,
    });
  });

  it("still gives null shares when the final weight sits outside the categories unpicked", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 70 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "final-1", category: "Homework" },
          ],
          finalExamWeight: 30,
          cutoffs: { "A-": 90 },
          classDetails: {},
        },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("final-1", { title: "Final exam", pointsPossible: 100 }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // Without a picked final the fold cannot normalise the setup, so the 30%
    // slice belongs to no assignment and unknown shares stay honest.
    const byId = new Map(ranked.map((entry) => [entry.assignmentId, entry]));
    expect(byId.get("hw-1")?.share).toBeNull();
    expect(byId.get("final-1")?.share).toBeNull();
  });

  it("adds flags after ranking, leaving the order and scores identical", async () => {
    mockCourseFindMany.mockResolvedValue([
      {
        id: "course-1",
        name: "Algorithms",
        gradeSetup: {
          categories: [{ name: "Homework", weight: 100 }],
          assignmentMappings: [
            { assignmentId: "hw-1", category: "Homework" },
            { assignmentId: "hw-2", category: "Homework" },
            { assignmentId: "hw-3", category: "Homework" },
          ],
          finalExamWeight: 0,
          cutoffs: { "A-": 89 },
          classDetails: {},
        },
        assignments: [
          assignment("hw-1", {
            title: "Problem set",
            dueAt: new Date("2026-10-14T18:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("hw-2", {
            title: "Quiz",
            dueAt: new Date("2026-10-14T17:00:00-04:00"),
            hasDueDate: true,
          }),
          assignment("hw-3", { title: "Lab", grade: { score: 44.5 } }),
        ],
      },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    // hw-1 and hw-2 sit next to an A- cutoff of 89: the category is 44.5 of 50
    // points, so 89% exactly, and both carry a flag while ranking on shares
    // (50 each of the 150-point category, the graded lab included).
    const plain = rankOpenWork(
      [
        {
          assignmentId: "hw-1",
          courseId: "course-1",
          courseName: "Algorithms",
          title: "Problem set",
          dueAt: new Date("2026-10-14T18:00:00-04:00"),
          share: 33.3333333333,
          hours: null,
          graded: false,
        },
        {
          assignmentId: "hw-2",
          courseId: "course-1",
          courseName: "Algorithms",
          title: "Quiz",
          dueAt: new Date("2026-10-14T17:00:00-04:00"),
          share: 33.3333333333,
          hours: null,
          graded: false,
        },
      ] satisfies OpenWorkItem[],
      NOW,
    );
    const withoutFlags = (entry: RankedItem): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(entry).filter(([key]) => key !== "boundary" && key !== "htmlUrl" && key !== "planSteps"),
      );
    expect(ranked.map(withoutFlags)).toEqual(plain.map(withoutFlags));
    expect(ranked.map((entry) => entry.boundary)).toEqual([
      { letter: "A-", cutoff: 89, direction: "at-risk", distance: 0 },
      { letter: "A-", cutoff: 89, direction: "at-risk", distance: 0 },
    ]);
  });
});

describe("loadOpenWork hides done and skipped items", () => {
  function course(...assignmentIds: string[]) {
    return {
      id: "course-1",
      name: "Algorithms",
      gradeSetup: null,
      assignments: assignmentIds.map((id) => assignment(id)),
    };
  }

  beforeEach(() => {
    mockCourseFindMany.mockReset().mockResolvedValue([]);
    mockItemStateFindMany.mockReset().mockResolvedValue([]);
    mockSavedPlansFindMany.mockReset().mockResolvedValue([]);
  });

  it("loads the item states in one extra query, not one per item", async () => {
    mockCourseFindMany.mockResolvedValue([course("a", "b", "c", "d")]);

    await loadOpenWork("user-1", NOW);

    expect(mockItemStateFindMany).toHaveBeenCalledTimes(1);
    expect(mockItemStateFindMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
  });

  it("leaves out an item the student marked done, even before a grade lands", async () => {
    mockCourseFindMany.mockResolvedValue([course("done", "open")]);
    mockItemStateFindMany.mockResolvedValue([
      { userId: "user-1", assignmentId: "done", status: "done", skippedDay: null, updatedAt: NOW },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["open"]);
  });

  it("leaves out an item skipped for today, in New York", async () => {
    mockCourseFindMany.mockResolvedValue([course("skipped", "open")]);
    mockItemStateFindMany.mockResolvedValue([
      { userId: "user-1", assignmentId: "skipped", status: "skipped", skippedDay: "2026-10-14", updatedAt: NOW },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["open"]);
  });

  it("brings an item back the New York day after its skip", async () => {
    // The skip is stored with yesterday's day; 12:30 PM EDT on 2026-10-15 makes
    // "today" 2026-10-15 in New York, so the item is visible again.
    mockCourseFindMany.mockResolvedValue([course("skipped", "open")]);
    mockItemStateFindMany.mockResolvedValue([
      { userId: "user-1", assignmentId: "skipped", status: "skipped", skippedDay: "2026-10-14", updatedAt: NOW },
    ]);

    const tomorrow = new Date("2026-10-15T16:30:00.000Z");
    const ranked = await loadOpenWork("user-1", tomorrow);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["open", "skipped"]);
  });

  it("does not hide a skip that belongs to some other day", async () => {
    mockCourseFindMany.mockResolvedValue([course("skipped", "open")]);
    mockItemStateFindMany.mockResolvedValue([
      { userId: "user-1", assignmentId: "skipped", status: "skipped", skippedDay: "2026-10-20", updatedAt: NOW },
    ]);

    const ranked = await loadOpenWork("user-1", NOW);

    expect(ranked.map((entry) => entry.assignmentId)).toEqual(["open", "skipped"]);
  });

  it("keeps a skip hidden right up to New York midnight, then gives it back at 12:15 AM", async () => {
    // 2026-10-15T03:30Z is 11:30 PM in New York on 2026-10-14, but 2026-10-15
    // in UTC: computing "today" in UTC instead of New York would free the item
    // while the student is still in the skip's day.
    mockCourseFindMany.mockResolvedValue([course("skipped", "open")]);
    mockItemStateFindMany.mockResolvedValue([
      { userId: "user-1", assignmentId: "skipped", status: "skipped", skippedDay: "2026-10-14", updatedAt: NOW },
    ]);

    const justBeforeMidnight = new Date("2026-10-15T03:45:00.000Z");
    expect((await loadOpenWork("user-1", justBeforeMidnight)).map((entry) => entry.assignmentId)).toEqual(["open"]);

    // 2026-10-15T04:15Z is 12:15 AM in New York on 2026-10-15: a new day.
    const justAfterMidnight = new Date("2026-10-15T04:15:00.000Z");
    expect((await loadOpenWork("user-1", justAfterMidnight)).map((entry) => entry.assignmentId)).toEqual(["open", "skipped"]);
  });
});

describe("loadOpenWork letter flags are true of each item", () => {
  function course(graded: number, open: number) {
    return {
      id: "course-1",
      name: "Algorithms",
      gradeSetup: {
        categories: [{ name: "Homework", weight: 100 }],
        assignmentMappings: [
          { assignmentId: "graded", category: "Homework" },
          { assignmentId: "open", category: "Homework" },
        ],
        finalExamWeight: 0,
        cutoffs: { "A-": 90, "B+": 87, F: 0 },
        classDetails: {},
      },
      assignments: [
        assignment("graded", { pointsPossible: 990, grade: { score: graded } }),
        assignment("open", { pointsPossible: open }),
      ],
    };
  }

  it("does not warn about an item too small to drop the grade below the cutoff", async () => {
    // 909.81/990 is 91.9%: near A-, but even 0/10 on the open item leaves 90.98%.
    mockCourseFindMany.mockResolvedValue([course(909.81, 10)]);
    const [item] = await loadOpenWork("user-1", NOW);
    expect(item.boundary).toBeNull();
  });

  it("warns when a zero on the item really would drop the grade below the cutoff", async () => {
    // 909.81/990 is 91.9%, and 0/100 on the open item drops it to 82.7%.
    mockCourseFindMany.mockResolvedValue([course(909.81, 100)]);
    const [item] = await loadOpenWork("user-1", NOW);
    expect(item.boundary).toMatchObject({ letter: "A-", direction: "at-risk" });
  });

  it("does not promise a letter an item cannot reach", async () => {
    // 872.19/990 is 88.1%, 1.9 below A-, but 10/10 more only reaches 88.2%.
    mockCourseFindMany.mockResolvedValue([course(872.19, 10)]);
    const [item] = await loadOpenWork("user-1", NOW);
    expect(item.boundary).toBeNull();
  });
});
