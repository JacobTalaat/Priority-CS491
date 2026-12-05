// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// These tests run the real today-client against a mocked fetch, so the panel's
// requests are asserted at the wire: opening sends a body-less GET, making a
// plan sends a body-less POST, and editing saves the complete step list.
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
const PLAN_STEPS = [
  { title: "Skim the brief", minutes: 15 },
  { title: "Draft the outline", minutes: 45 },
];

type FetchCall = { url: string; init: RequestInit };

const calls: FetchCall[] = [];
let planRoute: (method: string) => Response = () => Response.json({});

function fetchMock(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = String(input);
  calls.push({ url, init });
  if (url.startsWith("/api/today")) {
    return Promise.resolve(
      Response.json({
        generatedAt: GENERATED_AT,
        items: [item("a1", "Problem Set 4", 1), item("a2", "Lab 3", 2)],
        hoursFilter: null,
      }),
    );
  }
  if (url === "/api/assignments/a2/plan") {
    return Promise.resolve(planRoute(init.method ?? "GET"));
  }
  return Promise.resolve(Response.json({ error: "Not found." }, { status: 404 }));
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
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

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === name || entry.getAttribute("aria-label") === name,
  );
  if (!found) {
    throw new Error(`No button ${name}`);
  }
  return found;
}

function planCalls(): FetchCall[] {
  return calls.filter((entry) => entry.url === "/api/assignments/a2/plan");
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  vi.stubGlobal("fetch", fetchMock);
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
  vi.unstubAllGlobals();
});

describe("the plan panel's requests on the wire", () => {
  it("opening the panel sends a plain GET for the saved plan", async () => {
    planRoute = () => Response.json({ steps: PLAN_STEPS, totalMinutes: 60, cached: true, current: true });
    const toggle = [...container.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === "Plan for Lab 3",
    );
    if (!toggle) {
      throw new Error("No plan toggle");
    }
    await click(toggle);

    const plan = planCalls();
    expect(plan).toHaveLength(1);
    expect(plan[0].init.method).toBe("GET");
    expect(plan[0].init.body).toBeUndefined();
    expect((plan[0].init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect(container.textContent).toContain("Skim the brief");
  });

  it("making a plan sends a POST with no body, never hours", async () => {
    planRoute = (method) =>
      method === "GET"
        ? Response.json({ error: "No plan yet." }, { status: 404 })
        : Response.json({ steps: PLAN_STEPS, totalMinutes: 60, cached: false });
    await click(button("Plan for Lab 3"));
    expect(container.textContent).toContain("No plan yet.");
    await click(button("Make a plan"));

    const plan = planCalls();
    expect(plan).toHaveLength(2);
    expect(plan[1].init.method).toBe("POST");
    expect(plan[1].init.body).toBeUndefined();
    expect((plan[1].init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect(container.textContent).toContain("Skim the brief");
    expect(container.textContent).toContain("Today will use this time estimate the next time the list updates.");
  });

  it("editing a plan sends the changed steps with PATCH", async () => {
    planRoute = (method) =>
      method === "GET"
        ? Response.json({ steps: PLAN_STEPS, totalMinutes: 60, cached: true, current: true })
        : Response.json({
            steps: [{ title: "Read the brief closely", minutes: 20 }, PLAN_STEPS[1]],
            totalMinutes: 65,
            cached: true,
            current: true,
          });
    await click(button("Plan for Lab 3"));
    await click(button("Edit steps"));
    await setField("Step 1", "Read the brief closely");
    await setField("Minutes for step 1", "20");
    const save = button("Save steps");
    await act(async () => {
      save.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const plan = planCalls();
    expect(plan).toHaveLength(2);
    expect(plan[1].init.method).toBe("PATCH");
    expect(JSON.parse(String(plan[1].init.body))).toEqual({
      steps: [
        { title: "Read the brief closely", minutes: 20 },
        PLAN_STEPS[1],
      ],
    });
    expect((plan[1].init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(container.textContent).toContain("Read the brief closely");
  });
});
