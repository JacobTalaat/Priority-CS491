import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPlanAssignment, mockPlanFindUnique, mockPlanUpsert, mockPlanFindMany } = vi.hoisted(() => ({
  mockPlanAssignment: vi.fn(),
  mockPlanFindUnique: vi.fn(),
  mockPlanUpsert: vi.fn(),
  mockPlanFindMany: vi.fn(),
}));

const store = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    assignmentPlan: {
      findUnique: mockPlanFindUnique,
      upsert: mockPlanUpsert,
      findMany: mockPlanFindMany,
    },
  },
}));

vi.mock("@/lib/plan-steps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-steps")>();
  return { ...actual, planAssignment: mockPlanAssignment };
});

import {
  getOrCreatePlan,
  getSavedPlan,
  parseSavedSteps,
  planInputHash,
  savedPlanHours,
} from "./plan-cache";
import { PLAN_MAX_STEP_MINUTES, PLAN_MAX_TITLE_CHARS, type PlanInput, type PlanStep } from "./plan-steps";

const MEMBER_INPUT: PlanInput = {
  title: "Project proposal",
  description: "Write two pages on your topic and cite sources.",
  dueAt: new Date("2026-10-19T03:59:00Z"),
  hasDueDate: true,
  pointsPossible: 100,
  hoursAvailable: 2.5,
};

const STEPS: PlanStep[] = [
  { title: "Skim the brief", minutes: 15 },
  { title: "Draft the outline", minutes: 45 },
  { title: "Review and submit", minutes: 20 },
];

function planRow(overrides: Record<string, unknown> = {}, input: PlanInput = MEMBER_INPUT) {
  return {
    userId: "user-1",
    assignmentId: "assignment-1",
    steps: STEPS,
    totalMinutes: 80,
    inputHash: planInputHash(input),
    ...overrides,
  };
}

describe("planInputHash", () => {
  it("hashes equal inputs to the same value, whatever object holds them", () => {
    const same = { ...MEMBER_INPUT, dueAt: new Date("2026-10-19T03:59:00Z") };
    expect(planInputHash(MEMBER_INPUT)).toBe(planInputHash(same));
  });

  it.each([
    ["title", { title: "Different title" }],
    ["description", { description: "Different description" }],
    ["dueAt", { dueAt: new Date("2026-12-01T04:00:00Z") }],
    ["hasDueDate", { hasDueDate: false }],
    ["pointsPossible", { pointsPossible: 50 }],
  ])("changes when the %s input changes", (_field, override) => {
    const changed = { ...MEMBER_INPUT, ...override };
    expect(planInputHash(changed)).not.toBe(planInputHash(MEMBER_INPUT));
  });

  it("changes when a due date loses a millisecond", () => {
    const changed = { ...MEMBER_INPUT, dueAt: new Date("2026-10-19T03:59:00.001Z") };
    expect(planInputHash(changed)).not.toBe(planInputHash(MEMBER_INPUT));
  });

  it("ignores tonight's hours: the saved plan is never capped by them", () => {
    expect(planInputHash(MEMBER_INPUT)).toBe(planInputHash({ ...MEMBER_INPUT, hoursAvailable: null }));
    expect(planInputHash(MEMBER_INPUT)).toBe(planInputHash({ ...MEMBER_INPUT, hoursAvailable: 12 }));
  });
});

