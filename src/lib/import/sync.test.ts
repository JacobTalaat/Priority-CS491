import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFindMany,
  mockUserFindUnique,
  mockUserUpdate,
  mockAssignmentFindMany,
  mockGradePostedEventCreate,
  mockGetCanvasToken,
  mockGetCanvasStatus,
  mockImportCourses,
  mockImportAssignmentGroups,
  mockImportAssignments,
  mockImportGrades,
  mockImportCalendarAssignments,
  mockGetCalendarFeedUrl,
  mockApplyCanvasSetup,
  mockApplySyllabusSetup,
} = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockUserUpdate: vi.fn(),
  mockAssignmentFindMany: vi.fn(),
  mockGradePostedEventCreate: vi.fn(),
  mockGetCanvasToken: vi.fn(),
  mockGetCanvasStatus: vi.fn(),
  mockImportCourses: vi.fn(),
  mockImportAssignmentGroups: vi.fn(),
  mockImportAssignments: vi.fn(),
  mockImportGrades: vi.fn(),
  mockImportCalendarAssignments: vi.fn(),
  mockGetCalendarFeedUrl: vi.fn(),
  mockApplyCanvasSetup: vi.fn(),
  mockApplySyllabusSetup: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    course: { findMany: mockFindMany },
    user: { findUnique: mockUserFindUnique, update: mockUserUpdate },
    assignment: { findMany: mockAssignmentFindMany },
    gradePostedEvent: { create: mockGradePostedEventCreate },
  },
}));

vi.mock("@/lib/canvas-credentials", () => ({
  getCanvasToken: mockGetCanvasToken,
  getCanvasStatus: mockGetCanvasStatus,
}));

vi.mock("@/lib/calendar-feed-credentials", () => ({
  getCalendarFeedUrl: mockGetCalendarFeedUrl,
}));

vi.mock("./courses", () => ({ importCourses: mockImportCourses }));

vi.mock("./assignment-groups", () => ({ importAssignmentGroups: mockImportAssignmentGroups }));

vi.mock("./assignments", () => ({ importAssignments: mockImportAssignments }));

vi.mock("./grades", () => ({ importGrades: mockImportGrades }));

vi.mock("./calendar-assignments", () => ({ importCalendarAssignments: mockImportCalendarAssignments }));

vi.mock("./canvas-setup", () => ({ applyCanvasSetup: mockApplyCanvasSetup }));

vi.mock("./syllabus-setup", () => ({ applySyllabusSetup: mockApplySyllabusSetup }));

import { CanvasError } from "@/lib/canvas";
import { CalendarFeedError } from "@/lib/calendar-feed";
import { syncUser } from "./sync";

const USER_ID = "user-1";
const CREDENTIALS = { baseUrl: "https://canvas.example.edu", token: "canvas-token-123" };
const CLOCKS_AT = "2026-10-07T19:00:00Z";
const SYNCED_AT = new Date("2026-10-06T19:00:00Z");

function storedCourse(id: string) {
  return { id, userId: USER_ID, canvasId: id.replace("course", "canvas") };
}

function gradedAssignment(id: string, score: number | null) {
  return { id, grade: score === null ? null : { score } };
}

