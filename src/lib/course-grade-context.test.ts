import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCourseFindMany } = vi.hoisted(() => ({
  mockCourseFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    course: { findMany: mockCourseFindMany },
  },
}));

import { finalsTermWindow, loadFinalsGradeContexts } from "./course-grade-context";

const setupRow = {
  categories: [{ name: "Homework", weight: 100 }],
  assignmentMappings: [{ assignmentId: "hw-1", category: "Homework" }],
  finalExamWeight: 0,
  cutoffs: { A: 90 },
  classDetails: {},
  confirmedAt: new Date("2026-10-11T18:30:00.000Z"),
  source: "student",
};

// The normalized payload the loader hands the solvers: parseSavedSetup keeps
// the engines' fields, not the confirmation record.
const setupPayload = {
  categories: setupRow.categories,
  assignmentMappings: setupRow.assignmentMappings,
  finalExamWeight: setupRow.finalExamWeight,
  cutoffs: setupRow.cutoffs,
  classDetails: setupRow.classDetails,
  unsupportedRules: [],
};

function courseRow(overrides: { id?: string; name?: string; termEndsAt?: Date; gradeSetup?: unknown } = {}) {
  return {
    id: overrides.id ?? "course-1",
    name: overrides.name ?? "Algorithms",
    termEndsAt: overrides.termEndsAt ?? new Date("2026-12-18T05:00:00.000Z"),
    gradeSetup: "gradeSetup" in overrides ? overrides.gradeSetup : setupRow,
    assignments: [{ id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 95, excused: false } }],
  };
}

beforeEach(() => {
  mockCourseFindMany.mockReset().mockResolvedValue([]);
});

describe("finalsTermWindow", () => {
  it("runs from New York midnight today through midnight after 14 days ahead", () => {
    // 3 pm EST on Dec 1.
    const { start, end } = finalsTermWindow(new Date("2026-12-01T20:00:00.000Z"));
    expect(start.toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-16T05:00:00.000Z");
  });

  it("crosses the spring-forward changeover without shifting a boundary an hour", () => {
    // Feb 25 + 14 lands on Mar 11, two days after New York springs forward:
    // the window's end is the EDT midnight of Mar 12, not a 24-hour sum.
    const { start, end } = finalsTermWindow(new Date("2026-02-25T22:00:00.000Z"));
    expect(start.toISOString()).toBe("2026-02-25T05:00:00.000Z");
    expect(end.toISOString()).toBe("2026-03-12T04:00:00.000Z");
  });

  it("crosses the fall-back changeover without shifting a boundary an hour", () => {
    // Oct 17 + 14 lands on Oct 31, a day before New York falls back.
    const { start, end } = finalsTermWindow(new Date("2026-10-17T22:00:00.000Z"));
    expect(start.toISOString()).toBe("2026-10-17T04:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  it("keeps every New York day from today through day 14 and nothing else", () => {
    const { start, end } = finalsTermWindow(new Date("2026-12-01T20:00:00.000Z"));
    const inside = (iso: string) => {
      const date = new Date(iso);
      return date >= start && date < end;
    };
    // Today counts all day, even after its hours have already passed.
    expect(inside("2026-12-01T05:00:00.000Z")).toBe(true);
    expect(inside("2026-12-01T20:00:00.000Z")).toBe(true);
    expect(inside("2026-12-02T05:00:00.000Z")).toBe(true);
    // Day 14 counts all day; day 15 starts the moment it ends.
    expect(inside("2026-12-15T23:00:00.000Z")).toBe(true);
    expect(inside("2026-12-16T04:59:59.999Z")).toBe(true);
    expect(inside("2026-12-16T05:00:00.000Z")).toBe(false);
    // Yesterday is out, at any hour.
    expect(inside("2026-11-30T23:00:00.000Z")).toBe(false);
    expect(inside("2026-11-30T05:00:00.000Z")).toBe(false);
  });
});

describe("loadFinalsGradeContexts", () => {
  it("asks one query for this user's current courses inside the New York day window", async () => {
    await loadFinalsGradeContexts("user-1", new Date("2026-12-01T20:00:00.000Z"));

    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(mockCourseFindMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        isCurrent: true,
        // gte New York midnight today, lt New York midnight 15 days ahead, so
        // a term ending any time today through day 14 is inside the window.
        termEndsAt: { gte: new Date("2026-12-01T05:00:00.000Z"), lt: new Date("2026-12-16T05:00:00.000Z") },
      },
      select: expect.objectContaining({ id: true, name: true, termEndsAt: true }),
      orderBy: [{ termEndsAt: "asc" }, { name: "asc" }],
    });
  });

  it("normalizes each course's setup and returns its term end and assignments", async () => {
    mockCourseFindMany.mockResolvedValue([
      courseRow({
        id: "course-1",
        name: "Algorithms",
        termEndsAt: new Date("2026-12-18T05:00:00.000Z"),
      }),
    ]);
    const contexts = await loadFinalsGradeContexts("user-1", new Date("2026-12-01T20:00:00.000Z"));

    expect(contexts).toEqual([
      {
        course: { id: "course-1", name: "Algorithms", termEndsAt: new Date("2026-12-18T05:00:00.000Z") },
        setupConfirmed: true,
        setupSource: "student",
        setup: setupPayload,
        assignments: [
          { id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 95, excused: false } },
        ],
      },
    ]);
  });

  it("reports who confirmed the setup, or null without one", async () => {
    mockCourseFindMany.mockResolvedValue([
      courseRow({ id: "course-1", gradeSetup: { ...setupRow, source: "canvas" } }),
      courseRow({ id: "course-2", name: "Databases", gradeSetup: null }),
    ]);
    const contexts = await loadFinalsGradeContexts("user-1", new Date("2026-12-01T20:00:00.000Z"));

    expect(contexts.map((context) => context.setupSource)).toEqual(["canvas", null]);
    expect(contexts.map((context) => context.setupConfirmed)).toEqual([true, false]);
  });

  it("answers with nothing when no course's term ends in the window", async () => {
    const contexts = await loadFinalsGradeContexts("user-1", new Date("2026-12-01T20:00:00.000Z"));
    expect(contexts).toEqual([]);
  });
});
