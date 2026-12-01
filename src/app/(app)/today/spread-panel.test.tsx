// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetSpread, mockReadTodayHours } = vi.hoisted(() => ({
  mockGetSpread: vi.fn(),
  mockReadTodayHours: vi.fn(),
}));

vi.mock("@/lib/today-client", () => ({
  getSpread: mockGetSpread,
}));

vi.mock("@/lib/today-hours", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/today-hours")>();
  return { ...actual, readTodayHours: mockReadTodayHours };
});

import { SpreadSection } from "./spread-panel";

function spreadResponse(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    status: 200,
    data: {
      generatedAt: "2026-10-14T16:30:00.000Z",
      today: "2026-10-14",
      evenings: [
        {
          day: "2026-10-14",
          minutes: 90,
          steps: [
            {
              assignmentId: "a1",
              title: "Problem Set 4",
              course: "Algorithms",
              stepTitle: "Read the brief",
              minutes: 30,
              overBudget: false,
            },
            {
              assignmentId: "a1",
              title: "Problem Set 4",
              course: "Algorithms",
              stepTitle: "Draft it",
              minutes: 60,
              overBudget: false,
            },
          ],
        },
        {
          day: "2026-10-15",
          minutes: 75,
          steps: [
            {
              assignmentId: "a2",
              title: "Lab 3",
              course: "Systems",
              stepTitle: "Wire the tests",
              minutes: 75,
              overBudget: false,
            },
          ],
        },
      ],
      overflow: [
        {
          assignmentId: "a2",
          title: "Lab 3",
          course: "Systems",
          stepTitle: "Write the report",
          minutes: 120,
          overBudget: true,
          dueDay: "2026-10-15",
          reason: "before-due",
        },
        {
          assignmentId: "a4",
          title: "Final project",
          course: "Capstone",
          stepTitle: "Read the rubric",
          minutes: 45,
          overBudget: false,
          dueDay: "2026-12-10",
          reason: "window",
        },
      ],
      unplanned: [{ assignmentId: "a3", title: "Essay", dueDay: "2026-10-16" }],
      ...overrides,
    },
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === name || entry.getAttribute("aria-label") === name,
  );
  if (!found) {
    throw new Error(`No button ${name}`);
  }
  return found;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function setInput(value: string) {
  const input = container.querySelector<HTMLInputElement>("input[type='number']");
  if (!input) {
    throw new Error("No hours input");
  }
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submitHours(value: string) {
  await setInput(value);
  const form = container.querySelector("form");
  if (!form) {
    throw new Error("No hours form");
  }
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function render() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<SpreadSection />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockGetSpread.mockReset().mockResolvedValue(spreadResponse());
  mockReadTodayHours.mockReset().mockReturnValue({ ok: true as const, hours: null });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SpreadSection", () => {
  it("stays collapsed by default and fetches nothing", () => {
    render();

    const toggle = button("Spread it out");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(`#spread-panel`)).toBeNull();
    expect(mockGetSpread).not.toHaveBeenCalled();
  });

  it("opens into a disclosure and fetches with the saved Today hours", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    expect(mockGetSpread).toHaveBeenCalledExactlyOnceWith(2);
    expect(button("Spread it out").getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("#spread-panel")).not.toBeNull();
    // Tonight first, then the evening that has steps.
    const headings = [...container.querySelectorAll("h3")].map((heading) => heading.textContent);
    expect(headings[0]).toContain("Tonight");
    expect(headings[1]).toContain("Tomorrow");
    expect(container.textContent).toContain("Read the brief");
    expect(container.textContent).toContain("Problem Set 4");
    // The estimate disclaimer is always on the panel.
    expect(container.textContent).toContain("Times are estimates. Nothing here is saved.");
  });

  it("refetches with the last hours when it is re-opened", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});
    expect(mockGetSpread).toHaveBeenCalledTimes(1);
    // Closing and re-opening asks the server again, with the hours of the
    // last spread, as a single request.
    await click(button("Spread it out"));
    await click(button("Spread it out"));
    await act(async () => {});

    expect(mockGetSpread).toHaveBeenCalledTimes(2);
    expect(mockGetSpread).toHaveBeenLastCalledWith(2);
  });

  it("asks for hours and fetches only when one is submitted", async () => {
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    expect(mockGetSpread).not.toHaveBeenCalled();
    expect(container.textContent).toContain("How much time can you give each evening?");

    await submitHours("abc");
    // One error message, under the field, not two.
    const message = "Enter a number from 0.5 to 12 hours.";
    expect(container.textContent.split(message).length - 1).toBe(1);
    expect(mockGetSpread).not.toHaveBeenCalled();

    await submitHours("1.5");
    expect(mockGetSpread).toHaveBeenCalledExactlyOnceWith(1.5);
  });

  it("shows a loading line while the spread is on its way", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    mockGetSpread.mockReturnValue(new Promise(() => {}));
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    expect(container.textContent).toContain("Spreading your work…");
    expect(container.querySelector("#spread-panel")?.getAttribute("aria-busy")).toBe("true");
  });

  it("shows an empty state when there is nothing to spread", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    mockGetSpread.mockResolvedValue(spreadResponse({ evenings: [], overflow: [], unplanned: [] }));
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    expect(container.textContent).toContain("Nothing to spread out right now.");
    expect(container.textContent).not.toContain("caught up");
  });

  it("shows an error with a retry that refetches", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    mockGetSpread.mockResolvedValueOnce({ ok: false as const, status: 502, error: "Something went wrong." });
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    expect(container.textContent).toContain("Something went wrong.");
    expect(container.textContent).not.toContain("Read the brief");

    mockGetSpread.mockResolvedValue(spreadResponse());
    await click(button("Try again"));
    await act(async () => {});

    expect(mockGetSpread).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Read the brief");
  });

  it("clears the previous spread while a newer request under other hours is pending", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});
    expect(container.textContent).toContain("Read the brief");

    const pending = Promise.withResolvers<unknown>();
    mockGetSpread.mockReturnValueOnce(pending.promise);
    await submitHours("3");

    // The spread on screen was made with 2 hours; under a pending 3-hour
    // request it must not stay up as if it answered the new budget.
    expect(container.textContent).not.toContain("Read the brief");
    expect(container.textContent).toContain("Spreading your work…");

    await act(async () => {
      pending.resolve(spreadResponse());
    });
    expect(container.textContent).toContain("Read the brief");
  });

  it("keeps the previous spread off screen when a newer request under other hours fails", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});
    expect(container.textContent).toContain("Read the brief");

    mockGetSpread.mockResolvedValueOnce({ ok: false as const, status: 502, error: "Something went wrong." });
    await submitHours("3");

    expect(container.textContent).toContain("Something went wrong.");
    expect(container.textContent).not.toContain("Read the brief");
  });

  it("keeps the previous spread on screen while a same-hours refresh is pending", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});
    expect(container.textContent).toContain("Read the brief");

    const pending = Promise.withResolvers<unknown>();
    mockGetSpread.mockReturnValueOnce(pending.promise);
    await click(button("Refresh"));

    expect(container.textContent).toContain("Read the brief");
    expect(container.textContent).toContain("Spreading your work…");

    await act(async () => {
      pending.resolve(spreadResponse({ unplanned: [] }));
    });
    expect(container.textContent).toContain("Read the brief");
  });

  it("renders both doesn't-fit sections and the no-plan section", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    const headings = [...container.querySelectorAll("h3")].map((heading) => heading.textContent);
    expect(headings).toContain("Didn't fit this schedule before it's due");
    expect(headings).toContain("Didn't fit this schedule in the next 15 days");
    expect(headings).toContain("No plan yet");
    // The greedy schedule owns the claim, not the work itself.
    expect(container.textContent).toContain("A different order or more time per evening may fit more.");
    expect(container.textContent).toContain("Write the report");
    expect(container.textContent).toContain("Read the rubric");
    expect(container.textContent).toContain("Essay");
    expect(container.textContent).toContain("Make a plan");
  });

  it("nests its h3 headings under the section's h2", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    const heading = container.querySelector("h2");
    expect(heading?.textContent).toContain("Spread it out");
    expect(heading?.querySelector("button")).not.toBeNull();
    expect(container.querySelectorAll("h3").length).toBeGreaterThan(0);
  });

  it("ignores a stale response that lands after a newer one", async () => {
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    mockGetSpread.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render();
    await click(button("Spread it out"));
    // Two requests started before either settled: the second supersedes the
    // first, so whichever order they land in, the second's data wins.
    await setInput("2");
    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await act(async () => {
      second.resolve(spreadResponse({ unplanned: [] }));
    });
    expect(container.textContent).toContain("Read the brief");

    await act(async () => {
      first.resolve(
        spreadResponse({
          evenings: [],
          overflow: [],
          unplanned: [{ assignmentId: "old", title: "Old response", dueDay: null }],
        }),
      );
    });
    expect(container.textContent).toContain("Read the brief");
    expect(container.textContent).not.toContain("Old response");
  });

  it("refresh refetches with the hours of the last spread", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true as const, hours: 2 });
    render();
    await click(button("Spread it out"));
    await act(async () => {});

    await click(button("Refresh"));
    await act(async () => {});

    expect(mockGetSpread).toHaveBeenCalledTimes(2);
    expect(mockGetSpread).toHaveBeenLastCalledWith(2);
  });
});
