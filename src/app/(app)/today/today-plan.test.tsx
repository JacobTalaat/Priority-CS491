// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetToday,
  mockGetPlan,
  mockMakePlan,
  mockSavePlan,
  mockMarkDone,
  mockSkipItem,
  mockUndoItem,
} = vi.hoisted(() => ({
  mockGetToday: vi.fn(),
  mockGetPlan: vi.fn(),
  mockMakePlan: vi.fn(),
  mockSavePlan: vi.fn(),
  mockMarkDone: vi.fn(),
  mockSkipItem: vi.fn(),
  mockUndoItem: vi.fn(),
}));

vi.mock("@/lib/today-client", () => ({
  getPlan: mockGetPlan,
  getToday: mockGetToday,
  makePlan: mockMakePlan,
  savePlan: mockSavePlan,
  markDone: mockMarkDone,
  skipItem: mockSkipItem,
  undoItem: mockUndoItem,
}));

import type { TodayItem } from "@/lib/today-client";
import { TodayList } from "./today-list";

function item(assignmentId: string, title: string, rank: number): TodayItem {
  return {
    rank,
    assignmentId,
    courseId: "c1",
    courseName: "Algorithms",
    title,
    htmlUrl: null,
    dueAt: "2026-10-31T03:59:00.000Z",
    dueDay: "2026-10-30",
    overdue: false,
    share: 10,
    hours: null,
    estimated: false,
    score: 10,
    reason: "Due tomorrow, 10 percent of your grade",
    boundary: null,
  };
}

const GENERATED_AT = "2026-10-29T20:00:00.000Z";
const FULL_LIST = {
  ok: true as const,
  status: 200,
  data: {
    generatedAt: GENERATED_AT,
    items: [item("a1", "Problem Set 4", 1), item("a2", "Lab 3", 2), item("a3", "Essay", 3)],
    hoursFilter: null,
  },
};

function savedPlanResponse(overrides: { current?: boolean } = {}) {
  return {
    ok: true as const,
    status: 200,
    data: {
      steps: [
        { title: "Skim the brief", minutes: 15 },
        { title: "Draft the outline", minutes: 45 },
        { title: "Write the intro", minutes: 75 },
      ],
      totalMinutes: 135,
      cached: true as const,
      current: overrides.current ?? true,
    },
  };
}

function madePlanResponse(overrides: { cached?: boolean } = {}) {
  return {
    ok: true as const,
    status: 200,
    data: {
      steps: [
        { title: "Skim the brief", minutes: 15 },
        { title: "Draft the outline", minutes: 45 },
        { title: "Write the intro", minutes: 75 },
      ],
      totalMinutes: 135,
      cached: overrides.cached ?? false,
    },
  };
}

const FRESH_NOTE = "Today will use this time estimate the next time the list updates.";
const STALE_NOTE = "This assignment changed after this plan was made.";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function titles(): string[] {
  return [...container.querySelectorAll("ol[aria-label='Today'] > li")].map(
    // The title is the summary's first line; course and due date follow it.
    (row) => row.querySelector("summary > span")?.textContent ?? "",
  );
}

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === name || entry.getAttribute("aria-label") === name,
  );
  if (!found) {
    throw new Error(`No button ${name}`);
  }
  return found;
}

function planToggle(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.getAttribute("aria-label") === name,
  );
  if (!found) {
    throw new Error(`No plan toggle ${name}`);
  }
  return found;
}

function panel(id: string): HTMLElement {
  const found = container.querySelector(`#${id}`);
  if (!found) {
    throw new Error(`No panel #${id}`);
  }
  return found as HTMLElement;
}

