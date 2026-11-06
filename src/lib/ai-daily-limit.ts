import "server-only";
import { prisma } from "@/lib/prisma";
import { nyDayOf } from "@/lib/ny-day";
import { nyWallTimeToInstant } from "@/lib/ny-time";

// Daily AI budget per student, counted in the campus clock so the reset lands
// at midnight where the student is (New York), not whenever the server's UTC
// day happens to roll over.
export const DAILY_LIMITS = { ask: 30, plan: 20 } as const;

export type DailyFeature = keyof typeof DAILY_LIMITS;

export type DailyReserve =
  | { allowed: true; day: string }
  | { allowed: false; limit: number; retryAfterSeconds: number };

// One insert-or-increment decides admission: the increment only lands while
// the counter is still below the limit, so two concurrent requests can never
// both be the call that crosses it.
export async function reserveDailyUse(
  userId: string,
  feature: DailyFeature,
  now: Date = new Date(),
): Promise<DailyReserve> {
  const day = nyDayOf(now);
  const limit = DAILY_LIMITS[feature];
  const rows = (await prisma.$queryRaw`
    INSERT INTO "AiDailyQuota" ("userId", "day", "feature", "used", "updatedAt")
    VALUES (${userId}::text, ${day}::text, ${feature}::text, 1, now())
    ON CONFLICT ("userId", "day", "feature") DO UPDATE
    SET "used" = "AiDailyQuota"."used" + 1,
        "updatedAt" = now()
    WHERE "AiDailyQuota"."used" < ${limit}::int
    RETURNING "used"
  `) as unknown as readonly unknown[];
  if (rows.length === 1) {
    return { allowed: true, day };
  }
  return { allowed: false, limit, retryAfterSeconds: secondsUntilNextNyMidnight(now) };
}

// A failed AI call must not cost the student a use: counted back down without
// ever going negative, and never allowed to break the response it precedes.
export async function refundDailyUse(
  userId: string,
  feature: DailyFeature,
  day: string,
): Promise<void> {
  try {
    await prisma.$executeRaw`
      UPDATE "AiDailyQuota"
      SET "used" = GREATEST("used" - 1, 0),
          "updatedAt" = now()
      WHERE "userId" = ${userId}::text
        AND "day" = ${day}::text
        AND "feature" = ${feature}::text
    `;
  } catch {
    console.error(REFUND_FAILURE_MESSAGE);
  }
}

const REFUND_FAILURE_MESSAGE = "ai-daily-limit: could not refund a daily use";

const DAILY_LIMIT_MESSAGES: Record<DailyFeature, (limit: number) => string> = {
  ask: (limit) =>
    `You've used today's ${limit} Ask my classes questions. You can ask again after midnight New York time.`,
  plan: (limit) =>
    `You've used today's ${limit} Plan tonight plans. You can plan more after midnight New York time.`,
};

export function dailyLimitMessage(feature: DailyFeature): string {
  return DAILY_LIMIT_MESSAGES[feature](DAILY_LIMITS[feature]);
}

// A reserve callback plus the day it used, for callers (the plan route) that
// only learn whether the AI call happened afterwards: refund() gives the use
// back exactly when a use was taken, at most once, and is a no-op otherwise.
export type DailyUseClaim = {
  reserve: () => Promise<DailyReserve>;
  refund: () => Promise<void>;
};

export function dailyUseClaim(userId: string, feature: DailyFeature): DailyUseClaim {
  let day: string | null = null;
  return {
    reserve: async () => {
      const reserve = await reserveDailyUse(userId, feature);
      if (reserve.allowed) {
        day = reserve.day;
      }
      return reserve;
    },
    refund: async () => {
      // The day is dropped before the refund is awaited, so a double call can
      // never spend a single use twice.
      const usedDay = day;
      day = null;
      if (usedDay !== null) {
        await refundDailyUse(userId, feature, usedDay);
      }
    },
  };
}

export function secondsUntilNextNyMidnight(now: Date): number {
  // Next civil day computed at UTC noon, where a DST shift can never move a
  // moment across the date line of the calendar.
  const current = nyDayOf(now);
  const [year, month, dayNumber] = current.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, dayNumber + 1, 12)).toISOString().slice(0, 10);
  // Rounded up so the client is never told to retry a hair too early.
  return Math.max(1, Math.ceil((nyWallTimeToInstant(next, "00:00").getTime() - now.getTime()) / 1000));
}
