import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockVerifyAccessToken,
  mockUserFindUnique,
  mockAssignmentFindFirst,
  mockPlanAssignment,
  mockPlanFindUnique,
  mockPlanUpsert,
  mockPlanUpdateMany,
  mockQueryRaw,
  mockExecuteRaw,
} = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockAssignmentFindFirst: vi.fn(),
  mockPlanAssignment: vi.fn(),
  mockPlanFindUnique: vi.fn(),
  mockPlanUpsert: vi.fn(),
  mockPlanUpdateMany: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockExecuteRaw: vi.fn(),
}));

// The plan row the mocked database holds, shared by the cache read, the
// upsert and the GET read so the cache behaves like one store.
const store = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
    user: { findUnique: mockUserFindUnique },
    assignment: { findFirst: mockAssignmentFindFirst },
    assignmentPlan: {
      findUnique: mockPlanFindUnique,
      upsert: mockPlanUpsert,
      updateMany: mockPlanUpdateMany,
    },
  },
}));

vi.mock("@/lib/plan-steps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-steps")>();
  return { ...actual, planAssignment: mockPlanAssignment };
});

import { planInputHash } from "@/lib/plan-cache";
import { GET, PATCH, POST } from "./route";

const ASSIGNMENT_ROW = {
  title: "Project proposal",
  description: "Write two pages on your topic and cite sources.",
  dueAt: new Date("2026-10-19T03:59:00Z"),
  hasDueDate: true,
  pointsPossible: 100,
};

const STEPS = [
  { title: "Skim the brief", minutes: 15 },
  { title: "Draft the outline", minutes: 45 },
  { title: "Review and submit", minutes: 20 },
];

// The hash the route's GET compares against, for the assignment as it stands.
const ASSIGNMENT_HASH = planInputHash({
  title: "Project proposal",
  description: "Write two pages on your topic and cite sources.",
  dueAt: new Date("2026-10-19T03:59:00Z"),
  hasDueDate: true,
  pointsPossible: 100,
  hoursAvailable: null,
});

function authUserRow() {
  return { id: "user-1", email: "student@example.com" };
}

function postRequest(body?: unknown, withSession = true): Request {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/assignments/assignment-1/plan", {
    method: "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function getRequest(withSession = true): Request {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/assignments/assignment-1/plan", {
    method: "GET",
    headers,
  });
}

function patchRequest(body: unknown, withSession = true): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/assignments/assignment-1/plan", {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

function rawPatchRequest(rawBody: string, withSession = true): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/assignments/assignment-1/plan", {
    method: "PATCH",
    headers,
    body: rawBody,
  });
}

function rawRequest(rawBody: string, withSession = true): Request {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/assignments/assignment-1/plan", {
    method: "POST",
    headers,
    body: rawBody,
  });
}

const context = { params: Promise.resolve({ assignmentId: "assignment-1" }) };

const FULL_PLAN = (steps: typeof STEPS) => ({
  steps,
  totalMinutes: 80,
  planTotalMinutes: 80,
  remainingSteps: 0,
  cached: false,
});