async function setField(labelText: string, value: string) {
  const label = [...container.querySelectorAll("label")].find((entry) => entry.textContent === labelText);
  if (!label) {
    throw new Error(`No label ${labelText}`);
  }
  const input = document.getElementById(label.htmlFor) as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// Opens one row's plan panel and lets its saved-plan read settle.
async function openPlan(name: string, response: unknown) {
  mockGetPlan.mockResolvedValueOnce(response);
  await click(planToggle(name));
}

// Opens the panel and reads the 404 that offers Make a plan.
async function openPlanMissing(name: string) {
  await openPlan(name, { ok: false, status: 404, error: "No plan yet." });
}

// Drives the hours form: a budgeted submit is a loud reload.
async function submitHours(value: string) {
  const input = container.querySelector("input") as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    (container.querySelector("form") as HTMLFormElement).dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockGetToday.mockReset().mockResolvedValue(FULL_LIST);
  mockGetPlan.mockReset();
  mockMakePlan.mockReset();
  mockSavePlan.mockReset();
  mockMarkDone.mockReset().mockResolvedValue({ ok: true, status: 200, data: { assignmentId: "a1", status: "done" } });
  mockSkipItem.mockReset().mockResolvedValue({ ok: true, status: 200, data: { assignmentId: "a2", status: "skipped" } });
  mockUndoItem.mockReset().mockResolvedValue({ ok: true, status: 200, data: { assignmentId: "a2", undone: true } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<TodayList />);
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("opening a row's plan panel", () => {
  it("names the panel after the assignment and exposes its state and region only while open", async () => {
    const toggle = planToggle("Plan for Lab 3");
    expect(toggle.textContent).toContain("Plan");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeNull();
    await openPlan("Plan for Lab 3", savedPlanResponse());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe("plan-a2");
    expect(panel("plan-a2")).toBeTruthy();
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeNull();
    expect(container.querySelector("#plan-a2")).toBeNull();
  });

  it("reads the saved plan only, never the AI", async () => {
    // Opening is a GET of the saved plan; a POST here would burn the
    // student's daily AI use behind their back.
    await openPlan("Plan for Lab 3", savedPlanResponse());
    expect(mockGetPlan).toHaveBeenCalledTimes(1);
    expect(mockGetPlan).toHaveBeenCalledWith("a2");
    expect(mockMakePlan).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Skim the brief");
  });

  it("shows the steps in order with their minutes, the total, and the estimates note", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    const steps = [...panel("plan-a2").querySelectorAll("ol li")].map((step) => step.textContent);
    expect(steps).toEqual(["Skim the brief15 min", "Draft the outline45 min", "Write the intro1 hr 15 min"]);
    expect(container.textContent).toContain("Total: 2 hr 15 min");
    expect(container.textContent).toContain("Times are estimates.");
    // A plan read from the server was already saved and still current: no
    // made-now note and no changed-assignment note.
    expect(container.textContent).not.toContain(FRESH_NOTE);
    expect(container.textContent).not.toContain(STALE_NOTE);
  });

  it("keeps the status region in the panel before and after its text changes", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    expect(panel("plan-a2").querySelector("[role='status']")).toBeTruthy();
  });

  it("edits step text and minutes, saves them, and refreshes Today", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    const edited = [
      { title: "Read the brief carefully", minutes: 25 },
      { title: "Draft the outline", minutes: 45 },
      { title: "Write the intro", minutes: 75 },
    ];
    mockSavePlan.mockResolvedValue({
      ok: true,
      status: 200,
      data: { steps: edited, totalMinutes: 145, cached: true, current: true },
    });

    await click(button("Edit steps"));
    await setField("Step 1", "Read the brief carefully");
    await setField("Minutes for step 1", "25");
    const save = button("Save steps");
    await act(async () => {
      save.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(mockSavePlan).toHaveBeenCalledWith("a2", edited);
    expect(container.textContent).toContain("Read the brief carefully");
    expect(container.textContent).toContain("Total: 2 hr 25 min");
    expect(mockGetToday).toHaveBeenCalledTimes(2);
  });

  it("keeps the editor open and displays a save error", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    mockSavePlan.mockResolvedValue({
      ok: false,
      status: 503,
      error: "Plans are paused for now.",
    });
    await click(button("Edit steps"));
    const save = button("Save steps");
    await act(async () => {
      save.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain("Plans are paused for now.");
    expect(button("Save steps")).toBeTruthy();
  });

  it("shows a second row's plan without disturbing the first", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    await openPlan("Plan for Essay", { ok: false, status: 404, error: "No plan yet." });
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain("No plan yet.");
    expect(container.querySelectorAll("#plan-a2, #plan-a3")).toHaveLength(2);
  });

  it("keeps a done or skip working while the plan is loading, including Undo", async () => {
    let resolvePlan: (value: unknown) => void = () => {};
    mockGetPlan.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlan = resolve;
        }),
    );
    // The done's own reconcile reports the post-done truth.
    mockGetToday.mockResolvedValueOnce({
      ok: true as const,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [item("a2", "Lab 3", 1), item("a3", "Essay", 2)],
        hoursFilter: null,
      },
    });
    await click(planToggle("Plan for Lab 3"));
    expect(panel("plan-a2").textContent).toContain("Loading the plan…");
    expect(panel("plan-a2").getAttribute("aria-busy")).toBe("true");

    await click(button("Mark Problem Set 4 done"));
    expect(mockMarkDone).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(["Lab 3", "Essay"]);
    expect(button("Undo")).toBeTruthy();
    await click(button("Undo"));
    expect(mockUndoItem).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePlan(savedPlanResponse());
    });
    expect(container.textContent).toContain("Skim the brief");
  });
});

