// @vitest-environment jsdom
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetToday,
  mockReadTodayHours,
  mockSaveTodayHours,
  mockGetCanvasStatus,
  mockGetCalendarFeedStatus,
  mockGetLastSynced,
  mockGetGradeSetupCourses,
  mockSyncNow,
} = vi.hoisted(() => ({
  mockGetToday: vi.fn(),
  mockReadTodayHours: vi.fn(),
  mockSaveTodayHours: vi.fn(),
  mockGetCanvasStatus: vi.fn(),
  mockGetCalendarFeedStatus: vi.fn(),
  mockGetLastSynced: vi.fn(),
  mockGetGradeSetupCourses: vi.fn(),
  mockSyncNow: vi.fn(),
}));

vi.mock("@/lib/today-client", () => ({
  getToday: mockGetToday,
  markDone: vi.fn(),
  skipItem: vi.fn(),
  undoItem: vi.fn(),
}));

vi.mock("@/lib/today-hours", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/today-hours")>()),
  readTodayHours: mockReadTodayHours,
  saveTodayHours: mockSaveTodayHours,
}));

vi.mock("@/lib/canvas-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/canvas-client")>()),
  getCanvasStatus: mockGetCanvasStatus,
  getCalendarFeedStatus: mockGetCalendarFeedStatus,
  getLastSynced: mockGetLastSynced,
  syncNow: mockSyncNow,
}));

vi.mock("@/lib/grade-setup-client", () => ({
  getGradeSetupCourses: mockGetGradeSetupCourses,
  saveGradeSetup: vi.fn(),
}));

import type { TodayItem } from "@/lib/today-client";
import { formatLastSynced } from "@/lib/canvas-client";
import { TodayItems, TodayList } from "./today-list";

const GENERATED_AT = "2026-10-29T20:00:00.000Z";
// A token-connected, synced account with a current class: the only shape that
// lets the caught-up panel claim all caught up.
const CANVAS_STATUS = {
  ok: true as const,
  status: 200,
  data: { connected: true, baseUrl: "https://canvas.example.edu", checkedAt: "2026-10-29T16:00:00.000Z" },
};
const FEED_UNCONFIGURED = { ok: true as const, status: 200, data: { configured: false } };
const LAST_SYNCED = {
  ok: true as const,
  status: 200,
  data: { lastSyncedAt: "2026-10-29T19:00:00.000Z" },
};
const ONE_CURRENT_COURSE = {
  ok: true as const,
  status: 200,
  data: { courses: [{ id: "c1", name: "Algorithms", courseCode: "CS 101", term: "Fall 2026" }] },
};

function item(overrides: Partial<TodayItem>): TodayItem {
  return {
    rank: 1,
    assignmentId: "a1",
    courseId: "c1",
    courseName: "Algorithms",
    title: "Problem Set 4",
    htmlUrl: null,
    dueAt: "2026-10-31T03:59:00.000Z",
    dueDay: "2026-10-30",
    overdue: false,
    share: 15,
    hours: null,
    estimated: false,
    score: 15,
    reason: "Due tomorrow, 15 percent of your grade",
    boundary: null,
    ...overrides,
  };
}

// Thursday Oct 29, 2026, noon in New York, so the due labels don't depend on the clock.
const NOW = new Date("2026-10-29T16:00:00.000Z");