describe("getOrCreatePlan", () => {
  beforeEach(() => {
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
    mockPlanFindMany.mockReset().mockResolvedValue([]);
    store.row = null;
  });

  it("answers a matching saved plan with cached true and no AI call", async () => {
    store.row = planRow();

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
    expect(mockPlanUpsert).not.toHaveBeenCalled();
    expect(mockPlanFindUnique).toHaveBeenCalledWith({
      where: { userId_assignmentId: { userId: "user-1", assignmentId: "assignment-1" } },
    });
  });

  it("serves the saved plan even when tonight's hours change", async () => {
    store.row = planRow();

    const result = await getOrCreatePlan("user-1", "assignment-1", { ...MEMBER_INPUT, hoursAvailable: 12 });

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("plans and saves a row when none exists, with cached false", async () => {
    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanUpsert).toHaveBeenCalledWith({
      where: { userId_assignmentId: { userId: "user-1", assignmentId: "assignment-1" } },
      create: {
        userId: "user-1",
        assignmentId: "assignment-1",
        steps: STEPS,
        totalMinutes: 80,
        inputHash: planInputHash(MEMBER_INPUT),
      },
      update: {
        steps: STEPS,
        totalMinutes: 80,
        inputHash: planInputHash(MEMBER_INPUT),
      },
    });
    expect(store.row).toMatchObject({ inputHash: planInputHash(MEMBER_INPUT), totalMinutes: 80 });
  });

  it("sends the planner an uncapped assignment whatever tonight's hours are", async () => {
    await getOrCreatePlan("user-1", "assignment-1", { ...MEMBER_INPUT, hoursAvailable: 3 });

    expect(mockPlanAssignment.mock.calls[0][0].hoursAvailable).toBeNull();
  });

  it("replaces the saved row when a plan input changes, calling the AI once", async () => {
    store.row = planRow();
    const changed = { ...MEMBER_INPUT, pointsPossible: 300 };
    const newSteps: PlanStep[] = [
      { title: "Re-skim", minutes: 10 },
      { title: "Redraft", minutes: 30 },
      { title: "Rereview", minutes: 20 },
    ];
    mockPlanAssignment.mockResolvedValue({ ok: true, steps: newSteps });

    const result = await getOrCreatePlan("user-1", "assignment-1", changed);

    expect(result).toEqual({ ok: true, steps: newSteps, totalMinutes: 60, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanUpsert).toHaveBeenCalledTimes(1);
    expect(store.row).toMatchObject({
      inputHash: planInputHash(changed),
      totalMinutes: 60,
    });
    // And the planner is asked again if the old inputs ever come back: the
    // row they used to match is gone.
    const old = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    expect(old).toMatchObject({ ok: true, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(2);
  });

  it("returns the AI failure unchanged and leaves a saved plan untouched", async () => {
    store.row = planRow();
    const changed = { ...MEMBER_INPUT, pointsPossible: 300 };
    const failure = {
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    };
    mockPlanAssignment.mockResolvedValue(failure);

    const result = await getOrCreatePlan("user-1", "assignment-1", changed);

    expect(result).toEqual(failure);
    expect(mockPlanUpsert).not.toHaveBeenCalled();
  });

  it("returns the AI failure unchanged and saves no row when none exists", async () => {
    const failure = {
      ok: false,
      error:
        "Priority's AI budget for this month is used up, so it couldn't plan this assignment. Try again next month.",
      capReached: true,
    };
    mockPlanAssignment.mockResolvedValue(failure);

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual(failure);
    expect(store.row).toBeNull();
  });

  it("shares one AI call between two parallel requests for the same inputs", async () => {
    let releasePlan!: () => void;
    const gate = new Promise<void>((resolve) => {
      releasePlan = resolve;
    });
    mockPlanAssignment.mockImplementation(async () => {
      await gate;
      return { ok: true, steps: STEPS };
    });

    const onePromise = getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    const twoPromise = getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    await vi.waitFor(() => expect(mockPlanAssignment).toHaveBeenCalledTimes(1));
    // The second request must join the in-flight plan, not make its own.
    expect(mockPlanFindUnique).toHaveBeenCalledTimes(1);
    releasePlan();
    const [one, two] = await Promise.all([onePromise, twoPromise]);

    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanUpsert).toHaveBeenCalledTimes(1);
    expect(one.ok && two.ok).toBe(true);
    if (one.ok && two.ok) {
      expect(two.steps).toEqual(one.steps);
      expect(two.totalMinutes).toBe(one.totalMinutes);
    }
  });

  it("releases the in-flight key after a failure, so the next call retries the AI", async () => {
    const failure = {
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    };
    mockPlanAssignment.mockResolvedValue(failure);

    expect(await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT)).toEqual(failure);

    const success = { ok: true, steps: STEPS } as const;
    mockPlanAssignment.mockResolvedValue(success);
    expect(await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT)).toMatchObject({ ok: true });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(2);
  });

  it("propagates a failed cache read, stays silent on process unhandledRejection, and releases the key", async () => {
    const rejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      const boom = new Error("database down");
      mockPlanFindUnique.mockRejectedValueOnce(boom).mockResolvedValue(null);

      await expect(getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT)).rejects.toBe(boom);

      // Node reports unhandled rejections at the end of the sweep, so give the
      // process a settle window before trusting the empty list.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(rejections).toEqual([]);

      // The released key lets the next call run its own cache read.
      const second = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
      expect(second).toMatchObject({ ok: true, cached: false });
      expect(mockPlanFindUnique).toHaveBeenCalledTimes(2);
      expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    } finally {
      process.removeListener("unhandledRejection", onUnhandledRejection);
    }
  });

  it("writes nothing on a failed AI call but still retries rather than serving the failure", async () => {
    const failure = {
      ok: false,
      error: "Priority couldn't turn this assignment into steps right now. Try again in a little while.",
      capReached: false,
    };
    mockPlanAssignment.mockResolvedValueOnce(failure).mockResolvedValueOnce({ ok: true, steps: STEPS });

    const first = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    const second = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(first).toEqual(failure);
    expect(second).toMatchObject({ ok: true, cached: false });
    expect(mockPlanUpsert).toHaveBeenCalledTimes(1);
    expect(store.row).toMatchObject({ totalMinutes: 80 });
  });

  it("still returns the paid-for plan when saving it fails", async () => {
    const couldNotSave = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPlanUpsert.mockRejectedValue(new Error("database down"));

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: false });
    expect(couldNotSave).toHaveBeenCalledWith("plan-cache: could not save a plan");
    couldNotSave.mockRestore();
  });
});