describe("a row with no saved plan", () => {
  it("says so and only the Make a plan button posts", async () => {
    await openPlanMissing("Plan for Lab 3");
    expect(container.textContent).toContain("No plan yet.");
    expect(mockMakePlan).not.toHaveBeenCalled();
    mockMakePlan.mockImplementation(() => new Promise(() => {}));
    await click(button("Make a plan"));
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
  });

  it("posts without hours, shows the whole plan, the made-now note, and never reloads or reorders", async () => {
    mockGetToday.mockReset().mockResolvedValueOnce(FULL_LIST);
    await remount();
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue(madePlanResponse());
    await click(button("Make a plan"));
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
    // The plan is made for the whole assignment: hoursAvailable is never sent.
    expect(mockMakePlan).toHaveBeenCalledWith("a2");
    expect(mockMakePlan.mock.calls[0]).toHaveLength(1);
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain("Write the intro");
    expect(container.textContent).toContain("Total: 2 hr 15 min");
    expect(container.textContent).toContain(FRESH_NOTE);
    // A plan made changes no ranking on screen: the order is untouched and no
    // reload was triggered.
    expect(titles()).toEqual(["Problem Set 4", "Lab 3", "Essay"]);
    expect(mockGetToday).toHaveBeenCalledTimes(1);
  });

  it("leaves the made-now note off a plan the POST found already saved", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue(madePlanResponse({ cached: true }));
    await click(button("Make a plan"));
    expect(container.textContent).not.toContain(FRESH_NOTE);
    expect(container.textContent).toContain("Skim the brief");
  });

  it("moves focus onto the panel when Make a plan is pressed, and keeps the button mounted and disabled", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockImplementation(() => new Promise(() => {}));
    await click(button("Make a plan"));
    expect(document.activeElement).toBe(panel("plan-a2"));
    expect(button("Make a plan").disabled).toBe(true);
    expect(panel("plan-a2").textContent).toContain("Making your plan…");
    expect(panel("plan-a2").getAttribute("aria-busy")).toBe("true");
  });

  it("sends one request when Make a plan is double-clicked", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockImplementation(() => new Promise(() => {}));
    const make = button("Make a plan");
    make.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await act(async () => {
      make.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
    expect(panel("plan-a2").textContent).toContain("Making your plan…");
  });

  it("keeps the response that lands after the panel closed, without reopening it", async () => {
    let resolveMake: (value: unknown) => void = () => {};
    mockMakePlan.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMake = resolve;
        }),
    );
    await openPlanMissing("Plan for Lab 3");
    await click(button("Make a plan"));
    const toggle = planToggle("Plan for Lab 3");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("#plan-a2")).toBeNull();

    await act(async () => {
      resolveMake(madePlanResponse());
    });
    // The plan landed but the panel stays closed: no surprise reopen.
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("#plan-a2")).toBeNull();

    await click(toggle);
    // Reopening shows the saved answer without a new read: still one GET.
    expect(mockGetPlan).toHaveBeenCalledTimes(1);
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain(FRESH_NOTE);
  });
});