describe("POST /api/assignments/[assignmentId]/plan", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
    mockAssignmentFindFirst.mockReset().mockResolvedValue(ASSIGNMENT_ROW);
    mockPlanAssignment.mockReset().mockResolvedValue({ ok: true, steps: STEPS });
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    mockPlanUpsert.mockReset().mockImplementation(async ({ where, create, update }: { where: { userId_assignmentId: { userId: string; assignmentId: string } }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
      const key = where.userId_assignmentId;
      const existing =
        store.row !== null &&
        store.row.userId === key.userId &&
        store.row.assignmentId === key.assignmentId
          ? store.row
          : null;
      store.row = existing ? { ...existing, ...update } : { ...create };
      return store.row;
    });
    // The daily quota is exercised through the real ai-daily-limit code: one
    // row returned admits, no row refused.
    mockQueryRaw.mockReset().mockResolvedValue([{ used: 1 }]);
    mockExecuteRaw.mockReset().mockResolvedValue(1);
    store.row = null;
  });

  it("reserves one plan use before the AI is asked, and nothing else", async () => {
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(200);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    expect(mockQueryRaw.mock.calls[0].slice(1).slice(0, 3)).toEqual(["user-1", expect.any(String), "plan"]);
    // The reservation lands between the cache read and the AI call.
    expect(mockQueryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mockPlanAssignment.mock.invocationCallOrder[0],
    );
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("a cache hit never reserves, not even when only tonight's hours change", async () => {
    await POST(postRequest(), context);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    mockQueryRaw.mockClear();

    const second = await POST(postRequest(), context);
    expect(second.status).toBe(200);
    const third = await POST(postRequest({ hoursAvailable: 4 }), context);
    expect(third.status).toBe(200);
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
  });

  it("answers 429 with the day's limit, the clear message, and Retry-After, and never calls the AI", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(429);
    const retry = Number(response.headers.get("Retry-After"));
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(90000);
    await expect(response.json()).resolves.toEqual({
      error: "You've used today's 20 Plan tonight plans. You can plan more after midnight New York time.",
      limit: 20,
    });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
    expect(mockPlanUpsert).not.toHaveBeenCalled();
    // A refusal reserved nothing, so there is nothing to refund.
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("a failed AI call refunds the reserved use, for a cap miss and an upstream failure alike", async () => {
    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error:
        "Priority's AI budget for this month is used up, so it couldn't plan this assignment. Try again next month.",
      capReached: true,
    });
    const capped = await POST(postRequest(), context);
    expect(capped.status).toBe(503);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    const reservedDay = mockQueryRaw.mock.calls[0].slice(1)[1] as string;
    expect(mockExecuteRaw.mock.calls[0].slice(1)).toEqual(["user-1", reservedDay, "plan"]);

    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    });
    mockQueryRaw.mockResolvedValue([{ used: 2 }]);
    const failed = await POST(postRequest(), context);
    expect(failed.status).toBe(502);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
  });

  it("preserves the reserved day across the refund: the day the reserve counted is the day refunded", async () => {
    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    });
    await POST(postRequest(), context);
    const refundValues = mockExecuteRaw.mock.calls[0].slice(1);
    const reserveValues = mockQueryRaw.mock.calls[0].slice(1);
    expect(refundValues).toEqual([reserveValues[0], reserveValues[1], reserveValues[2]]);
  });

  it("never consumes a use for an invalid body, a foreign assignment, or a missing session", async () => {
    await POST(postRequest([1, 2]), context);
    await POST(postRequest({ hoursAvailable: 0 }), context);
    mockAssignmentFindFirst.mockResolvedValue(null);
    await POST(postRequest(), context);
    await POST(postRequest(undefined, false), context);
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("joins followers on the leader's in-flight plan and refunds it exactly once when the leader's AI call fails", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockPlanAssignment.mockImplementation(async () => {
      await gate;
      return {
        ok: false,
        error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
        capReached: false,
      };
    });

    const leader = POST(postRequest(), context);
    const follower = POST(postRequest(), context);
    await vi.waitFor(() => expect(mockPlanAssignment).toHaveBeenCalledTimes(1));
    release();

    const [leaderResponse, followerResponse] = await Promise.all([leader, follower]);
    expect(leaderResponse.status).toBe(502);
    expect(followerResponse.status).toBe(502);
    // One reserve (leader only), one refund for the failed AI call.
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
  });

  it("plans the authenticated student's assignment found through a current course, uncached on first call", async () => {
    const response = await POST(postRequest(), context);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockAssignmentFindFirst).toHaveBeenCalledWith({
      where: { id: "assignment-1", course: { userId: "user-1", isCurrent: true } },
      select: {
        title: true,
        description: true,
        dueAt: true,
        hasDueDate: true,
        pointsPossible: true,
      },
    });
    expect(mockPlanAssignment).toHaveBeenCalledWith(
      {
        title: "Project proposal",
        description: "Write two pages on your topic and cite sources.",
        dueAt: new Date("2026-10-19T03:59:00Z"),
        hasDueDate: true,
        pointsPossible: 100,
        hoursAvailable: null,
      },
      "user-1"
    );
    expect(body).toEqual(FULL_PLAN(STEPS));
    expect(store.row).toMatchObject({ totalMinutes: 80 });
  });

  it("serves the saved plan on a second identical request without calling the planner again", async () => {
    const first = await POST(postRequest(), context);
    expect(await first.json()).toEqual(FULL_PLAN(STEPS));

    mockPlanAssignment.mockClear();
    mockPlanUpsert.mockClear();
    const second = await POST(postRequest(), context);
    const body = await second.json();

    expect(second.status).toBe(200);
    expect(mockPlanAssignment).not.toHaveBeenCalled();
    expect(mockPlanUpsert).not.toHaveBeenCalled();
    expect(body).toEqual({ ...FULL_PLAN(STEPS), cached: true });
  });

  it("changing only tonight's hours never calls the AI again", async () => {
    await POST(postRequest(), context);
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);

    const second = await POST(postRequest({ hoursAvailable: 4 }), context);
    const body = await second.json();

    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanUpsert).toHaveBeenCalledTimes(1);
    expect(body).toEqual({ ...FULL_PLAN(STEPS), cached: true });
  });

  it("slices tonight's steps off the cached full plan", async () => {
    await POST(postRequest(), context);
    // 0.5h is 30 minutes: the 15-minute first step fits, the 45-minute second
    // does not, so tonight is the first step alone.
    const second = await POST(postRequest({ hoursAvailable: 0.5 }), context);
    const body = await second.json();

    expect(body).toEqual({
      steps: [STEPS[0]],
      totalMinutes: 15,
      planTotalMinutes: 80,
      remainingSteps: 2,
      cached: true,
    });
  });

  it("keeps the first step even when it alone overruns tonight's budget", async () => {
    mockPlanAssignment.mockResolvedValue({
      ok: true,
      steps: [
        { title: "Read the brief", minutes: 40 },
        { title: "Write a draft", minutes: 20 },
        { title: "Polish", minutes: 10 },
      ],
    });
    await POST(postRequest(), context);

    const second = await POST(postRequest({ hoursAvailable: 0.5 }), context);
    const body = await second.json();

    expect(body).toEqual({
      steps: [{ title: "Read the brief", minutes: 40 }],
      totalMinutes: 40,
      planTotalMinutes: 70,
      remainingSteps: 2,
      cached: true,
    });
  });

  it("always plans the full assignment: tonight's hours never reach the planner", async () => {
    await POST(postRequest({ hoursAvailable: 2 }), context);
    expect(mockPlanAssignment.mock.calls[0][0].hoursAvailable).toBeNull();
  });

  it("accepts an empty JSON object and a body-less request", async () => {
    for (const req of [postRequest({}), postRequest()]) {
      const response = await POST(req, context);
      expect(response.status).toBe(200);
      expect(mockPlanAssignment.mock.calls.at(-1)![0].hoursAvailable).toBeNull();
    }
  });

  it("rejects a non-object body and invalid JSON", async () => {
    const arrayResponse = await POST(postRequest([1, 2]), context);
    expect(arrayResponse.status).toBe(400);
    await expect(arrayResponse.json()).resolves.toEqual({ error: "Invalid JSON body." });

    const badJson = await POST(rawRequest("{not-json"), context);
    expect(badJson.status).toBe(400);
    await expect(badJson.json()).resolves.toEqual({ error: "Invalid JSON body." });

    expect(mockAssignmentFindFirst).not.toHaveBeenCalled();
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("rejects hoursAvailable that are not numbers or outside 0.5 to 12", async () => {
    for (const hoursAvailable of [0, 0.25, -1, 12.5, "2", null, true]) {
      const response = await POST(postRequest({ hoursAvailable }), context);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: "Send hoursAvailable as a number of hours between 0.5 and 12.",
      });
    }
    expect(mockAssignmentFindFirst).not.toHaveBeenCalled();
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("accepts the hours bounds 0.5 and 12", async () => {
    for (const [hoursAvailable, expectedSteps] of [
      [0.5, [STEPS[0]]],
      [12, STEPS],
    ] as const) {
      const response = await POST(postRequest({ hoursAvailable }), context);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.steps).toEqual(expectedSteps);
    }
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
  });

  it("returns 404 for an assignment outside the student's current courses", async () => {
    mockAssignmentFindFirst.mockResolvedValue(null);
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Assignment not found." });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("requires an app session", async () => {
    const response = await POST(postRequest(undefined, false), context);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockAssignmentFindFirst).not.toHaveBeenCalled();
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("maps a used-up AI budget to 503 with a plain message and saves no plan", async () => {
    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error:
        "Priority's AI budget for this month is used up, so it couldn't plan this assignment. Try again next month.",
      capReached: true,
    });
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error:
        "Priority's AI budget for this month is used up, so it couldn't plan this assignment. Try again next month.",
    });
    expect(mockPlanUpsert).not.toHaveBeenCalled();
    expect(store.row).toBeNull();
  });

  it("maps other AI failures to 502 with a generic message and saves no plan", async () => {
    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    });
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
    });
    expect(mockPlanUpsert).not.toHaveBeenCalled();
    expect(store.row).toBeNull();
  });

  it("keeps the saved row alive when a re-plan fails", async () => {
    await POST(postRequest(), context);
    mockPlanAssignment.mockResolvedValue({
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    });
    // The assignment's inputs change, so the cache is skipped and the AI is
    // tried again — and the old row must survive the failure.
    mockAssignmentFindFirst.mockResolvedValue({ ...ASSIGNMENT_ROW, pointsPossible: 101 });
    const response = await POST(postRequest(), context);
    expect(response.status).toBe(502);
    expect(store.row).toMatchObject({ totalMinutes: 80 });
    expect(mockPlanUpsert).toHaveBeenCalledTimes(1);
  });

  it("forces dynamic rendering", async () => {
    const { dynamic } = await import("./route");
    expect(dynamic).toBe("force-dynamic");
  });
});