describe("getOrCreatePlan reserve callback", () => {
  const ALLOWED = { allowed: true as const, day: "2026-11-05" };
  const REFUSED = { allowed: false as const, limit: 20, retryAfterSeconds: 900 };

  // One timeline for the reserve callback and the AI call, so ordering claims
  // read straight off a single array.
  let events: string[];
  let reserveResult: typeof ALLOWED | typeof REFUSED;

  beforeEach(() => {
    events = [];
    reserveResult = ALLOWED;
    mockPlanAssignment.mockReset().mockImplementation(async () => {
      events.push("plan");
      return { ok: true, steps: STEPS };
    });
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    mockPlanUpsert.mockReset().mockImplementation(async ({ create }: { create: Record<string, unknown> }) => {
      store.row = create;
      return create;
    });
    mockPlanFindMany.mockReset().mockResolvedValue([]);
    store.row = null;
  });

  const reserve = async () => {
    events.push("reserve");
    return reserveResult;
  };

  it("never reserves for a cache hit", async () => {
    store.row = planRow();

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
    expect(events).toEqual([]);
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("reserves once on a cache miss, between the cache read and the AI call", async () => {
    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);

    expect(result).toMatchObject({ ok: true, cached: false });
    expect(events).toEqual(["reserve", "plan"]);
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
  });

  it("stands the refusal in for the plan: no AI call, nothing saved, key released", async () => {
    reserveResult = REFUSED;

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);

    expect(result).toEqual({
      ok: false,
      dailyLimitReached: true,
      limit: 20,
      retryAfterSeconds: 900,
    });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
    expect(mockPlanUpsert).not.toHaveBeenCalled();

    // The refusal releases the in-flight key, so a later call tries again and
    // is refused again by its own reserve.
    const again = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);
    expect(again).toEqual(result);
    expect(events).toEqual(["reserve", "reserve"]);
    expect(mockPlanAssignment).not.toHaveBeenCalled();
  });

  it("reserves only inside the single-flight leader: followers share the promise unreserved", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockPlanAssignment.mockImplementation(async () => {
      await gate;
      return { ok: true, steps: STEPS };
    });

    const leader = getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);
    const follower = getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT, reserve);
    await vi.waitFor(() => expect(mockPlanAssignment).toHaveBeenCalledTimes(1));
    release();

    expect(await leader).toMatchObject({ ok: true, cached: false });
    expect(await follower).toMatchObject({ ok: true, cached: false });
    expect(events).toEqual(["reserve"]);
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
  });

  it("is optional: a request without a callback plans the AI without reserving", async () => {
    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    expect(result).toMatchObject({ ok: true, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
  });
});

