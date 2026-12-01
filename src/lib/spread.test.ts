import { describe, expect, it } from "vitest";
import type { PlanStep } from "@/lib/plan-steps";
import { SPREAD_EVENING_COUNT, spreadAcrossEvenings, type SpreadItem } from "./spread";

// A Monday, 12:00 PM in New York, so "today" and offsets are unambiguous.
const TODAY = "2026-10-12";

// October 2026 is EDT (UTC-4): `hour` is the New York clock hour on the day
// `dayOffset` calendar days from Oct 12 (Date.UTC rolls the month over).
function nyInstant(dayOffset: number, hour: number): Date {
  return new Date(Date.UTC(2026, 9, 12 + dayOffset, hour + 4, 0, 0));
}

function dueDayKey(dayOffset: number): string {
  return `2026-10-${String(12 + dayOffset).padStart(2, "0")}`;
}

function item(assignmentId: string, overrides: Partial<SpreadItem> = {}): SpreadItem {
  return {
    assignmentId,
    title: `Work ${assignmentId}`,
    courseName: "Algorithms",
    dueAt: null,
    dueDay: null,
    overdue: false,
    planSteps: null,
    ...overrides,
  };
}

function steps(...entries: [string, number][]): PlanStep[] {
  return entries.map(([title, minutes]) => ({ title, minutes }));
}

// Every evening day the packer has to work with, keyed by day.
function stepsByDay(plan: ReturnType<typeof spreadAcrossEvenings>): Record<string, string[]> {
  return Object.fromEntries(
    plan.evenings.map((evening) => [evening.day, evening.steps.map((step) => step.stepTitle)]),
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date) / DAY_MS;
}