describe("GET /api/assignments/[assignmentId]/plan", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
    mockAssignmentFindFirst.mockReset().mockResolvedValue(ASSIGNMENT_ROW);
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    mockQueryRaw.mockReset().mockResolvedValue([{ used: 1 }]);
    mockExecuteRaw.mockReset().mockResolvedValue(1);
    store.row = null;
  });

  it("never consumes a plan use, saved plan or not", async () => {
    await GET(getRequest(), context);
    store.row = {
      assignmentId: "assignment-1",
      userId: "user-1",
      steps: STEPS,
      totalMinutes: 80,
      inputHash: "abc",
    };
    await GET(getRequest(), context);
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it("returns the saved full plan", async () => {
    store.row = {
      assignmentId: "assignment-1",
      userId: "user-1",
      steps: STEPS,
      totalMinutes: 80,
      inputHash: "abc",
    };
    const response = await GET(getRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      steps: STEPS,
      totalMinutes: 80,
      cached: true,
      current: false,
    });
  });

  describe("PATCH /api/assignments/[assignmentId]/plan", () => {
    beforeEach(() => {
      mockVerifyAccessToken.mockReset().mockResolvedValue({
        authUserId: "auth-user-1",
        email: "student@example.com",
      });
      mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
      mockAssignmentFindFirst.mockReset().mockResolvedValue(ASSIGNMENT_ROW);
      mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
      mockPlanUpdateMany.mockReset().mockImplementation(
        async ({
          where,
          data,
        }: {
          where: { userId: string; assignmentId: string };
          data: Record<string, unknown>;
        }) => {
          if (
            store.row === null ||
            store.row.userId !== where.userId ||
            store.row.assignmentId !== where.assignmentId
          ) {
            return { count: 0 };
          }
          store.row = { ...store.row, ...data };
          return { count: 1 };
        },
      );
      store.row = null;
    });

    it("saves edited steps for the authenticated student's plan without changing its input hash", async () => {
      store.row = {
        userId: "user-1",
        assignmentId: "assignment-1",
        steps: STEPS,
        totalMinutes: 80,
        inputHash: ASSIGNMENT_HASH,
      };
      const edited = [
        { title: "Read the brief", minutes: 20 },
        { title: "Draft the outline", minutes: 50 },
        { title: "Review and submit", minutes: 15 },
      ];
      const response = await PATCH(patchRequest({ steps: edited }), context);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        steps: edited,
        totalMinutes: 85,
        cached: true,
        current: true,
      });
      expect(mockPlanUpdateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", assignmentId: "assignment-1" },
        data: { steps: edited, totalMinutes: 85 },
      });
      expect(store.row).toEqual({
        userId: "user-1",
        assignmentId: "assignment-1",
        steps: edited,
        totalMinutes: 85,
        inputHash: ASSIGNMENT_HASH,
      });
    });

    it("rejects malformed or out-of-range steps without saving", async () => {
      for (const request of [
        rawPatchRequest("{not-json"),
        patchRequest({}),
        patchRequest({ steps: [] }),
        patchRequest({
          steps: [
            { title: "One", minutes: 30 },
            { title: "Two", minutes: 30 },
            { title: "Three", minutes: "30" },
          ],
        }),
      ]) {
        const response = await PATCH(request, context);
        expect(response.status).toBe(400);
      }
      expect(mockPlanUpdateMany).not.toHaveBeenCalled();
    });

    it("requires authentication and current-course ownership", async () => {
      const unauthorizedResponse = await PATCH(patchRequest({ steps: STEPS }, false), context);
      expect(unauthorizedResponse.status).toBe(401);
      mockAssignmentFindFirst.mockResolvedValue(null);
      const missingResponse = await PATCH(patchRequest({ steps: STEPS }), context);
      expect(missingResponse.status).toBe(404);
      expect(mockPlanUpdateMany).not.toHaveBeenCalled();
    });

    it("returns no-plan when there is no saved plan for this assignment", async () => {
      const response = await PATCH(patchRequest({ steps: STEPS }), context);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "No plan yet." });
      expect(mockPlanUpdateMany).not.toHaveBeenCalled();
    });
  });

  it("reports the saved plan as current while its hash still matches the assignment", async () => {
    store.row = {
      assignmentId: "assignment-1",
      userId: "user-1",
      steps: STEPS,
      totalMinutes: 80,
      inputHash: ASSIGNMENT_HASH,
    };
    const response = await GET(getRequest(), context);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.current).toBe(true);
    expect(body.steps).toEqual(STEPS);
  });

  it("reports the saved plan as not current once the assignment changed", async () => {
    store.row = {
      assignmentId: "assignment-1",
      userId: "user-1",
      steps: STEPS,
      totalMinutes: 80,
      inputHash: ASSIGNMENT_HASH,
    };
    mockAssignmentFindFirst.mockResolvedValue({ ...ASSIGNMENT_ROW, pointsPossible: 101 });
    const response = await GET(getRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      steps: STEPS,
      totalMinutes: 80,
      cached: true,
      current: false,
    });
  });

  it("answers 404 when no plan has been made yet", async () => {
    const response = await GET(getRequest(), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "No plan yet." });
  });

  it("answers 404 for an assignment outside the student's current courses", async () => {
    mockAssignmentFindFirst.mockResolvedValue(null);
    const response = await GET(getRequest(), context);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Assignment not found." });
  });

  it("requires an app session", async () => {
    const response = await GET(getRequest(false), context);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockAssignmentFindFirst).not.toHaveBeenCalled();
  });
});
