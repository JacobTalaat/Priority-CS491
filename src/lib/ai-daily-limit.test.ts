import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockQueryRaw, mockExecuteRaw } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
  mockExecuteRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw, $executeRaw: mockExecuteRaw },
}));

import { DAILY_LIMITS, dailyUseClaim, refundDailyUse, reserveDailyUse, secondsUntilNextNyMidnight } from "./ai-daily-limit";

beforeEach(() => {
  mockQueryRaw.mockReset();
  mockExecuteRaw.mockReset();
});

describe("reserveDailyUse", () => {
  it("counts a use in the New York day of the given time", async () => {
    mockQueryRaw.mockResolvedValue([{ used: 5 }]);
    const reserve = await reserveDailyUse("user-1", "ask", new Date("2026-11-05T20:00:00-05:00"));
    // 20:00 in New York is 01:00 UTC the next day, but the quota day follows
    // the campus clock.
    expect(reserve).toEqual({ allowed: true, day: "2026-11-05" });
    expect(mockQueryRaw.mock.calls[0].slice(1)).toEqual(["user-1", "2026-11-05", "ask", DAILY_LIMITS.ask]);
  });

  it("admits with one guarded insert-or-increment statement", async () => {
    mockQueryRaw.mockResolvedValue([{ used: 30 }]);
    await reserveDailyUse("user-1", "plan", new Date("2026-11-05T20:00:00-05:00"));
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const sql = mockQueryRaw.mock.calls[0][0].join(" ");
    expect(sql).toContain('INSERT INTO "AiDailyQuota"');
    expect(sql).toContain("ON CONFLICT");
    expect(sql).toContain('"AiDailyQuota"."used" <');
    expect(sql).toContain('RETURNING "used"');
    expect(sql).toContain("RETURNING");
  });

  it("allows while used stays below the limit and refuses once it is reached", async () => {
    mockQueryRaw.mockResolvedValue([{ used: 29 }]);
    await expect(reserveDailyUse("user-1", "ask")).resolves.toMatchObject({ allowed: true });

    mockQueryRaw.mockResolvedValue([]);
    const refused = await reserveDailyUse("user-1", "ask");
    expect(refused).toEqual({ allowed: false, limit: 30, retryAfterSeconds: expect.any(Number) });
  });

  it("carries each feature's own limit", async () => {
    mockQueryRaw.mockResolvedValue([{ used: 2 }]);
    await reserveDailyUse("user-1", "ask");
    await reserveDailyUse("user-1", "plan");
    expect(mockQueryRaw.mock.calls[0].slice(1)[3]).toBe(30);
    expect(mockQueryRaw.mock.calls[1].slice(1)[3]).toBe(20);
  });

  it("points the retry at the next New York midnight on a normal night", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const refused = await reserveDailyUse(
      "user-1",
      "ask",
      new Date("2026-11-05T22:00:00-05:00"),
    );
    expect(refused).toEqual({ allowed: false, limit: 30, retryAfterSeconds: 7200 });
  });

  it("is DST-correct on a spring-forward night", async () => {
    // 2026-03-08: the next midnight is 00:00 EDT, which sits an hour earlier
    // in UTC than an EST-only guess would say.
    mockQueryRaw.mockResolvedValue([]);
    const refused = await reserveDailyUse(
      "user-1",
      "plan",
      new Date("2026-03-08T23:30:00-04:00"),
    );
    expect(refused).toEqual({ allowed: false, limit: 20, retryAfterSeconds: 1800 });
  });

  it("is DST-correct on a fall-back night", async () => {
    // 2026-11-01: by 23:30 the campus is back on EST, and the next midnight
    // sits an hour later in UTC than an EDT guess would say.
    mockQueryRaw.mockResolvedValue([]);
    const refused = await reserveDailyUse(
      "user-1",
      "plan",
      new Date("2026-11-01T23:30:00-05:00"),
    );
    expect(refused).toEqual({ allowed: false, limit: 20, retryAfterSeconds: 1800 });
  });

  it("counts every refused second: seconds into the next day stay under a day", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const refused = await reserveDailyUse(
      "user-1",
      "ask",
      new Date("2026-11-05T00:30:00-05:00"),
    );
    // 23.5 hours until midnight.
    expect(refused).toEqual({ allowed: false, limit: 30, retryAfterSeconds: 84600 });
  });
});

describe("secondsUntilNextNyMidnight", () => {
  it("measures to the instant the New York clock reads midnight", () => {
    expect(secondsUntilNextNyMidnight(new Date("2026-11-05T22:00:00-05:00"))).toBe(7200);
    expect(secondsUntilNextNyMidnight(new Date("2026-11-05T23:59:59-05:00"))).toBe(1);
  });

  it("the evening before spring-forward: the next midnight starts a 23-hour day", () => {
    expect(secondsUntilNextNyMidnight(new Date("2026-03-07T22:00:00-05:00"))).toBe(7200);
  });

  it("the evening before fall-back: the next midnight starts a 25-hour day", () => {
    expect(secondsUntilNextNyMidnight(new Date("2026-10-31T22:00:00-04:00"))).toBe(7200);
  });

  it("the transition evening itself still measures to the midnight after it", () => {
    // 2026-03-08 at 23:30 EDT: the next midnight (Mar 9) ends the 23-hour day.
    expect(secondsUntilNextNyMidnight(new Date("2026-03-08T23:30:00-04:00"))).toBe(1800);
    // 2026-11-01 at 23:30 EST: the next midnight (Nov 2) ends the 25-hour day.
    expect(secondsUntilNextNyMidnight(new Date("2026-11-01T23:30:00-05:00"))).toBe(1800);
  });
});

describe("dailyUseClaim", () => {
  it("refunds the reserved day at most once, even when refund is called twice", async () => {
    mockQueryRaw.mockResolvedValue([{ used: 1 }]);
    const claim = dailyUseClaim("user-1", "plan");
    const reserve = await claim.reserve();
    expect(reserve).toMatchObject({ allowed: true });
    // The reserved day is whatever today's New York day is; the refund must
    // target exactly the row the reserve counted.
    const reservedDay = mockQueryRaw.mock.calls[0].slice(1)[1] as string;

    await claim.refund();
    await claim.refund();

    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    expect(reserve).toMatchObject({ day: reservedDay });
    expect(mockExecuteRaw.mock.calls[0].slice(1)).toEqual(["user-1", reservedDay, "plan"]);
  });

  it("refund is a no-op when the reserve was refused", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const claim = dailyUseClaim("user-1", "plan");
    expect(await claim.reserve()).toMatchObject({ allowed: false });

    await claim.refund();
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });
});

describe("refundDailyUse", () => {
  it("decrements the exact user, day and feature row, bottoming out at zero", async () => {
    mockExecuteRaw.mockResolvedValue(1);
    await expect(refundDailyUse("user-1", "ask", "2026-11-05")).resolves.toBeUndefined();
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    const sql = mockExecuteRaw.mock.calls[0][0].join(" ");
    // GREATEST keeps a refund past an empty counter from driving it negative.
    expect(sql).toContain("GREATEST");
    expect(sql).toContain('UPDATE "AiDailyQuota"');
    expect(mockExecuteRaw.mock.calls[0].slice(1)).toEqual(["user-1", "2026-11-05", "ask"]);
  });

  it("never throws when the database does, and logs a fixed line", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockExecuteRaw.mockRejectedValue(new Error("database down"));
    await expect(refundDailyUse("user-1", "plan", "2026-11-05")).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith("ai-daily-limit: could not refund a daily use");
    errorSpy.mockRestore();
  });
});
