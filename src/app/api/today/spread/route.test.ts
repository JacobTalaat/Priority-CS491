import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RankedItem } from "@/lib/ranking";

const { mockGetUserFromRequest, mockLoadOpenWork, mockCompleteChat } = vi.hoisted(() => ({
  mockGetUserFromRequest: vi.fn(),
  mockLoadOpenWork: vi.fn(),
  mockCompleteChat: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getUserFromRequest: mockGetUserFromRequest,
  unauthorized: () => Response.json({ error: "Unauthorized" }, { status: 401 }),
}));

vi.mock("@/lib/ranking-data", () => ({
  loadOpenWork: mockLoadOpenWork,
}));

// Nothing in the spread path may reach the AI provider; the mock stands in so
// an accidental import would still answer here and fail the not-called check.
vi.mock("@/lib/ai", () => ({
  completeChat: mockCompleteChat,
}));

import { GET } from "./route";

const BAD_HOURS_MESSAGE = { error: "Hours filter must be a number between 0.5 and 12." };

function rankedItem(assignmentId: string, overrides: Partial<RankedItem> = {}): RankedItem {
  return {
    assignmentId,
    courseId: "course-1",
    courseName: "Algorithms",
    title: `Work ${assignmentId}`,
    dueAt: null,
    share: null,
    hours: null,
    graded: false,
    dueDay: null,
    overdue: false,
    score: null,
    boundary: null,
    ...overrides,
  };
}

// 8:00 PM Eastern on a pinned date: after the 18:00 evening deadline, so the
// item's due day itself is its last usable evening.
const EVENING_DUE = (day: string) => `${day}T20:00:00-04:00`;

function request(path = "/api/today/spread", withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request(`http://localhost${path}`, { headers });
}

