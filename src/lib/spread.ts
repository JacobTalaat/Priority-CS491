import type { PlanStep } from "@/lib/plan-steps";

// "Spread it out": a saved plan's steps packed into the evenings left before
// each item is due. Pure and deterministic — the same items, today and budget
// always produce the same answer, so the route never guesses twice.

// Evenings run from today through 14 New York calendar days ahead, inclusive:
// 15 evenings. Calendar days, not 24-hour blocks, so a DST shift never moves
// an evening.
export const SPREAD_EVENING_COUNT = 15;

// An evening is after a morning deadline: work due before 18:00 in New York
// must be finished the evening before its due day.
const EVENING_START_HOUR = 18;

// What the caller hands in, in ranked order. RankedItem satisfies this; the
// narrow shape keeps the packer testable without the ranking's machinery.
export type SpreadItem = {
  assignmentId: string;
  title: string;
  courseName: string;
  // The real due timestamp, null when the item has no due date. The 18:00
  // rule reads the New York clock time of this instant.
  dueAt: Date | null;
  // YYYY-MM-DD in America/New_York, null when the item has no due date.
  dueDay: string | null;
  overdue: boolean;
  // The saved plan's steps when the plan still matches the assignment (the
  // same currency the ranking's hours use), else null — an item without
  // current steps is unplanned, never spread on a stale plan.
  planSteps?: PlanStep[] | null;
};

export type SpreadPlacedStep = {
  assignmentId: string;
  title: string;
  course: string;
  stepTitle: string;
  minutes: number;
  // True only for a step longer than the whole evening budget: it takes an
  // otherwise empty evening, which the budget check must forgive.
  overBudget: boolean;
};

export type SpreadOverflowReason =
  // The item's last usable evening sits inside the window (or before it:
  // work due this morning already missed tonight), so the due day is what
  // the step missed.
  | "before-due"
  // The item is undated or due past the window, so the next two weeks are
  // what the step could not fit in.
  | "window";

export type SpreadEvening = {
  day: string;
  minutes: number;
  steps: SpreadPlacedStep[];
};

export type SpreadOverflowStep = SpreadPlacedStep & {
  // The item's real due day, for the "doesn't fit" lists.
  dueDay: string | null;
  reason: SpreadOverflowReason;
};

export type SpreadUnplannedItem = {
  assignmentId: string;
  title: string;
  dueDay: string | null;
};

