import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPlanAssignment,
  mockExecuteRaw,
  mockPlanFindUnique,
  mockPlanCreate,
  mockPlanUpdate,
  mockPlanFindMany,
  txOptions,
} = vi.hoisted(() => ({
  mockPlanAssignment: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockPlanFindUnique: vi.fn(),
  mockPlanCreate: vi.fn(),
  mockPlanUpdate: vi.fn(),
  mockPlanFindMany: vi.fn(),
  txOptions: { last: null as unknown },
}));

const store = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

// Mimics the advisory lock's semantics: a transaction may only start reading
// after every earlier transaction for the same lock has fully committed, so
// the second of two racing first requests re-reads the cache after the first
// one has written its row.
const lockChain = vi.hoisted(() => ({ chain: Promise.resolve() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (
      body: (tx: unknown) => unknown,
      options?: unknown,
    ) => {
      txOptions.last = options;
      const lock = lockChain.chain.then(() => undefined);
      let release!: () => void;
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      lockChain.chain = lock.then(() => done);
      try {
        return await body({
          $executeRaw: (...args: unknown[]) => {
            mockExecuteRaw(...args);
            return lock;
          },
          assignmentPlan: {
            findUnique: mockPlanFindUnique,
            create: mockPlanCreate,
            update: mockPlanUpdate,
          },
        });
      } finally {
        release();
      }
    },
    assignmentPlan: { findUnique: mockPlanFindUnique, findMany: mockPlanFindMany },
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
import type { PlanInput, PlanStep } from "./plan-steps";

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
    hoursAvailable: input.hoursAvailable,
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
    ["hoursAvailable", { hoursAvailable: 4 }],
    ["hoursAvailable null", { hoursAvailable: null }],
  ])("changes when the %s input changes", (_field, override) => {
    const changed = { ...MEMBER_INPUT, ...override };
    expect(planInputHash(changed)).not.toBe(planInputHash(MEMBER_INPUT));
  });

  it("changes when a due date loses a millisecond", () => {
    const changed = { ...MEMBER_INPUT, dueAt: new Date("2026-10-19T03:59:00.001Z") };
    expect(planInputHash(changed)).not.toBe(planInputHash(MEMBER_INPUT));
  });
});