describe("savedPlanHours", () => {
  beforeEach(() => {
    mockPlanFindMany.mockReset().mockResolvedValue([]);
  });

  it("maps every saved plan's total, hash and steps in one query", async () => {
    mockPlanFindMany.mockResolvedValue([
      {
        assignmentId: "a",
        totalMinutes: 90,
        inputHash: "hash-a",
        steps: [
          { title: "Skim the brief", minutes: 20 },
          { title: "Draft the outline", minutes: 50 },
          { title: "Review and submit", minutes: 20 },
        ],
      },
      { assignmentId: "b", totalMinutes: 45, inputHash: "hash-b", steps: [] },
    ]);

    const plans = await savedPlanHours("user-1");

    expect(mockPlanFindMany).toHaveBeenCalledTimes(1);
    expect(mockPlanFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { assignmentId: true, totalMinutes: true, inputHash: true, steps: true },
    });
    expect(plans.get("a")).toEqual({
      totalMinutes: 90,
      inputHash: "hash-a",
      steps: [
        { title: "Skim the brief", minutes: 20 },
        { title: "Draft the outline", minutes: 50 },
        { title: "Review and submit", minutes: 20 },
      ],
    });
    // A steps blob that breaks the plan bounds keeps the estimate but no steps.
    expect(plans.get("b")).toEqual({ totalMinutes: 45, inputHash: "hash-b", steps: null });
    expect(plans.size).toBe(2);
  });
});

describe("getSavedPlan", () => {
  beforeEach(() => {
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    store.row = null;
  });

  it("returns the saved plan with steps, total, and the hash it was made from", async () => {
    store.row = planRow();

    const saved = await getSavedPlan("user-1", "assignment-1");

    expect(saved).toEqual({ steps: STEPS, totalMinutes: 80, inputHash: planInputHash(MEMBER_INPUT) });
  });

  it("answers null when nothing is saved", async () => {
    expect(await getSavedPlan("user-1", "assignment-1")).toBeNull();
  });

  it("answers null when the stored blob breaks the plan bounds", async () => {
    store.row = planRow({ steps: [], totalMinutes: 0 });

    expect(await getSavedPlan("user-1", "assignment-1")).toBeNull();
  });
});

describe("parseSavedSteps", () => {
  it("accepts a steps blob that matches the row's total", () => {
    expect(parseSavedSteps(STEPS, 80)).toEqual(STEPS);
  });

  it("rejects every blob that parsePlanSteps would reject", () => {
    // Fewer than three or more than seven steps.
    expect(parseSavedSteps([], 0)).toBeNull();
    expect(parseSavedSteps(STEPS.slice(0, 2), 60)).toBeNull();
    expect(
      parseSavedSteps(
        Array.from({ length: 8 }, () => ({ title: "Same", minutes: 10 })),
        80,
      ),
    ).toBeNull();
    // A blank or overlong title.
    expect(parseSavedSteps([{ title: "   ", minutes: 30 }, ...STEPS.slice(1)], 80)).toBeNull();
    const long = "x".repeat(PLAN_MAX_TITLE_CHARS + 1);
    expect(parseSavedSteps([{ title: long, minutes: 30 }, ...STEPS.slice(1)], 80)).toBeNull();
    // Out-of-bounds minutes.
    expect(parseSavedSteps([{ title: "A", minutes: 0 }, ...STEPS.slice(1)], 80)).toBeNull();
    expect(
      parseSavedSteps([{ title: "A", minutes: PLAN_MAX_STEP_MINUTES + 1 }, ...STEPS.slice(1)], 80),
    ).toBeNull();
    // Non-step entries and non-array blobs.
    expect(parseSavedSteps([{ minutes: 30 }, ...STEPS.slice(1)], 80)).toBeNull();
    expect(parseSavedSteps("[]")).toBeNull();
    expect(parseSavedSteps(undefined)).toBeNull();
  });

  it("rejects a total that disagrees with the steps", () => {
    expect(parseSavedSteps(STEPS, 79)).toBeNull();
    expect(parseSavedSteps(STEPS, 81)).toBeNull();
  });

  it("trims titles, never their minutes", () => {
    const blob = [{ title: "  Skim the brief  ", minutes: 15 }, ...STEPS.slice(1)];
    expect(parseSavedSteps(blob, 80)).toEqual(STEPS);
  });
});