export type SpreadPlan = {
  today: string;
  // Every evening that received steps, in day order — tonight first.
  evenings: SpreadEvening[];
  // Steps that could not be placed. Nothing is ever silently dropped or
  // placed after its last usable evening.
  overflow: SpreadOverflowStep[];
  // Open items with no current plan.
  unplanned: SpreadUnplannedItem[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

// en-CA formats Gregorian dates as YYYY-MM-DD.
const NY_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const NY_CLOCK_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function nyDayOf(date: Date): string {
  // formatToParts instead of trusting the formatted string's shape, so the
  // day key survives a locale data change reordering the pieces.
  const parts = NY_DAY_FORMATTER.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((entry) => entry.type === type);
    return found ? found.value : "";
  };
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// The due instant's New York clock hour. Reading it through Intl keeps the
// rule correct across DST shifts, where the UTC offset itself moves.
function nyHourOf(date: Date): number {
  const found = NY_CLOCK_FORMATTER.formatToParts(date).find((entry) => entry.type === "hour");
  return found ? Number(found.value) : NaN;
}

function dayNumber(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date) / DAY_MS;
}

function dayKeyOf(number: number): string {
  return new Date(number * DAY_MS).toISOString().slice(0, 10);
}

// The last calendar day an evening may fall on for an item due at dueAt: work
// due before 18:00 in New York is due the morning after the previous evening.
function lastUsableDay(dueAt: Date): string {
  const dueDay = nyDayOf(dueAt);
  return nyHourOf(dueAt) < EVENING_START_HOUR ? dayKeyOf(dayNumber(dueDay) - 1) : dueDay;
}

type PreparedItem = {
  item: SpreadItem;
  index: number;
  // The evening index (0-based from today) a step may be placed on or before,
  // or -1 when the item has no usable evening at all.
  limitIndex: number;
  reason: SpreadOverflowReason;
  // The real last usable day, unclamped, in day numbers: the sort key. An
  // undated item sorts after every dated one.
  sortKey: number;
};

function prepareItem(item: SpreadItem, index: number, todayNumber: number): PreparedItem {
  const windowEndIndex = SPREAD_EVENING_COUNT - 1;
  if (item.overdue) {
    // Overdue work races in today's bucket: tonight is its last evening.
    return { item, index, limitIndex: 0, reason: "before-due", sortKey: todayNumber };
  }
  if (item.dueAt === null) {
    return { item, index, limitIndex: windowEndIndex, reason: "window", sortKey: Number.POSITIVE_INFINITY };
  }
  const limitDay = lastUsableDay(item.dueAt);
  const limitNumber = dayNumber(limitDay);
  if (limitNumber < todayNumber) {
    // Due today before 18:00, and not yet overdue: the deadline is before
    // tonight's evening begins, so no evening is usable.
    return { item, index, limitIndex: -1, reason: "before-due", sortKey: limitNumber };
  }
  if (limitNumber - todayNumber > windowEndIndex) {
    // Due past the window: the two weeks are what can fill, not the due day.
    return { item, index, limitIndex: windowEndIndex, reason: "window", sortKey: limitNumber };
  }
  return { item, index, limitIndex: limitNumber - todayNumber, reason: "before-due", sortKey: limitNumber };
}

export function spreadAcrossEvenings(
  items: readonly SpreadItem[],
  todayDay: string,
  eveningMinutes: number,
): SpreadPlan {
  const todayNumber = dayNumber(todayDay);
  const evenings: { day: string; remaining: number; minutes: number; steps: SpreadPlacedStep[] }[] = [];
  for (let index = 0; index < SPREAD_EVENING_COUNT; index += 1) {
    evenings.push({ day: dayKeyOf(todayNumber + index), remaining: eveningMinutes, minutes: 0, steps: [] });
  }
  const overflow: SpreadOverflowStep[] = [];
  const unplanned: SpreadUnplannedItem[] = [];

  // Earliest last usable evening first (by the real, unclamped day, so work
  // due far ahead sorts behind nearer work even though both clamp to the
  // window's last evening), then the caller's rank; undated work sorts after
  // every dated item.
  const prepared = items
    .map((item, index) => prepareItem(item, index, todayNumber))
    .sort((a, b) => {
      if (a.sortKey !== b.sortKey) {
        return a.sortKey < b.sortKey ? -1 : 1;
      }
      return a.index - b.index;
    });

  const overflowStep = (item: SpreadItem, step: PlanStep, reason: SpreadOverflowReason): SpreadOverflowStep => ({
    assignmentId: item.assignmentId,
    title: item.title,
    course: item.courseName,
    stepTitle: step.title,
    minutes: step.minutes,
    overBudget: step.minutes > eveningMinutes,
    dueDay: item.dueDay,
    reason,
  });

  for (const { item, limitIndex, reason } of prepared) {
    const steps = item.planSteps ?? null;
    if (steps === null || steps.length === 0) {
      unplanned.push({ assignmentId: item.assignmentId, title: item.title, dueDay: item.dueDay });
      continue;
    }
    // Steps stay in order and are never split, and an item's steps may only
    // move forward in time: each one lands on the same evening as, or a later
    // evening than, the step before it. Once one step of the item cannot be
    // placed, every later step of the same item overflows with it.
    let searchFrom = 0;
    let itemOverflowed = false;
    for (const step of steps) {
      if (itemOverflowed) {
        overflow.push(overflowStep(item, step, reason));
        continue;
      }
      let placedAt = -1;
      let overBudget = false;
      if (limitIndex >= searchFrom) {
        if (step.minutes > eveningMinutes) {
          // Longer than the budget: it may take an otherwise empty evening on
          // or before the last usable one, flagged, but can never share one.
          for (let index = searchFrom; index <= limitIndex; index += 1) {
            if (evenings[index].steps.length === 0) {
              placedAt = index;
              overBudget = true;
              break;
            }
          }
        } else {
          for (let index = searchFrom; index <= limitIndex; index += 1) {
            if (evenings[index].remaining >= step.minutes) {
              placedAt = index;
              break;
            }
          }
        }
      }
      if (placedAt === -1) {
        overflow.push(overflowStep(item, step, reason));
        itemOverflowed = true;
        continue;
      }
      const evening = evenings[placedAt];
      evening.steps.push({
        assignmentId: item.assignmentId,
        title: item.title,
        course: item.courseName,
        stepTitle: step.title,
        minutes: step.minutes,
        overBudget,
      });
      evening.minutes += step.minutes;
      evening.remaining -= step.minutes;
      searchFrom = placedAt;
    }
  }

  return {
    today: todayDay,
    evenings: evenings
      .filter((evening) => evening.steps.length > 0)
      .map((evening) => ({ day: evening.day, minutes: evening.minutes, steps: evening.steps })),
    overflow,
    unplanned,
  };
}