describe("a saved plan that no longer matches the assignment", () => {
  it("shows the steps, says the assignment changed, and offers Make a new plan without POSTing on open", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse({ current: false }));
    expect(mockGetPlan).toHaveBeenCalledTimes(1);
    expect(mockMakePlan).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain(STALE_NOTE);
    expect(container.textContent).not.toContain(FRESH_NOTE);
    expect(button("Make a new plan")).toBeTruthy();
  });

  it("Make a new plan posts without hours, replaces the note, and shows the made-now note", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse({ current: false }));
    mockMakePlan.mockResolvedValue(madePlanResponse());
    await click(button("Make a new plan"));
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
    expect(mockMakePlan).toHaveBeenCalledWith("a2");
    expect(container.textContent).not.toContain(STALE_NOTE);
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain(FRESH_NOTE);
    expect(titles()).toEqual(["Problem Set 4", "Lab 3", "Essay"]);
  });
});

describe("plan failures", () => {
  it("speaks the daily limit's own message and offers no retry", async () => {
    const message = "You've used today's 20 Plan tonight plans. You can plan more after midnight New York time.";
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue({ ok: false, status: 429, error: message });
    await click(button("Make a plan"));
    const body = panel("plan-a2");
    expect(body.querySelector("[role='alert']")?.textContent).toBe(message);
    expect(body.querySelectorAll("button")).toHaveLength(0);
  });

  it("reads 502 on a POST as couldn't-make and retries with another POST", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue({ ok: false, status: 502, error: "Something went wrong (502). Try again." });
    await click(button("Make a plan"));
    expect(container.textContent).toContain("Couldn't make a plan just now.");
    expect(container.textContent).not.toContain("Something went wrong (502). Try again.");

    mockMakePlan.mockResolvedValueOnce(madePlanResponse());
    await click(button("Try again"));
    expect(mockMakePlan).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain(FRESH_NOTE);
  });

  it("reads 503 as plans paused on a POST and retries with another POST", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue({ ok: false, status: 503, error: "Priority's AI budget is used up." });
    await click(button("Make a plan"));
    expect(container.textContent).toContain("Plans are paused for now.");
    expect(container.textContent).not.toContain("Priority's AI budget is used up.");

    mockMakePlan.mockResolvedValueOnce(madePlanResponse());
    await click(button("Try again"));
    expect(mockMakePlan).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Skim the brief");
  });

  it("reads 502 on a GET as couldn't-load and retries with another GET", async () => {
    mockGetPlan.mockResolvedValue({ ok: false, status: 502, error: "Something went wrong (502). Try again." });
    await click(planToggle("Plan for Lab 3"));
    expect(container.textContent).toContain("Couldn't load the plan just now.");
    await click(button("Try again"));
    expect(mockGetPlan).toHaveBeenCalledTimes(2);
    expect(mockGetPlan).toHaveBeenLastCalledWith("a2");
    expect(mockMakePlan).not.toHaveBeenCalled();
  });

  it("reads 503 on a GET as plans paused and retries with another GET", async () => {
    mockGetPlan.mockResolvedValue({ ok: false, status: 503, error: "Something went wrong (503). Try again." });
    await click(planToggle("Plan for Lab 3"));
    expect(container.textContent).toContain("Plans are paused for now.");
    await click(button("Try again"));
    expect(mockGetPlan).toHaveBeenCalledTimes(2);
  });

  it("names a network failure on its own and offers a way back", async () => {
    mockGetPlan.mockResolvedValue({
      ok: false,
      status: 0,
      error: "Can't reach Priority right now. Check your connection and try again.",
    });
    await click(planToggle("Plan for Lab 3"));
    expect(container.textContent).toContain("Can't reach Priority right now. Check your connection and try again.");
    expect(container.textContent).not.toContain("Couldn't load the plan just now.");
    await click(button("Try again"));
    expect(mockGetPlan).toHaveBeenCalledTimes(2);
  });

  it("offers Make a plan only for the server's own no-plan 404", async () => {
    await openPlanMissing("Plan for Lab 3");
    expect(button("Make a plan")).toBeTruthy();
  });

  it("shows any other 404's message with no make button", async () => {
    await openPlan("Plan for Lab 3", { ok: false, status: 404, error: "Assignment not found." });
    expect(container.textContent).toContain("Assignment not found.");
    expect(container.textContent).not.toContain("No plan yet.");
    expect([...panel("plan-a2").querySelectorAll("button")].map((entry) => entry.textContent)).toEqual([
      "Try again",
    ]);
  });

  it("shows a POST 404's message with no retry", async () => {
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue({ ok: false, status: 404, error: "Assignment not found." });
    await click(button("Make a plan"));
    expect(panel("plan-a2").textContent).toContain("Assignment not found.");
    expect(panel("plan-a2").querySelectorAll("button")).toHaveLength(0);
  });
});

