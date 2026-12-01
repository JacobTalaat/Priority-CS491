import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockEventFindMany,
  mockEventUpdateMany,
  mockUserFindUnique,
  mockCourseFindMany,
  mockSendToUser,
} = vi.hoisted(() => ({
  mockEventFindMany: vi.fn(),
  mockEventUpdateMany: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindMany: vi.fn(),
  mockSendToUser: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    gradePostedEvent: { findMany: mockEventFindMany, updateMany: mockEventUpdateMany },
    course: { findMany: mockCourseFindMany },
    user: { findUnique: mockUserFindUnique },
  },
}));

vi.mock("@/lib/notify", () => ({
  sendToUser: mockSendToUser,
}));

import {
  changedLetterForEvent,
  changedLettersForEvents,
  deliverGradePostedNotifications,
  GRADE_PUSH_FRESH_MS,
  type GradePostedEventRow,
} from "./grade-posted-notify";
import type { GradeSetupPayload } from "./grade-setup";

const USER_ID = "user-1";
const NOW = new Date("2026-11-05T03:00:00.000Z");

type EventRow = GradePostedEventRow;

function event(
  id: string,
  overrides: { score?: number; postedAt?: Date; assignmentId?: string } = {},
): EventRow {
  const base: EventRow = {
    id,
    score: 8,
    postedAt: new Date(NOW.getTime() - 60_000),
    assignment: {
      id: overrides.assignmentId ?? "assignment-1",
      title: "Lab",
      pointsPossible: 10,
      course: { id: "course-1", name: "CS 101" },
    },
  };
  return {
    ...base,
    score: overrides.score ?? base.score,
    postedAt: overrides.postedAt ?? base.postedAt,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("deliverGradePostedNotifications", () => {
  beforeEach(() => {
    mockEventFindMany.mockReset().mockResolvedValue([]);
    mockEventUpdateMany.mockReset().mockResolvedValue({ count: 1 });
    mockUserFindUnique.mockReset().mockResolvedValue({ notifyGradePosted: true });
    mockCourseFindMany.mockReset().mockResolvedValue([]);
    mockSendToUser.mockReset().mockResolvedValue({ sent: 1, failed: 0, removed: 0 });
  });

  it("loads this user's unclaimed events newest first", async () => {
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: { notifyGradePosted: true },
    });
    expect(mockEventFindMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, notifiedAt: null },
      orderBy: { postedAt: "desc" },
      select: {
        id: true,
        score: true,
        postedAt: true,
        assignment: {
          select: {
            id: true,
            title: true,
            pointsPossible: true,
            course: { select: { id: true, name: true } },
          },
        },
      },
    });
    expect(mockEventUpdateMany).not.toHaveBeenCalled();
    expect(mockSendToUser).not.toHaveBeenCalled();
  });

  it("claims every pending event before any send starts", async () => {
    const order: string[] = [];
    mockEventFindMany.mockResolvedValue([event("event-1"), event("event-2"), event("event-3")]);
    mockEventUpdateMany.mockImplementation(async ({ where }: { where: { id: string } }) => {
      order.push(`claim:${where.id}`);
      return { count: 1 };
    });
    mockSendToUser.mockImplementation(async () => {
      order.push("send");
      return { sent: 1, failed: 0, removed: 0 };
    });
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(order.slice(0, 3)).toEqual(["claim:event-1", "claim:event-2", "claim:event-3"]);
    expect(order.slice(3)).toEqual(["send", "send", "send"]);
    expect(result).toEqual({ attempted: 3, suppressed: 0 });
  });

  it("does not send while a claim is still undecided", async () => {
    const gate = deferred();
    mockEventFindMany.mockResolvedValue([event("event-1"), event("event-2")]);
    mockEventUpdateMany
      .mockImplementationOnce(async () => {
        await gate.promise;
        return { count: 1 };
      })
      .mockResolvedValue({ count: 1 });
    let settled = false;
    const run = deliverGradePostedNotifications(USER_ID, NOW).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    expect(mockSendToUser).not.toHaveBeenCalled();
    gate.resolve();
    const result = await run;
    expect(settled).toBe(true);
    expect(result.attempted).toBe(2);
    expect(mockSendToUser).toHaveBeenCalledTimes(2);
  });

  it("an event another process claimed is dropped and never sent", async () => {
    mockEventFindMany.mockResolvedValue([event("event-1"), event("event-2")]);
    mockEventUpdateMany.mockImplementation(async ({ where }: { where: { id: string } }) => {
      return where.id === "event-1" ? { count: 0 } : { count: 1 };
    });
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(result).toEqual({ attempted: 1, suppressed: 0 });
    expect(mockSendToUser).toHaveBeenCalledTimes(1);
    expect(mockSendToUser.mock.calls[0][1]).toEqual({
      kind: "grade-posted",
      title: "Grade posted",
      body: "Grade posted: Lab (CS 101) — 8/10.",
      url: "/classes/course-1",
    });
  });

  it("a stale event is claimed as handled but never sent", async () => {
    const stale = event("old", { postedAt: new Date(NOW.getTime() - GRADE_PUSH_FRESH_MS - 1) });
    mockEventFindMany.mockResolvedValue([stale]);
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockEventUpdateMany).toHaveBeenCalledWith({
      where: { id: "old", notifiedAt: null },
      data: { notifiedAt: NOW },
    });
    expect(result).toEqual({ attempted: 0, suppressed: 1 });
    expect(mockSendToUser).not.toHaveBeenCalled();
  });

  it("a burst of five fresh events claims all five and sends only the three newest", async () => {
    const events = ["one", "two", "three", "four", "five"].map((id, index) =>
      event(id, { score: index + 1, postedAt: new Date(NOW.getTime() - 60_000 * (index + 1)) }),
    );
    mockEventFindMany.mockResolvedValue(events);
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockEventUpdateMany).toHaveBeenCalledTimes(5);
    for (const row of events) {
      expect(mockEventUpdateMany).toHaveBeenCalledWith({
        where: { id: row.id, notifiedAt: null },
        data: { notifiedAt: NOW },
      });
    }
    expect(mockSendToUser).toHaveBeenCalledTimes(3);
    expect(mockSendToUser.mock.calls.map((call) => call[1].body)).toEqual([
      "Grade posted: Lab (CS 101) — 1/10.",
      "Grade posted: Lab (CS 101) — 2/10.",
      "Grade posted: Lab (CS 101) — 3/10.",
    ]);
    expect(result).toEqual({ attempted: 3, suppressed: 2 });
  });

  it("starts every send before any of them resolves", async () => {
    const first = deferred();
    const second = deferred();
    const gates = [first, second];
    let started = 0;
    mockEventFindMany.mockResolvedValue([event("event-1"), event("event-2")]);
    mockSendToUser.mockImplementation(async () => {
      started += 1;
      await gates.shift()!.promise;
      return { sent: 1, failed: 0, removed: 0 };
    });
    const run = deliverGradePostedNotifications(USER_ID, NOW);
    for (let tick = 0; tick < 50; tick += 1) {
      await Promise.resolve();
    }
    expect(started).toBe(2);
    expect(mockSendToUser).toHaveBeenCalledTimes(2);
    first.resolve();
    second.resolve();
    await run;
  });

  it("claims all events for a user with grades-off but sends none", async () => {
    mockUserFindUnique.mockResolvedValue({ notifyGradePosted: false });
    mockEventFindMany.mockResolvedValue([event("event-1"), event("event-2")]);
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(result).toEqual({ attempted: 0, suppressed: 2 });
    expect(mockEventUpdateMany).toHaveBeenCalledTimes(2);
    expect(mockEventUpdateMany).toHaveBeenCalledWith({
      where: { id: "event-2", notifiedAt: null },
      data: { notifiedAt: NOW },
    });
    expect(mockSendToUser).not.toHaveBeenCalled();
    expect(mockCourseFindMany).not.toHaveBeenCalled();
  });

  it("with no unclaimed events there is nothing claimed and nothing sent", async () => {
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(result).toEqual({ attempted: 0, suppressed: 0 });
    expect(mockEventUpdateMany).not.toHaveBeenCalled();
    expect(mockSendToUser).not.toHaveBeenCalled();
  });

  it("a grade exactly at the 12 hour cutoff still counts as fresh", async () => {
    const boundary = event("edge", { postedAt: new Date(NOW.getTime() - GRADE_PUSH_FRESH_MS) });
    mockEventFindMany.mockResolvedValue([boundary]);
    const result = await deliverGradePostedNotifications(USER_ID, NOW);
    expect(result).toEqual({ attempted: 1, suppressed: 0 });
    expect(mockSendToUser).toHaveBeenCalledTimes(1);
  });
});