describe("getOrCreatePlan", () => {
  beforeEach(() => {
    mockPlanAssignment.mockReset().mockResolvedValue({ ok: true, steps: STEPS });
    mockExecuteRaw.mockReset().mockResolvedValue(undefined);
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    mockPlanCreate.mockReset().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      store.row = { ...data };
      return store.row;
    });
    mockPlanUpdate.mockReset().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      store.row = { ...store.row, ...data };
      return store.row;
    });
    mockPlanFindMany.mockReset().mockResolvedValue([]);
    txOptions.last = null;
    store.row = null;
  });

  it("answers a matching saved plan with cached true and no AI call", async () => {
    store.row = planRow();

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
    expect(mockPlanAssignment).not.toHaveBeenCalled();
    expect(mockPlanCreate).not.toHaveBeenCalled();
    expect(mockPlanUpdate).not.toHaveBeenCalled();
    expect(mockPlanFindUnique).toHaveBeenCalledWith({
      where: { userId_assignmentId: { userId: "user-1", assignmentId: "assignment-1" } },
    });
  });

  it("plans and saves a row when none exists, with cached false", async () => {
    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(result).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        assignmentId: "assignment-1",
        steps: STEPS,
        totalMinutes: 80,
        hoursAvailable: 2.5,
        inputHash: planInputHash(MEMBER_INPUT),
      },
    });
    expect(mockPlanUpdate).not.toHaveBeenCalled();
    expect(store.row).toMatchObject({ inputHash: planInputHash(MEMBER_INPUT), totalMinutes: 80 });
  });

  it("replaces the saved row when any plan input changes, calling the AI once", async () => {
    store.row = planRow();
    const changed = { ...MEMBER_INPUT, hoursAvailable: 4 };
    const newSteps: PlanStep[] = [
      { title: "Re-skim", minutes: 10 },
      { title: "Redraft", minutes: 30 },
      { title: "Rereview", minutes: 20 },
    ];
    mockPlanAssignment.mockResolvedValue({ ok: true, steps: newSteps });

    const result = await getOrCreatePlan("user-1", "assignment-1", changed);

    expect(result).toEqual({ ok: true, steps: newSteps, totalMinutes: 60, cached: false });
    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(mockPlanUpdate).toHaveBeenCalledWith({
      where: { userId_assignmentId: { userId: "user-1", assignmentId: "assignment-1" } },
      data: {
        steps: newSteps,
        totalMinutes: 60,
        hoursAvailable: 4,
        inputHash: planInputHash(changed),
      },
    });
    expect(store.row).toMatchObject({
      inputHash: planInputHash(changed),
      totalMinutes: 60,
      hoursAvailable: 4,
    });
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
    expect(mockPlanUpdate).not.toHaveBeenCalled();
    expect(mockPlanCreate).not.toHaveBeenCalled();
    // The old plan still serves its own inputs.
    const stillCached = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);
    expect(stillCached).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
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

  it("reads the cache only after taking the advisory lock", async () => {
    const calls: string[] = [];
    mockExecuteRaw.mockImplementation(() => {
      calls.push("lock");
      return Promise.resolve(undefined);
    });
    mockPlanFindUnique.mockImplementation(() => {
      calls.push("read");
      return Promise.resolve(null);
    });

    await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(calls.indexOf("lock")).toBeLessThan(calls.indexOf("read"));
  });

  it("gives the transaction time beyond the AI timeout", async () => {
    await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    const options = txOptions.last as { timeout: number };
    expect(options).toEqual({ timeout: expect.any(Number) });
    // AI_TIMEOUT_MS defaults to 60000 in this environment; the transaction
    // must survive the whole provider call plus bookkeeping.
    expect(options.timeout).toBeGreaterThan(60_000);
  });

  it("does not send two racing first requests to the AI: the second re-reads the cache", async () => {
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
    // The winner sits inside its AI call waiting on the gate, its lock still
    // held; the loser must be waiting for that lock and not re-planning.
    await vi.waitFor(() => expect(mockPlanAssignment).toHaveBeenCalledTimes(1));
    expect(mockPlanFindUnique).toHaveBeenCalledTimes(1);
    releasePlan();
    const [one, two] = await Promise.all([onePromise, twoPromise]);

    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(one.ok && two.ok).toBe(true);
    if (one.ok && two.ok) {
      const [uncached, cached] = one.cached ? [two, one] : [one, two];
      expect(uncached).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: false });
      expect(cached).toEqual({ ok: true, steps: STEPS, totalMinutes: 80, cached: true });
    }
  });

  it("re-plans when the saved hash matches no current input, even though a row exists", async () => {
    store.row = planRow({ inputHash: "stale-hash-from-old-inputs" });

    const result = await getOrCreatePlan("user-1", "assignment-1", MEMBER_INPUT);

    expect(mockPlanAssignment).toHaveBeenCalledTimes(1);
    expect(result.ok && !result.cached).toBe(true);
  });
});

describe("savedPlanHours", () => {
  beforeEach(() => {
    mockPlanFindMany.mockReset().mockResolvedValue([]);
  });

  it("maps every saved plan's total to hours in one query", async () => {
    mockPlanFindMany.mockResolvedValue([
      { assignmentId: "a", totalMinutes: 90 },
      { assignmentId: "b", totalMinutes: 45 },
    ]);

    const hours = await savedPlanHours("user-1");

    expect(mockPlanFindMany).toHaveBeenCalledTimes(1);
    expect(mockPlanFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { assignmentId: true, totalMinutes: true },
    });
    expect(hours.get("a")).toBe(1.5);
    expect(hours.get("b")).toBe(0.75);
    expect(hours.size).toBe(2);
  });
});

describe("getSavedPlan", () => {
  beforeEach(() => {
    mockPlanFindUnique.mockReset().mockImplementation(async () => store.row);
    store.row = null;
  });

  it("returns the saved plan with steps, total and tonight hours", async () => {
    store.row = planRow();

    const saved = await getSavedPlan("user-1", "assignment-1");

    expect(saved).toEqual({ steps: STEPS, totalMinutes: 80, hoursAvailable: 2.5 });
  });

  it("answers null when nothing is saved", async () => {
    expect(await getSavedPlan("user-1", "assignment-1")).toBeNull();
  });
});

describe("parseSavedSteps", () => {
  it("accepts a steps blob and rejects anything else", () => {
    expect(parseSavedSteps([{ title: "A", minutes: 10 }, { title: "B", minutes: 5 }])).toEqual([
      { title: "A", minutes: 10 },
      { title: "B", minutes: 5 },
    ]);
    expect(parseSavedSteps(undefined)).toBeNull();
    expect(parseSavedSteps("[]")).toBeNull();
    expect(parseSavedSteps([{ minutes: 10 }])).toBeNull();
    expect(parseSavedSteps([{ title: "A", minutes: 2.5 }])).toBeNull();
    expect(parseSavedSteps("not an array")).toBeNull();
  });
});