describe("the made-now note and list updates", () => {
  it("clears the note once a list GET that started after the make has been applied", async () => {
    // The done's reconcile GET starts after the make settled, so applying it
    // clears the note.
    mockGetToday.mockResolvedValueOnce({
      ok: true as const,
      status: 200,
      data: { generatedAt: GENERATED_AT, items: [item("a2", "Lab 3", 1), item("a3", "Essay", 2)], hoursFilter: null },
    });
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockResolvedValue(madePlanResponse());
    await click(button("Make a plan"));
    expect(container.textContent).toContain(FRESH_NOTE);

    await click(button("Mark Problem Set 4 done"));
    expect(container.textContent).not.toContain(FRESH_NOTE);
    expect(container.textContent).toContain("Skim the brief");
  });

  it("keeps the note when the GET was already in flight at the make, and clears it on a later one", async () => {
    let resolveGet: (value: unknown) => void = () => {};
    // The done's reconcile GET starts before the make settles.
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(FULL_LIST)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGet = resolve;
          }),
      )
      .mockResolvedValue(FULL_LIST);
    await remount();
    await openPlanMissing("Plan for Lab 3");

    await click(button("Mark Problem Set 4 done"));
    mockMakePlan.mockResolvedValue(madePlanResponse());
    await click(button("Make a plan"));
    expect(container.textContent).toContain(FRESH_NOTE);

    await act(async () => {
      resolveGet({
        ok: true as const,
        status: 200,
        data: { generatedAt: GENERATED_AT, items: [item("a2", "Lab 3", 1), item("a3", "Essay", 2)], hoursFilter: null },
      });
    });
    // That GET started before the make: the note stays until a later one.
    expect(container.textContent).toContain(FRESH_NOTE);

    await click(button("Undo"));
    expect(container.textContent).not.toContain(FRESH_NOTE);
  });
});