describe("syncUser", () => {
  beforeEach(() => {
    mockFindMany.mockReset();
    mockFindMany.mockResolvedValue([]);
    mockUserFindUnique.mockReset();
    mockUserFindUnique.mockResolvedValue({ lastSyncedAt: SYNCED_AT });
    mockUserUpdate.mockReset();
    mockUserUpdate.mockResolvedValue({});
    mockAssignmentFindMany.mockReset();
    mockAssignmentFindMany.mockResolvedValue([]);
    mockGradePostedEventCreate.mockReset();
    mockGradePostedEventCreate.mockResolvedValue({});
    mockGetCanvasToken.mockReset();
    mockGetCanvasToken.mockResolvedValue(CREDENTIALS);
    mockGetCanvasStatus.mockReset();
    mockGetCanvasStatus.mockResolvedValue({ connected: false, baseUrl: null, checkedAt: null });
    mockImportCourses.mockReset();
    mockImportCourses.mockResolvedValue({ imported: 0, skipped: 0, courseIds: [] });
    mockImportAssignmentGroups.mockReset();
    mockImportAssignments.mockReset();
    mockImportGrades.mockReset();
    mockImportCalendarAssignments.mockReset();
    mockGetCalendarFeedUrl.mockReset();
    mockGetCalendarFeedUrl.mockResolvedValue(null);
    mockApplyCanvasSetup.mockReset();
    mockApplyCanvasSetup.mockResolvedValue(undefined);
    mockApplySyllabusSetup.mockReset();
    mockApplySyllabusSetup.mockResolvedValue("applied");
    vi.setSystemTime(new Date(CLOCKS_AT));
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("runs the stages in order courses, then groups, assignments, grades per stored course", async () => {
    const order: string[] = [];
    mockImportCourses.mockImplementation(async () => {
      order.push("courses");
      return { imported: 2, skipped: 0, courseIds: ["c1", "c2"] };
    });
    mockFindMany.mockResolvedValue([storedCourse("course-1"), storedCourse("course-2")]);
    mockImportAssignmentGroups.mockImplementation(async () => {
      order.push("assignment groups");
      return { imported: 1 };
    });
    mockImportAssignments.mockImplementation(async () => {
      order.push("assignments");
      return { imported: 1, skipped: 0 };
    });
    mockImportGrades.mockImplementation(async () => {
      order.push("grades");
      return { imported: 1, skipped: 0 };
    });
    await syncUser(USER_ID);
    expect(order).toEqual([
      "courses",
      "assignment groups",
      "assignments",
      "grades",
      "assignment groups",
      "assignments",
      "grades",
    ]);
    expect(mockImportCourses).toHaveBeenCalledWith(USER_ID);
    expect(mockImportAssignmentGroups).toHaveBeenNthCalledWith(
      1,
      CREDENTIALS,
      expect.objectContaining({ id: "course-1" })
    );
    expect(mockImportGrades).toHaveBeenLastCalledWith(
      CREDENTIALS,
      expect.objectContaining({ id: "course-2" })
    );
  });

  it("aggregates the per-course counts and writes lastSyncedAt on success", async () => {
    mockImportCourses.mockResolvedValue({ imported: 2, skipped: 1, courseIds: ["c1", "c2"] });
    mockFindMany.mockResolvedValue([storedCourse("course-1"), storedCourse("course-2")]);
    mockImportAssignmentGroups.mockResolvedValueOnce({ imported: 3 }).mockResolvedValueOnce({ imported: 4 });
    mockImportAssignments
      .mockResolvedValueOnce({ imported: 5, skipped: 1 })
      .mockResolvedValueOnce({ imported: 6, skipped: 2 });
    mockImportGrades.mockResolvedValueOnce({ imported: 7, skipped: 0 }).mockResolvedValueOnce({ imported: 8, skipped: 1 });
    await expect(syncUser(USER_ID)).resolves.toEqual({
      lastSyncedAt: new Date(CLOCKS_AT),
      courses: 2,
      assignmentGroups: 7,
      assignments: 11,
      grades: 15,
      gradesPosted: 0,
    });
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, id: { in: ["c1", "c2"] } },
    });
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { lastSyncedAt: new Date(CLOCKS_AT) },
    });
  });

  it("leaves lastSyncedAt unwritten and propagates when the assignments stage fails", async () => {
    mockImportCourses.mockResolvedValue({ imported: 1, skipped: 0, courseIds: ["c1"] });
    mockFindMany.mockResolvedValue([storedCourse("course-1")]);
    mockImportAssignmentGroups.mockResolvedValue({ imported: 2 });
    mockImportAssignments.mockRejectedValue(new Error("Canvas returned 500 for assignments"));
    mockImportGrades.mockResolvedValue({ imported: 1, skipped: 0 });
    await expect(syncUser(USER_ID)).rejects.toThrow("Canvas returned 500 for assignments");
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockImportGrades).not.toHaveBeenCalled();
  });

  it("processes only the courses importCourses kept, so a prior term is not synced again", async () => {
    mockImportCourses.mockResolvedValue({ imported: 1, skipped: 40, courseIds: ["c-current"] });
    mockFindMany.mockResolvedValue([storedCourse("course-current")]);
    mockImportAssignmentGroups.mockResolvedValue({ imported: 1 });
    mockImportAssignments.mockResolvedValue({ imported: 1, skipped: 0 });
    mockImportGrades.mockResolvedValue({ imported: 1, skipped: 0 });
    await syncUser(USER_ID);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, id: { in: ["c-current"] } },
    });
    expect(mockImportAssignments).toHaveBeenCalledTimes(1);
  });

  it("throws without running any stage when Canvas is not connected", async () => {
    mockGetCanvasToken.mockResolvedValue(null);
    await expect(syncUser(USER_ID)).rejects.toThrow("Canvas not connected");
    expect(mockImportCourses).not.toHaveBeenCalled();
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("applies Canvas's grade setup to each course right after that course's imports", async () => {
    mockImportCourses.mockResolvedValue({ imported: 2, skipped: 0, courseIds: ["c1", "c2"] });
    mockFindMany.mockResolvedValue([storedCourse("course-1"), storedCourse("course-2")]);
    mockImportAssignmentGroups.mockResolvedValue({ imported: 1 });
    mockImportAssignments.mockResolvedValue({ imported: 1, skipped: 0 });
    mockImportGrades.mockResolvedValue({ imported: 1, skipped: 0 });
    await syncUser(USER_ID);
    expect(mockApplyCanvasSetup).toHaveBeenCalledTimes(2);
    expect(mockApplyCanvasSetup).toHaveBeenNthCalledWith(1, "course-1");
    expect(mockApplyCanvasSetup).toHaveBeenLastCalledWith("course-2");
    // invocationCallOrder is a global counter across all mocks, so these compare
    // each course's setup call against that course's import chain.
    const groupsOrder = mockImportAssignmentGroups.mock.invocationCallOrder;
    const gradesOrder = mockImportGrades.mock.invocationCallOrder;
    const setupOrder = mockApplyCanvasSetup.mock.invocationCallOrder;
    // course-1: setup comes after course-1's grades import and before
    // course-2's assignment groups.
    expect(setupOrder[0]).toBeGreaterThan(gradesOrder[0]);
    expect(setupOrder[0]).toBeLessThan(groupsOrder[1]);
    // course-2: setup comes after course-2's grades import, the last import.
    expect(setupOrder[1]).toBeGreaterThan(gradesOrder[1]);
    expect(setupOrder[1]).toBeGreaterThan(groupsOrder[1]);
  });

  it("skips the Canvas setup step entirely on the calendar-feed path", async () => {
    mockGetCanvasToken.mockResolvedValue(null);
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockResolvedValue({ imported: 2, skipped: 0, courses: 1 });
    await syncUser(USER_ID);
    expect(mockApplyCanvasSetup).not.toHaveBeenCalled();
  });

  it("uses the saved calendar feed when Canvas credentials are unavailable", async () => {
    mockGetCanvasToken.mockResolvedValue(null);
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockResolvedValue({ imported: 3, skipped: 1, courses: 2 });
    await expect(syncUser(USER_ID)).resolves.toEqual({
      lastSyncedAt: new Date(CLOCKS_AT),
      courses: 2,
      assignmentGroups: 0,
      assignments: 3,
      grades: 0,
      gradesPosted: 0,
    });
    expect(mockImportCalendarAssignments).toHaveBeenCalledWith(
      USER_ID,
      "https://canvas.example.edu/feed.ics",
    );
    expect(mockImportCourses).not.toHaveBeenCalled();
  });

  it("falls back to the calendar feed when Canvas is unreachable", async () => {
    mockImportCourses.mockRejectedValue(new CanvasError("network", "Canvas request failed before a response"));
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockResolvedValue({ imported: 2, skipped: 0, courses: 2 });
    await expect(syncUser(USER_ID)).resolves.toMatchObject({ assignments: 2, courses: 2 });
    expect(mockImportCalendarAssignments).toHaveBeenCalledWith(
      USER_ID,
      "https://canvas.example.edu/feed.ics",
    );
  });

  it("falls back to the calendar feed when Canvas returns a server error", async () => {
    mockImportCourses.mockRejectedValue(new CanvasError("http", "Canvas returned 500", 500));
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockResolvedValue({ imported: 2, skipped: 0, courses: 2 });
    await expect(syncUser(USER_ID)).resolves.toMatchObject({ assignments: 2 });
  });

  it("surfaces a rejected token instead of hiding it behind the calendar feed", async () => {
    mockImportCourses.mockRejectedValue(new CanvasError("unauthorized", "Canvas rejected the token", 401));
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockResolvedValue({ imported: 2, skipped: 0, courses: 2 });
    await expect(syncUser(USER_ID)).rejects.toMatchObject({ kind: "unauthorized" });
    expect(mockImportCalendarAssignments).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("reports a stored token it cannot decrypt instead of falling back to the feed", async () => {
    mockGetCanvasToken.mockResolvedValue(null);
    mockGetCanvasStatus.mockResolvedValue({ connected: true, baseUrl: "https://canvas.example.edu", checkedAt: null });
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    await expect(syncUser(USER_ID)).rejects.toMatchObject({ kind: "unauthorized" });
    expect(mockImportCalendarAssignments).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("keeps the Canvas error when the saved feed credential is itself unreadable", async () => {
    mockImportCourses.mockRejectedValue(new CanvasError("network", "Canvas request failed before a response"));
    mockGetCalendarFeedUrl.mockRejectedValue(new CalendarFeedError("The saved Canvas calendar feed could not be decrypted."));
    await expect(syncUser(USER_ID)).rejects.toMatchObject({ kind: "network" });
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("propagates a clear feed error and does not mark a failed fallback as synced", async () => {
    mockGetCanvasToken.mockResolvedValue(null);
    mockGetCalendarFeedUrl.mockResolvedValue("https://canvas.example.edu/feed.ics");
    mockImportCalendarAssignments.mockRejectedValue(new CalendarFeedError());
    await expect(syncUser(USER_ID)).rejects.toThrow("Could not read the Canvas calendar feed");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("records a posted grade only when a score went from absent to a number after a prior sync", async () => {
    mockAssignmentFindMany
      .mockResolvedValueOnce([gradedAssignment("assignment-1", 80)])
      .mockResolvedValueOnce([gradedAssignment("assignment-1", 80), gradedAssignment("assignment-2", 95)]);
    const result = await syncUser(USER_ID);
    expect(mockGradePostedEventCreate).toHaveBeenCalledTimes(1);
    expect(mockGradePostedEventCreate).toHaveBeenCalledWith({
      data: { userId: USER_ID, assignmentId: "assignment-2", score: 95 },
    });
    expect(result.gradesPosted).toBe(1);
  });

  it("does not create events for the grades a user already had on a first sync", async () => {
    mockUserFindUnique.mockResolvedValue({ lastSyncedAt: null });
    const result = await syncUser(USER_ID);
    expect(mockAssignmentFindMany).not.toHaveBeenCalled();
    expect(mockGradePostedEventCreate).not.toHaveBeenCalled();
    expect(result.gradesPosted).toBe(0);
  });

  it("counts only events actually created: an existing event is not a second one", async () => {
    mockAssignmentFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([gradedAssignment("assignment-1", 88), gradedAssignment("assignment-2", 90)]);
    mockGradePostedEventCreate.mockImplementation(({ data }: { data: { assignmentId: string } }) => {
      if (data.assignmentId === "assignment-1") {
        return Promise.reject(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
      }
      return Promise.resolve({});
    });
    const result = await syncUser(USER_ID);
    expect(result.gradesPosted).toBe(1);
    expect(mockGradePostedEventCreate).toHaveBeenCalledWith({
      data: { userId: USER_ID, assignmentId: "assignment-1", score: 88 },
    });
    expect(mockGradePostedEventCreate).toHaveBeenCalledWith({
      data: { userId: USER_ID, assignmentId: "assignment-2", score: 90 },
    });
  });

  it("excludes manual grades from the scores snapshot so a hand-entered score never counts as posted", async () => {
    mockAssignmentFindMany.mockResolvedValue([gradedAssignment("assignment-1", 88)]);
    await syncUser(USER_ID);
    expect(mockAssignmentFindMany).toHaveBeenCalledWith({
      where: { course: { userId: USER_ID, isCurrent: true }, grade: { score: { not: null }, isManual: false } },
      select: { id: true, grade: { select: { score: true } } },
    });
  });
  it("reads every class's syllabus side by side, after all courses are imported", async () => {
    const ids = ["course-1", "course-2", "course-3", "course-4", "course-5", "course-6"];
    mockImportCourses.mockResolvedValue({ imported: ids.length, skipped: 0, courseIds: ids });
    mockFindMany.mockResolvedValue(ids.map(storedCourse));
    mockImportAssignmentGroups.mockResolvedValue({ imported: 0 });
    mockImportAssignments.mockResolvedValue({ imported: 0, skipped: 0 });
    mockImportGrades.mockResolvedValue({ imported: 0, skipped: 0 });
    let running = 0;
    let peak = 0;
    mockApplySyllabusSetup.mockImplementation(async () => {
      expect(mockApplyCanvasSetup).toHaveBeenCalledTimes(ids.length);
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return "applied";
    });
    vi.useRealTimers();
    await syncUser(USER_ID, { syllabusReads: Number.POSITIVE_INFINITY });
    expect(mockApplySyllabusSetup).toHaveBeenCalledTimes(ids.length);
    expect(peak).toBe(4);
  });

  it("reads syllabi only when the caller allows it, sharing one budget across courses", async () => {
    mockImportCourses.mockResolvedValue({ imported: 2, skipped: 0, courseIds: ["c1", "c2"] });
    mockFindMany.mockResolvedValue([storedCourse("course-1"), storedCourse("course-2")]);
    mockImportAssignmentGroups.mockResolvedValue({ imported: 0 });
    mockImportAssignments.mockResolvedValue({ imported: 0, skipped: 0 });
    mockImportGrades.mockResolvedValue({ imported: 0, skipped: 0 });

    await syncUser(USER_ID);
    expect(mockApplySyllabusSetup).not.toHaveBeenCalled();

    await syncUser(USER_ID, { syllabusReads: 2 });
    expect(mockApplySyllabusSetup).toHaveBeenCalledTimes(2);
    const budgets = mockApplySyllabusSetup.mock.calls.map((call) => call[3]);
    expect(budgets[0]).toBe(budgets[1]);
    expect(mockApplySyllabusSetup).toHaveBeenCalledWith(
      CREDENTIALS,
      expect.objectContaining({ id: "course-1", canvasId: "canvas-1" }),
      USER_ID,
      expect.objectContaining({ readsLeft: expect.any(Number) }),
    );
  });

  it("a syllabus step that throws never fails the sync", async () => {
    mockImportCourses.mockResolvedValue({ imported: 1, skipped: 0, courseIds: ["c1"] });
    mockFindMany.mockResolvedValue([storedCourse("course-1")]);
    mockImportAssignmentGroups.mockResolvedValue({ imported: 0 });
    mockImportAssignments.mockResolvedValue({ imported: 0, skipped: 0 });
    mockImportGrades.mockResolvedValue({ imported: 0, skipped: 0 });
    mockApplySyllabusSetup.mockRejectedValue(new Error("pdf exploded"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(syncUser(USER_ID, { syllabusReads: 1 })).resolves.toMatchObject({ courses: 1 });
  });
});