describe("GET /api/today/spread", () => {
  beforeEach(() => {
    // 12:30 PM in New York on 2026-10-14, so "today" is pinned for the packer.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-14T16:30:00.000Z"));
    mockGetUserFromRequest.mockReset().mockResolvedValue({ id: "user-1", email: "student@example.com" });
    mockLoadOpenWork.mockReset().mockResolvedValue([]);
    mockCompleteChat.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("requires an app session", async () => {
    mockGetUserFromRequest.mockResolvedValue(null);
    const response = await GET(request("/api/today/spread", false));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockLoadOpenWork).not.toHaveBeenCalled();
  });

  it("rejects a missing hours value, since an evening budget is the whole point", async () => {
    const response = await GET(request("/api/today/spread"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual(BAD_HOURS_MESSAGE);
    expect(mockLoadOpenWork).not.toHaveBeenCalled();
  });

  it.each([
    ["0", "/api/today/spread?hours=0"],
    ["12.5", "/api/today/spread?hours=12.5"],
    ["abc", "/api/today/spread?hours=abc"],
    ["twice", "/api/today/spread?hours=2&hours=3"],
  ])("rejects a %s hours query with the Today route's message", async (_label, path) => {
    const response = await GET(request(path));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual(BAD_HOURS_MESSAGE);
    expect(mockLoadOpenWork).not.toHaveBeenCalled();
  });

  it("accepts the budget edges and loads open work for the caller only", async () => {
    for (const path of ["/api/today/spread?hours=0.5", "/api/today/spread?hours=12"]) {
      const response = await GET(request(path));
      expect(response.status).toBe(200);
    }
    expect(mockLoadOpenWork).toHaveBeenCalledTimes(2);
    expect(mockLoadOpenWork).toHaveBeenCalledWith("user-1", expect.any(Date));
  });

  it("rounds the evening budget down to whole minutes", async () => {
    mockLoadOpenWork.mockResolvedValue([
      rankedItem("a", {
        title: "Problem set",
        dueAt: new Date(EVENING_DUE("2026-10-16")),
        dueDay: "2026-10-16",
        planSteps: [
          { title: "Ten", minutes: 10 },
          { title: "Another ten", minutes: 10 },
          { title: "Eleven", minutes: 11 },
        ],
      }),
    ]);

    const response = await GET(request("/api/today/spread?hours=0.509"));
    const body = await response.json();

    // 0.509 hours is 30.54 minutes: 30 whole minutes per evening, so the
    // 11-minute step cannot join the first two on tonight.
    expect(body.evenings[0].steps.map((step: { stepTitle: string }) => step.stepTitle)).toEqual([
      "Ten",
      "Another ten",
    ]);
    expect(body.evenings[1].steps.map((step: { stepTitle: string }) => step.stepTitle)).toEqual(["Eleven"]);
  });

  it("never calls the AI", async () => {
    mockLoadOpenWork.mockResolvedValue([
      rankedItem("a", { dueDay: "2026-10-13", planSteps: [{ title: "Step", minutes: 30 }] }),
    ]);
    await GET(request("/api/today/spread?hours=2"));

    expect(mockCompleteChat).not.toHaveBeenCalled();
  });

  it("returns tonight first, then evenings with steps, with the packer's shapes", async () => {
    mockLoadOpenWork.mockResolvedValue([
      rankedItem("a", {
        title: "Problem set",
        dueAt: new Date(EVENING_DUE("2026-10-15")),
        dueDay: "2026-10-15",
        planSteps: [
          { title: "Read the brief", minutes: 30 },
          { title: "Draft it", minutes: 90 },
        ],
      }),
      rankedItem("b", {
        title: "Quiz",
        dueAt: new Date(EVENING_DUE("2026-10-16")),
        dueDay: "2026-10-16",
        planSteps: [{ title: "Marathon", minutes: 300 }],
      }),
    ]);

    const response = await GET(request("/api/today/spread?hours=2"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.generatedAt).toEqual(expect.any(String));
    expect(() => new Date(body.generatedAt).toISOString()).not.toThrow();
    // tonight is the New York day of `now`, which the packer echoes back.
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.evenings[0].day).toBe(body.today);
    // Both steps share tonight while the 2-hour budget holds; the 300-minute
    // marathon cannot fit anywhere and takes an otherwise empty evening,
    // flagged.
    expect(body.evenings[0].steps).toEqual([
      {
        assignmentId: "a",
        title: "Problem set",
        course: "Algorithms",
        stepTitle: "Read the brief",
        minutes: 30,
        overBudget: false,
      },
      {
        assignmentId: "a",
        title: "Problem set",
        course: "Algorithms",
        stepTitle: "Draft it",
        minutes: 90,
        overBudget: false,
      },
    ]);
    expect(body.evenings[1].steps).toEqual([
      {
        assignmentId: "b",
        title: "Quiz",
        course: "Algorithms",
        stepTitle: "Marathon",
        minutes: 300,
        overBudget: true,
      },
    ]);
    expect(body.overflow).toEqual([]);
    expect(body.unplanned).toEqual([]);
  });

  it("treats a stale plan as unplanned: loadOpenWork carries no steps for it", async () => {
    // A plan whose hash no longer matches arrives with planSteps null — the
    // loader's own comparison — so the spread must list it, never spread it.
    mockLoadOpenWork.mockResolvedValue([
      rankedItem("stale", {
        title: "Problem set",
        dueAt: new Date(EVENING_DUE("2026-10-15")),
        dueDay: "2026-10-15",
        planSteps: null,
      }),
    ]);

    const response = await GET(request("/api/today/spread?hours=2"));
    const body = await response.json();

    expect(body.evenings).toEqual([]);
    expect(body.unplanned).toEqual([{ assignmentId: "stale", title: "Problem set", dueDay: "2026-10-15" }]);
  });

  it("lists overflow steps that cannot fit before their due day", async () => {
    mockLoadOpenWork.mockResolvedValue([
      rankedItem("a", {
        dueAt: new Date(EVENING_DUE("2026-10-14")),
        dueDay: "2026-10-14",
        overdue: false,
        planSteps: [
          { title: "Fits tonight", minutes: 60 },
          { title: "Does not fit", minutes: 60 },
        ],
      }),
    ]);

    const response = await GET(request("/api/today/spread?hours=1"));
    const body = await response.json();

    expect(body.evenings[0].steps.map((step: { stepTitle: string }) => step.stepTitle)).toEqual(["Fits tonight"]);
    expect(body.overflow).toEqual([
      {
        assignmentId: "a",
        title: "Work a",
        course: "Algorithms",
        stepTitle: "Does not fit",
        minutes: 60,
        overBudget: false,
        dueDay: "2026-10-14",
        reason: "before-due",
      },
    ]);
  });
});