describe("the plan panels across rows leaving the screen", () => {
  it("keeps an open panel, and its state, through a quiet reconcile that reorders rows", async () => {
    let resolvePlan: (value: unknown) => void = () => {};
    mockGetPlan.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlan = resolve;
        }),
    );
    // The reconcile reads a1 done and the server re-ranked a3 ahead of a2.
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(FULL_LIST)
      .mockResolvedValueOnce({
        ok: true as const,
        status: 200,
        data: {
          generatedAt: GENERATED_AT,
          items: [item("a3", "Essay", 1), item("a2", "Lab 3", 2)],
          hoursFilter: null,
        },
      });
    await remount();
    await click(planToggle("Plan for Lab 3"));
    expect(panel("plan-a2").textContent).toContain("Loading the plan…");

    await click(button("Mark Problem Set 4 done"));
    // The row moved and the plan read is still pending: the panel stays put.
    expect(titles()).toEqual(["Essay", "Lab 3"]);
    const toggle = planToggle("Plan for Lab 3");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      resolvePlan(savedPlanResponse());
    });
    expect(container.textContent).toContain("Skim the brief");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the panel open with its plan through a skip and its undo", async () => {
    let resolveGet: (value: unknown) => void = () => {};
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(FULL_LIST)
      .mockResolvedValueOnce({
        ok: true as const,
        status: 200,
        data: {
          generatedAt: GENERATED_AT,
          items: [item("a1", "Problem Set 4", 1), item("a3", "Essay", 2)],
          hoursFilter: null,
        },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGet = resolve;
          }),
      )
      .mockResolvedValue(FULL_LIST);
    await remount();
    await openPlan("Plan for Lab 3", savedPlanResponse());
    expect(container.textContent).toContain("Skim the brief");

    await click(button("Not tonight: Lab 3"));
    // The row is off the list; the panel's state is kept above the rows.
    expect(titles()).toEqual(["Problem Set 4", "Essay"]);
    await click(button("Undo"));
    // The undo's reconcile GET is held, so the row is not back yet.
    expect(titles()).toEqual(["Problem Set 4", "Essay"]);
    await act(async () => {
      resolveGet(FULL_LIST);
    });
    expect(titles()).toEqual(["Problem Set 4", "Lab 3", "Essay"]);
    // The row came back to the same open panel with the same plan.
    expect(planToggle("Plan for Lab 3").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Skim the brief");
  });

  it("keeps a late saved-plan read for a row that was skipped and comes back", async () => {
    let resolvePlan: (value: unknown) => void = () => {};
    mockGetPlan.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlan = resolve;
        }),
    );
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(FULL_LIST)
      .mockResolvedValueOnce({
        ok: true as const,
        status: 200,
        data: {
          generatedAt: GENERATED_AT,
          items: [item("a1", "Problem Set 4", 1), item("a3", "Essay", 2)],
          hoursFilter: null,
        },
      })
      .mockResolvedValue(FULL_LIST);
    await remount();
    await click(planToggle("Plan for Lab 3"));

    // The skip removes the row while the plan read is still pending.
    await click(button("Not tonight: Lab 3"));
    expect(container.querySelector("#plan-a2")).toBeNull();
    await click(button("Undo"));
    await act(async () => {
      resolvePlan(savedPlanResponse());
    });
    expect(titles()).toEqual(["Problem Set 4", "Lab 3", "Essay"]);
    // The row is back and the late response is waiting in its open panel.
    expect(planToggle("Plan for Lab 3").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Skim the brief");
  });

  it("keeps the panel open with its plan through a loud reload", async () => {
    await openPlan("Plan for Lab 3", savedPlanResponse());
    expect(container.textContent).toContain("Skim the brief");

    // The loud GET answers with the budgeted plan, so the reload is visible.
    mockGetToday.mockResolvedValueOnce({
      ok: true as const,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [item("a1", "Problem Set 4", 1), item("a2", "Lab 3", 2), item("a3", "Essay", 3)],
        hoursFilter: { hours: 2, plannedHours: 3, unestimatedCount: 3, skippedCount: 0 },
      },
    });
    await submitHours("2");
    // The loud reload unmounts and remounts the rows; the panel stays open.
    expect(planToggle("Plan for Lab 3").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain("Showing work that fits in 2 hours tonight");
  });

  it("holds the double-click guard across an unmount and remount", async () => {
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(FULL_LIST)
      .mockResolvedValueOnce({
        ok: true as const,
        status: 200,
        data: {
          generatedAt: GENERATED_AT,
          items: [item("a1", "Problem Set 4", 1), item("a3", "Essay", 2)],
          hoursFilter: null,
        },
      })
      .mockResolvedValue(FULL_LIST);
    await remount();
    await openPlanMissing("Plan for Lab 3");
    mockMakePlan.mockImplementation(() => new Promise(() => {}));
    await click(button("Make a plan"));
    expect(mockMakePlan).toHaveBeenCalledTimes(1);

    // The row leaves and comes back while the make is in flight.
    await click(button("Not tonight: Lab 3"));
    await click(button("Undo"));
    expect(titles()).toEqual(["Problem Set 4", "Lab 3", "Essay"]);

    // The guard lives above the rows: no second POST can start, and the
    // pressed button is still mounted and disabled.
    expect(button("Make a plan").disabled).toBe(true);
    makeClicks();
    expect(mockMakePlan).toHaveBeenCalledTimes(1);
    expect(panel("plan-a2").textContent).toContain("Making your plan…");
  });

  function makeClicks() {
    const make = button("Make a plan");
    make.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    make.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});

async function remount() {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<TodayList />);
  });
}
