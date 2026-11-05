import "server-only";
import { prisma } from "@/lib/prisma";
import { nyDayOf } from "@/lib/ny-day";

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
  ask: (limit) => `You've used today's ${limit} Ask my classes questions. You can ask again after midnight.`,
  plan: (limit) => `You've used today's ${limit} Plan tonight plans. You can plan more after midnight.`,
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
      if (day !== null) {
        await refundDailyUse(userId, feature, day);
      }
    },
  };
}

// New York's offset at one instant, DST-correct, as signed minutes ("GMT" is
// the zero-offset spelling; a name without digits reads as 0).
function offsetMinutesAtNy(instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  }).formatToParts(instant);
  const name =
    parts.find((entry) => entry.type === "timeZoneName")?.value ?? "";
  const match = /^GMT([+-]\d{2}):(\d{2})$/.exec(name);
  if (match === null) {
    return 0;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

// The instant the NY clock reads 00:00:00 of `day`. The offset at that civil
// midnight can differ from the 12:00 offset used to guess it on the day a DST
// change happens, so the guess is corrected in whole-hour steps — more than a
// couple never occur for a real zone.
function wallParts(instant: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((entry) => entry.type === type);
    return found ? found.value : "";
  };
  return {
    day: `${value("year")}-${value("month")}-${value("day")}`,
    secondsIntoDay:
      Number(value("hour")) * 3600 + Number(value("minute")) * 60 + Number(value("second")),
  };
}

const HOUR_MS = 3600000;

function nyMidnightUtc(day: string): number {
  const [year, month, dayNumber] = day.split("-").map(Number);
  // local = utc + offset, so the guess treats the civil midnight as if its
  // offset were the one the day's noon carries.
  const noonUtc = Date.UTC(year, month - 1, dayNumber, 12);
  let guess =
    noonUtc - 12 * HOUR_MS - offsetMinutesAtNy(new Date(noonUtc)) * 60000;
  for (let steps = 0; steps < 6; steps += 1) {
    const wall = wallParts(guess);
    if (wall.day === day && wall.secondsIntoDay === 0) {
      return guess;
    }
    // Wall time on an earlier day means the guess predates the midnight; wall
    // time on the target day past 00:00:00 means it sits after it.
    const tooEarly = wall.day < day;
    guess += tooEarly ? HOUR_MS : -HOUR_MS;
  }
  throw new Error(`Could not resolve New York midnight for ${day}`);
}

export function secondsUntilNextNyMidnight(now: Date): number {
  // Next civil day computed at UTC noon, where a DST shift can never move a
  // moment across the date line of the calendar.
  const current = nyDayOf(now);
  const [year, month, dayNumber] = current.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, dayNumber + 1, 12)).toISOString().slice(0, 10);
  // Rounded up so the client is never told to retry a hair too early.
  return Math.max(1, Math.ceil((nyMidnightUtc(next) - now.getTime()) / 1000));
}