describe("grade-posted letter clause", () => {
  beforeEach(() => {
    mockEventFindMany.mockReset().mockResolvedValue([]);
    mockEventUpdateMany.mockReset().mockResolvedValue({ count: 1 });
    mockUserFindUnique.mockReset().mockResolvedValue({ notifyGradePosted: true });
    mockCourseFindMany.mockReset().mockResolvedValue([]);
    mockSendToUser.mockReset().mockResolvedValue({ sent: 1, failed: 0, removed: 0 });
  });

  const BASE_SETUP = {
    categories: [{ name: "Quizzes", weight: 100 }],
    assignmentMappings: [
      { assignmentId: "assignment-1", category: "Quizzes" },
      { assignmentId: "assignment-2", category: "Quizzes" },
    ],
    finalExamWeight: 0,
    cutoffs: { A: 90, B: 80 },
    classDetails: {},
    unsupportedRules: [],
  };

  type AssignmentRow = { id: string; pointsPossible: number; grade: { score: number } | null };
  type SetupRow = {
    categories: unknown;
    assignmentMappings: unknown;
    finalExamWeight: unknown;
    cutoffs: unknown;
    classDetails: unknown;
    unsupportedRules: unknown;
  };

  function courseRow(
    overrides: {
      gradeSetup?: SetupRow | null;
      assignments?: AssignmentRow[];
    } = {},
  ) {
    return {
      id: "course-1",
      gradeSetup: overrides.gradeSetup !== undefined ? overrides.gradeSetup : BASE_SETUP,
      assignments:
        overrides.assignments ??
        [
          { id: "assignment-1", pointsPossible: 10, grade: { score: 8 } },
          { id: "assignment-2", pointsPossible: 10, grade: { score: 10 } },
        ],
    };
  }

  // Both grades in: (8 + 10) / 20 = 90 percent, an A. With the event's grade
  // left out: 8/10 = 80 percent, a B — the event moved the letter.
  const letterEvent = () => event("event-1", { score: 10, assignmentId: "assignment-2" });

  function courseFindArgs(events: EventRow[]) {
    return {
      where: {
        userId: USER_ID,
        isCurrent: true,
        id: { in: [...new Set(events.map((row) => row.assignment.course.id))] },
      },
      select: {
        id: true,
        gradeSetup: {
          select: {
            categories: true,
            assignmentMappings: true,
            finalExamWeight: true,
            cutoffs: true,
            classDetails: true,
            unsupportedRules: true,
          },
        },
        assignments: {
          select: { id: true, pointsPossible: true, grade: { select: { score: true } } },
          orderBy: [{ title: "asc" }, { id: "asc" }],
        },
      },
    };
  }

  it("adds the letter when the posted grade is what changed it", async () => {
    const events = [letterEvent()];
    mockEventFindMany.mockResolvedValue(events);
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(mockCourseFindMany).toHaveBeenCalledWith(courseFindArgs(events));
    expect(mockSendToUser.mock.calls[0][1]).toEqual({
      kind: "grade-posted",
      title: "Grade posted",
      body: "Grade posted: Lab (CS 101) — 10/10. Your letter is now an A.",
      url: "/classes/course-1",
    });
  });

  it("keeps today's body when the letter stands either way", async () => {
    // Without the event's grade the other one alone still earns the A.
    mockEventFindMany.mockResolvedValue([event("event-1", { score: 8 })]);
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 8/10.");
  });

  it("keeps today's body when the setup carries unsupported rules", async () => {
    mockEventFindMany.mockResolvedValue([letterEvent()]);
    mockCourseFindMany.mockResolvedValue([
      courseRow({
        gradeSetup: { ...BASE_SETUP, unsupportedRules: ["drop the lowest quiz"] },
      }),
    ]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 10/10.");
  });

  it("keeps today's body when the course has no saved setup", async () => {
    mockEventFindMany.mockResolvedValue([letterEvent()]);
    mockCourseFindMany.mockResolvedValue([courseRow({ gradeSetup: null })]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 10/10.");
  });

  it("keeps today's body when the stored score no longer matches the event", async () => {
    mockEventFindMany.mockResolvedValue([
      event("event-1", { score: 9, assignmentId: "assignment-2" }),
    ]);
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 9/10.");
  });

  it("keeps today's body when the letter query fails, and still sends", async () => {
    mockEventFindMany.mockResolvedValue([letterEvent()]);
    mockCourseFindMany.mockRejectedValue(new Error("boom"));
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser).toHaveBeenCalledTimes(1);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 10/10.");
  });

  it("answers two events of one course from one query", async () => {
    const events = [
      event("event-1", { score: 8 }),
      event("event-2", { score: 10, assignmentId: "assignment-2" }),
    ];
    mockEventFindMany.mockResolvedValue(events);
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockCourseFindMany).toHaveBeenCalledTimes(1);
    expect(mockCourseFindMany).toHaveBeenCalledWith(courseFindArgs(events));
    // The first grade left the letter where it was, the second moved it to an A.
    expect(mockSendToUser.mock.calls.map((call) => call[1].body)).toEqual([
      "Grade posted: Lab (CS 101) — 8/10.",
      "Grade posted: Lab (CS 101) — 10/10. Your letter is now an A.",
    ]);
  });

  it("keeps today's body when the clause would push the body past the push cap", async () => {
    const longTitle =
      "Quiz 3 covers recurrence relations, the master theorem, amortized analysis, and two longer inductive proofs";
    const events = [event("event-1", { score: 10, assignmentId: "assignment-2" })];
    mockEventFindMany.mockResolvedValue(
      events.map((row) => ({
        ...row,
        assignment: { ...row.assignment, title: longTitle },
      })),
    );
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe(
      `Grade posted: ${longTitle} (CS 101) — 10/10.`,
    );
  });

  it("fits a very long title with an ellipsis and still drops the clause", async () => {
    const events = [letterEvent()];
    mockEventFindMany.mockResolvedValue(
      events.map((row) => ({
        ...row,
        assignment: { ...row.assignment, title: "X".repeat(200) },
      })),
    );
    mockCourseFindMany.mockResolvedValue([courseRow()]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe(
      `Grade posted: ${"X".repeat(126)}… (CS 101) — 10/10.`,
    );
  });

  it("a course the query cannot answer (not current or gone) reads as no clause", async () => {
    mockEventFindMany.mockResolvedValue([letterEvent()]);
    mockCourseFindMany.mockResolvedValue([]);
    await deliverGradePostedNotifications(USER_ID, NOW);
    expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 10/10.");
  });

  it("sends today's body and claims normally when the letter query never settles", async () => {
    vi.useFakeTimers();
    try {
      mockEventFindMany.mockResolvedValue([letterEvent()]);
      mockCourseFindMany.mockImplementation(() => new Promise(() => {}));
      const run = deliverGradePostedNotifications(USER_ID, NOW);
      for (let tick = 0; tick < 50; tick += 1) {
        await Promise.resolve();
      }
      // Nothing is claimed while the letter work is still outstanding.
      expect(mockEventUpdateMany).not.toHaveBeenCalled();
      expect(mockSendToUser).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      const result = await run;
      expect(result).toEqual({ attempted: 1, suppressed: 0 });
      expect(mockEventUpdateMany).toHaveBeenCalledWith({
        where: { id: "event-1", notifiedAt: null },
        data: { notifiedAt: NOW },
      });
      expect(mockSendToUser.mock.calls[0][1].body).toBe("Grade posted: Lab (CS 101) — 10/10.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a letter query that settles after the bound is ignored and rejects nothing", async () => {
    vi.useFakeTimers();
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    let settle!: (error: Error) => void;
    try {
      mockEventFindMany.mockResolvedValue([letterEvent()]);
      mockCourseFindMany.mockImplementation(
        () =>
          new Promise<never>((_, reject) => {
            settle = reject;
          }),
      );
      const run = deliverGradePostedNotifications(USER_ID, NOW);
      for (let tick = 0; tick < 50; tick += 1) {
        await Promise.resolve();
      }
      await vi.runAllTimersAsync();
      const result = await run;
      expect(result).toEqual({ attempted: 1, suppressed: 0 });
      expect(mockSendToUser).toHaveBeenCalledTimes(1);
      // The query finally rejects long after the bound moved on without it.
      settle(new Error("late"));
      for (let tick = 0; tick < 50; tick += 1) {
        await Promise.resolve();
      }
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.useRealTimers();
    }
  });
});

describe("changedLetterForEvent", () => {
  const BASE_SETUP: GradeSetupPayload = {
    categories: [{ name: "Quizzes", weight: 100 }],
    assignmentMappings: [
      { assignmentId: "assignment-1", category: "Quizzes" },
      { assignmentId: "assignment-2", category: "Quizzes" },
    ],
    finalExamWeight: 0,
    cutoffs: { A: 90, B: 80 },
    classDetails: {},
    unsupportedRules: [],
  };

  function courseRow(overrides: {
    gradeSetup?: GradeSetupPayload | null;
    assignments?: { id: string; pointsPossible: number; grade: { score: number | null } | null }[];
  } = {}) {
    return {
      id: "course-1",
      gradeSetup: overrides.gradeSetup !== undefined ? overrides.gradeSetup : BASE_SETUP,
      assignments:
        overrides.assignments ??
        [
          { id: "assignment-1", pointsPossible: 10, grade: { score: 8 } },
          { id: "assignment-2", pointsPossible: 10, grade: { score: 10 } },
        ],
    };
  }

  const letterEvent = () => event("event-2", { score: 10, assignmentId: "assignment-2" });

  it("returns the letter the course now carries when the grade changed it", () => {
    expect(changedLetterForEvent(letterEvent(), courseRow())).toBe("A");
  });

  it("returns null when both setups read the same letter", () => {
    // The other grade alone (10/10) also earns the A.
    expect(changedLetterForEvent(event("event-1", { score: 8 }), courseRow())).toBeNull();
  });

  it("returns null for an unsupported rule even on a points-graded course", () => {
    // No category with usable weight, so the points engine grades it — but an
    // unsupported rule refuses the calculation for that engine all the same.
    const setup = {
      categories: [{ name: "Final exam", weight: 0 }],
      assignmentMappings: [
        { assignmentId: "assignment-1", category: "Final exam" },
        { assignmentId: "assignment-2", category: "Final exam" },
      ],
      finalExamWeight: 100,
      cutoffs: { A: 90, B: 80 },
      classDetails: {},
      unsupportedRules: ["drop the lowest"],
    };
    expect(changedLetterForEvent(letterEvent(), courseRow({ gradeSetup: setup }))).toBeNull();
  });

  it("grades a points-graded course with the saved cutoffs when nothing is unsupported", () => {
    const setup = {
      categories: [{ name: "Final exam", weight: 0 }],
      assignmentMappings: [
        { assignmentId: "assignment-1", category: "Final exam" },
        { assignmentId: "assignment-2", category: "Final exam" },
      ],
      finalExamWeight: 100,
      cutoffs: { A: 90, B: 80 },
      classDetails: {},
      unsupportedRules: [],
    };
    // The points math reads the same scores: 90 percent with both, 80 without.
    expect(changedLetterForEvent(letterEvent(), courseRow({ gradeSetup: setup }))).toBe("A");
  });

  it("returns null when the event's assignment has no stored grade row", () => {
    expect(
      changedLetterForEvent(letterEvent(), courseRow({ assignments: [] })),
    ).toBeNull();
  });

  it("returns null when the stored grade is a non-finite or missing score", () => {
    expect(
      changedLetterForEvent(
        letterEvent(),
        courseRow({
          assignments: [
            { id: "assignment-1", pointsPossible: 10, grade: { score: 8 } },
            { id: "assignment-2", pointsPossible: 10, grade: null },
          ],
        }),
      ),
    ).toBeNull();
  });

  it("maps each event to its own letter and leaves unknown courses out", () => {
    const otherCourse = {
      ...event("event-3", { score: 7 }),
      assignment: {
        ...event("event-3", { score: 7 }).assignment,
        course: { id: "course-9", name: "CS 102" },
      },
    };
    const letters = changedLettersForEvents(
      [event("event-1", { score: 8 }), letterEvent(), otherCourse],
      [courseRow()],
    );
    // event-3's course never came back from the query, so it is simply absent.
    expect(letters.size).toBe(2);
    expect(letters.get("event-1")).toBeNull();
    expect(letters.get("event-2")).toBe("A");
  });

  it("catches a course whose saved setup blows up and keeps the others", () => {
    const broken = {
      id: "course-2",
      gradeSetup: null,
      assignments: [],
    };
    Object.defineProperty(broken, "gradeSetup", {
      get() {
        throw new Error("corrupt row");
      },
    });
    const otherCourse = {
      ...event("event-3", { score: 10, assignmentId: "assignment-2" }),
      assignment: {
        ...event("event-3", { score: 10, assignmentId: "assignment-2" }).assignment,
        course: { id: "course-2", name: "CS 102" },
      },
    };
    const letters = changedLettersForEvents([letterEvent(), otherCourse], [courseRow(), broken]);
    expect(letters.get("event-2")).toBe("A");
    expect(letters.get("event-3")).toBeNull();
  });
});