describe("TodayItems", () => {
  it("shows course, title, due date, share, and reason for each item, in the order given", () => {
    const html = renderToStaticMarkup(
      <TodayItems
        items={[
          item({}),
          item({ rank: 2, assignmentId: "a2", title: "Lab 3", courseName: "Databases", share: 4, reason: "Due Saturday, 4 percent of your grade" }),
        ]}
        now={NOW}
      />,
    );
    expect(html).toMatch(/<ol[^>]*aria-label="Today"/);
    expect(html.indexOf("Problem Set 4")).toBeLessThan(html.indexOf("Lab 3"));
    expect(html).toContain("Algorithms");
    expect(html).toContain("Due tomorrow, 11:59 PM");
    expect(html).toContain("Due tomorrow, 15 percent of your grade");
    expect(html).toContain(">15%<");
    expect(html).toContain(">4%<");
    expect(html).toContain("Weight share");
    expect(html).toContain("of grade");
  });

  it("keeps course, due date and the boundary flag visible without opening the row", () => {
    const html = renderToStaticMarkup(
      <TodayItems items={[item({ boundary: { letter: "A-", cutoff: 90, direction: "at-risk", distance: 1 } })]} now={NOW} />,
    );
    const summary = html.match(/<summary[^>]*>(.*?)<\/summary>/)?.[1] ?? "";
    expect(summary).toContain("Problem Set 4");
    expect(summary).toContain("Algorithms");
    expect(summary).toContain("Due tomorrow, 11:59 PM");
    expect(summary).toContain("A- at risk");
    // The reason and the Canvas link open underneath.
    expect(summary).not.toContain("percent of your grade");
  });

  it("shows a safe Open in Canvas link in the item details", () => {
    const html = renderToStaticMarkup(
      <TodayItems
        items={[
          item({ htmlUrl: "https://canvas.example.edu/courses/1/assignments/1" }),
          item({ assignmentId: "a2", htmlUrl: "javascript:alert(1)" }),
        ]}
      />,
    );
    expect(html).toContain('href="https://canvas.example.edu/courses/1/assignments/1"');
    expect(html).toContain(">Open in Canvas</a>");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("javascript:");
  });

  it("shows the boundary flag as a tag", () => {
    const html = renderToStaticMarkup(
      <TodayItems
        items={[
          item({ boundary: { letter: "A-", cutoff: 90, direction: "at-risk", distance: 1 } }),
          item({ rank: 2, assignmentId: "a2", boundary: { letter: "B+", cutoff: 87, direction: "within-reach", distance: 0.5 } }),
        ]}
      />,
    );
    expect(html).toContain("A- at risk");
    expect(html).toContain("B+ within reach");
  });

  it("marks overdue work and leaves out the share badge when there is no share", () => {
    const html = renderToStaticMarkup(
      <TodayItems items={[item({ overdue: true, dueAt: "2026-10-28T03:59:00.000Z", share: null })]} now={NOW} />,
    );
    expect(html).toContain("Overdue, was due Tue, Oct 27");
    expect(html).not.toContain("of grade");
  });

  it("offers Not tonight next to Done on every row, named by the item title", () => {
    const html = renderToStaticMarkup(
      <TodayItems
        items={[
          item({ overdue: true }),
          item({ rank: 2, assignmentId: "a2", title: "Lab 3" }),
        ]}
        onAction={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Not tonight: Problem Set 4"');
    expect(html).toContain('aria-label="Not tonight: Lab 3"');
    expect(html).toContain(">Not tonight</button>");
    expect(html).toContain(">Done</button>");
    // Not tonight sits beside Done, before it in the row.
    expect(html.indexOf("Not tonight")).toBeLessThan(html.indexOf(">Done</button>"));
  });

  it("shows no action buttons when actions are not wired up", () => {
    const html = renderToStaticMarkup(<TodayItems items={[item({})]} />);
    expect(html).not.toContain("Not tonight");
    expect(html).not.toContain(">Done</button>");
  });

  it("shows a friendly empty state and links to classes when there are no open items", () => {
    const html = renderToStaticMarkup(<TodayItems items={[]} />);
    expect(html).toContain("You&#x27;re all caught up!");
    expect(html).toContain("There are no open items right now.");
    expect(html).toContain('href="/classes"');
    expect(html).toContain("View classes");
    expect(html).not.toContain("<ol");
  });
});

describe("TodayList", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockReadTodayHours.mockReset().mockReturnValue({ ok: true, hours: null });
    mockSaveTodayHours.mockReset().mockReturnValue(true);
    mockGetToday.mockReset().mockResolvedValue({
      ok: true,
      status: 200,
      data: { generatedAt: GENERATED_AT, items: [item({})], hoursFilter: null },
    });
    mockGetCanvasStatus.mockReset().mockResolvedValue(CANVAS_STATUS);
    mockGetCalendarFeedStatus.mockReset().mockResolvedValue(FEED_UNCONFIGURED);
    mockGetLastSynced.mockReset().mockResolvedValue(LAST_SYNCED);
    mockGetGradeSetupCourses.mockReset().mockResolvedValue(ONE_CURRENT_COURSE);
    mockSyncNow.mockReset();
  });

  it("offers an hours input and save action before loading the list", () => {
    const html = renderToStaticMarkup(<TodayList />);

    expect(html).toContain('type="number"');
    expect(html).toContain('min="0.5"');
    expect(html).toContain('max="12"');
    expect(html).toContain("Hours available tonight");
    expect(html).toContain("Each item counts as 1 hour unless it has an estimate.");
    expect(html).toContain("Show what fits");
  });

  async function renderLoadedList() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<TodayList />);
    });
    return {
      container,
      unmount: async () => {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      },
    };
  }

  it("shows a nothing-fits state, not the caught-up state, when the budget leaves open work off the list", async () => {
    mockGetToday.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [],
        hoursFilter: { hours: 1.5, plannedHours: 0, unestimatedCount: 0, skippedCount: 3 },
      },
    });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Nothing fits in 1.5 hours");
    expect(view.container.textContent).toContain(
      "Each item counts as 1 hour unless it has an estimate. Try at least 1 hour, or clear the box to see everything.",
    );
    expect(view.container.textContent).not.toContain("all caught up");
    await view.unmount();
  });

  it("keeps the caught-up state when the budget left nothing out and no work is open", async () => {
    mockGetToday.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [],
        hoursFilter: { hours: 2, plannedHours: 0, unestimatedCount: 0, skippedCount: 0 },
      },
    });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("all caught up");
    expect(view.container.textContent).toContain(formatLastSynced(LAST_SYNCED.data.lastSyncedAt));
    expect(view.container.textContent).not.toContain("Nothing fits");
    await view.unmount();
  });

  function emptyList() {
    return {
      ok: true as const,
      status: 200,
      data: { generatedAt: GENERATED_AT, items: [] as TodayItem[], hoursFilter: null },
    };
  }

  function disconnect() {
    mockGetCanvasStatus.mockResolvedValue({
      ok: true,
      status: 200,
      data: { connected: false, baseUrl: null, checkedAt: null },
    });
  }

  function configureFeed() {
    mockGetCalendarFeedStatus.mockResolvedValue({ ok: true, status: 200, data: { configured: true } });
  }

  function neverSynced() {
    mockGetLastSynced.mockResolvedValue({ ok: true, status: 200, data: { lastSyncedAt: null } });
  }

  it("a non-empty list fetches no Canvas facts at all", async () => {
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Problem Set 4");
    expect(mockGetCanvasStatus).not.toHaveBeenCalled();
    expect(mockGetCalendarFeedStatus).not.toHaveBeenCalled();
    expect(mockGetLastSynced).not.toHaveBeenCalled();
    expect(mockGetGradeSetupCourses).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("says Canvas isn't connected and links to Settings when there is no token and no feed", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    disconnect();
    neverSynced();
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Canvas isn't connected");
    expect(view.container.textContent).toContain(
      "Your Today list fills from your school's Canvas. Connect Canvas to bring your work in.",
    );
    expect(view.container.querySelector('a[href="/settings?from=onboarding"]')).toBeTruthy();
    expect(view.container.textContent).toContain("Connect Canvas");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(view.container.textContent).not.toContain("Sync now");
    await view.unmount();
  });

  it("says Canvas isn't connected after an old sync once the token and the feed are gone", async () => {
    // The account synced long ago but has since disconnected: without a token
    // or a feed there is nothing to connect, so the caught-up claim would lie.
    mockGetToday.mockResolvedValue(emptyList());
    disconnect();
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Canvas isn't connected");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(view.container.textContent).not.toContain(formatLastSynced(LAST_SYNCED.data.lastSyncedAt));
    await view.unmount();
  });

  it("does not tell a calendar-feed account to connect: it has synced work, so it is caught up", async () => {
    // No Canvas token (connected is false), but the calendar feed is
    // configured and has imported items before — a last-synced time.
    mockGetToday.mockResolvedValue(emptyList());
    disconnect();
    configureFeed();
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("You're all caught up!");
    expect(view.container.textContent).toContain(
      "There are no open items right now. Your Today list is ready when new work arrives.",
    );
    expect(view.container.textContent).toContain(`Last synced: ${formatLastSynced(LAST_SYNCED.data.lastSyncedAt)}`);
    expect(view.container.textContent).not.toContain("Connect Canvas");
    expect(view.container.textContent).not.toContain("Sync now");
    await view.unmount();
  });

  it("asks for a sync when the calendar feed is configured but nothing has been imported", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    disconnect();
    configureFeed();
    neverSynced();
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Nothing has been imported from Canvas yet");
    expect(view.container.textContent).toContain("Sync now");
    expect(view.container.textContent).not.toContain("Canvas isn't connected");
    expect(view.container.textContent).not.toContain("all caught up");
    await view.unmount();
  });

  it("offers the sync control when connected but nothing has been imported, and reloads the list after a sync", async () => {
    mockGetToday
      .mockReset()
      .mockResolvedValueOnce(emptyList())
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: { generatedAt: GENERATED_AT, items: [item({})], hoursFilter: null },
      });
    neverSynced();
    mockSyncNow.mockResolvedValue({
      ok: true,
      status: 200,
      data: { lastSyncedAt: "2026-10-29T20:30:00.000Z", courses: 2, assignmentGroups: 2, assignments: 5, grades: 5 },
    });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Nothing has been imported from Canvas yet");
    expect(view.container.textContent).toContain("Sync now");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(mockSyncNow).not.toHaveBeenCalled();

    const syncButton = [...view.container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Sync now",
    );
    expect(syncButton).toBeTruthy();
    await act(async () => {
      syncButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    // The sync is student-started, and afterwards the list reloads.
    expect(mockSyncNow).toHaveBeenCalledTimes(1);
    expect(mockGetToday).toHaveBeenCalledTimes(2);
    expect(view.container.textContent).toContain("Problem Set 4");
    await view.unmount();
  });

  it("says no current classes were imported when the last sync brought in none", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    mockGetGradeSetupCourses.mockResolvedValue({ ok: true, status: 200, data: { courses: [] } });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("No current classes were imported.");
    expect(view.container.textContent).toContain(
      "Your last sync did not bring in any classes for this term. Sync again, or check your classes.",
    );
    expect(view.container.textContent).toContain("Sync now");
    expect(view.container.querySelector('a[href="/classes"]')).toBeTruthy();
    expect(view.container.textContent).not.toContain("all caught up");
    await view.unmount();
  });

  it("shows the last synced time with the caught-up state, and re-renders do not refetch", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("You're all caught up!");
    expect(view.container.textContent).toContain(
      "There are no open items right now. Your Today list is ready when new work arrives.",
    );
    expect(view.container.textContent).toContain(`Last synced: ${formatLastSynced(LAST_SYNCED.data.lastSyncedAt)}`);
    expect(mockGetCanvasStatus).toHaveBeenCalledTimes(1);
    expect(mockGetCalendarFeedStatus).toHaveBeenCalledTimes(1);
    expect(mockGetLastSynced).toHaveBeenCalledTimes(1);
    expect(mockGetGradeSetupCourses).toHaveBeenCalledTimes(1);

    // A re-render that keeps the list empty must not refetch the facts.
    const input = view.container.querySelector("input") as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setValue?.call(input, "2");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(mockGetCanvasStatus).toHaveBeenCalledTimes(1);
    expect(mockGetCalendarFeedStatus).toHaveBeenCalledTimes(1);
    expect(mockGetLastSynced).toHaveBeenCalledTimes(1);
    expect(mockGetGradeSetupCourses).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("shows a neutral line while the facts load, then the caught-up state", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    let resolveStatus: (value: unknown) => void = () => {};
    mockGetCanvasStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("No open items right now.");
    expect(view.container.textContent).not.toContain("all caught up");
    await act(async () => {
      resolveStatus(CANVAS_STATUS);
    });
    expect(view.container.textContent).toContain("You're all caught up!");
    expect(view.container.textContent).toContain(`Last synced: ${formatLastSynced(LAST_SYNCED.data.lastSyncedAt)}`);
    await view.unmount();
  });

  it("stays neutral with no error banner when a facts request fails", async () => {
    mockGetToday.mockResolvedValue(emptyList());
    mockGetGradeSetupCourses.mockResolvedValue({ ok: false, status: 500, error: "Something went wrong (500). Try again." });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("No open items right now.");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(view.container.textContent).not.toContain("Something went wrong");
    await view.unmount();
  });

  it("shows neutral while the facts are pending across a loud reload that stays empty", async () => {
    mockGetToday.mockReset().mockResolvedValue(emptyList());
    const resolvers: ((value: unknown) => void)[] = [];
    mockGetCanvasStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("No open items right now.");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(mockGetCanvasStatus).toHaveBeenCalledTimes(1);

    // A loud reload unmounts the panel while the list loads, so no facts carry
    // over: the remounted panel reads them again while they are still pending.
    const form = view.container.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(view.container.textContent).toContain("No open items right now.");
    expect(view.container.textContent).not.toContain("all caught up");
    expect(mockGetCanvasStatus).toHaveBeenCalledTimes(2);

    await act(async () => {
      for (const resolve of resolvers) {
        resolve(CANVAS_STATUS);
      }
    });
    expect(view.container.textContent).toContain("You're all caught up!");
    await view.unmount();
  });

  it("Show all work clears the box and the saved hours and reloads the full list", async () => {
    mockReadTodayHours.mockReturnValue({ ok: true, hours: 1.5 });
    mockGetToday
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: {
          generatedAt: GENERATED_AT,
          items: [],
          hoursFilter: { hours: 1.5, plannedHours: 0, unestimatedCount: 0, skippedCount: 1 },
        },
      })
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: { generatedAt: GENERATED_AT, items: [item({})], hoursFilter: null },
      });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Nothing fits in 1.5 hours");

    const showAll = [...view.container.querySelectorAll("button")].find(
      (entry) => entry.textContent === "Show all work",
    );
    expect(showAll).toBeTruthy();
    await act(async () => {
      showAll!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(mockSaveTodayHours).toHaveBeenCalledWith(null);
    expect(mockGetToday).toHaveBeenLastCalledWith(null);
    expect(view.container.textContent).toContain("Problem Set 4");
    expect(view.container.textContent).not.toContain("Nothing fits");
    expect((view.container.querySelector("input") as HTMLInputElement).value).toBe("");
    await view.unmount();
  });

  it("explains the 1-hour default in the summary while unestimated items are on the plan", async () => {
    mockGetToday.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [item({ estimated: false })],
        hoursFilter: { hours: 2, plannedHours: 1, unestimatedCount: 1, skippedCount: 0 },
      },
    });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Showing work that fits in 2 hours tonight.");
    expect(view.container.textContent).toContain("Items without a time estimate count as 1 hour.");
    await view.unmount();
  });

  it("leaves the 1-hour note out when every planned item has an estimate", async () => {
    mockGetToday.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        generatedAt: GENERATED_AT,
        items: [item({ estimated: true, hours: 2 })],
        hoursFilter: { hours: 2, plannedHours: 2, unestimatedCount: 0, skippedCount: 0 },
      },
    });
    const view = await renderLoadedList();
    expect(view.container.textContent).toContain("Showing work that fits in 2 hours tonight.");
    expect(view.container.textContent).not.toContain("Items without a time estimate count as 1 hour.");
    await view.unmount();
  });
});