describe("spreadAcrossEvenings", () => {
  it("puts an item due after 18:00 today entirely in tonight's evening, in step order", () => {
    const plan = spreadAcrossEvenings(
      [
        item("a", {
          dueAt: nyInstant(0, 20),
          dueDay: TODAY,
          planSteps: steps(["Read the brief", 30], ["Write it", 60]),
        }),
      ],
      TODAY,
      120,
    );

    expect(plan.evenings).toHaveLength(1);
    expect(plan.evenings[0].day).toBe(TODAY);
    expect(plan.evenings[0].minutes).toBe(90);
    expect(plan.evenings[0].steps.map((step) => [step.stepTitle, step.minutes])).toEqual([
      ["Read the brief", 30],
      ["Write it", 60],
    ]);
    expect(plan.overflow).toEqual([]);
    expect(plan.unplanned).toEqual([]);
  });

  it("an item due today may only use tonight, even when tonight is full", () => {
    const plan = spreadAcrossEvenings(
      [
        item("a", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Fill tonight", 120]) }),
        item("b", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Overflowing step", 30]) }),
      ],
      TODAY,
      120,
    );

    expect(plan.evenings[0].steps.map((step) => step.assignmentId)).toEqual(["a"]);
    expect(plan.overflow.map((step) => step.stepTitle)).toEqual(["Overflowing step"]);
    expect(plan.overflow[0].dueDay).toBe(TODAY);
    expect(plan.overflow[0].reason).toBe("before-due");
  });

  it("an item's steps never land on an earlier evening than the step before them", () => {
    // Tonight holds a 60-minute step, leaving 30 minutes; the next item's
    // 60-minute step misses tonight, and its 30-minute step must follow it
    // onto tomorrow rather than slipping back into tonight's remainder.
    const plan = spreadAcrossEvenings(
      [
        item("prior", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Taken", 60]) }),
        item("a", {
          dueAt: nyInstant(1, 20),
          dueDay: dueDayKey(1),
          planSteps: steps(["Big", 60], ["Small", 30]),
        }),
      ],
      TODAY,
      90,
    );

    expect(stepsByDay(plan)).toEqual({
      [TODAY]: ["Taken"],
      [dueDayKey(1)]: ["Big", "Small"],
    });
  });

  it("once one step of an item overflows, every later step of that item overflows too", () => {
    const plan = spreadAcrossEvenings(
      [
        item("prior", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Taken", 60]) }),
        item("a", {
          dueAt: nyInstant(0, 20),
          dueDay: TODAY,
          planSteps: steps(["No room", 60], ["Would fit alone", 30]),
        }),
      ],
      TODAY,
      90,
    );

    // The 60-minute step cannot fit tonight (30 left, tonight is the last
    // usable evening), so the 30-minute one must overflow with it instead of
    // sneaking into tonight's remainder.
    expect(plan.evenings[0].steps.map((step) => step.stepTitle)).toEqual(["Taken"]);
    expect(plan.overflow.map((step) => [step.stepTitle, step.reason])).toEqual([
      ["No room", "before-due"],
      ["Would fit alone", "before-due"],
    ]);
  });

  it("sends later steps of an item due tomorrow evening to tomorrow before tonight runs dry", () => {
    const plan = spreadAcrossEvenings(
      [
        item("a", {
          dueAt: nyInstant(1, 20),
          dueDay: dueDayKey(1),
          planSteps: steps(["First tonight", 90], ["Then tomorrow", 90]),
        }),
      ],
      TODAY,
      120,
    );

    expect(stepsByDay(plan)).toEqual({
      [TODAY]: ["First tonight"],
      [dueDayKey(1)]: ["Then tomorrow"],
    });
  });

  it("keeps steps of one item in order and never splits one across evenings", () => {
    const plan = spreadAcrossEvenings(
      [
        item("a", {
          dueAt: nyInstant(2, 20),
          dueDay: dueDayKey(2),
          planSteps: steps(["One", 100], ["Two", 100], ["Three", 100]),
        }),
      ],
      TODAY,
      150,
    );

    // 100-minute steps: tonight takes One (100 left 50), Two cannot share the
    // remainder so it goes to tomorrow, Three to the next evening.
    expect(plan.evenings.map((evening) => evening.steps.map((step) => step.stepTitle))).toEqual([
      ["One"],
      ["Two"],
      ["Three"],
    ]);
  });

  it("walks earliest due day first and keeps the caller's rank within a day", () => {
    const plan = spreadAcrossEvenings(
      [
        // Ranked order: both due today, then tomorrow's, then undated last.
        item("first-today", { title: "First", dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["A", 60]) }),
        item("second-today", { title: "Second", dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["B", 30]) }),
        item("tomorrow", { title: "Tomorrow work", dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["C", 60]) }),
        item("undated", { title: "Undated work", planSteps: steps(["D", 60]) }),
      ],
      TODAY,
      150,
    );

    const byDay = stepsByDay(plan);
    // Every step goes to the earliest evening with room on or before its last
    // usable evening, so tomorrow's work also lands tonight while the budget
    // holds.
    expect(byDay[TODAY]).toEqual(["A", "B", "C"]);
    expect(byDay[dueDayKey(1)]).toEqual(["D"]);
  });

  it("counts an overdue item as due tonight", () => {
    const plan = spreadAcrossEvenings(
      [item("late", { dueAt: nyInstant(-2, 12), dueDay: dueDayKey(-2), overdue: true, planSteps: steps(["Catch up", 60]) })],
      TODAY,
      120,
    );

    expect(plan.evenings.map((evening) => evening.day)).toEqual([TODAY]);
  });

  it("gives undated items the whole window but sorts them after dated work", () => {
    const plan = spreadAcrossEvenings(
      [
        item("undated", { planSteps: steps(["Undated step", 60]) }),
        item("dated", { dueAt: nyInstant(8, 20), dueDay: dueDayKey(8), planSteps: steps(["Dated step", 60]) }),
      ],
      TODAY,
      120,
    );

    // The dated item is processed first and takes tonight; the undated one
    // follows onto tonight as well, still within the window.
    expect(plan.evenings).toHaveLength(1);
    expect(plan.evenings[0].steps.map((step) => step.stepTitle)).toEqual(["Dated step", "Undated step"]);
  });

  it("sorts an undated item after one due far beyond the window", () => {
    const plan = spreadAcrossEvenings(
      [
        item("undated", { planSteps: steps(["Undated step", 60]) }),
        item("far", { dueAt: new Date("2026-12-01T20:00:00-05:00"), dueDay: "2026-12-01", planSteps: steps(["Far step", 60]) }),
      ],
      TODAY,
      120,
    );

    // The far-future item keeps its real due day as its sort key even though
    // both clamp to the window's last evening, so it is processed first.
    expect(plan.evenings).toHaveLength(1);
    expect(plan.evenings[0].steps.map((step) => step.stepTitle)).toEqual(["Far step", "Undated step"]);
  });

  describe("the 18:00 evening deadline", () => {
    it("gives an item due this morning no usable evening at all", () => {
      const plan = spreadAcrossEvenings(
        [item("a", { dueAt: nyInstant(0, 10), dueDay: TODAY, planSteps: steps(["Missed", 60]) })],
        TODAY,
        120,
      );

      expect(plan.evenings).toEqual([]);
      expect(plan.overflow.map((step) => [step.stepTitle, step.reason, step.dueDay])).toEqual([
        ["Missed", "before-due", TODAY],
      ]);
    });

    it("counts 18:00 exactly as an evening deadline, not a morning one", () => {
      const plan = spreadAcrossEvenings(
        [item("a", { dueAt: nyInstant(0, 18), dueDay: TODAY, planSteps: steps(["Just in time", 60]) })],
        TODAY,
        120,
      );

      expect(plan.evenings.map((evening) => evening.day)).toEqual([TODAY]);
    });

    it("an item due tomorrow morning may use tonight only", () => {
      const plan = spreadAcrossEvenings(
        [item("a", { dueAt: nyInstant(1, 10), dueDay: dueDayKey(1), planSteps: steps(["Fits tonight", 60], ["Past the deadline", 60]) })],
        TODAY,
        60,
      );

      expect(stepsByDay(plan)).toEqual({ [TODAY]: ["Fits tonight"] });
      expect(plan.overflow.map((step) => [step.stepTitle, step.reason])).toEqual([
        ["Past the deadline", "before-due"],
      ]);
    });

    it("an item due tomorrow evening may use tonight and tomorrow", () => {
      const plan = spreadAcrossEvenings(
        [item("a", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["Fits tonight", 60], ["Fits tomorrow", 60]) })],
        TODAY,
        60,
      );

      expect(stepsByDay(plan)).toEqual({
        [TODAY]: ["Fits tonight"],
        [dueDayKey(1)]: ["Fits tomorrow"],
      });
      expect(plan.overflow).toEqual([]);
    });

    it("reads the New York clock hour across a DST fall-back", () => {
      // 2026-11-02 09:00 EST (UTC-5 after the Nov 1 fall-back) is a morning
      // deadline: the last usable evening is Nov 1, so tonight (Oct 31
      // here) and every evening up to Nov 1 may be used.
      const plan = spreadAcrossEvenings(
        [item("a", { dueAt: new Date("2026-11-02T09:00:00-05:00"), dueDay: "2026-11-02", planSteps: steps(["Step", 60]) })],
        "2026-10-31",
        60,
      );

      expect(stepsByDay(plan)).toEqual({ "2026-10-31": ["Step"] });
    });
  });

  it("windows run today through 14 days ahead inclusive: 15 evenings", () => {
    const filler: PlanStep[] = [];
    for (let index = 0; index < SPREAD_EVENING_COUNT; index += 1) {
      filler.push({ title: `Step ${index}`, minutes: 60 });
    }
    // An undated item may use the whole window; one 60-minute step per
    // evening fills it edge to edge.
    const plan = spreadAcrossEvenings([item("a", { planSteps: filler })], TODAY, 60);

    expect(SPREAD_EVENING_COUNT).toBe(15);
    expect(plan.evenings).toHaveLength(15);
    expect(plan.evenings[0].day).toBe(TODAY);
    expect(plan.evenings[14].day).toBe("2026-10-26");
    expect(plan.evenings[14].steps.map((step) => step.stepTitle)).toEqual(["Step 14"]);
  });

  it("flags a step longer than the budget and keeps its evening otherwise empty", () => {
    const plan = spreadAcrossEvenings(
      [
        item("big", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["Marathon", 300]) }),
        item("small", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["Quick", 60]) }),
      ],
      TODAY,
      120,
    );

    // The marathon takes tonight (otherwise empty) and is flagged; the quick
    // step cannot join it (over budget) and goes to tomorrow.
    expect(plan.evenings).toHaveLength(2);
    expect(plan.evenings[0].steps).toEqual([
      {
        assignmentId: "big",
        title: "Work big",
        course: "Algorithms",
        stepTitle: "Marathon",
        minutes: 300,
        overBudget: true,
      },
    ]);
    expect(plan.evenings[1].steps[0].stepTitle).toBe("Quick");
  });

  it("sends a long step to the overflow list when no empty evening remains by the due day", () => {
    const plan = spreadAcrossEvenings(
      [
        item("a", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Takes tonight", 60]) }),
        item("b", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["Too long", 300]) }),
      ],
      TODAY,
      120,
    );

    expect(plan.overflow).toHaveLength(1);
    expect(plan.overflow[0]).toMatchObject({ assignmentId: "b", stepTitle: "Too long", minutes: 300 });
    expect(plan.evenings[0].steps.map((step) => step.assignmentId)).toEqual(["a"]);
  });

  it("overflows with reason window when the whole two weeks cannot hold the steps", () => {
    const filler: PlanStep[] = [];
    for (let index = 0; index < SPREAD_EVENING_COUNT + 1; index += 1) {
      filler.push({ title: `Step ${index}`, minutes: 60 });
    }
    const plan = spreadAcrossEvenings(
      [item("far", { dueAt: new Date("2026-12-01T20:00:00-05:00"), dueDay: "2026-12-01", planSteps: filler })],
      TODAY,
      60,
    );

    expect(plan.evenings).toHaveLength(15);
    expect(plan.overflow).toEqual([
      {
        assignmentId: "far",
        title: "Work far",
        course: "Algorithms",
        stepTitle: "Step 15",
        minutes: 60,
        overBudget: false,
        dueDay: "2026-12-01",
        reason: "window",
      },
    ]);
  });

  it("lists items with no current plan as unplanned, in due-day then ranked order", () => {
    const plan = spreadAcrossEvenings(
      [
        item("planned", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["Step", 30]) }),
        item("bare-1", { dueAt: nyInstant(0, 20), dueDay: TODAY }),
        item("bare-2", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1) }),
      ],
      TODAY,
      120,
    );

    expect(plan.unplanned).toEqual([
      { assignmentId: "bare-1", title: "Work bare-1", dueDay: TODAY },
      { assignmentId: "bare-2", title: "Work bare-2", dueDay: dueDayKey(1) },
    ]);
    expect(plan.evenings[0].steps.map((step) => step.assignmentId)).toEqual(["planned"]);
  });

  it("returns nothing to spread when there is no open work", () => {
    const plan = spreadAcrossEvenings([], TODAY, 120);

    expect(plan).toEqual({ today: TODAY, evenings: [], overflow: [], unplanned: [] });
  });

  it("is deterministic: the same input answers the same way", () => {
    const items = [
      item("a", { dueAt: nyInstant(0, 20), dueDay: TODAY, planSteps: steps(["A1", 45], ["A2", 90]) }),
      item("b", { dueAt: nyInstant(1, 20), dueDay: dueDayKey(1), planSteps: steps(["B1", 60]) }),
      item("c", { dueAt: nyInstant(2, 20), dueDay: dueDayKey(2) }),
      item("d", { planSteps: steps(["D1", 20]) }),
    ];

    expect(spreadAcrossEvenings(items, TODAY, 120)).toEqual(spreadAcrossEvenings(items, TODAY, 120));
  });

  describe("properties over random inputs", () => {
    // Mulberry32: a fixed seed keeps the suite deterministic while the cases
    // vary widely.
    function rng(seed: number): () => number {
      let state = seed;
      return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    type CaseMeta = {
      dayOffset: number;
      hour: number;
      overdue: boolean;
      undated: boolean;
      planSteps: PlanStep[];
    };

    function randomCase(random: () => number): { items: SpreadItem[]; meta: CaseMeta[]; eveningMinutes: number } {
      const itemCount = 1 + Math.floor(random() * 8);
      const items: SpreadItem[] = [];
      const meta: CaseMeta[] = [];
      for (let index = 0; index < itemCount; index += 1) {
        const overdue = random() < 0.2;
        const undated = !overdue && random() < 0.25;
        const dayOffset = overdue ? -(1 + Math.floor(random() * 5)) : Math.floor(random() * 25) - 5;
        const hour = 8 + Math.floor(random() * 14);
        const stepCount = 3 + Math.floor(random() * 5);
        const planSteps: PlanStep[] = [];
        for (let step = 0; step < stepCount; step += 1) {
          planSteps.push({ title: `S${index}-${step}`, minutes: 5 + Math.floor(random() * 236) });
        }
        const dueDay = undated ? null : dueDayKey(dayOffset);
        items.push(
          item(`item-${index}`, {
            dueAt: undated ? null : nyInstant(dayOffset, hour),
            dueDay,
            overdue,
            planSteps: random() < 0.25 ? null : planSteps,
          }),
        );
        meta.push({ dayOffset, hour, overdue, undated, planSteps });
      }
      return { items, meta, eveningMinutes: 30 + Math.floor(random() * 690) };
    }

    // The 18:00 rule, mirrored from the fixture metadata rather than read off
    // the packer, so the property checks an independent prediction.
    function expectedLimitAndReason(m: CaseMeta): { limit: number; reason: "before-due" | "window" } {
      if (m.overdue) {
        return { limit: 0, reason: "before-due" };
      }
      if (m.undated) {
        return { limit: SPREAD_EVENING_COUNT - 1, reason: "window" };
      }
      const rel = dayNumber(dueDayKey(m.dayOffset)) - dayNumber(TODAY) + (m.hour < 18 ? -1 : 0);
      if (rel < 0) {
        return { limit: -1, reason: "before-due" };
      }
      if (rel > SPREAD_EVENING_COUNT - 1) {
        return { limit: SPREAD_EVENING_COUNT - 1, reason: "window" };
      }
      return { limit: rel, reason: "before-due" };
    }

    it("respects the budget, the deadline, the step order and the overflow cascade", () => {
      const random = rng(0x5eed);
      for (let round = 0; round < 300; round += 1) {
        const { items, meta, eveningMinutes } = randomCase(random);
        const plan = spreadAcrossEvenings(items, TODAY, eveningMinutes);

        for (const evening of plan.evenings) {
          const longOnly = evening.steps.length === 1 && evening.steps[0].overBudget;
          if (!longOnly) {
            expect(evening.minutes, `evening ${evening.day}`).toBeLessThanOrEqual(eveningMinutes);
          } else {
            expect(evening.steps[0].minutes).toBeGreaterThan(eveningMinutes);
          }
        }

        // Flatten the placed steps in scan order: evenings in day order, then
        // each evening's steps in placed order.
        const placed = plan.evenings.flatMap((evening, index) =>
          evening.steps.map((step) => ({ ...step, eveningIndex: index })),
        );

        for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
          const source = items[itemIndex];
          const m = meta[itemIndex];
          const { limit, reason } = expectedLimitAndReason(m);
          const own = placed.filter((step) => step.assignmentId === source.assignmentId);

          if ((source.planSteps ?? null) === null) {
            expect(own).toHaveLength(0);
            expect(plan.unplanned.some((entry) => entry.assignmentId === source.assignmentId)).toBe(true);
            continue;
          }
          expect(plan.unplanned.some((entry) => entry.assignmentId === source.assignmentId)).toBe(false);

          const planSteps = source.planSteps!;
          // Placed steps are exactly a prefix of the item's plan, in the
          // plan's order — nothing is placed once an earlier one overflowed.
          expect(own.map((step) => step.stepTitle)).toEqual(planSteps.slice(0, own.length).map((s) => s.title));
          expect(own.map((step) => step.minutes)).toEqual(planSteps.slice(0, own.length).map((s) => s.minutes));
          // In evening order, non-decreasing across the item, and never after
          // the last usable evening.
          for (let i = 1; i < own.length; i += 1) {
            expect(own[i].eveningIndex, `step ${own[i].stepTitle} of ${source.assignmentId}`).toBeGreaterThanOrEqual(
              own[i - 1].eveningIndex,
            );
          }
          for (const step of own) {
            expect(step.eveningIndex, `step ${step.stepTitle} of ${source.assignmentId}`).toBeLessThanOrEqual(limit);
          }
          // The rest of the plan overflowed, with the item's reason.
          const overflowed = plan.overflow.filter((step) => step.assignmentId === source.assignmentId);
          expect(overflowed.map((step) => step.stepTitle)).toEqual(planSteps.slice(own.length).map((s) => s.title));
          for (const step of overflowed) {
            expect(step.reason).toBe(reason);
          }
        }

        // Every input step appears exactly once across evenings and overflow.
        const placedTitles = new Set(placed.map((step) => step.stepTitle));
        const overflowTitles = plan.overflow.map((step) => step.stepTitle);
        expect(placedTitles.size + overflowTitles.length).toBe(
          items.reduce((sum, item) => sum + (item.planSteps?.length ?? 0), 0),
        );
      }
    });
  });
});
